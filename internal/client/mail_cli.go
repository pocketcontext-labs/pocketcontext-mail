package client

import (
	"encoding/json"
	"net/http"
	"strings"
)

// MailRead calls POST /api/mail/read.
func (c *Client) MailRead(op string, input map[string]any) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return c.Must(http.MethodPost, "/api/mail/read", map[string]any{
		"op":    op,
		"input": input,
	})
}

// MailWrite calls POST /api/mail/write (owner actor).
func (c *Client) MailWrite(op string, input map[string]any, idempotencyKey string) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return c.Must(http.MethodPost, "/api/mail/write", map[string]any{
		"op":              op,
		"input":           input,
		"idempotency_key": idempotencyKey,
	})
}

// MailAgentWrite calls POST /api/mail/agent-write (agent actor).
func (c *Client) MailAgentWrite(op string, input map[string]any, idempotencyKey, reportedAgent string) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return c.Must(http.MethodPost, "/api/mail/agent-write", map[string]any{
		"op":              op,
		"input":           input,
		"idempotency_key": idempotencyKey,
		"reported_agent":  reportedAgent,
	})
}

// Search queries one configured FTS5 index through POST /api/context/search.
func (c *Client) Search(query string, opts SearchOptions) (any, error) {
	index := strings.TrimSpace(opts.Index)
	if index == "" {
		index = "messages"
	}
	limit := opts.Limit
	if limit <= 0 {
		limit = 20
	}
	body := map[string]any{
		"index":  index,
		"query":  query,
		"limit":  limit,
		"offset": opts.Offset,
	}
	if opts.Generation != "" {
		body["expectedGeneration"] = opts.Generation
	}
	return c.Must(http.MethodPost, "/api/context/search", body)
}

func parseJSONObjectArg(data []byte) (map[string]any, error) {
	if len(data) == 0 {
		return map[string]any{}, nil
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fail(2, "invalid JSON object: %v", err)
	}
	if out == nil {
		out = map[string]any{}
	}
	return out, nil
}
