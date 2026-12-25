package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	pb "routa/internal/daemon"
	"routa/internal/provider"
	"strconv"
	"strings"
	"testing"
	"time"
)

type browser struct {
	t      *testing.T
	h      http.Handler
	cookie *http.Cookie
}

func (b *browser) call(method, path, body string, code int) string {
	b.t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if b.cookie != nil {
		r.AddCookie(b.cookie)
	}
	if body != "" {
		r.Header.Set("X-Routa", "1")
	}
	w := httptest.NewRecorder()
	b.h.ServeHTTP(w, r)
	if w.Code != code {
		b.t.Fatalf("%s %s status %d, want %d: %s", method, path, w.Code, code, w.Body.String())
	}
	for _, c := range w.Result().Cookies() {
		b.cookie = c
	}
	return w.Body.String()
}
func app(t *testing.T, demo bool, password string) (*server, *browser) {
	db := database(t, ":memory:")
	keys, err := newSealer(make([]byte, 32))
	check(t, err)
	s := &server{keys: keys, db: db, retention: 7, demo: demo}
	check(t, s.accounts("admin@example.org", password))
	check(t, s.initialize(t.Context(), ""))
	t.Cleanup(s.close)
	return s, &browser{t: t, h: s.handler()}
}

const adminLogin = `{"Email":"admin@example.org","Password":"password-for-tests"}`

func TestDemoDefaultLogin(t *testing.T) {
	s, b := app(t, true, "")
	if s.setup != "" {
		t.Fatal("demo requested a setup code")
	}
	const login = `{"Email":"demo@admin.com","Password":"admin"}`
	b.call("POST", "/api/login", login, 200)
	if b.call("GET", "/api/manage", "", 200) != "[]\n" {
		t.Fatal("demo must start empty")
	}
	_, prod := app(t, false, "")
	prod.call("POST", "/api/login", login, 401)
}

