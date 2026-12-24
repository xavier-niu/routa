package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
	pb "routa/internal/daemon"
)

type store struct {
	*sql.DB
	reader    *sql.DB // for long reads beside the writer
	path      string
	retention time.Duration // for nodes without their own
	live      bool
	keepMu    sync.RWMutex
	keep      map[string]time.Duration
}

// setRetention gives a node its own retention. Zero returns it to the default.
func (s *store) setRetention(node string, d time.Duration) {
	s.keepMu.Lock()
	defer s.keepMu.Unlock()
	if d == 0 {
		delete(s.keep, node)
	} else {
		s.keep[node] = d
	}
}

func (s *store) retentionOf(node string) time.Duration {
	s.keepMu.RLock()
	defer s.keepMu.RUnlock()
	if d, ok := s.keep[node]; ok {
		return d
	}
	return s.retention
}

// A device stays in the list this long after its last connection, even when
// the connections themselves are kept for less.
const deviceMemory = 30 * 24 * time.Hour

// deviceOf is the SQL for the address in "10.0.0.2:443" or "[fd7a::2]:443",
// split as the dashboard splits it.
func deviceOf(source string) string {
	return strings.ReplaceAll(`CASE WHEN $ LIKE '[%]%' THEN substr($,2,instr($,']')-2)
 WHEN length($)-length(replace($,':',''))=1 THEN substr($,1,instr($,':')-1) ELSE $ END`, "$", source)
}

// rememberDevices notes when each device was last active. Triggers see every
// way a connection opens or ends, including a restart and a lost instance. A
// database from before this starts with what its history still tells.
func rememberDevices(db *sql.DB) error {
	var exists bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='seen')").Scan(&exists); err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	const keep = " ON CONFLICT(node,address) DO UPDATE SET last=max(last,excluded.last)"
	if !exists {
		if _, err = tx.Exec(`CREATE TABLE seen(node TEXT,address TEXT,last INTEGER,PRIMARY KEY(node,address)) WITHOUT ROWID;
 INSERT INTO seen SELECT node,` + deviceOf("source") + `,max(started,ended) FROM connections WHERE source<>''` + keep); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(`CREATE TRIGGER IF NOT EXISTS seen_open AFTER INSERT ON connections WHEN NEW.source<>'' BEGIN
  INSERT INTO seen VALUES(NEW.node,` + deviceOf("NEW.source") + `,max(NEW.started,NEW.ended))` + keep + `; END;
 CREATE TRIGGER IF NOT EXISTS seen_end AFTER UPDATE OF ended ON connections WHEN NEW.ended>0 AND NEW.source<>'' BEGIN
  INSERT INTO seen VALUES(NEW.node,` + deviceOf("NEW.source") + `,NEW.ended)` + keep + `; END`); err != nil {
		return err
	}
	return tx.Commit()
}

type sighting struct {
	Address string
	Last    int64
}

