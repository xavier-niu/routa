package main

import (
	"context"
	"fmt"
	"math"
	"math/rand/v2"
	pb "singboxd/internal/daemon"
	"time"
)

var destinations = []string{"api.github.com", "registry.npmjs.org", "fonts.gstatic.com", "docs.docker.com", "www.wikipedia.org", "cdn.jsdelivr.net", "go.dev", "cloudflare.com", "news.ycombinator.com", "images.unsplash.com"}
var routes = []string{"Tokyo • 01", "Singapore • 02", "Frankfurt • 03", "Direct"}

func sampleAt(t int64, index int) (int64, int64) {
	x := float64(t + int64(index)*17)
	f := math.Abs(math.Sin(x/14) + .6*math.Cos(x/4) + .2*math.Sin(x*2))
	return int64(85000 + float64(rand.IntN(130000)) + 200000*(1+math.Sin(x/5))), int64(350000 + f*3400000 + float64(rand.IntN(900000)))
}
func (n *node) seed(index int) error {
	n.version = "1.14.6"
	n.groups = []*pb.Group{{Tag: "Proxy", Type: "selector", Selectable: true, Selected: routes[2*index]}}
	for i, r := range routes {
		n.groups[0].Items = append(n.groups[0].Items, &pb.GroupItem{Tag: r, Type: []string{"vless", "trojan", "hysteria2", "direct"}[i], UrlTestDelay: int32(26 + rand.IntN(125))})
	}
	now := time.Now()
	tx, err := n.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var count int
	if err = tx.QueryRow("SELECT count(*) FROM traffic WHERE node=?", n.cfg.ID).Scan(&count); err != nil {
		return err
	}
	if count == 0 {
		stmt, err := tx.Prepare("INSERT INTO traffic VALUES(?,?,?,?)")
		if err != nil {
			return err
		}
		defer stmt.Close()
		for i := 3600; i > 0; i-- {
			t := now.Unix() - int64(i)
			up, down := sampleAt(t, index)
			if _, err = stmt.Exec(n.cfg.ID, t, up, down); err != nil {
				return err
			}
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if count == 0 {
		batch := &pb.ConnectionEvents{}
		for i := 1; i < 120; i++ {
			start := now.Add(-time.Duration(i) * 5 * time.Minute)
			c := fakeConnection(start, routes[index])
			c.ClosedAt = start.Add(time.Minute).UnixMilli()
			batch.Events = append(batch.Events, &pb.ConnectionEvent{Connection: c})
		}
		return n.db.events(n.cfg.ID, batch, now)
	}
	return nil
}

func fakeConnection(t time.Time, route string) *pb.Connection {
	return &pb.Connection{Id: fmt.Sprint(t.UnixNano()), Domain: destinations[rand.IntN(len(destinations))], CreatedAt: t.UnixMilli(), Network: "tcp", Source: fmt.Sprintf("192.168.1.%d:52814", 10+rand.IntN(30)), Destination: fmt.Sprintf("203.0.113.%d:443", 1+rand.IntN(200)), Outbound: route, Rule: "route(Proxy)", UplinkTotal: int64(rand.IntN(620000)), DownlinkTotal: int64(rand.IntN(12000000))}
}
func (n *node) simulate(ctx context.Context, index int) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	upTotal, downTotal := int64(382000000), int64(5320000000)
	for tick := 0; ; tick++ {
		now := time.Now()
		up, down := sampleAt(now.Unix(), index)
		upTotal += up
		downTotal += down
		n.mu.Lock()
		route := n.groups[0].Selected
		n.mu.Unlock()
		if tick%4 == 0 {
			batch := &pb.ConnectionEvents{}
			size := 1
			if tick == 0 {
				size = 15
			}
			for i := 0; i < size; i++ {
				c := fakeConnection(now.Add(-4*time.Second*time.Duration(i)), route)
				batch.Events = append(batch.Events, &pb.ConnectionEvent{Connection: c})
			}
			if err := n.db.events(n.cfg.ID, batch, now); err != nil {
				panic(err)
			}
			n.mu.Lock()
			n.logs = append(n.logs, message{"INFO", now.Format("15:04:05") + "   " + batch.Events[0].Connection.Domain + ":443 via " + route})
			n.logs = n.logs[max(len(n.logs)-100, 0):]
			n.mu.Unlock()
		}
		n.db.Exec("UPDATE connections SET ended=? WHERE node=? AND ended=0 AND started<?", now.UnixMilli(), n.cfg.ID, now.Add(-time.Minute).UnixMilli())
		var active int32
		n.db.QueryRow("SELECT count(*) FROM connections WHERE node=? AND ended=0", n.cfg.ID).Scan(&active)
		st := &pb.Status{ConnectionsIn: active, Memory: 68203456, TrafficAvailable: true, Uplink: up, Downlink: down, UplinkTotal: upTotal, DownlinkTotal: downTotal}
		n.db.sample(n.cfg.ID, now, st)
		n.mu.Lock()
		n.last = now
		n.status = st
		n.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (n *node) demoAction(a action) error {
	if a.Action == "close" {
		_, err := n.db.Exec("UPDATE connections SET ended=? WHERE node=? AND id=? AND ended=0", time.Now().UnixMilli(), n.cfg.ID, a.ID)
		return err
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	g := &pb.Group{Tag: "Proxy", Type: "selector", Selectable: true, Selected: n.groups[0].Selected}
	for _, item := range n.groups[0].Items {
		delay := item.UrlTestDelay
		if a.Action == "test" {
			delay = int32(20 + rand.IntN(140))
		}
		if a.Action == "select" && a.Outbound == item.Tag {
			g.Selected = item.Tag
		}
		g.Items = append(g.Items, &pb.GroupItem{Tag: item.Tag, Type: item.Type, UrlTestDelay: delay})
	}
	n.groups = []*pb.Group{g}
	return nil
}
