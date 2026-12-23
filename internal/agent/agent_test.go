package agent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"routa/internal/provider"
)

// curious looks things up until it is told to answer, or for ever.
type curious struct {
	calls    int
	stubborn bool
}

func (c *curious) Step(_ context.Context, system string, _ []provider.Message, _ []provider.Tool, say func(string) error) (provider.Message, provider.Stop, error) {
	c.calls++
	if strings.HasSuffix(system, lastStep) && !c.stubborn {
		return provider.Message{Role: "assistant", Text: "found"}, provider.StopEnd, say("found")
	}
	return provider.Message{Role: "assistant", ToolCalls: []provider.ToolCall{{ID: "x", Name: "look", Input: json.RawMessage("{}")}}}, provider.StopToolUse, nil
}

func TestLastStepAnswers(t *testing.T) {
	for _, stubborn := range []bool{false, true} {
		looked := 0
		srv := mcp.NewServer(&mcp.Implementation{Name: "t", Version: "1"}, nil)
		mcp.AddTool(srv, &mcp.Tool{Name: "look"}, func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, any, error) {
			looked++
			return &mcp.CallToolResult{}, nil, nil
		})
		a, b := mcp.NewInMemoryTransports()
		ss, err := srv.Connect(t.Context(), b, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer ss.Close()
		cs, err := mcp.NewClient(&mcp.Implementation{Name: "t", Version: "1"}, nil).Connect(t.Context(), a, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer cs.Close()
		model, last := &curious{stubborn: stubborn}, Event{}
		history, err := Run(t.Context(), model, cs, "help", []provider.Message{{Role: "user", Text: "?"}}, func(e Event) error { last = e; return nil }, nil)
		if err != nil || model.calls != MaxSteps || looked != MaxSteps-1 {
			t.Fatal(err, model.calls, looked)
		}
		if want := map[bool]string{false: "text", true: "notice"}[stubborn]; last.Type != want {
			t.Fatal(stubborn, last)
		}
		// Every call has a result, or the next turn would be refused.
		if end := history[len(history)-1]; stubborn && (end.Role != "tool" || !end.Results[0].IsError) {
			t.Fatal(end)
		}
	}
}