// devices lists the most recently active first. One with an open connection is
// active now.
func (s *store) devices(ctx context.Context, node string, now time.Time) ([]sighting, error) {
	rows, err := s.QueryContext(ctx, `SELECT address,max(last) FROM (
 SELECT address,last FROM seen WHERE node=?1 AND last>=?2 UNION ALL
 SELECT DISTINCT `+deviceOf("source")+`,?3 FROM connections INDEXED BY active WHERE node=?1 AND ended=0 AND source<>'')
 GROUP BY address ORDER BY 2 DESC,1 LIMIT 1000`, node, now.Add(-deviceMemory).UnixMilli(), now.UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []sighting{}
	for rows.Next() {
		var d sighting
		if err = rows.Scan(&d.Address, &d.Last); err != nil {
			return nil, err
		}
		result = append(result, d)
	}
	return result, rows.Err()
}

func openStore(path string, retention time.Duration) (*store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &store{DB: db, path: path, retention: retention, keep: map[string]time.Duration{}}
	_, err = db.Exec(`
 PRAGMA journal_mode=WAL;
 PRAGMA synchronous=NORMAL;
 PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS traffic (
  node TEXT, second INTEGER, up INTEGER, down INTEGER,
  PRIMARY KEY(node,second)
 ) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS connections (
  node TEXT, id TEXT, started INTEGER, ended INTEGER, source TEXT, destination TEXT,
  domain TEXT, network TEXT, outbound TEXT, rule TEXT, up INTEGER, down INTEGER,
  PRIMARY KEY(node,id)
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS recent ON connections(node,started DESC,id);
 DROP INDEX IF EXISTS expiry;
 CREATE INDEX IF NOT EXISTS node_expiry ON connections(node,ended);
 CREATE INDEX IF NOT EXISTS long ON connections(node,ended) WHERE ended-started>3600000;
 CREATE INDEX IF NOT EXISTS active ON connections(node,started DESC,id) WHERE ended=0;
 UPDATE connections SET ended=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE ended=0;
 `)
	for _, column := range []string{"app", "chain"} {
		if err != nil {
			break
		}
		var exists bool
		err = db.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_table_info('connections') WHERE name=?)", column).Scan(&exists)
		if err == nil && !exists {
			_, err = db.Exec("ALTER TABLE connections ADD COLUMN " + column + " TEXT NOT NULL DEFAULT ''")
		}
	}
	if err == nil {
		err = rememberDevices(db)
	}
	if err == nil {
		err = rememberUsage(db, time.Now())
	}
	// A database in memory belongs to its one connection.
	s.reader = db
	if err == nil && path != ":memory:" {
		// More than one, so that a long range does not hold up the other charts.
		if s.reader, err = sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=query_only(1)"); err == nil {
			s.reader.SetMaxOpenConns(3)
			err = s.reader.Ping()
		}
	}
	if err != nil {
		s.Close()
		return nil, err
	}
	return s, nil
}

func (s *store) Close() error {
	if s.reader != nil && s.reader != s.DB {
		s.reader.Close()
	}
	return s.DB.Close()
}

