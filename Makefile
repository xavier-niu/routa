GO ?= go
DEMO_ADDR ?= 0.0.0.0:8080
DEMO_DATA ?= /tmp/singboxd-demo

.PHONY: build ui test demo demo-reset image

build: ui
	$(GO) build -o singboxd .

ui: web/node_modules/.package-lock.json
	cd web && npm run build

web/node_modules/.package-lock.json: web/package-lock.json
	cd web && npm ci --no-fund --no-audit

test: ui
	$(GO) vet ./...
	$(GO) test ./...

demo: ui
	mkdir -p "$(DEMO_DATA)"
	$(GO) run . -demo -addr "$(DEMO_ADDR)" -db "$(DEMO_DATA)/history.db"

demo-reset:
	@test -n "$(DEMO_DATA)" && test "$(DEMO_DATA)" != "/"
	rm -f -- "$(DEMO_DATA)/history.db.demo" "$(DEMO_DATA)/history.db.demo-wal" "$(DEMO_DATA)/history.db.demo-shm"

image:
	docker build -t singboxd:latest .
