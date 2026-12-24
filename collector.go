package main

import (
	"context"
	"crypto/tls"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
	pb "routa/internal/daemon"
)

type instance struct {
	Connections string `json:"connections"`
	Traffic     string `json:"traffic"`
	ID          string `json:"id"`
	Name        string `json:"name"`
	Address     string `json:"address"`
	Secret      string `json:"secret"`
	TLS         bool   `json:"tls"`
	Retention   int    `json:"retention_days,omitempty"` // 0 follows the global setting
}

type node struct {
	shutdown                 func()
	connectionsDB, trafficDB *store
	cfg                      instance
	days                     int
	client                   pb.StartedServiceClient
	mu                       sync.RWMutex
	version                  string
	last                     time.Time
	status                   *pb.Status
	groups                   []*pb.Group
	logs                     []message
	failures                 map[string]string
	speeds                   speeds
}

type message struct{ Level, Text string }

func (n *node) auth(ctx context.Context) context.Context {
	return metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+n.cfg.Secret)
}

func (n *node) start(ctx context.Context, wg *sync.WaitGroup) error {
	var creds credentials.TransportCredentials = insecure.NewCredentials()
	if n.cfg.TLS {
		creds = credentials.NewTLS(&tls.Config{MinVersion: tls.VersionTLS12})
	}
	conn, err := grpc.NewClient("passthrough:///"+n.cfg.Address, grpc.WithTransportCredentials(creds), grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(32<<20)))
	if err != nil {
		return err
	}
	n.client = pb.NewStartedServiceClient(conn)
	wg.Go(func() { <-ctx.Done(); conn.Close() })
	streams := map[string]func(context.Context) error{
		"status":      n.watchStatus,
		"connections": n.watchConnections,
		"logs":        n.watchLogs,
		"groups":      n.watchGroups,
	}
	if n.cfg.Connections == "off" {
		delete(streams, "connections")
	}
	for key, watch := range streams {
		wg.Go(func() {
			for ctx.Err() == nil {
				attempt, cancel := context.WithCancel(n.auth(ctx))
				err := watch(attempt)
				cancel()
				if ctx.Err() != nil {
					return
				}
				if key == "connections" {
					if e := n.connectionsDB.disconnect(n.cfg.ID, time.Now()); e != nil {
						log.Print(e)
					}
				}
				n.mu.Lock()
				if key == "connections" {
					n.speeds = speeds{}
				}
				if _, seen := n.failures[key]; !seen {
					log.Printf("%s %s: %v", n.cfg.ID, key, err)
				}
				n.failures[key] = streamFailure(err)
				if key == "status" {
					n.last = time.Time{}
				}
				n.mu.Unlock()
				select {
				case <-ctx.Done():
					return
				case <-time.After(3 * time.Second):
				}
			}
		})
	}
	return nil
}

// gRPC wraps dial failures in Unavailable. Keep endpoint details out of the UI.
func streamFailure(err error) string {
	if status.Code(err) == codes.Unavailable && strings.Contains(err.Error(), "connect: connection refused") {
		return "ConnectionRefused"
	}
	return status.Code(err).String()
}

func (n *node) watchStatus(ctx context.Context) error {
	probe, cancel := context.WithTimeout(ctx, 8*time.Second)
	version, err := n.client.GetVersion(probe, &emptypb.Empty{})
	cancel()
	if err != nil {
		return err
	}
	stream, err := n.client.SubscribeStatus(ctx, &pb.SubscribeStatusRequest{Interval: int64(time.Second)})
	if err != nil {
		return err
	}
	for {
		v, err := stream.Recv()
		if err != nil {
			return err
		}
		now := time.Now()
		if err = n.trafficDB.sample(n.cfg.ID, now, v); err != nil {
			return err
		}
		n.mu.Lock()
		n.status = v
		n.last = now
		n.version = version.Version
		delete(n.failures, "status")
		n.mu.Unlock()
	}
}

func (n *node) watchConnections(ctx context.Context) error {
	stream, err := n.client.SubscribeConnections(ctx, &pb.SubscribeConnectionsRequest{Interval: int64(time.Second)})
	if err != nil {
		return err
	}
	for {
		batch, err := stream.Recv()
		if err != nil {
			return err
		}
		now := time.Now()
		if err = n.connectionsDB.events(n.cfg.ID, batch, now); err != nil {
			return err
		}
		n.mu.Lock()
		devices := n.speeds.add(batch, now)
		delete(n.failures, "connections")
		n.mu.Unlock()
		if n.connectionsDB.live || n.trafficDB.live {
			continue
		}
		if err = n.connectionsDB.use(n.cfg.ID, now, devices); err != nil {
			return err
		}
	}
}

func (n *node) watchGroups(ctx context.Context) error {
	stream, err := n.client.SubscribeGroups(ctx, &emptypb.Empty{})
	if err != nil {
		return err
	}
	for {
		v, err := stream.Recv()
		if err != nil {
			return err
		}
		n.mu.Lock()
		n.groups = v.Group
		delete(n.failures, "groups")
		n.mu.Unlock()
	}
}

func (n *node) watchLogs(ctx context.Context) error {
	stream, err := n.client.SubscribeLog(ctx, &emptypb.Empty{})
	if err != nil {
		return err
	}
	for {
		v, err := stream.Recv()
		if err != nil {
			return err
		}
		n.mu.Lock()
		if v.Reset_ {
			n.logs = nil
		}
		for _, m := range v.Messages {
			n.logs = append(n.logs, message{m.Level.String(), m.Message})
		}
		n.logs = n.logs[max(0, len(n.logs)-200):]
		delete(n.failures, "logs")
		n.mu.Unlock()
	}
}

type action struct{ Action, ID, Group, Outbound string }

func (n *node) control(ctx context.Context, a action) error {
	ctx, cancel := context.WithTimeout(n.auth(ctx), 15*time.Second)
	defer cancel()
	var err error
	switch a.Action {
	case "close":
		_, err = n.client.CloseConnection(ctx, &pb.CloseConnectionRequest{Id: a.ID})
	case "select":
		_, err = n.client.SelectOutbound(ctx, &pb.SelectOutboundRequest{GroupTag: a.Group, OutboundTag: a.Outbound})
	case "test":
		_, err = n.client.URLTest(ctx, &pb.URLTestRequest{OutboundTag: a.Group})
	default:
		return fmt.Errorf("unsupported action")
	}
	return err
}
