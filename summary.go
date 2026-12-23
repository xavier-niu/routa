package main

import (
	"cmp"
	"compress/gzip"
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"
)

// overview is every connection of a time range, small enough to send often.
// Those that took the same way at about the same time share a row, and each
// text is sent once: a row starts with its places in the lists.
type overview struct {
	From                  int64
	Oldest                int64 `json:",omitempty"` // set when older rows did not fit
	Devices, Sites, Rules []string
	Paths                 [][]string // the outbound, then the groups that led there and it
	Rows                  []summaryRow
	devices, sites, rules map[string]int64
	paths                 map[[2]string]int64
}

// Device, site, path and rule, when the last one started and ended or 0 while
// open, then how many there were with their bytes sent and received.
type summaryRow [9]int64

// summarySteps is how much time a row may cover in a range of this length. The
// second is for when there are too many with the first.
func summarySteps(seconds int64) (fine, coarse int64) {
	steps := []int64{10, 60, 5 * 60, 15 * 60, 30 * 60, 3600, 3 * 3600}
	i := 0
	for i < len(steps)-2 && steps[i] < seconds/360 {
		i++
	}
	return steps[i] * 1000, steps[i+1] * 1000
}

func place(list *[]string, at map[string]int64, text string) int64 {
	i, ok := at[text]
	if !ok {
		i = int64(len(*list))
		at[text] = i
		*list = append(*list, text)
	}
	return i
}

func trimAddress(address string) string { return strings.Trim(hostOnly(address), "[]") }

// summarize covers what was open at any time in the seconds that end with now.
// It reads beside the writer, so that a long history does not hold up recording.
func (s *store) summarize(ctx context.Context, node string, now time.Time, seconds int64, limit int) (*overview, error) {
	fine, coarse := summarySteps(seconds)
	// From the start of a step: what leaves the range then leaves by whole rows.
	from, to := (now.UnixMilli()-seconds*1000)/coarse*coarse, now.UnixMilli()
	v := &overview{From: from, Devices: []string{}, Sites: []string{}, Rules: []string{}, Paths: [][]string{}, Rows: []summaryRow{},
		devices: map[string]int64{}, sites: map[string]int64{}, rules: map[string]int64{}, paths: map[[2]string]int64{}}
	const fields = "SELECT source,destination,domain,outbound,rule,chain,started,ended,up,down FROM connections "
	// Most started in the range or up to an hour before it. The few that are
	// older are in an index of the long ones, or still open. So a short range
	// is quick to read however long ago it was.
	rows, err := s.reader.QueryContext(ctx, fields+"INDEXED BY recent WHERE node=?1 AND started>=?2-3600000 AND started<=?3 AND (ended>=?2 OR ended=0) UNION ALL "+
		fields+"INDEXED BY long WHERE node=?1 AND ended>=?2 AND ended-started>3600000 AND started<?2-3600000 UNION ALL "+
		fields+"INDEXED BY active WHERE node=?1 AND ended=0 AND started<?2-3600000", node, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	merge := newMerger(fine)
	for rows.Next() {
		var source, destination, domain, outbound, rule, chain string
		var started, ended, up, down int64
		if err = rows.Scan(&source, &destination, &domain, &outbound, &rule, &chain, &started, &ended, &up, &down); err != nil {
			return nil, err
		}
		site := strings.TrimSuffix(strings.ToLower(domain), ".")
		if site == "" {
			site = trimAddress(destination)
		}
		way := [2]string{outbound, chain}
		path, ok := v.paths[way]
		if !ok {
			var tags []string
			if chain != "" {
				if err = json.Unmarshal([]byte(chain), &tags); err != nil {
					return nil, err
				}
			}
			slices.Reverse(tags)
			if len(tags) == 0 && outbound != "" {
				tags = []string{outbound}
			}
			path = int64(len(v.Paths))
			v.paths[way] = path
			v.Paths = append(v.Paths, append([]string{outbound}, tags...))
		}
		merge.add(summaryRow{place(&v.Devices, v.devices, trimAddress(source)), place(&v.Sites, v.sites, site),
			path, place(&v.Rules, v.rules, rule), started, ended, 1, up, down})
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	// Beyond that only in a long range, where a day is still little.
	for _, step := range []int64{coarse, 6 * 3600_000, 86400_000} {
		if len(merge.rows) <= limit || step > max(coarse, seconds*1000/24) {
			break
		}
		wider := newMerger(step)
		for _, r := range merge.rows {
			wider.add(r)
		}
		merge = wider
	}
	v.Rows = append(v.Rows, merge.rows...)
	// Open ones first, so that they are always among those that fit.
	slices.SortFunc(v.Rows, func(a, b summaryRow) int {
		if (a[5] == 0) != (b[5] == 0) {
			return cmp.Compare(a[5], b[5])
		}
		return cmp.Or(cmp.Compare(b[4], a[4]), slices.Compare(a[:4], b[:4]), cmp.Compare(a[5], b[5]))
	})
	if len(v.Rows) > limit {
		v.Rows = v.Rows[:limit]
		v.Oldest = v.Rows[limit-1][4]
	}
	return v, nil
}

type merger struct {
	step int64
	at   map[[6]int64]int
	rows []summaryRow
}

func newMerger(step int64) *merger { return &merger{step: step, at: map[[6]int64]int{}} }

func (m *merger) add(r summaryRow) {
	key := [6]int64{r[0], r[1], r[2], r[3], r[4] / m.step, -1}
	if r[5] > 0 {
		key[5] = r[5] / m.step
	}
	i, ok := m.at[key]
	if !ok {
		m.at[key] = len(m.rows)
		m.rows = append(m.rows, r)
		return
	}
	t := &m.rows[i]
	t[4], t[5] = max(t[4], r[4]), max(t[5], r[5])
	for k := 6; k < 9; k++ {
		t[k] += r[k]
	}
}

// sendCompressed is for answers that are large and full of repetition.
func sendCompressed(w http.ResponseWriter, r *http.Request, v any, err error) {
	if err != nil || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		send(w, v, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Encoding", "gzip")
	w.Header().Add("Vary", "Accept-Encoding")
	z, _ := gzip.NewWriterLevel(w, gzip.BestSpeed)
	json.NewEncoder(z).Encode(v)
	z.Close()
}
