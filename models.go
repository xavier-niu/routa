package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"unicode/utf8"

	"routa/internal/provider"
)

// savedModel is one of a user's AI models. Preset is the service it was set up
// from (anthropic, openrouter, custom and so on). An empty Name is shown as
// "service: model". The key itself never leaves the server.
type savedModel struct {
	ID     string `json:"id"`
	Preset string `json:"preset"`
	Name   string `json:"name"`
	provider.Config
	HasKey bool `json:"has_key"`
}

type modelList struct {
	Default string       `json:"default"`
	Models  []savedModel `json:"models"`
	// Private says whether this account may use plain HTTP and private addresses.
	Private bool `json:"private"`
}

const maxModels = 20

// problem is an error whose text is meant for the user.
type problem struct {
	text string
	code int
}

func (p problem) Error() string { return p.text }

var errNoModel = problem{"That model was removed. Choose another.", 404}

func privateModels(u user) bool {
	return u.Role == "admin" && os.Getenv("ROUTA_ALLOW_PRIVATE_MODELS") == "1"
}

// modelTable creates the table, moving over the single model per account that
// earlier versions kept. Keys are sealed per account, so they still open.
func (s *server) modelTable() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS saved_models(owner INTEGER,id TEXT,preset TEXT,name TEXT,kind TEXT,base TEXT,model TEXT,routing TEXT,secret BLOB,main INTEGER,PRIMARY KEY(owner,id))`); err != nil {
		return err
	}
	var old int
	if err = tx.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='models'").Scan(&old); err != nil {
		return err
	}
	if old > 0 {
		if _, err = tx.Exec(`INSERT OR IGNORE INTO saved_models SELECT owner,'first',CASE
  WHEN kind='anthropic' THEN 'anthropic'
  WHEN base='' OR base LIKE 'https://api.openai.com%' THEN 'openai'
  WHEN base LIKE 'https://api.deepseek.com%' THEN 'deepseek'
  WHEN base LIKE 'https://openrouter.ai%' THEN 'openrouter'
  WHEN base LIKE 'https://dashscope.aliyuncs.com%' THEN 'qwen'
  WHEN base LIKE 'https://api.moonshot.%' THEN 'moonshot'
  WHEN base LIKE '%:11434%' THEN 'ollama'
  ELSE 'custom' END,'',kind,base,model,'',secret,1 FROM models;
 DROP TABLE models;`); err != nil {
			return err
		}
	}
	return tx.Commit()
}

type querier interface {
	Query(string, ...any) (*sql.Rows, error)
}

func (s *server) readModels(q querier, uid int64) (modelList, error) {
	list := modelList{Models: []savedModel{}}
	rows, err := q.Query("SELECT id,preset,name,kind,base,model,routing,secret,main FROM saved_models WHERE owner=? ORDER BY rowid", uid)
	if err != nil {
		return list, err
	}
	defer rows.Close()
	for rows.Next() {
		var m savedModel
		var routing string
		var sealed []byte
		var main bool
		if err = rows.Scan(&m.ID, &m.Preset, &m.Name, &m.Kind, &m.BaseURL, &m.Model, &routing, &sealed, &main); err != nil {
			return list, err
		}
		if routing != "" {
			if err = json.Unmarshal([]byte(routing), &m.Routing); err != nil {
				return list, err
			}
		}
		key, err := s.keys.open(sealed, uid)
		if err != nil {
			return list, fmt.Errorf("saved API keys can't be decrypted; was ROUTA_SECRET changed? %w", err)
		}
		m.APIKey, m.HasKey = string(key), len(key) > 0
		if main {
			list.Default = m.ID
		}
		list.Models = append(list.Models, m)
	}
	return list, rows.Err()
}

func (s *server) models(u user) (modelList, error) {
	if s.demo {
		return modelList{Default: "demo", Models: []savedModel{{ID: "demo", Preset: "demo", Name: "Demo model", Config: provider.Config{Kind: "demo", Model: "demo"}}}}, nil
	}
	list, err := s.readModels(s.db, u.ID)
	list.Private = privateModels(u)
	return list, err
}

// model is one saved model with its key, the default when id is "".
func (s *server) model(u user, id string) (provider.Config, error) {
	list, err := s.models(u)
	if err != nil {
		return provider.Config{}, err
	}
	if len(list.Models) == 0 {
		return provider.Config{}, problem{"Add an AI model first", 400}
	}
	if id == "" {
		id = list.Default
	}
	i := slices.IndexFunc(list.Models, func(m savedModel) bool { return m.ID == id })
	if i < 0 {
		return provider.Config{}, errNoModel
	}
	return list.Models[i].Config, nil
}

type modelInput struct {
	Preset string `json:"preset"`
	Name   string `json:"name"`
	provider.Config
	// Key left out keeps the saved key; "" removes it.
	Key *string `json:"api_key"`
}

func (v *modelInput) clean(u user) error {
	v.Preset, v.Name, v.Model = strings.TrimSpace(v.Preset), strings.TrimSpace(v.Name), strings.TrimSpace(v.Model)
	v.BaseURL = strings.TrimRight(strings.TrimSpace(v.BaseURL), "/")
	if v.Model == "" || len(v.Model) > 180 || v.Preset == "" || len(v.Preset) > 40 || (v.Kind != "openai" && v.Kind != "anthropic") {
		return problem{"Choose a provider and model", 400}
	}
	if utf8.RuneCountInString(v.Name) > 60 {
		return problem{"Use a name of up to 60 characters", 400}
	}
	if v.BaseURL != "" {
		a, err := url.Parse(v.BaseURL)
		if err != nil || a.Hostname() == "" || a.User != nil || a.RawQuery != "" || a.Fragment != "" || (a.Scheme != "https" && a.Scheme != "http") {
			return problem{"Use an HTTPS model base URL without credentials or query parameters", 400}
		}
		if a.Scheme == "http" && !privateModels(u) {
			return problem{"Use HTTPS. Plain HTTP and private addresses need an admin account and ROUTA_ALLOW_PRIVATE_MODELS=1 on the server.", 400}
		}
	}
	if v.Kind != "openai" || !strings.Contains(v.BaseURL, "openrouter.ai") {
		v.Routing = nil
	}
	if r := v.Routing; r != nil {
		if !slices.Contains(provider.Sorts, r.Sort) {
			return problem{"Choose how OpenRouter picks a provider", 400}
		}
		for _, list := range []*[]string{&r.Order, &r.Ignore} {
			var out []string
			for _, slug := range *list {
				slug = strings.ToLower(strings.TrimSpace(slug))
				if slug == "" || slices.Contains(out, slug) {
					continue
				}
				if len(slug) > 60 || strings.ContainsAny(slug, " ,") {
					return problem{"Name OpenRouter providers by their slug, such as deepinfra", 400}
				}
				out = append(out, slug)
			}
			if len(out) > 20 {
				return problem{"Name at most 20 OpenRouter providers", 400}
			}
			*list = out
		}
		if r.Sort == "" && len(r.Order) == 0 && len(r.Ignore) == 0 {
			v.Routing = nil
		}
	}
	return nil
}

// saveModel adds a model when id is "", and otherwise replaces one.
func (s *server) saveModel(u user, id string, v modelInput) error {
	if err := v.clean(u); err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	list, err := s.readModels(tx, u.ID)
	if err != nil {
		return err
	}
	key := ""
	if v.Key != nil {
		key = strings.TrimSpace(*v.Key)
	}
	if id == "" {
		if len(list.Models) >= maxModels {
			return problem{"You can save up to 20 models. Remove one first.", 400}
		}
	} else {
		i := slices.IndexFunc(list.Models, func(m savedModel) bool { return m.ID == id })
		if i < 0 {
			return errNoModel
		}
		// A saved key only ever goes to the address it was given for.
		if old := list.Models[i]; v.Key == nil && old.HasKey {
			if old.BaseURL != v.BaseURL || old.Kind != v.Kind {
				return problem{"Enter the API key again for the new address", 400}
			}
			key = old.APIKey
		}
	}
	if key == "" && (v.BaseURL == "" || v.Kind == "anthropic") {
		return problem{"Enter the model API key", 400}
	}
	routing := ""
	if v.Routing != nil {
		b, err := json.Marshal(v.Routing)
		if err != nil {
			return err
		}
		routing = string(b)
	}
	sealed := s.keys.seal([]byte(key), u.ID)
	if id == "" {
		_, err = tx.Exec("INSERT INTO saved_models VALUES(?,?,?,?,?,?,?,?,?,?)", u.ID, token()[:12], v.Preset, v.Name, v.Kind, v.BaseURL, v.Model, routing, sealed, list.Default == "")
	} else {
		_, err = tx.Exec("UPDATE saved_models SET preset=?,name=?,kind=?,base=?,model=?,routing=?,secret=? WHERE owner=? AND id=?", v.Preset, v.Name, v.Kind, v.BaseURL, v.Model, routing, sealed, u.ID, id)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

// defaultModel makes one model the default; removeModel deletes one with its
// key, and the first one left becomes the default if there is none.
func (s *server) defaultModel(u user, id string) error {
	r, err := s.db.Exec("UPDATE saved_models SET main=(id=?1) WHERE owner=?2 AND EXISTS(SELECT 1 FROM saved_models WHERE owner=?2 AND id=?1)", id, u.ID)
	return found(r, err)
}
func (s *server) removeModel(u user, id string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	r, err := tx.Exec("DELETE FROM saved_models WHERE owner=? AND id=?", u.ID, id)
	if err = found(r, err); err != nil {
		return err
	}
	if _, err = tx.Exec(`UPDATE saved_models SET main=1 WHERE rowid=(SELECT min(rowid) FROM saved_models WHERE owner=?1)
  AND NOT EXISTS(SELECT 1 FROM saved_models WHERE owner=?1 AND main)`, u.ID); err != nil {
		return err
	}
	return tx.Commit()
}
func found(r sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, err := r.RowsAffected(); err != nil || n > 0 {
		return err
	}
	return errNoModel
}

func (s *server) modelRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/models", func(w http.ResponseWriter, r *http.Request) {
		list, err := s.models(account(r))
		send(w, list, err)
	})
	// Every change answers with the new list.
	change := func(path string, act func(u user, id string, w http.ResponseWriter, r *http.Request) (bool, error)) {
		mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
			if s.demo {
				http.Error(w, "Demo uses the offline model", 403)
				return
			}
			u := account(r)
			if ok, err := act(u, r.PathValue("id"), w, r); !ok {
				return
			} else if err != nil {
				explain(w, err)
				return
			}
			list, err := s.models(u)
			send(w, list, err)
		})
	}
	save := func(u user, id string, w http.ResponseWriter, r *http.Request) (bool, error) {
		var v modelInput
		if !input(w, r, &v) {
			return false, nil
		}
		return true, s.saveModel(u, id, v)
	}
	change("POST /api/models", save)
	change("PUT /api/models/{id}", save)
	change("POST /api/models/{id}/default", func(u user, id string, _ http.ResponseWriter, _ *http.Request) (bool, error) {
		return true, s.defaultModel(u, id)
	})
	change("DELETE /api/models/{id}", func(u user, id string, _ http.ResponseWriter, _ *http.Request) (bool, error) {
		return true, s.removeModel(u, id)
	})
}

// explain answers with the error's own text when that is meant for the user.
func explain(w http.ResponseWriter, err error) {
	var p problem
	if errors.As(err, &p) {
		http.Error(w, p.text, p.code)
		return
	}
	send(w, nil, err)
}
