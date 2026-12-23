// Package agent runs the agent page's assistant: a model (the user's own key)
// in a loop with the tools of Routa's MCP server, reached through an MCP
// client session.
package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"routa/internal/provider"
)

// MaxSteps bounds the model calls in one turn.
const MaxSteps = 8

// The last call is for the answer: what was found so far is worth more than a
// notice that the turn ended.
const lastStep = "\n\nThis is your last step in this turn. Do not call any more tools. Answer now from what you have found, and say what is still missing."

// Event is something to show while a turn runs.
type Event struct {
	Type   string               `json:"type"` // "text", "tool_call", "tool_result" or "notice"
	Text   string               `json:"text,omitempty"`
	Call   *provider.ToolCall   `json:"call,omitempty"`
	Result *provider.ToolResult `json:"result,omitempty"`
}

// Tools lists the MCP server's tools in the form the model takes.
func Tools(ctx context.Context, session *mcp.ClientSession) ([]provider.Tool, error) {
	res, err := session.ListTools(ctx, nil)
	if err != nil {
		return nil, err
	}
	out := make([]provider.Tool, 0, len(res.Tools))
	for _, t := range res.Tools {
		schema := map[string]any{}
		if b, err := json.Marshal(t.InputSchema); err == nil {
			_ = json.Unmarshal(b, &schema)
		}
		if schema["type"] == nil {
			schema["type"] = "object"
		}
		out = append(out, provider.Tool{Name: t.Name, Description: t.Description, Schema: schema})
	}
	return out, nil
}

// Run continues the conversation in history, whose last message is the
// user's, until the model answers. It returns the conversation with the new
// messages; on an error, the ones so far, ready to continue from. checkpoint,
// when not nil, gets the conversation after each step's tools have run, so it
// can be saved as it goes.
func Run(ctx context.Context, client provider.Client, session *mcp.ClientSession, system string, history []provider.Message, emit func(Event) error, checkpoint func([]provider.Message)) ([]provider.Message, error) {
	tools, err := Tools(ctx, session)
	if err != nil {
		return history, fmt.Errorf("list the tools: %w", err)
	}
	for step := 0; ; step++ {
		if step == MaxSteps-1 {
			system += lastStep
		}
		msg, stop, err := client.Step(ctx, system, history, tools, func(t string) error {
			return emit(Event{Type: "text", Text: t})
		})
		if err != nil {
			return history, err
		}
		history = append(history, msg)
		switch stop {
		case provider.StopMaxTokens:
			return Complete(history), emit(Event{Type: "notice", Text: "The reply reached the length limit and was cut short."})
		case provider.StopDeclined:
			return Complete(history), emit(Event{Type: "notice", Text: "The model declined to continue with this request."})
		case provider.StopEnd:
			return Complete(history), nil
		}
		if step == MaxSteps-1 {
			return Complete(history), emit(Event{Type: "notice", Text: fmt.Sprintf("Stopped after %d steps. Say \"continue\" to let it go on.", MaxSteps)})
		}
		results := make([]provider.ToolResult, 0, len(msg.ToolCalls))
		for _, tc := range msg.ToolCalls {
			call := tc
			if err := emit(Event{Type: "tool_call", Call: &call}); err != nil {
				return Complete(history), err
			}
			r := callTool(ctx, session, call)
			results = append(results, r)
			if err := emit(Event{Type: "tool_result", Result: &r}); err != nil {
				history = append(history, provider.Message{Role: "tool", Results: results})
				return Complete(history), err
			}
		}
		history = append(history, provider.Message{Role: "tool", Results: results})
		if checkpoint != nil {
			checkpoint(history)
		}
	}
}

func callTool(ctx context.Context, session *mcp.ClientSession, tc provider.ToolCall) provider.ToolResult {
	r := provider.ToolResult{ID: tc.ID, Name: tc.Name}
	var args any = json.RawMessage(`{}`)
	if len(tc.Input) > 0 {
		args = tc.Input
	}
	res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: tc.Name, Arguments: args})
	if err != nil {
		r.Content, r.IsError = err.Error(), true
		return r
	}
	var parts []string
	for _, c := range res.Content {
		if t, ok := c.(*mcp.TextContent); ok {
			parts = append(parts, t.Text)
		}
	}
	if len(parts) == 0 && res.StructuredContent != nil {
		b, _ := json.Marshal(res.StructuredContent)
		parts = append(parts, string(b))
	}
	r.Content, r.IsError = strings.Join(parts, "\n"), res.IsError
	if r.Content == "" {
		r.Content = "(no output)"
	}
	return r
}

// Complete makes a conversation safe to continue: tool calls left without
// results (the turn was stopped) get results saying they didn't run.
func Complete(history []provider.Message) []provider.Message {
	if n := len(history); n > 0 && history[n-1].Role == "assistant" && len(history[n-1].ToolCalls) > 0 {
		results := make([]provider.ToolResult, 0, len(history[n-1].ToolCalls))
		for _, tc := range history[n-1].ToolCalls {
			results = append(results, provider.ToolResult{ID: tc.ID, Name: tc.Name, Content: "Not run: the turn was stopped.", IsError: true})
		}
		history = append(history, provider.Message{Role: "tool", Results: results})
	}
	return history
}
