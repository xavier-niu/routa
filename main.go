package main

import (
	"context"
	"golang.org/x/time/rate"

	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"maps"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"regexp"
	pb "routa/internal/daemon"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed all:web/dist
var ui embed.FS

type config struct {
	Retention int        `json:"retention_days"`
	Nodes     []instance `json:"instances"`
}

func load(path string) (config, error) {
	var c = config{Retention: 30}
	b, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	if err = json.Unmarshal(b, &c); err != nil {
		return c, err
	}
	return validate(c)
}
func normalizeEndpoint(v *instance) error {
	v.Address = strings.TrimSpace(v.Address)
	if strings.Contains(v.Address, "://") {
		u, err := url.Parse(v.Address)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") ||
			u.Hostname() == "" || u.User != nil || strings.HasSuffix(u.Host, ":") ||
			(u.EscapedPath() != "" && u.EscapedPath() != "/") || strings.ContainsAny(v.Address, "?#") {
			return fmt.Errorf("use an HTTP or HTTPS endpoint without credentials, paths, queries or fragments")
		}
		v.TLS = u.Scheme == "https"
		port := u.Port()
		if port == "" {
			port = "9090"
			if v.TLS {
				port = "443"
			}
		}
		v.Address = net.JoinHostPort(u.Hostname(), port)
	}
	host, port, err := net.SplitHostPort(v.Address)
	num, e := strconv.Atoi(port)
	if err != nil || host == "" || strings.ContainsAny(host, "/@?# ") || e != nil || num < 1 || num > 65535 {
		return fmt.Errorf("use an HTTP or HTTPS URL or host:port")
	}
	return nil
}

func validate(c config) (config, error) {
	if c.Retention < 1 || c.Retention > 3650 {
		return c, fmt.Errorf("configure retention_days between 1 and 3650")
	}
	seen := map[string]bool{}
	valid := regexp.MustCompile("^[a-zA-Z0-9_-]{1,64}$")
	for i, v := range c.Nodes {
		if err := normalizeEndpoint(&c.Nodes[i]); err != nil {
			return c, fmt.Errorf("instance %d: %w", i+1, err)
		}
		if !valid.MatchString(v.ID) || seen[v.ID] || v.Secret == "" {
			return c, fmt.Errorf("instance %d needs a unique id and secret", i+1)
		}
		if v.Retention < 0 || v.Retention > 3650 {
			return c, fmt.Errorf("configure retention_days between 1 and 3650 for %s", v.ID)
		}
		if v.Connections == "" {
			c.Nodes[i].Connections = "live"
		}
		if v.Traffic == "" {
			c.Nodes[i].Traffic = "record"
		}
		switch c.Nodes[i].Connections {
		case "record", "live", "off":
		default:
			return c, fmt.Errorf("invalid connections mode for %s", v.ID)
		}
		switch c.Nodes[i].Traffic {
		case "record", "live":
		default:
			return c, fmt.Errorf("invalid traffic mode for %s", v.ID)
		}
		seen[v.ID] = true
		if v.Name == "" {
			c.Nodes[i].Name = v.ID
		}
	}
	return c, nil
}

type server struct {
	mu         sync.RWMutex
	ctx        context.Context
	db         *store
	keys       *sealer
	setup      string
	authMu     sync.Mutex
	loginLimit *rate.Limiter
	external   http.Handler
	chats      sync.Map
	nodes      []*node
	retention  int
	demo       bool
}
type summary struct {
	Connections, Traffic string
	ID, Name, Version    string
	Online               bool
	RetentionDays        int
	Status               *pb.Status
	Errors               map[string]string
}

func (n *node) summary() summary {
	n.mu.RLock()
	defer n.mu.RUnlock()
	return summary{n.cfg.Connections, n.cfg.Traffic, n.cfg.ID, n.cfg.Name, n.version, time.Since(n.last) < 6*time.Second, n.days, n.status, maps.Clone(n.failures)}
}

func send(w http.ResponseWriter, v any, err error) {
	if err != nil {
		log.Print(err)
		http.Error(w, "Request failed", 502)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func (s *server) handler() http.Handler {
	mux := http.NewServeMux()
	s.authRoutes(mux)
	s.agentRoutes(mux)
	mux.HandleFunc("GET /api/manage", s.manage)
	mux.HandleFunc("POST /api/manage", s.manage)
	mux.HandleFunc("PUT /api/manage/{id}", s.manage)
	mux.HandleFunc("DELETE /api/manage/{id}", s.manage)
	mux.HandleFunc("GET /api/storage", func(w http.ResponseWriter, r *http.Request) {
		v, err := s.db.storage(r.Context())
		send(w, v, err)
	})
	s.external = s.mcpHandler()
	files, _ := fs.Sub(ui, "web/dist")
	mux.Handle("GET /", http.FileServerFS(files))
	mux.HandleFunc("GET /api/instances", func(w http.ResponseWriter, r *http.Request) {
		s.mu.RLock()
		defer s.mu.RUnlock()
		list := []summary{}
		for _, n := range s.nodes {
			list = append(list, n.summary())
		}
		send(w, map[string]any{"instances": list, "demo": s.demo, "days": s.retention}, nil)
	})
	route := func(pattern string, fn func(http.ResponseWriter, *http.Request, *node)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			s.mu.RLock()
			defer s.mu.RUnlock()
			n := s.find(r.PathValue("id"))
			if n == nil {
				http.NotFound(w, r)
				return
			}
			fn(w, r, n)
		})
	}
	// A range is the last seconds, or from one time to another in Unix seconds.
	// It ends with the time returned, which is never in the future.
	span := func(r *http.Request, now time.Time) (end time.Time, seconds int64) {
		number := func(name string) int64 {
			v, _ := strconv.ParseInt(r.URL.Query().Get(name), 10, 64)
			return v
		}
		const longest = 366 * 86400
		if from, to := number("from"), min(number("to"), now.Unix()+1); from > 0 && to > from {
			return time.Unix(to-1, 999_000_000), min(to-from, longest)
		}
		seconds = number("seconds")
		if seconds < 60 {
			seconds = 60
		}
		return now, min(seconds, longest)
	}
	step := func(r *http.Request, seconds int64) int64 {
		step, _ := strconv.ParseInt(r.URL.Query().Get("step"), 10, 64)
		if step < 1 || seconds/step > 400 {
			step = max(1, seconds/60)
		}
		return step
	}
	route("GET /api/{id}/openings", func(w http.ResponseWriter, r *http.Request, n *node) {
		if n.cfg.Connections != "record" {
			send(w, openings{Points: []int64{}}, nil)
			return
		}
		end, seconds := span(r, time.Now())
		data, err := n.connectionsDB.openings(r.Context(), n.cfg.ID, r.URL.Query().Get("device"), end, seconds, step(r, seconds))
		send(w, data, err)
	})
	route("GET /api/{id}/history", func(w http.ResponseWriter, r *http.Request, n *node) {
		end, seconds := span(r, time.Now().Add(-time.Second))
		if device := r.URL.Query().Get("device"); device != "" {
			data, err := n.trafficDB.deviceHistory(r.Context(), n.cfg.ID, device, end, seconds, step(r, seconds))
			send(w, data, err)
			return
		}
		data, err := n.trafficDB.history(r.Context(), n.cfg.ID, end, seconds, step(r, seconds))
		send(w, data, err)
	})
	route("GET /api/{id}/amounts", func(w http.ResponseWriter, r *http.Request, n *node) {
		var cuts []int64
		for _, c := range strings.Split(r.URL.Query().Get("cuts"), ",") {
			if t, err := strconv.ParseInt(c, 10, 64); err == nil && len(cuts) < 100 {
				cuts = append(cuts, t)
			}
		}
		end, seconds := span(r, time.Now().Add(-time.Second))
		data, err := n.trafficDB.amounts(r.Context(), n.cfg.ID, r.URL.Query().Get("device"), end, seconds, cuts)
		send(w, data, err)
	})
	route("GET /api/{id}/connections", func(w http.ResponseWriter, r *http.Request, n *node) {
		if n.cfg.Connections == "off" {
			send(w, []connection{}, nil)
			return
		}
		q := r.URL.Query()
		off, _ := strconv.Atoi(q.Get("offset"))
		limit, _ := strconv.Atoi(q.Get("limit"))
		if limit < 1 {
			limit = 51
		}
		off, limit = max(off, 0), min(limit, 5000)
		number := func(name string) int64 {
			n, _ := strconv.ParseInt(q.Get(name), 10, 64)
			return n
		}
		f := filter{
			Text: q.Get("q"), Device: q.Get("device"), Site: q.Get("site"), Group: q.Get("group"),
			Outbound: q.Get("route"), Network: q.Get("network"), Port: int(number("port")),
			From: number("from"), To: number("to"), Least: number("size"),
		}
		if q.Has("rule") {
			rule := q.Get("rule")
			f.Rule = &rule
		}
		if since := number("since"); since > 0 {
			f.From = time.Now().UnixMilli() - since*1000
		}
		var data []connection
		var err error
		switch state := q.Get("state"); state {
		case "active", "closed":
			data, err = n.connectionsDB.connections(r.Context(), n.cfg.ID, f, state, off, limit)
		default:
			data, err = n.connectionsDB.openFirst(r.Context(), n.cfg.ID, f, off, limit)
		}
		send(w, data, err)
	})
	route("GET /api/{id}/speeds", func(w http.ResponseWriter, r *http.Request, n *node) {
		n.mu.RLock()
		data := n.speeds.ofConnections(time.Now())
		n.mu.RUnlock()
		send(w, data, nil)
	})
	route("GET /api/{id}/speeds/devices", func(w http.ResponseWriter, r *http.Request, n *node) {
		n.mu.RLock()
		data := n.speeds.ofDevices(time.Now())
		n.mu.RUnlock()
		send(w, data, nil)
	})
	route("GET /api/{id}/summary", func(w http.ResponseWriter, r *http.Request, n *node) {
		if n.cfg.Connections == "off" {
			send(w, overview{Rows: []summaryRow{}}, nil)
			return
		}
		end, seconds := span(r, time.Now())
		data, err := n.connectionsDB.summarize(r.Context(), n.cfg.ID, end, seconds, 100000)
		sendCompressed(w, r, data, err)
	})
	route("GET /api/{id}/devices", func(w http.ResponseWriter, r *http.Request, n *node) {
		if n.cfg.Connections != "record" {
			send(w, []sighting{}, nil)
			return
		}
		data, err := n.connectionsDB.devices(r.Context(), n.cfg.ID, time.Now())
		send(w, data, err)
	})
	route("GET /api/{id}/activity", func(w http.ResponseWriter, r *http.Request, n *node) {
		if n.cfg.Connections == "off" {
			send(w, []activity{}, nil)
			return
		}
		var rows []connection
		var err error
		if n.cfg.Connections == "record" && r.URL.Query().Get("state") == "recent" {
			rows, err = n.connectionsDB.openFirst(r.Context(), n.cfg.ID, filter{}, 0, 5000)
		} else {
			rows, err = n.connectionsDB.connections(r.Context(), n.cfg.ID, filter{}, "active", 0, 5000)
		}
		send(w, summarizeActivity(rows, r.URL.Query().Get("by")), err)
	})
	route("GET /api/{id}/groups", func(w http.ResponseWriter, r *http.Request, n *node) {
		n.mu.RLock()
		data := n.groups
		n.mu.RUnlock()
		send(w, data, nil)
	})
	route("GET /api/{id}/logs", func(w http.ResponseWriter, r *http.Request, n *node) {
		n.mu.RLock()
		data := append([]message{}, n.logs...)
		n.mu.RUnlock()
		send(w, data, nil)
	})
	route("POST /api/{id}/control", func(w http.ResponseWriter, r *http.Request, n *node) {
		var a action
		if r.Header.Get("X-Routa") != "1" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&a) != nil {
			http.Error(w, "Invalid request", 400)
			return
		}
		send(w, struct{}{}, n.control(r.Context(), a))
	})
	return s.protect(mux)
}

