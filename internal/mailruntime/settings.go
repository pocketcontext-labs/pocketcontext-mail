package mailruntime

import (
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"sync/atomic"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

const settingMCPRedirectExceptions = "mcp_redirect_exceptions"

var uiDevURL atomic.Value

// SetUIDevURL records the active Vite dev proxy URL for local development diagnostics.
func SetUIDevURL(raw string) {
	uiDevURL.Store(strings.TrimSpace(raw))
}

// MCPRedirectExceptions reads configured MCP OAuth redirect URI exceptions from mail_settings.
func MCPRedirectExceptions(app core.App) ([]string, error) {
	rec, err := app.FindFirstRecordByFilter("mail_settings", "key = {:key}", dbx.Params{"key": settingMCPRedirectExceptions})
	if err != nil || rec == nil {
		return []string{}, nil
	}
	raw := strings.TrimSpace(rec.GetString("value_json"))
	if raw == "" {
		return []string{}, nil
	}
	var list []string
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		return []string{}, nil
	}
	return list, nil
}

// SetMCPRedirectExceptions validates and persists MCP OAuth redirect URI exceptions.
func SetMCPRedirectExceptions(app core.App, items []string) ([]string, error) {
	cleaned := make([]string, 0, len(items))
	seen := map[string]bool{}
	for _, item := range items {
		s := strings.TrimSpace(item)
		if s == "" {
			continue
		}
		u, err := url.Parse(s)
		if err != nil || u.Scheme == "" || u.Host == "" {
			return nil, errors.New("each redirect exception must be a valid URL with scheme and host")
		}
		if u.Scheme != "https" && u.Scheme != "http" {
			return nil, errors.New("redirect exception scheme must be https or http")
		}
		if u.Scheme == "http" && u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" {
			return nil, errors.New("non-https redirect exception must use localhost or 127.0.0.1")
		}
		if !seen[s] {
			seen[s] = true
			cleaned = append(cleaned, s)
		}
	}
	payload, err := json.Marshal(cleaned)
	if err != nil {
		return nil, err
	}
	rec, err := app.FindFirstRecordByFilter("mail_settings", "key = {:key}", dbx.Params{"key": settingMCPRedirectExceptions})
	if err != nil || rec == nil {
		col, err := app.FindCollectionByNameOrId("mail_settings")
		if err != nil {
			return nil, err
		}
		rec = core.NewRecord(col)
		rec.Set("key", settingMCPRedirectExceptions)
	}
	rec.Set("value_json", string(payload))
	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return cleaned, nil
}
