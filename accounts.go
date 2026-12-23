package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"golang.org/x/crypto/bcrypt"
	"golang.org/x/time/rate"
	"log"
	"net/http"
	"net/mail"
	"os"
	"strconv"
	"strings"
	"unicode/utf8"
)

type user struct {
	ID          int64
	Email, Role string
}
type identityKey struct{}

func account(r *http.Request) user { return r.Context().Value(identityKey{}).(user) }
func token() string                { b := make([]byte, 32); rand.Read(b); return hex.EncodeToString(b) }
func digest(raw string) []byte     { h := sha256.Sum256([]byte(raw)); return h[:] }
func input(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768)).Decode(v); err != nil {
		http.Error(w, "Invalid request", 400)
		return false
	}
	return true
}
func allowed(u user) bool { return u.Role == "admin" || u.Role == "viewer" }
func (s *server) accounts(email, password string) error {
	_, err := s.db.Exec(`
 CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,role TEXT NOT NULL,password BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(hash BLOB PRIMARY KEY,owner INTEGER,expires INTEGER);
 CREATE TABLE IF NOT EXISTS tokens(id INTEGER PRIMARY KEY,owner INTEGER,hash BLOB UNIQUE,label TEXT,created INTEGER,write_access INTEGER);
 CREATE TABLE IF NOT EXISTS chats(owner INTEGER,node TEXT,messages BLOB,PRIMARY KEY(owner,node));
 CREATE TABLE IF NOT EXISTS managed(id TEXT PRIMARY KEY,config BLOB,secret BLOB);
 CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE IF NOT EXISTS devices(owner INTEGER,address TEXT,name TEXT NOT NULL,icon TEXT NOT NULL,PRIMARY KEY(owner,address)) WITHOUT ROWID;
 DELETE FROM sessions WHERE expires<=unixepoch();`)
	if err != nil {
		return err
	}
	if err = s.modelTable(); err != nil {
		return err
	}
	s.loginLimit = rate.NewLimiter(2, 20)
	var total int
	if err = s.db.QueryRow("SELECT count(*) FROM users").Scan(&total); err != nil || total != 0 {
		return err
	}
	if s.demo && password == "" {
		email, password = "demo@admin.com", "admin"
	}
	if password == "" {
		s.setup = token()
		log.Printf("First administrator setup code (only until registration): %s", s.setup)
		return nil
	}
	if email == "" {
		email = "admin@localhost"
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	_, err = s.db.Exec("INSERT INTO users(email,password,role) VALUES(?,?,'admin')", strings.ToLower(strings.TrimSpace(email)), hash)
	return err
}
func (s *server) session(r *http.Request) (user, string) {
	var u user
	cookie, err := r.Cookie("routa_session")
	if err != nil {
		return u, ""
	}
	err = s.db.QueryRow(`SELECT id,email,role FROM users JOIN sessions ON users.id=sessions.owner WHERE sessions.hash=? AND sessions.expires>unixepoch()`, digest(cookie.Value)).Scan(&u.ID, &u.Email, &u.Role)
	if err != nil || !allowed(u) {
		return user{}, ""
	}
	return u, cookie.Value
}

// device is how an account shows an address. Icon is empty for a desktop.
type device struct {
	Name string `json:"name"`
	Icon string `json:"icon"`
}

func (s *server) devices(owner int64) (map[string]device, error) {
	rows, err := s.db.Query("SELECT address,name,icon FROM devices WHERE owner=?", owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	devices := map[string]device{}
	for rows.Next() {
		var address string
		var d device
		if err = rows.Scan(&address, &d.Name, &d.Icon); err != nil {
			return nil, err
		}
		devices[address] = d
	}
	return devices, rows.Err()
}

// saveDevices changes only the devices it is given. One without a name or an
// icon goes back to being shown by its address.
func (s *server) saveDevices(w http.ResponseWriter, r *http.Request) {
	var devices map[string]device
	if !input(w, r, &devices) {
		return
	}
	for address, d := range devices {
		d.Name = strings.TrimSpace(d.Name)
		if address == "" || len(address) > 64 || utf8.RuneCountInString(d.Name) > 60 {
			http.Error(w, "Use a name of up to 60 characters", 400)
			return
		}
		switch d.Icon {
		case "desktop":
			d.Icon = ""
		case "", "laptop", "tablet", "phone":
		default:
			http.Error(w, "Unknown device icon", 400)
			return
		}
		devices[address] = d
	}
	tx, err := s.db.Begin()
	if err != nil {
		send(w, nil, err)
		return
	}
	defer tx.Rollback()
	owner := account(r).ID
	for address, d := range devices {
		if d == (device{}) {
			_, err = tx.Exec("DELETE FROM devices WHERE owner=? AND address=?", owner, address)
		} else {
			_, err = tx.Exec("INSERT INTO devices VALUES(?,?,?,?) ON CONFLICT DO UPDATE SET name=excluded.name,icon=excluded.icon", owner, address, d.Name, d.Icon)
		}
		if err != nil {
			send(w, nil, err)
			return
		}
	}
	send(w, true, tx.Commit())
}

func (s *server) authRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/session", func(w http.ResponseWriter, r *http.Request) {
		u, _ := s.session(r)
		s.authMu.Lock()
		setup := s.setup != ""
		s.authMu.Unlock()
		// With the session, so no page is drawn before the names are known.
		devices, err := s.devices(u.ID)
		send(w, map[string]any{"user": u, "setup": setup, "demo": s.demo, "devices": devices}, err)
	})
	mux.HandleFunc("PUT /api/devices", s.saveDevices)
	mux.HandleFunc("POST /api/logout", func(w http.ResponseWriter, r *http.Request) {
		_, raw := s.session(r)
		_, err := s.db.Exec("DELETE FROM sessions WHERE hash=?", digest(raw))
		http.SetCookie(w, &http.Cookie{Name: "routa_session", Path: "/", MaxAge: -1, HttpOnly: true})
		send(w, true, err)
	})
	mux.HandleFunc("POST /api/login", s.login)
	mux.HandleFunc("POST /api/register", s.login)
	mux.HandleFunc("GET /api/users", func(w http.ResponseWriter, r *http.Request) {
		rows, err := s.db.Query("SELECT id,email,role FROM users ORDER BY id")
		if err != nil {
			send(w, nil, err)
			return
		}
		defer rows.Close()
		users := []user{}
		for rows.Next() {
			var u user
			if err = rows.Scan(&u.ID, &u.Email, &u.Role); err != nil {
				send(w, nil, err)
				return
			}
			users = append(users, u)
		}
		send(w, users, rows.Err())
	})
	mux.HandleFunc("POST /api/users", func(w http.ResponseWriter, r *http.Request) {
		var v user
		if !input(w, r, &v) {
			return
		}
		if v.ID == account(r).ID || (!allowed(v) && v.Role != "disabled") {
			http.Error(w, "Invalid role change", 400)
			return
		}
		s.authMu.Lock()
		defer s.authMu.Unlock()
		if current, _ := s.session(r); current.Role != "admin" {
			http.Error(w, "Admin required", 403)
			return
		}
		tx, err := s.db.Begin()
		if err != nil {
			send(w, nil, err)
			return
		}
		defer tx.Rollback()
		_, err = tx.Exec("UPDATE users SET role=? WHERE id=?", v.Role, v.ID)
		if err == nil {
			_, err = tx.Exec("DELETE FROM sessions WHERE owner=?", v.ID)
		}
		if err == nil {
			_, err = tx.Exec("DELETE FROM tokens WHERE owner=?", v.ID)
		}
		if err == nil {
			err = tx.Commit()
		}
		send(w, true, err)
	})
	mux.HandleFunc("GET /api/tokens", func(w http.ResponseWriter, r *http.Request) {
		rows, err := s.db.Query("SELECT id,label,created,write_access FROM tokens WHERE owner=? ORDER BY created DESC", account(r).ID)
		if err != nil {
			send(w, nil, err)
			return
		}
		defer rows.Close()
		type info struct {
			ID, Created int64
			Label       string
			Write       bool
		}
		list := []info{}
		for rows.Next() {
			var v info
			if err = rows.Scan(&v.ID, &v.Label, &v.Created, &v.Write); err != nil {
				send(w, nil, err)
				return
			}
			list = append(list, v)
		}
		send(w, list, rows.Err())
	})
	mux.HandleFunc("POST /api/tokens", func(w http.ResponseWriter, r *http.Request) {
		var v struct {
			Label string
			Write bool
		}
		if !input(w, r, &v) {
			return
		}
		v.Label = strings.TrimSpace(v.Label)
		u := account(r)
		if v.Write && u.Role != "admin" {
			http.Error(w, "Admin required", 403)
			return
		}
		if len(v.Label) == 0 || len(v.Label) > 80 {
			http.Error(w, "Provide a name of up to 80 characters", 400)
			return
		}
		raw := "sbd_" + token()
		_, err := s.db.Exec("INSERT INTO tokens(owner,hash,label,created,write_access) VALUES(?,?,?,unixepoch(),?)", u.ID, digest(raw), v.Label, v.Write)
		send(w, map[string]string{"token": raw}, err)
	})
	mux.HandleFunc("DELETE /api/tokens/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
		_, err := s.db.Exec("DELETE FROM tokens WHERE id=? AND owner=?", id, account(r).ID)
		send(w, true, err)
	})
}

