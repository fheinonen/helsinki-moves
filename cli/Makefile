SHELL := /bin/sh

GO ?= go
GOFILES := $(shell find . -type f -name '*.go' | sort)

.PHONY: ci fmt-check vet test build

ci: fmt-check vet test build

fmt-check:
	@files="$$(gofmt -s -l $(GOFILES))"; \
	if [ -n "$$files" ]; then \
		printf '%s\n' "$$files"; \
		exit 1; \
	fi

vet:
	@$(GO) vet ./...

COVER_PKGS := ./internal/api,./internal/app,./internal/args,./internal/departures,./internal/format
MIN_COVERAGE ?= 82.0

test:
	@tmp="$$(mktemp)"; \
	cover="$$(mktemp)"; \
	status=0; \
	if $(GO) test -race -count=1 -coverpkg=$(COVER_PKGS) -coverprofile="$$cover" ./... >"$$tmp" 2>&1; then \
		grep -Ev '^(ok|\?|PASS|=== RUN|--- PASS|--- SKIP|coverage:)' "$$tmp" || true; \
		total="$$($(GO) tool cover -func="$$cover" | awk '/^total:/ { gsub(/%/, "", $$3); print $$3 }')"; \
		if ! awk -v actual="$$total" -v floor="$(MIN_COVERAGE)" 'BEGIN { exit (actual + 0 >= floor + 0 ? 0 : 1) }'; then \
			printf 'CLI coverage %s%% is below floor %s%%\n' "$$total" "$(MIN_COVERAGE)" >&2; \
			status=1; \
		fi; \
	else \
		status=$$?; \
		grep -Ev '^(ok|\?|PASS|=== RUN|--- PASS|--- SKIP|coverage:)' "$$tmp" || true; \
	fi; \
	rm -f "$$tmp" "$$cover"; \
	exit $$status

build:
	@tmpdir="$$(mktemp -d)"; \
	status=0; \
	$(GO) build -o "$$tmpdir/hm" ./cmd/hm || status=$$?; \
	rm -rf "$$tmpdir"; \
	exit $$status
