package main

import (
	"context"
	"fmt"
	"maps"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	pb "routa/internal/daemon"
	"slices"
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
	rows, err := s.connections(context.Background(), id, filter{}, "", 0, 50)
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
	h, err := s.history(t.Context(), "us", now, 60, 1)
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

func TestRetentionPerNode(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history.db")
	s := database(t, path)
	now := time.Now()
	fill := func() {
		tx, err := s.Begin()
		check(t, err)
		for _, node := range []string{"day", "removed", "year"} {
			for i := range 12000 { // more than one batch, all two days old
				_, err = tx.Exec("INSERT OR REPLACE INTO traffic VALUES(?,?,1,1)", node, now.Unix()-2*86400-int64(i))
				check(t, err)
			}
			_, err = tx.Exec("INSERT OR REPLACE INTO connections(node,id,started,ended) VALUES(?,'old',1,?),(?,'open',1,0)", node, now.UnixMilli()-2*86400_000, node)
			check(t, err)
		}
		check(t, tx.Commit())
	}
	count := func(node string) (traffic, closed, open int) {
		check(t, s.QueryRow("SELECT (SELECT count(*) FROM traffic WHERE node=?1),(SELECT count(*) FROM connections WHERE node=?1 AND ended>0),(SELECT count(*) FROM connections WHERE node=?1 AND ended=0)", node).Scan(&traffic, &closed, &open))
		return
	}
	fill()
	// Opening the file must not expire anything before retention is known.
	check(t, s.Close())
	s = database(t, path)
	if n, _, _ := count("year"); n != 12000 {
		t.Fatal("history lost on restart", n)
	}
	fill()
	s.setRetention("day", 24*time.Hour)
	s.setRetention("year", 360*24*time.Hour)
	check(t, s.expire(now))
	for node, want := range map[string][3]int{"day": {0, 0, 1}, "removed": {0, 0, 1}, "year": {12000, 1, 1}} {
		if a, b, c := count(node); [3]int{a, b, c} != want {
			t.Fatal(node, a, b, c)
		}
	}
	size, err := s.storage(t.Context())
	check(t, err)
	if size.Bytes < 1<<16 || size.Free <= 0 || size.Free >= size.Bytes {
		t.Fatal(size)
	}
	s.setRetention("year", 0)
	if s.retentionOf("year") != 24*time.Hour {
		t.Fatal("default retention not restored")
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
	h, err := s.history(t.Context(), "cn", now.Add(99*time.Second), 3600, 60)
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
	for _, bad := range []string{`{"instances":[` + one + "," + one + `]}`, `{"instances":[` + one + `],"retention_days":-1}`, `{"instances":[{"id":"../bad"}]}`} {
		check(t, os.WriteFile(file, []byte(bad), 0600))
		if _, err := load(file); err == nil {
			t.Fatal("invalid config accepted")
		}
	}
}

func TestActivity(t *testing.T) {
	s := database(t, ":memory:")
	now := time.Now()
	c := &pb.Connection{Id: "one", Source: "[::1]:9000", Domain: "Example.org.", DownlinkTotal: 9, ProcessInfo: &pb.ProcessInfo{ProcessPath: `C:\Apps\test.exe`}}
	check(t, s.events("n", &pb.ConnectionEvents{Events: []*pb.ConnectionEvent{{Connection: c}}}, now))
	rows := list(t, s, "n")
	if len(rows) != 1 || rows[0].App != "test.exe" {
		t.Fatal(rows)
	}
	rows = append(rows, connection{Source: "[::1]:8888", Domain: "example.org", Up: 5, Ended: 42})
	for _, kind := range []string{"Devices", "Sites"} {
		a := summarizeActivity(rows, kind)
		if len(a) != 1 || a[0].Count != 2 || a[0].Active != 1 || a[0].Down != 9 || a[0].Up != 5 || len(a[0].Examples) != 1 {
			t.Fatal(a)
		}
	}
	if len(summarizeActivity(rows, "Apps")) != 2 || appName(&pb.ProcessInfo{PackageNames: []string{"app.test"}}) != "app.test" {
		t.Fatal("app grouping")
	}
}

func TestDeviceDestinations(t *testing.T) {
	a := summarizeActivity([]connection{
		{Source: "10.0.0.1:70", Destination: "[2001:db8::1]:443", Domain: "Example.com", Down: 100},
		{Source: "10.0.0.1:80", Destination: "[2001:db8::1]:80", Domain: "other.test", Up: 40, Ended: 1},
		{Source: "10.0.0.1:90", Destination: "example.org:443"},
		{Source: "10.0.0.2:71", Destination: "192.0.2.1:443"},
	}, "Devices")
	if len(a) != 2 || len(a[0].Destinations) != 1 || a[0].MissingIP != 1 || a[1].Destinations[0].IP != "192.0.2.1" {
		t.Fatal(a)
	}
	d := a[0].Destinations[0]
	if d.Count != 2 || d.Active != 1 || d.IP != "2001:db8::1" || len(d.Domains) != 2 || d.Up != 40 || d.Down != 100 {
		t.Fatal(d)
	}
}

func TestStoredRouteChain(t *testing.T) {
	s := database(t, ":memory:")
	c := &pb.Connection{Id: "r", Source: "10.0.0.1:80", Destination: "192.0.2.5:443", Outbound: "Tokyo", ChainList: []string{"Tokyo", "Media"}, DownlinkTotal: 42}
	check(t, s.events("n", &pb.ConnectionEvents{Events: []*pb.ConnectionEvent{{Connection: c}}}, time.Now()))
	d := summarizeActivity(list(t, s, "n"), "Devices")[0].Destinations[0]
	if len(d.Routes) != 1 || d.Routes[0].Chain[1] != "Media" || d.Routes[0].Down != 42 {
		t.Fatal(d)
	}
}

// A transfer open for hours must not fall behind newer, closed connections.
func TestOpenConnectionsComeFirst(t *testing.T) {
	s := database(t, filepath.Join(t.TempDir(), "history.db"))
	now := time.Now()
	batch := &pb.ConnectionEvents{}
	add := func(id string, age time.Duration, closed bool) {
		c := &pb.Connection{Id: id, CreatedAt: now.Add(-age).UnixMilli()}
		if closed {
			c.ClosedAt = now.UnixMilli()
		}
		batch.Events = append(batch.Events, &pb.ConnectionEvent{Connection: c})
	}
	add("upload", 9*time.Hour, false)
	add("a", 4*time.Minute, true)
	add("b", 3*time.Minute, true)
	add("chat", 2*time.Minute, false)
	add("c", time.Minute, true)
	check(t, s.events("us", batch, now))
	for _, x := range []struct {
		offset, limit int
		want          string
	}{
		{0, 5, "chat upload c b a"},
		{0, 3, "chat upload c"},
		{0, 1, "chat"},
		{1, 2, "upload c"},
		{2, 2, "c b"},
		{3, 9, "b a"},
		{5, 9, ""},
		{math.MaxInt, 9, ""},
	} {
		rows, err := s.openFirst(t.Context(), "us", filter{}, x.offset, x.limit)
		check(t, err)
		ids := []string{}
		for _, c := range rows {
			ids = append(ids, c.ID)
		}
		if got := strings.Join(ids, " "); got != x.want {
			t.Errorf("offset %d, limit %d: got %q, want %q", x.offset, x.limit, got, x.want)
		}
	}
}

func TestDevicesOutliveTheirConnections(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history.db")
	s := database(t, path) // keeps connections for a day
	now := time.Now()
	ago := func(d time.Duration) int64 { return now.Add(-d).UnixMilli() }
	const day = 24 * time.Hour
	add := func(id, source string, started, ended int64) {
		t.Helper()
		_, err := s.Exec("INSERT INTO connections(node,id,started,ended,source) VALUES('home',?,?,?,?)", id, started, ended, source)
		check(t, err)
	}
	want := func(now time.Time, want ...sighting) {
		t.Helper()
		got, err := s.devices(t.Context(), "home", now)
		check(t, err)
		if !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
	add("a", "100.64.0.1:5000", ago(29*day), ago(29*day))
	add("b", "[fd7a::1]:5000", ago(3*day), ago(2*day))
	add("b2", "[fd7a::1]:5001", ago(9*day), ago(9*day)) // older, seen later
	add("c", "100.64.0.3:5000", ago(40*day), 0)
	add("d", "100.64.0.4:5000", ago(40*day), ago(31*day))
	add("e", "", ago(2*day), ago(2*day))
	a, b := sighting{"100.64.0.1", ago(29 * day)}, sighting{"fd7a::1", ago(2 * day)}
	want(now, sighting{"100.64.0.3", now.UnixMilli()}, b, a)

	// History from before devices were remembered.
	_, err := s.Exec("DROP TRIGGER seen_open; DROP TRIGGER seen_end; DROP TABLE seen; UPDATE connections SET ended=? WHERE id='c'", ago(5*day))
	check(t, err)
	check(t, s.Close())
	s = database(t, path)
	c := sighting{"100.64.0.3", ago(5 * day)}
	want(now, b, c, a)

	// The connections expire, the devices stay until their month is over.
	check(t, s.expire(now))
	var left int
	check(t, s.QueryRow("SELECT count(*) FROM connections").Scan(&left))
	if left != 0 {
		t.Fatal("connections kept", left)
	}
	want(now, b, c, a)
	want(now.Add(2*day), b, c)

	// A change that ends a connection counts as activity.
	open := &pb.Connection{Id: "f", CreatedAt: ago(day), Source: "100.64.0.1:6000"}
	check(t, s.events("home", &pb.ConnectionEvents{Events: []*pb.ConnectionEvent{{Connection: open}}}, now))
	check(t, s.events("home", &pb.ConnectionEvents{Events: []*pb.ConnectionEvent{{Id: "f", ClosedAt: ago(time.Hour)}}}, now))
	want(now, sighting{"100.64.0.1", ago(time.Hour)}, b, c)
	check(t, s.expire(now.Add(40*day)))
	want(now)
}

func TestConnectionFilters(t *testing.T) {
	s := database(t, filepath.Join(t.TempDir(), "history.db"))
	now := time.Now()
	add := func(id, source, destination, domain, network, outbound, rule string, chain []string, age time.Duration, bytes int64) *pb.ConnectionEvent {
		return &pb.ConnectionEvent{Connection: &pb.Connection{Id: id, Source: source, Destination: destination, Domain: domain, Network: network, Outbound: outbound, Rule: rule, ChainList: chain, CreatedAt: now.Add(-age).UnixMilli(), UplinkTotal: bytes, DownlinkTotal: bytes}}
	}
	check(t, s.events("home", &pb.ConnectionEvents{Events: []*pb.ConnectionEvent{
		add("a", "10.0.0.1:1", "1.1.1.1:443", "Example.org", "tcp", "us", "geosite=x", []string{"us", "A & B"}, time.Minute, 100),
		add("b", "10.0.0.2:1", "[fd7a::1]:443", "", "udp", "direct", "", nil, 2*time.Hour, 5000),
		add("c", "10.0.0.1:2", "1.1.1.1:8443", "", "tcp", "us", "geosite=y", []string{"us", "C"}, 5*time.Hour, 600),
	}}, now))
	none, x := "", "geosite=x"
	ago := func(d time.Duration) int64 { return now.Add(-d).UnixMilli() }
	for name, c := range map[string]struct {
		filter filter
		want   string
	}{
		"nothing": {filter{}, "abc"}, "text": {filter{Text: "EXAMPLE"}, "a"}, "device": {filter{Device: "10.0.0.1"}, "ac"},
		"site": {filter{Site: "example.org"}, "a"}, "group": {filter{Group: "A & B"}, "a"}, "plain outbound as group": {filter{Group: "direct"}, "b"},
		"rule": {filter{Rule: &x}, "a"}, "no rule": {filter{Rule: &none}, "b"}, "outbound": {filter{Outbound: "us"}, "ac"},
		"network": {filter{Network: "udp"}, "b"}, "port": {filter{Port: 443}, "ab"}, "size": {filter{Least: 1200}, "bc"},
		"from": {filter{From: ago(3 * time.Hour)}, "ab"}, "to": {filter{To: ago(time.Hour)}, "bc"},
		"between": {filter{From: ago(3 * time.Hour), To: ago(time.Hour)}, "b"}, "together": {filter{Device: "10.0.0.1", Port: 8443, Text: "geosite"}, "c"},
		"injection": {filter{Outbound: "' OR 1=1 --"}, ""},
	} {
		got := ""
		rows, err := s.openFirst(t.Context(), "home", c.filter, 0, 50)
		check(t, err)
		for _, r := range rows {
			got += r.ID
		}
		if got != c.want {
			t.Errorf("%s: got %q, want %q", name, got, c.want)
		}
	}
}

func TestSummaryCoversTheRange(t *testing.T) {
	s := database(t, filepath.Join(t.TempDir(), "summary.db"))
	now := time.UnixMilli(1_790_000_100_000)
	at := func(ago time.Duration) int64 { return now.Add(-ago).UnixMilli() }
	add := func(id, source, domain string, started, ended, bytes int64) {
		t.Helper()
		_, err := s.Exec(`INSERT INTO connections(node,id,started,ended,source,destination,domain,network,outbound,rule,up,down,app,chain)
 VALUES('a',?,?,?,?,'9.9.9.9:443',?,'tcp','us','r',?,1,'','["us","Proxy"]')`, id, started, ended, source, domain, bytes)
		check(t, err)
	}
	add("open", "[fd7a::2]:50", "", at(72*time.Hour), 0, 1)
	add("together 1", "10.0.0.2:50", "Example.org.", at(5*time.Hour), at(5*time.Hour-time.Second), 10)
	add("together 2", "10.0.0.2:51", "example.org", at(5*time.Hour-2*time.Second), at(5*time.Hour-3*time.Second), 20)
	add("later", "10.0.0.2:52", "example.org", at(time.Hour), at(59*time.Minute), 40)
	add("ended in range", "10.0.0.2:53", "example.org", at(30*time.Hour), at(20*time.Hour), 80)
	add("before", "10.0.0.2:54", "example.org", at(30*time.Hour), at(29*time.Hour), 160)
	v, err := s.summarize(t.Context(), "a", now, 86400, 100)
	check(t, err)
	want := []summaryRow{
		{0, 0, 0, 0, at(72 * time.Hour), 0, 1, 1, 1},
		{1, 1, 0, 0, at(time.Hour), at(59 * time.Minute), 1, 40, 1},
		{1, 1, 0, 0, at(5*time.Hour - 2*time.Second), at(5*time.Hour - 3*time.Second), 2, 30, 2},
		{1, 1, 0, 0, at(30 * time.Hour), at(20 * time.Hour), 1, 80, 1},
	}
	// Which text comes first depends on the order of reading.
	for i, r := range v.Rows {
		device, site := v.Devices[r[0]], v.Sites[r[1]]
		if i == 0 && (device != "fd7a::2" || site != "9.9.9.9") || i > 0 && (device != "10.0.0.2" || site != "example.org") {
			t.Fatal(i, device, site)
		}
		if i >= len(want) || !slices.Equal(r[4:], want[i][4:]) {
			t.Fatal(i, r, want)
		}
	}
	if len(v.Rows) != len(want) || v.Oldest != 0 || !slices.Equal(v.Paths[0], []string{"us", "Proxy", "us"}) {
		t.Fatal(len(v.Rows), v.Oldest, v.Paths)
	}
	// Too many: the open ones stay, the oldest go, and it says so.
	v, err = s.summarize(t.Context(), "a", now, 86400, 2)
	check(t, err)
	if len(v.Rows) != 2 || v.Rows[0][5] != 0 || v.Oldest != at(time.Hour) {
		t.Fatal(v.Rows, v.Oldest)
	}
	if _, err = s.reader.Exec("DELETE FROM connections"); err == nil {
		t.Fatal("the reader can write")
	}
}

func TestConnectionsInBatches(t *testing.T) {
	s := database(t, filepath.Join(t.TempDir(), "batch.db"))
	now := time.UnixMilli(1_790_000_100_000).UTC()
	// Four a minute at the same moment, so that a batch ends between equals.
	for i := range 40 {
		started := now.Add(-time.Duration(i/4) * time.Minute).UnixMilli()
		domain, source := "www.Example.org", "10.0.0.1:50"
		if i%4 == 1 {
			domain, source = "notexample.org", "10.0.0.11:50"
		} else if i%4 == 2 {
			domain, source = "", "[fd7a::1]:50"
		}
		_, err := s.Exec(`INSERT INTO connections(node,id,started,ended,source,destination,domain,network,outbound,rule,up,down,app,chain)
 VALUES('a',?,?,?,?,'9.9.9.9:443',?,'tcp','us','r',1,2,'','["us","Proxy"]')`, fmt.Sprintf("id:%02d", i), started, started*int64(min(i, 1)), source, domain)
		check(t, err)
	}
	get := func(in connectionInput) *batch {
		t.Helper()
		v, err := s.batch(t.Context(), "a", in, now)
		check(t, err)
		return v
	}
	seen, batches := map[any]bool{}, 0
	for in := (connectionInput{LastSeconds: 3600, Limit: 7}); ; batches++ {
		v := get(in)
		if first := in.Cursor == ""; first != (v.Matches != nil) || first && (*v.Matches != 40 || *v.Up != 40 || *v.Down != 80) {
			t.Fatal(v.Matches)
		}
		for _, r := range v.Rows {
			if len(r) != len(v.Columns) || seen[r[11]] {
				t.Fatal("twice or short", r)
			}
			seen[r[11]] = true
		}
		if in.Cursor = v.Next; v.Next == "" {
			break
		}
		// One that opens meanwhile does not move the next batch.
		_, err := s.Exec(`INSERT INTO connections(node,id,started,ended,source,destination,domain,network,outbound,rule,up,down) VALUES('b',?,?,0,'','','','','','',0,0)`, batches, now.UnixMilli())
		check(t, err)
	}
	if len(seen) != 40 || batches != 5 {
		t.Fatal(len(seen), batches)
	}
	minute := func(n int) string { return now.Add(-time.Duration(n) * time.Minute).Format(time.RFC3339) }
	for i, c := range []struct {
		in   connectionInput
		want int64
	}{
		{connectionInput{}, 1}, // open now
		{connectionInput{State: "all"}, 40},
		{connectionInput{From: minute(3), To: minute(1)}, 8},
		{connectionInput{LastSeconds: 60}, 8},
		{connectionInput{State: "all", Device: "10.0.0.1"}, 20},
		{connectionInput{State: "all", Device: "fd7a::1"}, 10},
		{connectionInput{State: "all", Site: "example.org"}, 20},
		{connectionInput{State: "all", Site: "9.9.9.9"}, 10},
		{connectionInput{State: "all", Query: "example"}, 30},
		{connectionInput{State: "all", Group: "Proxy", Outbound: "us", Port: 443, Network: "TCP", MinBytes: 3}, 40},
		{connectionInput{State: "all", MinBytes: 4}, 0},
	} {
		if v := get(c.in); *v.Matches != c.want {
			t.Error(i, *v.Matches, c.want)
		}
	}
	if r := get(connectionInput{}).Rows[0]; r[0] != "2026-09-21T14:15:00Z" || r[1] != "" || r[8] != "Proxy > us" {
		t.Error(r)
	}
	for _, in := range []connectionInput{{Limit: 501}, {Limit: -1}, {From: "yesterday"}, {From: minute(1), To: minute(2)}, {From: minute(1), LastSeconds: 5}, {Cursor: "x"}, {State: "x"}} {
		if _, err := s.batch(t.Context(), "a", in, now); err == nil {
			t.Error("accepted", in)
		}
	}
}

func TestHistoryBuckets(t *testing.T) {
	s := database(t, filepath.Join(t.TempDir(), "buckets.db"))
	now := time.Unix(1_790_000_123, 0)
	for i := range int64(3700) {
		_, err := s.Exec("INSERT INTO traffic(node,second,up,down) VALUES('a',?,1,2)", now.Unix()-i)
		check(t, err)
	}
	h, err := s.history(t.Context(), "a", now, 3600, 600)
	check(t, err)
	// Exactly the last hour, in buckets that begin at :00, :10 and so on.
	if h.Up != 3600 || h.Down != 7200 || h.Start%600 != 0 || len(h.Points) != 7 {
		t.Fatal(h.Up, h.Down, h.Start, len(h.Points))
	}
	if mid := h.Points[3]; mid.Samples != 600 || mid.Up != 1 || mid.Down != 2 {
		t.Fatal(mid)
	}
	next, err := s.history(t.Context(), "a", now.Add(5*time.Second), 3600, 600)
	check(t, err)
	if next.Start != h.Start || next.Points[3] != h.Points[3] {
		t.Fatal("a bucket changed while time went on")
	}
}

func TestOpenings(t *testing.T) {
	s := database(t, filepath.Join(t.TempDir(), "openings.db"))
	now := time.Unix(1_790_000_123, 0)
	for i := range int64(130) { // one a minute, half of them still open
		started := (now.Unix() - i*60) * 1000
		_, err := s.Exec(`INSERT INTO connections(node,id,started,ended,source,destination,domain,network,outbound,rule,up,down)
 VALUES('a',?,?,?,?,'','','','','',0,0),('b',?,?,0,'','','','','','',0,0)`, i, started, started*(i%2), fmt.Sprintf("10.0.0.1%.*s:5", i%2, "0"), i, started)
		check(t, err)
	}
	cuts := []int64{now.Unix() - 600, now.Unix() - 1200, now.Unix() - 1200, now.Unix() + 9, now.Unix() - 9999}
	v, err := s.openings(t.Context(), "a", "", now, 3600, cuts)
	check(t, err)
	if v.Total != 60 || !slices.Equal(v.Counts, []int64{39, 10, 11}) || v.Edges[0] != now.Unix()-3599 || v.Edges[3] != now.Unix()+1 {
		t.Fatal(v)
	}
	if one, err := s.openings(t.Context(), "a", "10.0.0.1", now, 3600, cuts); err != nil || one.Total != 30 || one.Counts[1] != 5 {
		t.Fatal(one, err)
	}
	h, err := s.amounts(t.Context(), "a", "", now, 3600, cuts)
	check(t, err)
	if !slices.Equal(h.Edges, v.Edges) {
		t.Fatal("the two charts do not line up")
	}
}

func TestSummarizeAnyWindow(t *testing.T) {
	s := database(t, filepath.Join(t.TempDir(), "window.db"))
	now := int64(1_790_000_000_000)
	random := rand.New(rand.NewPCG(1, 2))
	type life struct{ started, ended int64 }
	var all []life
	tx, err := s.Begin()
	check(t, err)
	for i := range 3000 {
		l := life{started: now - random.Int64N(5*86400_000)}
		switch i % 10 {
		case 0: // still open
		case 1: // for hours
			l.ended = l.started + random.Int64N(20*3600_000)
		default:
			l.ended = l.started + random.Int64N(60_000)
		}
		all = append(all, l)
		_, err := tx.Exec(`INSERT INTO connections(node,id,started,ended,source,destination,domain,network,outbound,rule,up,down) VALUES('a',?,?,?,?,'','x','','','',1,0)`, i, l.started, l.ended, fmt.Sprint("10.0.0.", i%200, ":1"))
		check(t, err)
	}
	check(t, tx.Commit())
	for _, seconds := range []int64{60, 900, 3600, 6 * 3600, 86400, 30 * 86400} {
		for range 5 {
			end := now - random.Int64N(4*86400_000)
			v, err := s.summarize(t.Context(), "a", time.UnixMilli(end), seconds, 100_000)
			check(t, err)
			var want, got int64
			for _, l := range all {
				if l.started <= end && (l.ended == 0 || l.ended >= v.From) {
					want++
				}
			}
			for _, r := range v.Rows {
				got += r[6]
			}
			if got != want || v.From > end-seconds*1000 {
				t.Fatal(seconds, got, want)
			}
		}
	}
}

func TestSpeeds(t *testing.T) {
	var s speeds
	start := time.Now()
	batch := func(events ...*pb.ConnectionEvent) *pb.ConnectionEvents { return &pb.ConnectionEvents{Events: events} }
	for i := range 8 {
		s.add(batch(&pb.ConnectionEvent{Id: "a", UplinkDelta: 100, DownlinkDelta: 5000}, &pb.ConnectionEvent{Id: "b", DownlinkDelta: 7}, &pb.ConnectionEvent{Id: "idle"}), start.Add(time.Duration(i)*time.Second))
	}
	last := start.Add(7 * time.Second)
	// A steady speed is the same whenever it is read between two reports.
	for ms := range 10 {
		got := s.ofConnections(last.Add(time.Duration(ms) * 100 * time.Millisecond))
		if len(got) != 2 || got["a"] != [2]int64{100, 5000} || got["b"] != [2]int64{0, 7} {
			t.Fatalf("%d ms after a report: %v", ms*100, got)
		}
	}
	if got := s.ofConnections(last.Add(4 * time.Second)); len(got) != 0 {
		t.Fatalf("still moving after 4 idle seconds: %v", got)
	}
	s.add(batch(&pb.ConnectionEvent{Id: "a", ClosedAt: last.UnixMilli()}), last)
	if got := s.ofConnections(last); len(got) != 1 || got["b"][1] != 7 {
		t.Fatalf("closed connection: %v", got)
	}
	s.add(batch(), last.Add(time.Minute))
	if len(s.connections) != 0 {
		t.Fatalf("kept %d old seconds", len(s.connections))
	}
	s.add(batch(&pb.ConnectionEvent{Id: "a", UplinkDelta: 1}), last)
	s.add(&pb.ConnectionEvents{Reset_: true, Events: []*pb.ConnectionEvent{{Id: "a", Connection: &pb.Connection{Id: "a", UplinkTotal: 1 << 40}}}}, last)
	if len(s.ofConnections(last.Add(time.Second))) != 0 {
		t.Fatal("a snapshot counted as speed")
	}
}

func TestDeviceSpeeds(t *testing.T) {
	var s speeds
	start := time.Unix(1_800_000_000, 300_000_000)
	conn := func(id, source string, up, down, closed int64) *pb.ConnectionEvent {
		return &pb.ConnectionEvent{Id: id, ClosedAt: closed, Connection: &pb.Connection{Id: id, Source: source, UplinkTotal: up, DownlinkTotal: down, ClosedAt: closed}}
	}
	s.add(&pb.ConnectionEvents{Reset_: true, Events: []*pb.ConnectionEvent{
		conn("a", "10.0.0.1:5000", 1<<40, 1<<40, 0), conn("b", "10.0.0.1:5001", 0, 0, 0), conn("c", "[fd7a::1]:9", 0, 0, 0), conn("old", "10.0.0.9:1", 7, 7, 1)}}, start)
	sums := map[string][2]int64{}
	for i := 1; i <= 90; i++ {
		events := []*pb.ConnectionEvent{{Id: "a", UplinkDelta: 100}, {Id: "b", UplinkDelta: 20, DownlinkDelta: 1000}}
		if i == 80 {
			// Opened and closed between two reports, and the rest of a longer one.
			events = append(events, conn("short", "10.0.0.2:1", 0, 0, 0), conn("short", "10.0.0.2:1", 500, 5000, 1), conn("c", "[fd7a::1]:9", 50, 0, 1))
		}
		for device, b := range s.add(&pb.ConnectionEvents{Events: events}, start.Add(time.Duration(i)*time.Second)) {
			sums[device] = [2]int64{sums[device][0] + b[0], sums[device][1] + b[1]}
		}
	}
	for ms := 0; ms < 1000; ms += 100 {
		v := s.ofDevices(start.Add(90*time.Second + time.Duration(ms)*time.Millisecond))
		if len(v) != 1 || v["10.0.0.1"] != [2]int64{120, 1000} {
			t.Fatalf("not steady: %+v", v)
		}
	}
	want := map[string][2]int64{"10.0.0.1": {90 * 120, 90 * 1000}, "10.0.0.2": {500, 5000}, "fd7a::1": {50, 0}}
	if !maps.Equal(sums, want) {
		t.Fatalf("bytes of devices: %v", sums)
	}
	if len(s.open) != 2 || len(s.devices) > 6 {
		t.Fatalf("kept %d connections, %d seconds", len(s.open), len(s.devices))
	}
}

func TestDeviceUsage(t *testing.T) {
	path := filepath.Join(t.TempDir(), "usage.db")
	s := database(t, path)
	now := time.Now().Truncate(time.Hour).Add(1234 * time.Second)
	end := now.Unix()
	// A database from before: ten minutes at a steady 60 bytes a second.
	_, err := s.Exec(`DROP TABLE usage;
 INSERT INTO connections(node,id,started,ended,source,destination,domain,network,outbound,rule,up,down) VALUES
 ('a','1',?1-7200000,?1-6600001,'[fd7a::1]:5','','','','','',36007,6),('a','2',?1-60000,?1-60000,'10.0.0.1:5','','','','','',0,9),
 ('a','3',?1-60000,?1-60000,'10.0.0.10:5','','','','','',0,0),('b','1',?1-60000,?1-60000,'10.0.0.1:5','','','','','',5,5),
 ('a','4',?1-86400000*40,?1-86400000*20,'10.0.0.4:5','','','','','',1000000000,3)`, end/30*30*1000)
	check(t, err)
	check(t, s.Close())
	s = database(t, path)
	for i := range int64(3 * 3600) {
		_, err = s.Exec("INSERT INTO traffic(node,second,up,down) VALUES('a',?,100,100)", end-i)
		check(t, err)
	}
	minutes := func(seconds, each int64) (cuts []int64) {
		for t := end - end%each; t > end-seconds; t -= each {
			cuts = append(cuts, t)
		}
		return cuts
	}
	h, err := s.amounts(t.Context(), "a", "fd7a::1", now, 3*3600, minutes(3*3600, 120))
	check(t, err)
	steady, up := 0, int64(0)
	for _, b := range h.Bars {
		up += b.Up
		if b.Up >= 119*60 && b.Up <= 121*60 {
			steady++
		}
	}
	if steady < 4 || steady > 5 || up != 36007 {
		t.Fatal("not spread evenly", steady, up)
	}
	// Half of it was before the oldest time that is kept.
	check(t, s.QueryRow("SELECT sum(up) FROM usage WHERE device='10.0.0.4'").Scan(&up))
	if up < 540_000_000 || up > 560_000_000 {
		t.Fatal(up)
	}
	// From now on it is recorded as it happens.
	check(t, s.use("a", now.Add(-40*time.Second), map[string][2]int64{"10.0.0.1": {30, 3000}, "10.0.0.10": {1, 1}}))
	check(t, s.use("a", now.Add(-40*time.Second), map[string][2]int64{"10.0.0.1": {30, 0}}))
	h, err = s.amounts(t.Context(), "a", "10.0.0.1", now, 900, minutes(900, 30))
	check(t, err)
	if i := slices.Index(h.Edges, (end-40)/30*30); i < 0 || h.Bars[i] != (amount{60, 3009, 30}) || h.Edges[0]%30 != 0 {
		t.Fatal(i, h)
	}
	// Cut into parts, all of it is still there.
	cuts := []int64{end - 1000, end - 5000, end - 5000, end + 9, end - 99999, end - 1234}
	for device, want := range map[string][2]int64{"": {3 * 360000, 3 * 360000}, "fd7a::1": {36007, 6}, "10.0.0.1": {60, 3009}, "nobody": {}} {
		v, err := s.amounts(t.Context(), "a", device, now, 3*3600, cuts)
		check(t, err)
		var sum amount
		for _, b := range v.Bars {
			sum.Up, sum.Down, sum.Samples = sum.Up+b.Up, sum.Down+b.Down, sum.Samples+b.Samples
		}
		if len(v.Bars) != 4 || len(v.Edges) != 5 || !slices.IsSorted(v.Edges) || v.Edges[4] != end+1 || sum.Up != want[0] || sum.Down != want[1] || sum.Samples != 3*3600 {
			t.Fatal(device, v, sum)
		}
	}
	// It goes when its time is over, device by device, and never sooner.
	s.setRetention("a", time.Hour)
	check(t, s.expire(now))
	rows, err := s.Query("SELECT node||' '||device||' '||count(*) FROM usage GROUP BY node,device ORDER BY 1")
	check(t, err)
	defer rows.Close()
	var left []string
	for rows.Next() {
		var text string
		check(t, rows.Scan(&text))
		left = append(left, text)
	}
	if !slices.Equal(left, []string{"a 10.0.0.1 1", "a 10.0.0.10 1", "b 10.0.0.1 1"}) {
		t.Fatal(left)
	}
}
