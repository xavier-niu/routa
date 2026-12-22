package main

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"maps"
	"net"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	pb "singboxd/internal/daemon"
	"strconv"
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
	if len(c.Nodes) == 0 || c.Retention < 1 || c.Retention > 3650 {
		return c, fmt.Errorf("configure at least one instance and retention_days between 1 and 3650")
	}
	seen := map[string]bool{}
	valid := regexp.MustCompile("^[a-zA-Z0-9_-]{1,64}$")
	for i, v := range c.Nodes {
		host, port, err := net.SplitHostPort(v.Address)
		num, _ := strconv.Atoi(port)
		if err != nil || host == "" || num < 1 || num > 65535 || !valid.MatchString(v.ID) || seen[v.ID] || v.Secret == "" {
			return c, fmt.Errorf("instance %d needs a unique id, host:port and secret", i+1)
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
	nodes     []*node
	retention int
	demo      bool
}
type summary struct {
	Connections, Traffic string
	ID, Name, Version    string
	Online               bool
	Status               *pb.Status
	Errors               map[string]string
}

func (n *node) summary() summary {
	n.mu.RLock()
	defer n.mu.RUnlock()
	return summary{n.cfg.Connections, n.cfg.Traffic, n.cfg.ID, n.cfg.Name, n.version, time.Since(n.last) < 6*time.Second, n.status, maps.Clone(n.failures)}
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

func (s *server) handler(password string) http.Handler {
	mux := http.NewServeMux()
	files, _ := fs.Sub(ui, "web/dist")
	mux.Handle("GET /", http.FileServerFS(files))
	mux.HandleFunc("GET /api/instances", func(w http.ResponseWriter, r *http.Request) {
		list := []summary{}
		for _, n := range s.nodes {
			list = append(list, n.summary())
		}
		send(w, map[string]any{"instances": list, "demo": s.demo, "days": s.retention}, nil)
	})
	for _, n := range s.nodes {
		prefix := "/api/" + n.cfg.ID + "/"
		mux.HandleFunc("GET "+prefix+"history", func(w http.ResponseWriter, r *http.Request) {
			seconds, _ := strconv.ParseInt(r.URL.Query().Get("seconds"), 10, 64)
			switch seconds {
			case 60, 900, 3600, 86400, 604800:
			default:
				seconds = 60
			}
			data, err := n.trafficDB.history(r.Context(), n.cfg.ID, time.Now().Add(-time.Second), seconds)
			send(w, data, err)
		})
		mux.HandleFunc("GET "+prefix+"connections", func(w http.ResponseWriter, r *http.Request) {
			if n.cfg.Connections == "off" {
				send(w, []connection{}, nil)
				return
			}
			q := r.URL.Query()
			off, _ := strconv.Atoi(q.Get("offset"))
			data, err := n.connectionsDB.connections(r.Context(), n.cfg.ID, q.Get("q"), q.Get("state"), max(off, 0), 51)
			send(w, data, err)
		})
		mux.HandleFunc("GET "+prefix+"groups", func(w http.ResponseWriter, r *http.Request) {
			n.mu.RLock()
			data := n.groups
			n.mu.RUnlock()
			send(w, data, nil)
		})
		mux.HandleFunc("GET "+prefix+"logs", func(w http.ResponseWriter, r *http.Request) {
			n.mu.RLock()
			data := append([]message{}, n.logs...)
			n.mu.RUnlock()
			send(w, data, nil)
		})
		mux.HandleFunc("POST "+prefix+"control", func(w http.ResponseWriter, r *http.Request) {
			var a action
			if r.Header.Get("X-Singboxd") != "1" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&a) != nil {
				http.Error(w, "Invalid request", 400)
				return
			}
			send(w, struct{}{}, n.control(r.Context(), a))
		})
	}
	expected := sha256.Sum256([]byte(password))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
		if r.URL.Path == "/healthz" {
			w.WriteHeader(204)
			return
		}
		user, pass, ok := r.BasicAuth()
		got := sha256.Sum256([]byte(pass))
		if !s.demo && (!ok || user != "admin" || subtle.ConstantTimeCompare(expected[:], got[:]) != 1) {
			w.Header().Set("WWW-Authenticate", `Basic realm="singboxd"`)
			http.Error(w, "Authentication required", 401)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func main() {
	addr := flag.String("addr", ":8080", "HTTP listen address")
	path := flag.String("config", "config.json", "instance configuration")
	dbfile := flag.String("db", "singboxd.db", "database path")
	demo := flag.Bool("demo", false, "serve simulated data only")
	flag.Parse()
	password := os.Getenv("SINGBOXD_PASSWORD")
	var c config
	var err error
	if *demo {
		c = config{7, []instance{{ID: "tokyo", Name: "Tokyo"}, {ID: "frankfurt", Name: "Frankfurt"}}}
		*dbfile += ".demo"
	} else {
		if password == "" {
			log.Fatal("set SINGBOXD_PASSWORD")
		}
		c, err = load(*path)
		if err != nil {
			log.Fatal(err)
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, err := openStore(*dbfile, time.Duration(c.Retention)*24*time.Hour)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	s := &server{retention: c.Retention, demo: *demo}
	var wg sync.WaitGroup
	for i, v := range c.Nodes {
		n := &node{cfg: v, db: db, failures: map[string]string{}}
		n.connectionsDB, n.trafficDB = db, db
		if *demo {
			n.cfg.Traffic = "record"
			n.cfg.Connections = "record"
		}
		if n.cfg.Traffic == "live" || n.cfg.Connections == "live" {
			ram, err := openStore(":memory:", time.Minute*2)
			if err != nil {
				log.Fatal(err)
			}
			defer ram.Close()
			ram.live = true
			if n.cfg.Traffic == "live" {
				n.trafficDB = ram
			}
			if n.cfg.Connections == "live" {
				n.connectionsDB = ram
			}
		}
		s.nodes = append(s.nodes, n)
		if *demo {
			if err = n.seed(i); err != nil {
				log.Fatal(err)
			}
			wg.Go(func() { n.simulate(ctx, i) })
		} else if err = n.start(ctx, &wg); err != nil {
			log.Fatal(err)
		}
	}
	srv := &http.Server{Addr: *addr, Handler: s.handler(password), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 90 * time.Second}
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
	log.Printf("singboxd listening on %s (%d instances, demo=%t)", *addr, len(s.nodes), *demo)
	if err = srv.ListenAndServe(); err != http.ErrServerClosed {
		log.Fatal(err)
	}
	wg.Wait()
}
