package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

func (s *server) encodeInstance(v instance) ([]byte, []byte) {
	raw := s.keys.sealWith([]byte(v.Secret), []byte("instance:"+v.ID))
	v.Secret = ""
	cfg, _ := json.Marshal(v)
	return cfg, raw
}

// newID keeps the name readable for MCP clients. The random part stops a new
// instance from inheriting the history of a removed one with the same name.
func newID(name string) string {
	slug := regexp.MustCompile("[^a-z0-9]+").ReplaceAllString(strings.ToLower(name), "-")
	slug = strings.Trim(slug[:min(len(slug), 40)], "-")
	if slug == "" {
		slug = "instance"
	}
	b := make([]byte, 4)
	rand.Read(b)
	return fmt.Sprintf("%s-%x", slug, b)
}

func (s *server) daysOf(v instance) int {
	if v.Retention > 0 {
		return v.Retention
	}
	return s.retention
}
func (s *server) setRetention(v instance) {
	s.db.setRetention(v.ID, time.Duration(s.daysOf(v))*24*time.Hour)
}

// On first boot import the operator's JSON file. Thereafter the database owns
// the registry, including an intentionally empty list after the last deletion.
func (s *server) initialize(ctx context.Context, path string) error {
	var marker int
	err := s.db.QueryRow("SELECT value FROM settings WHERE name='initialized'").Scan(&marker)
	if errors.Is(err, sql.ErrNoRows) {
		var seed []instance
		if !s.demo && path != "" {
			c, e := load(path)
			if e != nil && !os.IsNotExist(e) {
				return e
			}
			if e == nil {
				seed = c.Nodes
			}
		}
		tx, e := s.db.Begin()
		if e != nil {
			return e
		}
		defer tx.Rollback()
		for _, v := range seed {
			cfg, secret := s.encodeInstance(v)
			if _, e = tx.Exec("INSERT INTO managed VALUES(?,?,?)", v.ID, cfg, secret); e != nil {
				return e
			}
		}
		if _, e = tx.Exec("INSERT INTO settings VALUES('initialized',1)"); e != nil {
			return e
		}
		if e = tx.Commit(); e != nil {
			return e
		}
	} else if err != nil {
		return err
	}
	rows, err := s.db.Query("SELECT config,secret FROM managed ORDER BY rowid")
	if err != nil {
		return err
	}
	defer rows.Close()
	var configs []instance
	for rows.Next() {
		var data, secret []byte
		var v instance
		if err = rows.Scan(&data, &secret); err != nil {
			return err
		}
		if err = json.Unmarshal(data, &v); err != nil {
			return err
		}
		raw, e := s.keys.openWith(secret, []byte("instance:"+v.ID))
		if e != nil {
			return fmt.Errorf("cannot read credentials for %s, check the database key", v.ID)
		}
		v.Secret = string(raw)
		configs = append(configs, v)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for _, v := range configs {
		s.setRetention(v)
	}
	if err = s.db.expire(time.Now()); err != nil {
		return err
	}
	s.ctx = ctx
	for _, v := range configs {
		n, err := s.launch(v)
		if err != nil {
			return err
		}
		s.nodes = append(s.nodes, n)
	}
	return nil
}

func (s *server) launch(v instance) (*node, error) {
	n := &node{cfg: v, days: s.daysOf(v), connectionsDB: s.db, trafficDB: s.db, failures: map[string]string{}}
	var memory *store
	if v.Traffic == "live" || v.Connections != "record" {
		ram, err := openStore(":memory:", 2*time.Minute)
		if err != nil {
			return nil, err
		}
		memory = ram
		ram.live = true
		if v.Traffic == "live" {
			n.trafficDB = ram
		}
		if v.Connections != "record" {
			n.connectionsDB = ram
		}
	}
	ctx, cancel := context.WithCancel(s.ctx)
	var wg sync.WaitGroup
	n.shutdown = func() {
		cancel()
		wg.Wait()
		if memory != nil {
			memory.Close()
		}
		if v.Connections == "record" {
			if err := s.db.disconnect(v.ID, time.Now()); err != nil {
				log.Print(err)
			}
		}
	}
	if err := n.start(ctx, &wg); err != nil {
		n.shutdown()
		return nil, err
	}
	return n, nil
}
func (s *server) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, n := range s.nodes {
		n.shutdown()
	}
}
func (s *server) find(id string) *node {
	for _, n := range s.nodes {
		if n.cfg.ID == id {
			return n
		}
	}
	return nil
}
func (s *server) manage(w http.ResponseWriter, r *http.Request) {
	var v instance
	if (r.Method == "POST" || r.Method == "PUT") && !input(w, r, &v) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if r.Method == "GET" {
		list := []instance{}
		for _, n := range s.nodes {
			v := n.cfg
			v.Secret = ""
			v.Retention = s.daysOf(v)
			list = append(list, v)
		}
		send(w, list, nil)
		return
	}
	id := r.PathValue("id")
	index := slices.IndexFunc(s.nodes, func(n *node) bool { return n.cfg.ID == id })
	if id != "" && index < 0 {
		http.NotFound(w, r)
		return
	}
	if r.Method == "DELETE" {
		if _, err := s.db.Exec("DELETE FROM managed WHERE id=?", id); err != nil {
			send(w, nil, err)
			return
		}
		s.nodes[index].shutdown()
		s.nodes = slices.Delete(s.nodes, index, index+1)
		s.db.setRetention(id, 0)
		send(w, true, nil)
		return
	}
	if id == "" && v.ID == "" {
		v.ID = newID(v.Name)
	}
	if id == "" && s.find(v.ID) != nil {
		http.Error(w, "That instance ID is already in use", 409)
		return
	}
	reuseSecret := id != "" && v.Secret == ""
	if id != "" {
		v.ID = id
		if reuseSecret {
			v.Secret = s.nodes[index].cfg.Secret
		}
		if v.Retention == 0 { // never shorten history for a client that left it out
			v.Retention = s.nodes[index].cfg.Retention
		}
	}
	c, err := validate(config{s.retention, []instance{v}})
	if err != nil || len(v.Secret) > 4096 || len(v.Name) > 120 || len(v.Address) > 300 {
		http.Error(w, "Check the endpoint URL or host:port, secret, recording modes and retention", 400)
		return
	}
	v = c.Nodes[0]
	if reuseSecret {
		old := s.nodes[index].cfg
		if v.Address != old.Address || v.TLS != old.TLS {
			http.Error(w, "Re-enter the secret when changing the endpoint or TLS", 400)
			return
		}
	}
	cfg, secret := s.encodeInstance(v)
	if index >= 0 {
		s.nodes[index].shutdown()
	} else {
		index = len(s.nodes)
	}
	n, err := s.launch(v)
	if err == nil {
		_, err = s.db.Exec(`INSERT INTO managed VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,secret=excluded.secret`, v.ID, cfg, secret)
		if err != nil {
			n.shutdown()
		}
	}
	if err != nil {
		if index < len(s.nodes) {
			old, restoreErr := s.launch(s.nodes[index].cfg)
			if restoreErr == nil {
				s.nodes[index] = old
			} else {
				log.Printf("cannot restart %s: %v", v.ID, restoreErr)
				s.nodes = slices.Delete(s.nodes, index, index+1)
			}
		}
		send(w, nil, err)
		return
	}
	if index == len(s.nodes) {
		s.nodes = append(s.nodes, n)
	} else {
		s.nodes[index] = n
	}
	s.setRetention(v)
	go func() {
		if err := s.db.expire(time.Now()); err != nil {
			log.Print(err)
		}
	}()
	send(w, true, nil)
}