func main() {
	addr := flag.String("addr", ":8080", "HTTP listen address")
	path := flag.String("config", "config.json", "instance configuration")
	dbfile := flag.String("db", "routa.db", "database path")
	demo := flag.Bool("demo", false, "start with a separate database and add real instances through the dashboard")
	flag.Parse()
	password := os.Getenv("ROUTA_ADMIN_PASSWORD")
	if password == "" {
		password = os.Getenv("ROUTA_PASSWORD")
	}
	email := os.Getenv("ROUTA_ADMIN_EMAIL")
	days := 30
	if *demo {
		// Keep legacy simulated data and shared demo accounts isolated.
		*dbfile += ".demo-live"
		days = 7
	} else if *path != "" {
		if b, err := os.ReadFile(*path); err == nil {
			c := config{Retention: 30}
			if err = json.Unmarshal(b, &c); err != nil || c.Retention < 1 || c.Retention > 3650 {
				log.Fatal("invalid configuration or retention_days")
			}
			days = c.Retention
		} else if !os.IsNotExist(err) {
			log.Fatal(err)
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, err := openStore(*dbfile, time.Duration(days)*24*time.Hour)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	key, err := LoadSecret(os.Getenv("ROUTA_SECRET"), *dbfile+".key")
	if err != nil {
		log.Fatal(err)
	}
	keys, err := newSealer(key)
	if err != nil {
		log.Fatal(err)
	}
	s := &server{db: db, retention: days, demo: *demo, keys: keys}
	if err = s.accounts(email, password); err != nil {
		log.Fatal(err)
	}
	if err = s.initialize(ctx, *path); err != nil {
		log.Fatal(err)
	}
	defer s.close()
	var wg sync.WaitGroup
	srv := &http.Server{Addr: *addr, Handler: s.handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 150 * time.Second, IdleTimeout: 90 * time.Second}
	wg.Go(func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				srv.Shutdown(shutdown)
				return
			case now := <-ticker.C:
				if err := db.expire(now); err != nil {
					log.Print(err)
				}
			}
		}
	})
	log.Printf("Routa listening on %s (%d instances, demo=%t)", *addr, len(s.nodes), *demo)
	if err = srv.ListenAndServe(); err != http.ErrServerClosed {
		log.Fatal(err)
	}
	wg.Wait()
}
