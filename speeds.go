package main

import (
	"time"

	pb "routa/internal/daemon"
)

// speeds follows how fast each open connection is, and each device. Only the
// last seconds are kept, in memory: once a second sing-box reports the bytes of
// the connections that had any.
type speeds struct {
	open                 map[string]*transfer
	connections, devices []second
}

// transfer is what is counted of an open connection so far.
type transfer struct {
	device   string
	up, down int64
}

type second struct {
	at    time.Time           // its end
	bytes map[string][2]int64 // up and down
}

const (
	// Over this long, as single seconds jump about.
	speedSpan = 3 * time.Second
	// The last minute of a device, in steps.
	speedStep  = 5 * time.Second
	speedSteps = 12
)

func (s *speeds) add(batch *pb.ConnectionEvents, now time.Time) {
	if batch.Reset_ {
		s.connections = nil
		s.open = nil
	}
	if s.open == nil {
		s.open = map[string]*transfer{}
	}
	s.connections = since(s.connections, now.Add(-speedSpan-2*time.Second))
	s.devices = since(s.devices, now.Add(-(speedSteps+2)*speedStep))
	connections, devices := map[string][2]int64{}, map[string][2]int64{}
	count := func(id string, up, down int64) {
		up, down = max(0, up), max(0, down)
		if up == 0 && down == 0 {
			return
		}
		sum := connections[id]
		connections[id] = [2]int64{sum[0] + up, sum[1] + down}
		if t := s.open[id]; t != nil {
			t.up += up
			t.down += down
			sum = devices[t.device]
			devices[t.device] = [2]int64{sum[0] + up, sum[1] + down}
		}
	}
	for _, e := range batch.Events {
		c := e.Connection
		id := e.Id
		if id == "" {
			id = c.GetId()
		}
		switch {
		case e.ClosedAt > 0 || c.GetClosedAt() > 0:
			// Its last bytes come with it, and all of those of a short one.
			if t := s.open[id]; t != nil && c != nil {
				count(id, c.UplinkTotal-t.up, c.DownlinkTotal-t.down)
			}
			delete(s.open, id)
			delete(connections, id)
			for _, old := range s.connections {
				delete(old.bytes, id)
			}
		case c != nil:
			t := s.open[id]
			if t == nil {
				t = &transfer{device: trimAddress(c.Source)}
				s.open[id] = t
			}
			if batch.Reset_ {
				t.up, t.down = c.UplinkTotal, c.DownlinkTotal // from before
			} else {
				count(id, c.UplinkTotal-t.up, c.DownlinkTotal-t.down)
			}
		default:
			count(id, e.UplinkDelta, e.DownlinkDelta)
		}
	}
	if len(connections) > 0 {
		s.connections = append(s.connections, second{now, connections})
	}
	if len(devices) > 0 {
		s.devices = append(s.devices, second{now, devices})
	}
}

func since(list []second, from time.Time) []second {
	for len(list) > 0 && list[0].at.Before(from) {
		list = list[1:]
	}
	return list
}

// rates has the bytes per second, up and down, of all that was not idle. The
// seconds at both ends count in part, so a steady speed stays the same whenever
// it is read.
func rates(list []second, from, to time.Time) map[string][2]int64 {
	sums := map[string][2]float64{}
	for _, v := range list {
		begin, end := v.at.Add(-time.Second), v.at
		if begin.Before(from) {
			begin = from
		}
		if end.After(to) {
			end = to
		}
		part := end.Sub(begin).Seconds() / to.Sub(from).Seconds()
		if part <= 0 {
			continue
		}
		for id, b := range v.bytes {
			sum := sums[id]
			sums[id] = [2]float64{sum[0] + part*float64(b[0]), sum[1] + part*float64(b[1])}
		}
	}
	found := make(map[string][2]int64, len(sums))
	for id, sum := range sums {
		if sum[0] >= 0.5 || sum[1] >= 0.5 {
			found[id] = [2]int64{int64(sum[0] + 0.5), int64(sum[1] + 0.5)}
		}
	}
	return found
}

// Up to a second ago every report is there.
func (s *speeds) ofConnections(now time.Time) map[string][2]int64 {
	to := now.Add(-time.Second)
	return rates(s.connections, to.Add(-speedSpan), to)
}

type deviceSpeed struct {
	Now      [2]int64 // up and down
	Up, Down []int64  // of each step, oldest first
}

type deviceSpeeds struct {
	Start, Step int64 // in seconds
	Devices     map[string]*deviceSpeed
}

// The steps are whole and by the clock, so each keeps its value as it moves on.
func (s *speeds) ofDevices(now time.Time) deviceSpeeds {
	to := now.Add(-time.Second)
	end := to.Truncate(speedStep)
	start := end.Add(-speedSteps * speedStep)
	v := deviceSpeeds{start.Unix(), int64(speedStep / time.Second), map[string]*deviceSpeed{}}
	of := func(name string) *deviceSpeed {
		d := v.Devices[name]
		if d == nil {
			d = &deviceSpeed{Up: make([]int64, speedSteps), Down: make([]int64, speedSteps)}
			v.Devices[name] = d
		}
		return d
	}
	for name, r := range rates(s.devices, to.Add(-speedSpan), to) {
		of(name).Now = r
	}
	for i := range speedSteps {
		from := start.Add(time.Duration(i) * speedStep)
		for name, r := range rates(s.devices, from, from.Add(speedStep)) {
			d := of(name)
			d.Up[i], d.Down[i] = r[0], r[1]
		}
	}
	return v
}