func TestAccounts(t *testing.T) {
	_, a := app(t, true, "password-for-tests")
	v := &browser{t: t, h: a.h}
	v.call("GET", "/healthz", "", 204)
	v.call("GET", "/api/instances", "", 401)
	v.call("POST", "/api/login", "", 400)
	a.call("POST", "/api/login", adminLogin, 200)
	if !a.cookie.HttpOnly || a.cookie.MaxAge < 1 {
		t.Fatal("unsafe session")
	}
	login := `{"Email":"test@example.org","Password":"my-test-password"}`
	v.call("POST", "/api/register", login, 200)
	v.call("POST", "/api/login", login, 403)
	a.call("POST", "/api/users", `{"ID":2,"Role":"viewer"}`, 200)
	v.call("POST", "/api/login", login, 200)
	v.call("GET", "/api/instances", "", 200)
	v.call("GET", "/api/manage", "", 403)
	v.call("GET", "/api/storage", "", 403)
	v.call("POST", "/api/users", `{"ID":2,"Role":"admin"}`, 403)
	v.call("POST", "/api/tokyo/control", `{"Action":"test"}`, 403)
	v.call("POST", "/api/tokens", `{"Label":"unsafe","Write":true}`, 403)
	v.call("POST", "/api/tokens", `{"Label":"client"}`, 200)
	a.call("DELETE", "/api/tokens/1", "{}", 200)
	if !strings.Contains(v.call("GET", "/api/tokens", "", 200), "client") {
		t.Fatal("cross-user token deletion")
	}
	a.call("POST", "/api/users", `{"ID":2,"Role":"disabled"}`, 200)
	v.call("GET", "/api/instances", "", 401)
	a.call("POST", "/api/logout", "{}", 200)
	a.call("GET", "/api/instances", "", 401)
}
func TestDevices(t *testing.T) {
	_, a := app(t, true, "password-for-tests")
	v := &browser{t: t, h: a.h}
	expect := func(b *browser, want string) {
		t.Helper()
		var s struct{ Devices map[string]device }
		check(t, json.Unmarshal([]byte(b.call("GET", "/api/session", "", 200)), &s))
		out, err := json.Marshal(s.Devices)
		check(t, err)
		if string(out) != want {
			t.Fatalf("got %s, want %s", out, want)
		}
	}
	a.call("PUT", "/api/devices", `{"100.64.0.1":{"name":"NAS"}}`, 401)
	expect(a, "{}")
	a.call("POST", "/api/login", adminLogin, 200)
	login := `{"Email":"test@example.org","Password":"my-test-password"}`
	v.call("POST", "/api/register", login, 200)
	a.call("POST", "/api/users", `{"ID":2,"Role":"viewer"}`, 200)
	v.call("POST", "/api/login", login, 200)
	a.call("PUT", "/api/devices", `{"100.64.0.1":{"name":" NAS "},"fd7a::1":{"icon":"phone"}}`, 200)
	a.call("PUT", "/api/devices", `{"100.64.0.1":{"name":"客厅 NAS","icon":"desktop"}}`, 200)
	expect(a, `{"100.64.0.1":{"name":"客厅 NAS","icon":""},"fd7a::1":{"name":"","icon":"phone"}}`)
	expect(v, "{}")
	v.call("PUT", "/api/devices", `{"100.64.0.1":{"name":"Mine","icon":"laptop"},"fd7a::1":{"name":""}}`, 200)
	a.call("PUT", "/api/devices", `{"fd7a::1":{"name":" ","icon":"desktop"}}`, 200)
	expect(a, `{"100.64.0.1":{"name":"客厅 NAS","icon":""}}`)
	expect(v, `{"100.64.0.1":{"name":"Mine","icon":"laptop"}}`)
	// One that is refused leaves the others as they were.
	a.call("PUT", "/api/devices", `{"100.64.0.1":{"name":"Changed"},"100.64.0.2":{"name":"`+strings.Repeat("x", 61)+`"}}`, 400)
	a.call("PUT", "/api/devices", `{"100.64.0.1":{"name":"Changed","icon":"toaster"}}`, 400)
	a.call("PUT", "/api/devices", `{"":{"name":"x"}}`, 400)
	a.call("PUT", "/api/devices", `[]`, 400)
	expect(a, `{"100.64.0.1":{"name":"客厅 NAS","icon":""}}`)
	a.call("POST", "/api/logout", "{}", 200)
	expect(a, "{}")
}
func TestRegistry(t *testing.T) {
	s, b := app(t, false, "")
	b.call("POST", "/api/register", adminLogin, 403)
	b.call("POST", "/api/register", strings.TrimSuffix(adminLogin, "}")+`,"Code":"`+s.setup+`"}`, 200)
	v := `{"id":"east","address":"127.0.0.1:1","secret":"private-secret","tls":true}`
	b.call("POST", "/api/manage", v, 200)
	b.call("POST", "/api/manage", v, 409)
	b.call("PUT", "/api/manage/east", `{"address":"127.0.0.1:2"}`, 400)
	b.call("PUT", "/api/manage/east", `{"address":"http://127.0.0.1:1","tls":true}`, 400)
	b.call("PUT", "/api/manage/east", `{"address":"https://127.0.0.1:1"}`, 200)
	b.call("PUT", "/api/manage/east", `{"address":"127.0.0.1:1","name":"Updated","tls":true}`, 200)
	var stored string
	check(t, s.db.QueryRow("SELECT config||secret FROM managed").Scan(&stored))
	for _, text := range []string{stored, b.call("GET", "/api/manage", "", 200), b.call("GET", "/api/instances", "", 200)} {
		if strings.Contains(text, "private-secret") || !strings.Contains(text, "Updated") {
			t.Fatal("invalid registry or leaked secret")
		}
	}
	b.call("GET", "/api/storage", "", 200)
	b.call("DELETE", "/api/manage/east", "{}", 200)
	b.call("GET", "/api/east/connections", "", 404)
}
func TestMCPAndAgent(t *testing.T) {
	s, b := app(t, true, "password-for-tests")
	b.call("POST", "/api/login", adminLogin, 200)
	if b.call("GET", "/api/manage", "", 200) != "[]\n" {
		t.Fatal("demo started with preconfigured instances")
	}
	b.call("POST", "/api/manage", `{"id":"tokyo"}`, 400)
	for _, id := range []string{"tokyo", "frankfurt"} {
		b.call("POST", "/api/manage", `{"id":"`+id+`","name":"`+strings.ToUpper(id)+`","address":"127.0.0.1:1","tls":true,"secret":"testing"}`, 200)
		n := s.find(id)
		if n == nil || n.client == nil || n.cfg.Address != "127.0.0.1:1" || !n.cfg.TLS || n.cfg.Secret != "testing" {
			t.Fatal("demo did not connect with the supplied gRPC configuration")
		}
	}
	var key struct{ Token string }
	check(t, json.Unmarshal([]byte(b.call("POST", "/api/tokens", `{"Label":"external"}`, 200)), &key))
	rpc := func(token, method, args string, code int) string {
		r := httptest.NewRequest("POST", "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+args+`}`))
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Accept", "application/json, text/event-stream")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		b.h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	list := rpc(key.Token, "tools/list", "{}", 200)
	if !strings.Contains(list, "get_traffic") || strings.Contains(list, "close_connection") {
		t.Fatal(list)
	}
	result := rpc(key.Token, "tools/call", `{"name":"list_instances","arguments":{}}`, 200)
	if !strings.Contains(result, "TOKYO") || !strings.Contains(result, "FRANKFURT") {
		t.Fatal(result)
	}
	b.call("DELETE", "/api/tokens/1", "{}", 200)
	rpc(key.Token, "tools/list", "{}", 401)
	check(t, json.Unmarshal([]byte(b.call("POST", "/api/tokens", `{"Label":"external","Write":true}`, 200)), &key))
	if !strings.Contains(rpc(key.Token, "tools/list", "{}", 200), "close_connection") {
		t.Fatal("missing control scope")
	}
	got := b.call("POST", "/api/agent/chat/tokyo", `{"Question":"show traffic"}`, 200)
	if !strings.Contains(got, "get_traffic") {
		t.Fatal(got)
	}
	if b.call("GET", "/api/agent/chat/frankfurt", "", 200) != "[]\n" {
		t.Fatal("chat leaked across nodes")
	}
	b.call("DELETE", "/api/agent/chat/tokyo", "{}", 200)
	if b.call("GET", "/api/agent/chat/tokyo", "", 200) != "[]\n" {
		t.Fatal("clear failed")
	}
	if _, err := s.db.Exec("UPDATE sessions SET expires=?", time.Now().Unix()-1); err != nil {
		t.Fatal(err)
	}
	b.call("GET", "/api/users", "", 401)
}

func TestModelToolCall(t *testing.T) {
	s, b := app(t, false, "password-for-tests")
	b.call("POST", "/api/login", adminLogin, 200)
	for _, id := range []string{"east", "west"} {
		b.call("POST", "/api/manage", `{"id":"`+id+`","address":"127.0.0.1:1","secret":"do-not-share"}`, 200)
	}
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer mock-token" || r.URL.Path != "/v1/chat/completions" {
			t.Error("invalid model request")
		}
		var request struct {
			Messages []struct {
				Role    string
				Content string
			}
			Tools json.RawMessage
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			return
		}
		if strings.Contains(string(request.Tools), "close_connection") {
			t.Error("unexpected control tool")
		}
		last := request.Messages[len(request.Messages)-1]
		w.Header().Set("Content-Type", "text/event-stream")
		if last.Role == "user" {
			w.Write([]byte(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_0","type":"function","function":{"name":"list_instances","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}

`))
		} else {
			if last.Role != "tool" || !strings.Contains(last.Content, "east") || strings.Contains(last.Content, "west") || strings.Contains(last.Content, "do-not-share") {
				t.Error("invalid instance scope", last)
			}
			w.Write([]byte(`data: {"choices":[{"delta":{"content":"East checked"},"finish_reason":"stop"}]}

`))
		}
	}))
	defer model.Close()
	cfg := `{"preset":"custom","kind":"openai","model":"mock-model","base_url":"` + model.URL + `/v1","api_key":"mock-token"}`
	t.Setenv("ROUTA_ALLOW_PRIVATE_MODELS", "0")
	b.call("POST", "/api/models", cfg, 400)
	t.Setenv("ROUTA_ALLOW_PRIVATE_MODELS", "1")
	list := models(t, b.call("POST", "/api/models", cfg, 200))
	id := list.Default
	if len(list.Models) != 1 || id == "" || id != list.Models[0].ID || !list.Models[0].HasKey {
		t.Fatal("first model must be the default", list)
	}
	var stored []byte
	check(t, s.db.QueryRow("SELECT secret FROM saved_models").Scan(&stored))
	if strings.Contains(string(stored), "mock-token") || strings.Contains(b.call("GET", "/api/models", "", 200), "mock-token") {
		t.Fatal("API key exposed")
	}
	// Leaving the key out keeps it, but only for the same address.
	keep := strings.ReplaceAll(cfg, `,"api_key":"mock-token"`, "")
	b.call("PUT", "/api/models/"+id, keep, 200)
	b.call("PUT", "/api/models/"+id, strings.ReplaceAll(keep, "/v1", "/v2"), 400)
	got := b.call("POST", "/api/agent/chat/east", `{"Question":"Check current status"}`, 200)
	if !strings.Contains(got, "East checked") || !strings.Contains(got, "list_instances") {
		t.Fatal(got)
	}

	// A second model, picked for one conversation, with a failing endpoint.
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "bad key", 401) }))
	defer broken.Close()
	list = models(t, b.call("POST", "/api/models", `{"preset":"ollama","name":"Broken","kind":"openai","model":"x","base_url":"`+broken.URL+`","api_key":""}`, 200))
	second := list.Models[1]
	if list.Default != id || second.HasKey || second.Name != "Broken" {
		t.Fatal("adding must keep the default", list)
	}
	if got = b.call("POST", "/api/agent/chat/east", `{"Question":"Check","Model":"`+second.ID+`"}`, 502); !strings.Contains(got, "Check your API key") {
		t.Fatal("the provider's reason is missing: ", got)
	}
	if got = b.call("POST", "/api/agent/chat/east", `{"Question":"Check","Model":"`+id+`"}`, 200); !strings.Contains(got, `"Model":"`+id+`"`) {
		t.Fatal("the picked model must be remembered: ", got)
	}
	if list = models(t, b.call("POST", "/api/models/"+second.ID+"/default", "{}", 200)); list.Default != second.ID {
		t.Fatal("default not changed")
	}
	b.call("POST", "/api/models/none/default", "{}", 404)
	if list = models(t, b.call("GET", "/api/models", "", 200)); list.Default != second.ID {
		t.Fatal("an unknown model must not clear the default")
	}
	if list = models(t, b.call("DELETE", "/api/models/"+second.ID, "{}", 200)); list.Default != id || len(list.Models) != 1 {
		t.Fatal("the model left must become the default", list)
	}
	b.call("POST", "/api/agent/chat/east", `{"Question":"Check","Model":"`+second.ID+`"}`, 404)
	b.call("DELETE", "/api/models/"+id, "{}", 200)
	b.call("DELETE", "/api/models/"+id, "{}", 404)
	b.call("POST", "/api/agent/chat/east", `{"Question":"Check again"}`, 400)
}

func models(t *testing.T, body string) (list modelList) {
	t.Helper()
	check(t, json.Unmarshal([]byte(body), &list))
	return
}

func TestModelRouting(t *testing.T) {
	_, b := app(t, false, "password-for-tests")
	b.call("POST", "/api/login", adminLogin, 200)
	const base = `{"preset":"openrouter","kind":"openai","model":"a/b","api_key":"k","base_url":`
	list := models(t, b.call("POST", "/api/models", base+`"https://openrouter.ai/api/v1/","routing":{"sort":"price","order":["DeepInfra","deepinfra"," "]}}`, 200))
	m := list.Models[0]
	if m.BaseURL != "https://openrouter.ai/api/v1" || m.Routing == nil || m.Routing.Sort != "price" || strings.Join(m.Routing.Order, ",") != "deepinfra" {
		t.Fatal(m)
	}
	b.call("POST", "/api/models", base+`"https://openrouter.ai/api/v1","routing":{"sort":"luck"}}`, 400)
	// Only OpenRouter knows routing.
	if list = models(t, b.call("POST", "/api/models", base+`"https://example.com/v1","routing":{"sort":"price"}}`, 200)); list.Models[1].Routing != nil {
		t.Fatal("routing kept for another service")
	}
	for range maxModels - 2 {
		b.call("POST", "/api/models", base+`"https://example.com/v1"}`, 200)
	}
	b.call("POST", "/api/models", base+`"https://example.com/v1"}`, 400)
}

// Models belong to one account: another one can't see, use or change them.
func TestModelsArePrivate(t *testing.T) {
	s, _ := app(t, false, "password-for-tests")
	check(t, s.saveModel(user{ID: 1}, "", modelInput{Preset: "deepseek", Config: provider.Config{Kind: "openai", BaseURL: "https://api.deepseek.com/v1", Model: "m"}}))
	list, err := s.models(user{ID: 1})
	check(t, err)
	id, other := list.Default, user{ID: 2, Role: "admin"}
	if list, err = s.models(other); err != nil || len(list.Models) != 0 {
		t.Fatal("visible to another account", list, err)
	}
	if s.defaultModel(other, id) == nil || s.removeModel(other, id) == nil || s.saveModel(other, id, modelInput{Preset: "x", Config: provider.Config{Kind: "openai", BaseURL: "https://example.com", Model: "m"}}) == nil {
		t.Fatal("changed by another account")
	}
	if _, err = s.model(other, id); err == nil {
		t.Fatal("used by another account")
	}
}

// The single model of earlier versions stays, with its key, as the default.
func TestModelUpgrade(t *testing.T) {
	s, _ := app(t, false, "password-for-tests")
	_, err := s.db.Exec("DROP TABLE saved_models; CREATE TABLE models(owner INTEGER PRIMARY KEY,kind TEXT,base TEXT,model TEXT,secret BLOB)")
	check(t, err)
	for uid, base := range map[int64]string{1: "https://api.deepseek.com/v1", 2: "", 3: "http://localhost:11434/v1"} {
		_, err = s.db.Exec("INSERT INTO models VALUES(?,'openai',?,'m',?)", uid, base, s.keys.seal([]byte("old-key"), uid))
		check(t, err)
	}
	for range 2 { // and again on the next start
		check(t, s.modelTable())
		for uid, preset := range map[int64]string{1: "deepseek", 2: "openai", 3: "ollama"} {
			list, err := s.models(user{ID: uid})
			check(t, err)
			if len(list.Models) != 1 || list.Models[0].Preset != preset || list.Default != list.Models[0].ID || list.Models[0].APIKey != "old-key" {
				t.Fatal(uid, list)
			}
		}
	}
}

func TestEndpointURLs(t *testing.T) {
	for _, tc := range []struct {
		raw, want string
		tls       bool
	}{
		{"https://example.org", "example.org:443", true},
		{"http://example.org/", "example.org:9090", false},
		{"https://example.org:8443", "example.org:8443", true},
		{"http://[::1]:8000", "[::1]:8000", false},
	} {
		v := instance{Address: tc.raw, TLS: !tc.tls}
		if err := normalizeEndpoint(&v); err != nil || v.Address != tc.want || v.TLS != tc.tls {
			t.Errorf("%s got %s tls=%v err=%v", tc.raw, v.Address, v.TLS, err)
		}
	}
	for _, raw := range []string{"ftp://host", "https://", "http://host:", "https://host:65536", "https://user@host", "http://host/path", "https://host?q", "http://host#frag"} {
		if normalizeEndpoint(&instance{Address: raw}) == nil {
			t.Errorf("accepted %s", raw)
		}
	}
}

func TestRoutaKeyBinding(t *testing.T) {
	keys, err := newSealer(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	sealed := keys.seal([]byte("key"), 42)
	if got, err := keys.openWith(sealed, []byte("routa/api-keys/user:42")); err != nil || string(got) != "key" {
		t.Fatal("expected Routa API key binding")
	}
	if _, err := keys.open(sealed, 43); err == nil {
		t.Fatal("key opened for another user")
	}
	other := keys.sealWith([]byte("key"), []byte("other/api-keys/user:42"))
	if _, err := keys.open(other, 42); err == nil {
		t.Fatal("accepted a key from another namespace")
	}
}

func TestConnectionLimit(t *testing.T) {
	s, b := app(t, true, "password-for-tests")
	b.call("POST", "/api/login", adminLogin, 200)
	now := time.Now()
	batch := &pb.ConnectionEvents{}
	for i := range 60 {
		batch.Events = append(batch.Events, &pb.ConnectionEvent{Connection: &pb.Connection{Id: strconv.Itoa(i), CreatedAt: now.UnixMilli()}})
	}
	check(t, s.db.events("home", batch, now))
	s.nodes = append(s.nodes, &node{cfg: instance{ID: "home", Connections: "record"}, connectionsDB: s.db, trafficDB: s.db, shutdown: func() {}})
	for query, want := range map[string]int{"": 51, "?limit=5000": 60, "?limit=7": 7, "?limit=-1": 51, "?limit=x": 51} {
		var rows []connection
		check(t, json.Unmarshal([]byte(b.call("GET", "/api/home/connections"+query, "", 200)), &rows))
		if len(rows) != want {
			t.Fatalf("%q returned %d rows, want %d", query, len(rows), want)
		}
	}
}

func TestInstanceRetention(t *testing.T) {
	s, b := app(t, true, "password-for-tests")
	b.call("GET", "/api/storage", "", 401)
	b.call("POST", "/api/login", adminLogin, 200)
	if !strings.Contains(b.call("GET", "/api/storage", "", 200), `"Bytes":`) {
		t.Fatal("missing database size")
	}
	manage := func() (v []instance) {
		check(t, json.Unmarshal([]byte(b.call("GET", "/api/manage", "", 200)), &v))
		return
	}
	// The ID is made up from the name and never reused.
	const body = `{"name":"Tokyo 東京","address":"127.0.0.1:1","secret":"x"}`
	b.call("POST", "/api/manage", body, 200)
	first := manage()[0]
	if !strings.HasPrefix(first.ID, "tokyo-") || first.Retention != 7 {
		t.Fatal(first)
	}
	b.call("DELETE", "/api/manage/"+first.ID, "{}", 200)
	b.call("POST", "/api/manage", body, 200)
	id := manage()[0].ID
	if id == first.ID {
		t.Fatal("reused the ID of a removed instance")
	}
	put := func(days string, code int) {
		b.call("PUT", "/api/manage/"+id, `{"name":"Tokyo","address":"127.0.0.1:1"`+days+`}`, code)
	}
	put(`,"retention_days":360`, 200)
	put("", 200)
	if v := manage()[0]; v.Retention != 360 || s.db.retentionOf(id) != 360*24*time.Hour {
		t.Fatal("retention not kept", v.Retention)
	}
	if !strings.Contains(b.call("GET", "/api/instances", "", 200), `"RetentionDays":360`) {
		t.Fatal("retention missing from status")
	}
	put(`,"retention_days":-1`, 400)
	put(`,"retention_days":3651`, 400)
}

// A turn is followed as it happens, outlasts the server's read timeout, and is
// kept without what the tools returned.
func TestAgentStream(t *testing.T) {
	s, b := app(t, false, "password-for-tests")
	b.call("POST", "/api/login", adminLogin, 200)
	b.call("POST", "/api/manage", `{"id":"east","name":"East","address":"127.0.0.1:1","tls":true,"secret":"testing"}`, 200)
	t.Setenv("ROUTA_ALLOW_PRIVATE_MODELS", "1")
	steps := 0
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		if steps++; steps%2 == 1 {
			w.Write([]byte(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","type":"function","function":{"name":"list_instances","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}` + "\n\n"))
			return
		}
		w.Write([]byte(`data: {"choices":[{"delta":{"content":"East "}}]}` + "\n\n"))
		w.(http.Flusher).Flush()
		select {
		case <-time.After(700 * time.Millisecond):
		case <-r.Context().Done():
			return
		}
		w.Write([]byte(`data: {"choices":[{"delta":{"content":"is up"},"finish_reason":"stop"}]}` + "\n\n"))
	}))
	defer model.Close()
	b.call("POST", "/api/models", `{"preset":"custom","kind":"openai","model":"m","base_url":"`+model.URL+`/v1","api_key":""}`, 200)

	srv := httptest.NewUnstartedServer(s.handler())
	srv.Config.ReadTimeout = 300 * time.Millisecond
	srv.Start()
	defer srv.Close()
	ask := func(ctx context.Context) *http.Response {
		t.Helper()
		r, _ := http.NewRequestWithContext(ctx, "POST", srv.URL+"/api/agent/chat/east", strings.NewReader(`{"Question":"Is it up?"}`))
		r.Header.Set("X-Routa", "1")
		r.Header.Set("Accept", streamed)
		r.AddCookie(b.cookie)
		res, err := http.DefaultClient.Do(r)
		check(t, err)
		return res
	}
	saved := func() (turns []turn) {
		check(t, json.Unmarshal([]byte(b.call("GET", "/api/agent/chat/east", "", 200)), &turns))
		return
	}

	res := ask(t.Context())
	body, err := io.ReadAll(res.Body)
	check(t, err)
	res.Body.Close()
	kinds := []string{}
	for _, line := range strings.Split(strings.TrimSpace(string(body)), "\n") {
		var e struct{ Type string }
		check(t, json.Unmarshal([]byte(line), &e))
		kinds = append(kinds, e.Type)
	}
	if got := strings.Join(kinds, " "); got != "tool_call tool_result text text" || !strings.Contains(string(body), "East") {
		t.Fatal(got, string(body))
	}
	turns := saved()
	if len(turns) != 1 || turns[0].Answer != "East is up" || len(turns[0].Steps) != 2 || turns[0].Steps[0].Call == nil {
		t.Fatal(turns)
	}
	var raw string
	check(t, s.db.QueryRow("SELECT messages FROM chats").Scan(&raw))
	if strings.Contains(raw, "127.0.0.1:1") || strings.Contains(raw, "Online") {
		t.Fatal("tool output was kept", raw)
	}

	// Stopped halfway: what was said so far is kept, and the next question works.
	ctx, stop := context.WithCancel(t.Context())
	res = ask(ctx)
	lines := bufio.NewScanner(res.Body)
	for lines.Scan() && !strings.Contains(lines.Text(), `"text"`) {
	}
	time.Sleep(400 * time.Millisecond) // past the read timeout, before the rest
	stop()
	res.Body.Close()
	time.Sleep(100 * time.Millisecond)
	steps = 0
	res = ask(t.Context())
	_, err = io.ReadAll(res.Body)
	check(t, err)
	res.Body.Close()
	turns = saved()
	if len(turns) != 3 || !strings.HasPrefix(turns[1].Answer, "East") || !strings.HasSuffix(turns[1].Answer, "Stopped.") || turns[2].Answer != "East is up" {
		t.Fatal(turns)
	}
}