func (s *server) login(w http.ResponseWriter, r *http.Request) {
	if !s.loginLimit.Allow() {
		http.Error(w, "Too many attempts. Please try again shortly.", 429)
		return
	}
	var v struct{ Email, Password, Code string }
	if !input(w, r, &v) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(v.Email))
	addr, err := mail.ParseAddress(email)
	if err != nil || addr.Address != email || len(email) > 254 || len(v.Password) > 72 {
		http.Error(w, "Enter a valid email and password (up to 72 bytes)", 400)
		return
	}
	var u user
	if r.URL.Path == "/api/register" {
		if len(v.Password) < 10 {
			http.Error(w, "Use at least 10 characters", 400)
			return
		}
		hash, err := bcrypt.GenerateFromPassword([]byte(v.Password), bcrypt.DefaultCost)
		if err != nil {
			send(w, nil, err)
			return
		}
		s.authMu.Lock()
		defer s.authMu.Unlock()
		role := "pending"
		if s.setup != "" {
			if subtle.ConstantTimeCompare([]byte(v.Code), []byte(s.setup)) != 1 {
				http.Error(w, "Enter the setup code from the server log", 403)
				return
			}
			role = "admin"
		}
		result, err := s.db.Exec("INSERT INTO users(email,password,role) VALUES(?,?,?) ON CONFLICT(email) DO NOTHING", email, hash, role)
		if err != nil {
			send(w, nil, err)
			return
		}
		if rows, _ := result.RowsAffected(); rows == 0 {
			http.Error(w, "This email is already registered", 409)
			return
		}
		if role == "pending" {
			send(w, user{Role: "pending"}, nil)
			return
		}
		s.setup = ""
		u.ID, _ = result.LastInsertId()
		u.Email = email
		u.Role = role
	} else {
		var hash []byte
		err = s.db.QueryRow("SELECT id,email,password,role FROM users WHERE email=?", email).Scan(&u.ID, &u.Email, &hash, &u.Role)
		if err != nil || bcrypt.CompareHashAndPassword(hash, []byte(v.Password)) != nil {
			http.Error(w, "Incorrect email or password", 401)
			return
		}
		if !allowed(u) {
			http.Error(w, "Your account needs administrator approval.", 403)
			return
		}
	}
	raw := token()
	_, err = s.db.Exec("INSERT INTO sessions(hash,owner,expires) VALUES(?,?,unixepoch()+604800)", digest(raw), u.ID)
	if err != nil {
		send(w, nil, err)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "routa_session", Value: raw, Path: "/", HttpOnly: true, Secure: r.TLS != nil || os.Getenv("ROUTA_SECURE_COOKIES") == "1", SameSite: http.SameSiteLaxMode, MaxAge: 604800})
	send(w, u, nil)
}

func (s *server) protect(next http.Handler) http.Handler {
	safe := http.NewCrossOriginProtection().Handler(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		if r.URL.Path == "/healthz" {
			w.WriteHeader(204)
			return
		}
		if r.URL.Path == "/mcp" {
			s.external.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			if r.Method != "GET" && r.Method != "HEAD" && r.Header.Get("X-Routa") != "1" {
				http.Error(w, "Invalid request", 400)
				return
			}
			switch r.URL.Path {
			case "/api/session", "/api/register", "/api/login", "/api/logout":
			default:
				u, _ := s.session(r)
				if !allowed(u) {
					http.Error(w, "Please sign in", 401)
					return
				}
				if u.Role != "admin" && (r.URL.Path == "/api/users" || r.URL.Path == "/api/storage" || strings.HasPrefix(r.URL.Path, "/api/manage") || strings.HasSuffix(r.URL.Path, "/control")) {
					http.Error(w, "Admin required", 403)
					return
				}
				r = r.WithContext(context.WithValue(r.Context(), identityKey{}, u))
			}
		}
		safe.ServeHTTP(w, r)
	})
}
