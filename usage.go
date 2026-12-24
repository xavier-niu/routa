package main

import (
	"cmp"
	"context"
	"database/sql"
	"maps"
	"slices"
	"strings"
	"time"
)

// What each device sent and received is kept in slots of this many seconds.
// Only those in which it had any traffic take room.
const usageSlot = 30

// saveUsage adds this many rows at once.
func saveUsage(rows int) string {
	return "INSERT INTO usage VALUES(?,?,?,?,?)" + strings.Repeat(",(?,?,?,?,?)", rows-1) +
		" ON CONFLICT(node,device,slot) DO UPDATE SET up=up+excluded.up, down=down+excluded.down"
}

// use adds what the devices sent and received up to now.
func (s *store) use(node string, now time.Time, devices map[string][2]int64) error {
	if len(devices) == 0 {
		return nil
	}
	tx, err := s.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	slot := now.Unix() / usageSlot * usageSlot
	for device, b := range devices {
		if _, err = tx.Exec(saveUsage(1), node, device, slot, b[0], b[1]); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// rememberUsage makes room for the traffic of devices. A database from before
// this starts with what its connections still tell: how much is exact, when is
// not, so it is spread evenly over the time each one was open.
func rememberUsage(db *sql.DB, now time.Time) error {
	var exists bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='usage')").Scan(&exists); err != nil || exists {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`CREATE TABLE usage(node TEXT,device TEXT,slot INTEGER,up INTEGER,down INTEGER,
 PRIMARY KEY(node,device,slot)) WITHOUT ROWID`); err != nil {
		return err
	}
	const group = 100
	save, err := tx.Prepare(saveUsage(group))
	if err != nil {
		return err
	}
	defer save.Close()
	type key struct {
		node, device string
		slot         int64
	}
	sums := map[key][2]int64{}
	// In the order of the table, which is many times faster than any other.
	flush := func() error {
		keys := slices.SortedFunc(maps.Keys(sums), func(a, b key) int {
			return cmp.Or(cmp.Compare(a.node, b.node), cmp.Compare(a.device, b.device), cmp.Compare(a.slot, b.slot))
		})
		for part := range slices.Chunk(keys, group) {
			args := make([]any, 0, 5*group)
			for _, k := range part {
				args = append(args, k.node, k.device, k.slot*usageSlot, sums[k][0], sums[k][1])
			}
			var err error
			if len(part) == group {
				_, err = save.Exec(args...)
			} else {
				_, err = tx.Exec(saveUsage(len(part)), args...)
			}
			if err != nil {
				return err
			}
		}
		clear(sums)
		return nil
	}
	// As far back as the longest range that can be chosen.
	oldest := now.AddDate(0, 0, -31).UnixMilli()
	rows, err := tx.Query(`SELECT node,source,started,max(started,ended),up,down FROM connections
 WHERE source<>'' AND ended>=? AND up+down>0 ORDER BY node,started DESC`, oldest)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var node, source string
		var started, ended, up, down int64
		if err = rows.Scan(&node, &source, &started, &ended, &up, &down); err != nil {
			return err
		}
		const slot = usageSlot * 1000
		first, last := started/slot, ended/slot
		n := last - first + 1
		device := trimAddress(source)
		for i := max(0, oldest/slot-first); i < n; i++ {
			// Whole bytes that add up to all of them.
			part := func(b int64) int64 { return b/n + b%n*(i+1)/n - b%n*i/n }
			u, d := part(up), part(down)
			if u == 0 && d == 0 {
				continue
			}
			k := key{node, device, first + i}
			sums[k] = [2]int64{sums[k][0] + u, sums[k][1] + d}
		}
		if len(sums) > 200_000 {
			if err = flush(); err != nil {
				return err
			}
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if err = flush(); err != nil {
		return err
	}
	return tx.Commit()
}

// deviceHistory is history for one device. The samples are those of the
// instance, so both show the same gaps.
func (s *store) deviceHistory(ctx context.Context, node, device string, now time.Time, seconds, width int64) (history, error) {
	width = (max(width, 1) + usageSlot - 1) / usageSlot * usageSlot
	seconds += (now.Unix() - seconds + 1) % usageSlot // whole slots
	h, err := s.history(ctx, node, now, seconds, width)
	if err != nil {
		return h, err
	}
	h.Up, h.Down = 0, 0
	for i := range h.Points {
		h.Points[i].Up, h.Points[i].Down = 0, 0
	}
	rows, err := s.reader.QueryContext(ctx, `SELECT (slot-?)/? AS bucket,sum(up),sum(down)
 FROM usage WHERE node=? AND device=? AND slot BETWEEN ? AND ? GROUP BY bucket`, h.Start, h.Width, node, device, now.Unix()-seconds+1, now.Unix())
	if err != nil {
		return h, err
	}
	defer rows.Close()
	for rows.Next() {
		var i, up, down int64
		if err = rows.Scan(&i, &up, &down); err != nil {
			return h, err
		}
		h.Up += up
		h.Down += down
		if p := &h.Points[i]; p.Samples > 0 {
			p.Up, p.Down = float64(up)/float64(p.Samples), float64(down)/float64(p.Samples)
		}
	}
	// The slot that has just begun can be a report ahead of its samples.
	if last := &h.Points[len(h.Points)-1]; last.Samples < 5 {
		*last = point{}
	}
	return h, rows.Err()
}

// amounts is the traffic between each two of the edges, in Unix seconds.
type amounts struct {
	Edges []int64
	Bars  []amount
}
type amount struct{ Up, Down, Samples int64 }

// amounts adds up the last seconds, of one device or of all, in parts that end
// at the cuts. The dashboard cuts where hours and days begin for its reader.
func (s *store) amounts(ctx context.Context, node, device string, now time.Time, seconds int64, cuts []int64) (amounts, error) {
	first, end := now.Unix()-seconds+1, now.Unix()+1
	if device != "" {
		first -= first % usageSlot
	}
	v := amounts{Edges: []int64{first}, Bars: []amount{}}
	slices.Sort(cuts)
	for _, c := range slices.Compact(cuts) {
		if c > first && c < end {
			v.Edges = append(v.Edges, c)
		}
	}
	v.Edges = append(v.Edges, end)
	for i, from := range v.Edges[:len(v.Edges)-1] {
		var a amount
		to := v.Edges[i+1]
		err := s.reader.QueryRowContext(ctx, `SELECT coalesce(sum(up),0),coalesce(sum(down),0),count(*)
 FROM traffic WHERE node=? AND second>=? AND second<?`, node, from, to).Scan(&a.Up, &a.Down, &a.Samples)
		if err == nil && device != "" {
			err = s.reader.QueryRowContext(ctx, `SELECT coalesce(sum(up),0),coalesce(sum(down),0)
 FROM usage WHERE node=? AND device=? AND slot>=? AND slot<?`, node, device, from, to).Scan(&a.Up, &a.Down)
		}
		if err != nil {
			return v, err
		}
		v.Bars = append(v.Bars, a)
	}
	return v, nil
}
