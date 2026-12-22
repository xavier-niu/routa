package main

import (
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	pb "singboxd/internal/daemon"
	"strings"
	"testing"
	"time"
)

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func database(t *testing.T, path string) *store {
	t.Helper()
	db, err := openStore(path, 24*time.Hour)
	check(t, err)
	t.Cleanup(func() { db.Close() })
	return db
}
func list(t *testing.T, s *store, id string) []connection {
	t.Helper()
	rows, err := s.connections(context.Background(), id, "", "", 0, 50)
	check(t, err)
	return rows
}

func TestHistoryAndRetention(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history.db")
	s := database(t, path)
	now := time.Now()
	v := &pb.Status{TrafficAvailable: true, Uplink: 25, Downlink: 100}
	for _, id := range []string{"us", "eu"} {
		check(t, s.sample(id, now, v))
	}
	check(t, s.sample("us", now.Add(-time.Second), v))
	check(t, s.sample("us", now.Add(-25*time.Hour), v))
	c := &pb.Connection{Id: "same", CreatedAt: now.UnixMilli(), Domain: "example.org", DownlinkTotal: 500}
	snapshot := &pb.ConnectionEvents{Reset_: true, Events: []*pb.ConnectionEvent{{Connection: c}}}
	for _, id := range []string{"us", "eu", "us"} {
		check(t, s.events(id, snapshot, now))
	}
	check(t, s.events("us", &pb.ConnectionEvents{Events: []*pb.ConnectionEvent{{Id: "same", DownlinkDelta: 5}, {Id: "same", ClosedAt: now.UnixMilli()}}}, now))
	if rows := list(t, s, "us"); len(rows) != 1 || rows[0].Down != 505 || rows[0].Ended == 0 {
		t.Fatal(rows)
	}
	if rows := list(t, s, "eu"); len(rows) != 1 || rows[0].Down != 500 || rows[0].Ended != 0 {
		t.Fatal(rows)
	}
	check(t, s.Close())
	s = database(t, path)
	h, err := s.history(t.Context(), "us", now, 60)
	check(t, err)
	if h.Up != 50 || h.Down != 200 || h.Points[59].Up != 25 {
		t.Fatal(h)
	}
	if len(list(t, s, "us")) != 1 {
		t.Fatal("lost persisted connection")
	}
	check(t, s.events("eu", snapshot, now))
	later := now.Add(25 * time.Hour)
	check(t, s.expire(later))
	c.ClosedAt = now.UnixMilli()
	check(t, s.events("us", snapshot, later))
	if len(list(t, s, "us")) != 0 || len(list(t, s, "eu")) != 1 {
		t.Fatal("retention or replay failed")
	}
	var count int
	check(t, s.QueryRow("select count(*) from traffic").Scan(&count))
	if count != 0 {
		t.Fatal("expired traffic", count)
	}
}
func TestLiveOnly(t *testing.T) {
	s := database(t, ":memory:")
	s.live = true
	now := time.Now()
	c := &pb.Connection{Id: "1", CreatedAt: now.UnixMilli()}
	batch := &pb.ConnectionEvents{Events: []*pb.ConnectionEvent{{Connection: c}}}
	check(t, s.events("cn", batch, now))
	if len(list(t, s, "cn")) != 1 {
		t.Fatal("missing active session")
	}
	c.ClosedAt = now.UnixMilli()
	check(t, s.events("cn", batch, now))
	if len(list(t, s, "cn")) != 0 {
		t.Fatal("closed session retained")
	}
	for i := 0; i < 100; i++ {
		check(t, s.sample("cn", now.Add(time.Duration(i)*time.Second), &pb.Status{TrafficAvailable: true, Uplink: 1}))
	}
	h, err := s.history(t.Context(), "cn", now.Add(99*time.Second), 3600)
	check(t, err)
	if h.Up > 62 || h.Up < 60 {
		t.Fatal("unbounded live samples", h.Up)
	}
}
func TestConfig(t *testing.T) {
	file := filepath.Join(t.TempDir(), "config.json")
	one := `{"id":"node","address":"127.0.0.1:9000","secret":"key"}`
	check(t, os.WriteFile(file, []byte(`{"instances":[`+one+`]}`), 0600))
	c, err := load(file)
	check(t, err)
	if c.Retention != 30 || c.Nodes[0].Connections != "live" || c.Nodes[0].Traffic != "record" {
		t.Fatal("wrong defaults")
	}
	for _, bad := range []string{`{"instances":[` + one + "," + one + `]}`, `{"instances":[` + one + `],"retention_days":-1}`, `{"instances":[]}`, `{"instances":[{"id":"../bad"}]}`} {
		check(t, os.WriteFile(file, []byte(bad), 0600))
		if _, err := load(file); err == nil {
			t.Fatal("invalid config accepted")
		}
	}
}
func TestAuthentication(t *testing.T) {
	n := &node{cfg: instance{ID: "test", Secret: "private-secret", Connections: "off"}}
	h := (&server{nodes: []*node{n}}).handler("password")
	for _, tc := range []struct {
		method, path string
		login        bool
		code         int
	}{
		{"GET", "/api/instances", false, 401}, {"GET", "/api/instances", true, 200}, {"GET", "/healthz", false, 204}, {"GET", "/api/test/connections", true, 200}, {"POST", "/api/test/control", true, 400},
	} {
		r := httptest.NewRequest(tc.method, tc.path, strings.NewReader("{}"))
		if tc.login {
			r.SetBasicAuth("admin", "password")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.code || strings.Contains(w.Body.String(), n.cfg.Secret) {
			t.Fatalf("%s: %d", tc.path, w.Code)
		}
	}
}