// recordedNodes includes instances that were removed but still have history. It
// skips from one node to the next in the index instead of reading every row.
func (s *store) recordedNodes() ([]string, error) {
	rows, err := s.Query(`WITH RECURSIVE
 t(node) AS (SELECT min(node) FROM traffic UNION ALL
  SELECT (SELECT min(node) FROM traffic WHERE node>t.node) FROM t WHERE t.node IS NOT NULL),
 c(node) AS (SELECT min(node) FROM connections UNION ALL
  SELECT (SELECT min(node) FROM connections WHERE node>c.node) FROM c WHERE c.node IS NOT NULL)
 SELECT node FROM t WHERE node IS NOT NULL UNION SELECT node FROM c WHERE node IS NOT NULL`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var nodes []string
	for rows.Next() {
		var node string
		if err = rows.Scan(&node); err != nil {
			return nil, err
		}
		nodes = append(nodes, node)
	}
	return nodes, rows.Err()
}

// expire needs every node's retention, so call it only once they are set. It
// deletes in batches because all other queries wait for the same connection.
func (s *store) expire(now time.Time) error {
	const batch = 10000
	if _, err := s.Exec("DELETE FROM seen WHERE last<?", now.Add(-deviceMemory).UnixMilli()); err != nil {
		return err
	}
	nodes, err := s.recordedNodes()
	if err != nil {
		return err
	}
	for _, node := range nodes {
		cutoff := now.Add(-s.retentionOf(node))
		for _, q := range []struct {
			query  string
			cutoff int64
		}{
			{`DELETE FROM traffic WHERE node=?1 AND second IN
 (SELECT second FROM traffic WHERE node=?1 AND second<?2 LIMIT ?3)`, cutoff.Unix()},
			// From one device to the next, as recordedNodes does.
			{`DELETE FROM usage WHERE node=?1 AND (device,slot) IN (WITH RECURSIVE
 d(device) AS (SELECT min(device) FROM usage WHERE node=?1 UNION ALL
  SELECT (SELECT min(device) FROM usage WHERE node=?1 AND device>d.device) FROM d WHERE d.device IS NOT NULL)
 SELECT u.device,u.slot FROM d CROSS JOIN usage u WHERE u.node=?1 AND u.device=d.device AND u.slot<?2 LIMIT ?3)`, cutoff.Unix()},
			{`DELETE FROM connections WHERE node=?1 AND id IN
 (SELECT id FROM connections WHERE node=?1 AND ended>0 AND ended<?2 LIMIT ?3)`, cutoff.UnixMilli()},
		} {
			for {
				result, err := s.Exec(q.query, node, q.cutoff, batch)
				if err != nil {
					return err
				}
				if n, _ := result.RowsAffected(); n < batch {
					break
				}
			}
		}
	}
	return nil
}

type storage struct {
	Bytes int64 // on disk, including the write-ahead log
	Free  int64 // left by deleted rows and reused by new ones
}

func (s *store) storage(ctx context.Context) (storage, error) {
	var v storage
	err := s.QueryRowContext(ctx, `SELECT page_count*page_size, freelist_count*page_size
 FROM pragma_page_count(), pragma_page_size(), pragma_freelist_count()`).Scan(&v.Bytes, &v.Free)
	if wal, e := os.Stat(s.path + "-wal"); e == nil {
		v.Bytes += wal.Size()
	}
	return v, err
}

func (s *store) sample(node string, t time.Time, v *pb.Status) error {
	if !v.TrafficAvailable {
		return nil
	}
	if s.live {
		if _, err := s.Exec("DELETE FROM traffic WHERE second < ?", t.Unix()-61); err != nil {
			return err
		}
	}
	_, err := s.Exec(`INSERT INTO traffic VALUES(?,?,?,?) ON CONFLICT(node,second)
 DO UPDATE SET up=up+excluded.up, down=down+excluded.down`, node, t.Unix(), max(0, v.Uplink), max(0, v.Downlink))
	return err
}

func (s *store) disconnect(node string, now time.Time) error {
	if s.live {
		_, err := s.Exec("DELETE FROM connections WHERE node=?", node)
		return err
	}
	_, err := s.Exec("UPDATE connections SET ended=? WHERE node=? AND ended=0", now.UnixMilli(), node)
	return err
}

// A reset replays both open and recently closed connections. Replace absolute
// counters from snapshots and apply increments only to live rows.
func (s *store) events(node string, batch *pb.ConnectionEvents, now time.Time) error {
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if batch.Reset_ {
		_, err = tx.Exec("UPDATE connections SET ended=? WHERE node=? AND ended=0", now.UnixMilli(), node)
		if err != nil {
			return err
		}
	}
	cutoff := now.Add(-s.retentionOf(node)).UnixMilli()
	for _, e := range batch.Events {
		if c := e.Connection; c != nil {
			end := max(e.ClosedAt, c.ClosedAt)
			if end > 0 && end < cutoff {
				continue
			}
			chain, _ := json.Marshal(c.ChainList)
			_, err = tx.Exec(`INSERT OR REPLACE INTO connections(node,id,started,ended,source,destination,domain,network,outbound,rule,up,down,app,chain) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, node, c.Id, c.CreatedAt, end, c.Source, c.Destination, c.Domain, c.Network, c.Outbound, c.Rule, c.UplinkTotal, c.DownlinkTotal, appName(c.ProcessInfo), string(chain))
		} else {
			_, err = tx.Exec(`UPDATE connections SET up=up+?, down=down+?, ended=? WHERE node=? AND id=? AND ended=0`, e.UplinkDelta, e.DownlinkDelta, e.ClosedAt, node, e.Id)
		}
		if err != nil {
			return err
		}
	}
	if s.live {
		if _, err = tx.Exec("DELETE FROM connections WHERE ended>0"); err != nil {
			return err
		}
	}
	return tx.Commit()
}

type connection struct {
	Chain                                                         []string
	ID, Source, Destination, Domain, Network, Outbound, Rule, App string
	Started, Ended, Up, Down                                      int64
}

// filter narrows a list of connections. Text is looked for everywhere; the
// device, site and group only have to appear in the right column, and callers
// that need an exact match compare the result.
type filter struct {
	Text, Device, Site, Group, Outbound, Network string
	Rule                                         *string // empty when no rule matched
	Port                                         int
	From, To                                     int64 // when it opened, in milliseconds
	Least                                        int64 // bytes in both directions
	Exact                                        bool  // the device as a whole; the site with its subdomains
	After                                        *cursor
}

// cursor is the last row of a batch. Unlike an offset it stays in place while
// new connections come in.
type cursor struct {
	started int64
	id      string
}

func (f filter) where() (string, []any) {
	query, args := "", []any{}
	add := func(on bool, sql string, arg any) {
		if on {
			query += " AND " + sql
			args = append(args, arg)
		}
	}
	add(f.From > 0, "started>=?", f.From)
	add(f.To > 0, "started<?", f.To)
	add(f.Rule != nil, "rule=?", f.Rule)
	add(f.Outbound != "", "outbound=?", f.Outbound)
	add(f.Network != "", "network=?", f.Network)
	add(f.Port > 0, "destination LIKE ?", "%:"+strconv.Itoa(f.Port))
	add(f.Least > 0, "up+down>=?", f.Least)
	if f.Exact {
		add(f.Device != "", deviceOf("source")+"=?", f.Device)
		if site := strings.ToLower(strings.TrimSuffix(f.Site, ".")); site != "" {
			name := "rtrim(lower(domain),'.')"
			query += " AND (" + name + "=? OR substr(" + name + ",-length(?))=? OR domain='' AND " + deviceOf("destination") + "=?)"
			args = append(args, site, "."+site, "."+site, site)
		}
	} else {
		add(f.Device != "", "instr(source,?)>0", f.Device)
		add(f.Site != "", "instr(lower(domain||' '||destination),lower(?))>0", f.Site)
	}
	if f.After != nil {
		// The first half alone lets SQLite start at the right place in the index.
		query += " AND started<=? AND (started<? OR id>?)"
		args = append(args, f.After.started, f.After.started, f.After.id)
	}
	if f.Group != "" {
		group, _ := json.Marshal(f.Group) // escaped as in the stored chain
		query += " AND (instr(chain,?)>0 OR outbound=?)"
		args = append(args, string(group), f.Group)
	}
	add(f.Text != "", "instr(lower(domain||' '||destination||' '||source||' '||outbound||' '||rule||' '||app||' '||chain),lower(?))>0", f.Text)
	return query, args
}

func inState(state string) string {
	switch state {
	case "active":
		return " AND ended=0"
	case "closed":
		// The plus keeps SQLite on the index ordered by start. By end, it
		// would sort the whole history to return one page.
		return " AND +ended>0"
	}
	return ""
}

// totals counts everything that matches, beside the writer.
func (s *store) totals(ctx context.Context, node string, f filter, state string) (count, up, down int64, err error) {
	where, values := f.where()
	err = s.reader.QueryRowContext(ctx, "SELECT count(*),coalesce(sum(up),0),coalesce(sum(down),0) FROM connections WHERE node=?"+
		inState(state)+where, append([]any{node}, values...)...).Scan(&count, &up, &down)
	return
}

func (s *store) connections(ctx context.Context, node string, f filter, state string, offset, limit int) ([]connection, error) {
	query := `SELECT id,source,destination,domain,network,outbound,rule,app,chain,started,ended,up,down FROM connections WHERE node=?`
	args := []any{node}
	where, values := f.where()
	query += inState(state) + where
	args = append(args, values...)
	rows, err := s.QueryContext(ctx, query+" ORDER BY started DESC,id LIMIT ? OFFSET ?", append(args, limit, offset)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []connection{}
	for rows.Next() {
		var c connection
		var chain string
		if err = rows.Scan(&c.ID, &c.Source, &c.Destination, &c.Domain, &c.Network, &c.Outbound, &c.Rule, &c.App, &chain, &c.Started, &c.Ended, &c.Up, &c.Down); err != nil {
			return nil, err
		}
		if chain != "" {
			if err = json.Unmarshal([]byte(chain), &c.Chain); err != nil {
				return nil, err
			}
		}
		result = append(result, c)
	}
	return result, rows.Err()
}

// openFirst lists every open connection before the closed ones, each newest
// first. Ordered by start alone, a transfer that has been open for hours would
// be the first to fall outside the limit. Two queries let each use its index.
func (s *store) openFirst(ctx context.Context, node string, f filter, offset, limit int) ([]connection, error) {
	open, err := s.connections(ctx, node, f, "active", 0, -1)
	if err != nil {
		return nil, err
	}
	skip := min(offset, len(open))
	page := open[skip:]
	if len(page) >= limit {
		return page[:limit], nil
	}
	closed, err := s.connections(ctx, node, f, "closed", offset-skip, limit-len(page))
	if err != nil {
		return nil, err
	}
	// One may have closed between the two queries.
	seen := make(map[string]bool, len(open))
	for _, c := range open {
		seen[c.ID] = true
	}
	for _, c := range closed {
		if !seen[c.ID] {
			page = append(page, c)
		}
	}
	return page, nil
}

type point struct {
	Up      float64 `json:"up"`
	Down    float64 `json:"down"`
	Samples int     `json:"samples"`
}
type history struct {
	Points                 []point
	Up, Down, Start, Width int64
}

// history sums up the last seconds in buckets of the given width. Buckets begin
// on round times, so they stay the same from one call to the next; the first
// and the last can be shorter.
func (s *store) history(ctx context.Context, node string, now time.Time, seconds, width int64) (history, error) {
	first := now.Unix() - seconds + 1
	h := history{Start: first - first%width, Width: width}
	h.Points = make([]point, (now.Unix()-h.Start)/width+1)
	rows, err := s.reader.QueryContext(ctx, `SELECT (second-?)/? AS bucket,sum(up),sum(down),count(*)
 FROM traffic WHERE node=? AND second BETWEEN ? AND ? GROUP BY bucket`, h.Start, h.Width, node, first, now.Unix())
	if err != nil {
		return h, err
	}
	defer rows.Close()
	for rows.Next() {
		var i, n int
		var up, down int64
		if err = rows.Scan(&i, &up, &down, &n); err != nil {
			return h, err
		}
		h.Up += up
		h.Down += down
		h.Points[i] = point{float64(up) / float64(n), float64(down) / float64(n), n}
	}
	return h, rows.Err()
}

// openings counts the connections opened in each bucket of a range, by one
// device or by all, with the same buckets as history.
type openings struct {
	Points                         []int64
	Total, Start, Width, From, End int64
}

func (s *store) openings(ctx context.Context, node, device string, now time.Time, seconds, width int64) (openings, error) {
	first := now.Unix() - seconds + 1
	v := openings{Start: first - first%width, Width: width, From: first, End: now.Unix()}
	v.Points = make([]int64, (now.Unix()-v.Start)/width+1)
	// Beside the writer: a busy week has a lot to count.
	where, args := (filter{From: first * 1000, To: (now.Unix() + 1) * 1000, Device: device, Exact: true}).where()
	rows, err := s.reader.QueryContext(ctx, "SELECT (started/1000-?)/? AS bucket,count(*) FROM connections WHERE node=?"+where+" GROUP BY bucket",
		append([]any{v.Start, width, node}, args...)...)
	if err != nil {
		return v, err
	}
	defer rows.Close()
	for rows.Next() {
		var i, n int64
		if err = rows.Scan(&i, &n); err != nil {
			return v, err
		}
		v.Points[i] = n
		v.Total += n
	}
	return v, rows.Err()
}

func appName(p *pb.ProcessInfo) string {
	if names := p.GetPackageNames(); len(names) > 0 {
		return strings.Join(names, ", ")
	}
	if exe := p.GetProcessPath(); exe != "" {
		return path.Base(strings.ReplaceAll(exe, `\`, "/"))
	}
	return ""
}