func TestRangeOfRequest(t *testing.T) {
	_, b := app(t, true, "password-for-tests")
	b.call("POST", "/api/login", adminLogin, 200)
	b.call("POST", "/api/manage", `{"id":"tokyo","name":"Tokyo","address":"127.0.0.1:1","tls":true,"secret":"testing","connections":"record"}`, 200)
	now := time.Now().Unix()
	for query, want := range map[string][2]int64{ // seconds covered, parts
		"openings?seconds=3600": {3600, 1},
		fmt.Sprintf("openings?from=%d&to=%d&cuts=60300,x,60120", 1000*60, 1010*60): {600, 3},
		fmt.Sprintf("openings?from=%d&to=%d&cuts=%d", now-600, now+600, now-60):    {601, 2},
		"openings?seconds=5":              {60, 1},
		"openings?from=9&to=3":            {60, 1},
		"openings?seconds=junk&cuts=junk": {60, 1},
		"amounts?seconds=60&step=1":       {60, 60},
		"amounts?seconds=60&step=2":       {60, 30},
		"amounts?seconds=9999&step=1":     {9999, 1}, // too many
	} {
		var v struct{ Edges, Counts, Bars []any }
		check(t, json.Unmarshal([]byte(b.call("GET", "/api/tokyo/"+query, "", 200)), &v))
		first, last := v.Edges[0].(float64), v.Edges[len(v.Edges)-1].(float64)
		if off := int64(last-first) - want[0]; off < -1 || off > 1 || int64(len(v.Counts)+len(v.Bars)) != want[1] || int64(len(v.Edges)) != want[1]+1 {
			t.Error(query, last-first, len(v.Edges), want)
		}
	}
}
