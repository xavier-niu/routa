GO ?= go
DEMO_ADDR ?= 0.0.0.0:8080
DEMO_DATA ?= /tmp/routa-demo

.PHONY: build ui test demo demo-reset image

build: ui
	$(GO) build -o routa .

ui: web/node_modules/.package-lock.json
	cd web && npm run build

web/node_modules/.package-lock.json: web/package-lock.json
	cd web && npm ci --no-fund --no-audit

test: ui
	$(GO) vet ./...
	$(GO) test ./...

demo: ui
	mkdir -p -m 700 "$(DEMO_DATA)"
	umask 077 && $(GO) run . -demo -addr "$(DEMO_ADDR)" -db "$(DEMO_DATA)/history.db"

demo-reset:
	@test -n "$(DEMO_DATA)" && test "$(DEMO_DATA)" != "/"
	rm -f -- "$(DEMO_DATA)/history.db.demo-live" "$(DEMO_DATA)/history.db.demo-live-wal" "$(DEMO_DATA)/history.db.demo-live-shm"

image:
	docker build -t routa:latest .
