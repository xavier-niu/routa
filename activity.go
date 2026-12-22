package main

import (
	"net"
	"net/netip"
	"slices"
	"sort"
	"strings"
)

type routeUse struct {
	Destination, Domain, Outbound string
	Chain                         []string
	Up, Down, Started, Ended      int64
}
type destinationIP struct {
	Routes        []routeUse
	IP            string
	Domains       []string
	Count, Active int
	Up, Down      int64
}
type activity struct {
	Destinations          []destinationIP `json:",omitempty"`
	MissingIP             int             `json:",omitempty"`
	Name                  string
	Count, Active         int
	Up, Down, LastStarted int64
	Examples              []string
}

func hostOnly(addr string) string {
	if h, _, err := net.SplitHostPort(addr); err == nil {
		return h
	}
	return addr
}

func summarizeActivity(rows []connection, by string) []activity {
	groups := map[string]int{}
	type pair struct {
		device string
		ip     netip.Addr
	}
	indexes := map[pair]int{}
	out := []activity{}
	for _, c := range rows {
		device, site := hostOnly(c.Source), strings.ToLower(strings.TrimSuffix(c.Domain, "."))
		if site == "" {
			site = hostOnly(c.Destination)
		}
		key, peer := site, device
		switch by {
		case "Devices":
			key, peer = device, site
		case "Apps":
			key, peer = c.App, site
		}
		i, ok := groups[key]
		if !ok {
			i = len(out)
			groups[key] = i
			out = append(out, activity{Name: key, LastStarted: c.Started, Examples: []string{}})
		}
		a := &out[i]
		a.Count++
		if c.Ended == 0 {
			a.Active++
		}
		a.Up += c.Up
		a.Down += c.Down
		if by == "Devices" {
			ip, err := netip.ParseAddr(hostOnly(c.Destination))
			if err != nil {
				a.MissingIP++
			} else {
				k := pair{device, ip.Unmap()}
				j, ok := indexes[k]
				if !ok {
					j = len(a.Destinations)
					indexes[k] = j
					a.Destinations = append(a.Destinations, destinationIP{IP: k.ip.String(), Domains: []string{}})
				}
				d := &a.Destinations[j]
				d.Count++
				d.Routes = append(d.Routes, routeUse{Up: c.Up, Down: c.Down, Destination: c.Destination, Domain: c.Domain, Outbound: c.Outbound, Chain: c.Chain, Started: c.Started, Ended: c.Ended})
				if c.Ended == 0 {
					d.Active++
				}
				d.Up += c.Up
				d.Down += c.Down
				if c.Domain != "" && site != d.IP && !slices.Contains(d.Domains, site) {
					d.Domains = append(d.Domains, site)
				}
			}
		}
		if peer != "" && len(a.Examples) < 6 && !slices.Contains(a.Examples, peer) {
			a.Examples = append(a.Examples, peer)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Up+out[i].Down > out[j].Up+out[j].Down })
	return out
}
