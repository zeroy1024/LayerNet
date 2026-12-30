# Test builds never read the running preview, its credentials or its work volumes.
export DEV_LAB := $(PROJECT)-test:et272
TEST := sh -euc '. ./deploy/dev/temporary.sh; run_test "$$@"' sh $(PROJECT)-test
TOOLS := $(TEST) tools
BROWSER := $(TEST) browser
NETWORK_CASES := test-direct test-routes test-vpn test-advanced test-secure test-nat test-gateway test-derp
.PHONY: check test-architecture unit-web unit-server test-web test-server test-api test-client test-browser test-all test-lint \
  test-deps test-dist test-debug test-release test-lab-image test-network test-forwarding test-firewall $(NETWORK_CASES)

test-deps: image-tools
	@$(TOOLS) pnpm --dir web install --frozen-lockfile --store-dir /cache/pnpm

check: test-deps
	@$(TOOLS) pnpm --dir web run typecheck
	@$(TOOLS) cargo check --locked --workspace

unit-web: test-deps
	@$(TOOLS) sh -ec 'case "$$1" in ""|*[!a-z0-9-]*) exit 2;; esac; node --test "web/tests/$$1.mjs"' sh "$(CASE)"

unit-server: image-tools
	@test -n "$(CASE)" || { echo "请指定 CASE=测试名"; exit 2; }
	@$(TOOLS) cargo test --workspace --locked -- "$(CASE)"

test-web: test-deps
	@$(TOOLS) node --test $(addprefix web/tests/,$(addsuffix .mjs,activity advanced-settings api-contract architecture config-contract connectivity control-trend data-boundaries derp gateway firewall forwarding navigation network-fields node-list node-removal policy-drafts publication-rules session traffic vpn))
	@$(TOOLS) node web/tests/ui-contract.mjs

test-architecture: image-tools
	@$(TOOLS) python3 -B -m scripts.tests.test_architecture

.PHONY: test-docker-cleanup
test-docker-cleanup: image-tools
	@$(TOOLS) sh scripts/tests/test_docker_cleanup.sh

test-server: test-architecture
	@$(TOOLS) cargo test --workspace --locked

test-lint: image-check
	@$(TEST) check cargo fmt --all --check
	@$(TEST) check cargo clippy --workspace --all-targets --locked -- -D warnings

test-dist: test-deps
	@$(TOOLS) pnpm --dir web run build

test-debug: image-tools
	@$(TOOLS) cargo build --locked -p layernet-server

test-release: test-dist release-binary

.PHONY: release-binary
release-binary: image-tools
	@$(TOOLS) cargo build --locked --release -p layernet-server

test-api: test-debug
	@$(TOOLS) sh -ec 'for case in contract control backup config samples migration; do python3 -m scripts.tests.test_$$case; done; python3 scripts/stage_et.py --self-test'

.PHONY: test-postgres test-samples-scale bench-preview bench-storage
bench-preview: test-debug
	@$(TOOLS) python3 -m scripts.tests.preview_bench

bench-storage: image-tools
	@bin=$$($(TOOLS) python3 -m scripts.tests.storage_bench) && \
	  sh deploy/dev/postgres.sh "$(PROJECT)-test_target" 0 "$$bin"

test-samples-scale: test-debug
	@$(TOOLS) python3 -m scripts.tests.test_samples --scale

test-postgres: test-debug image-browser
	@bin=$$($(TOOLS) python3 -m scripts.tests.storage_bench) && \
	  LINK_TEST="$$bin" sh deploy/dev/postgres.sh "$(PROJECT)-test_target" "$(SCALE)"

test-client: test-debug image-browser
	@$(BROWSER) sh -ec 'for case in smoke test_resources test_observe test_loopback test_link_quality; do python3 -m scripts.tests.$$case; done'

# A release tag may already point at HEAD. Start at its parent to find the previous stable tag.
test-upgrade: export UPGRADE_FROM ?= $(shell git describe --tags --abbrev=0 --match 'v[0-9]*' --exclude '*-*' HEAD^ 2>/dev/null)
.PHONY: test-upgrade
test-upgrade: test-release image-browser
	@set -eu; . ./deploy/dev/temporary.sh; temporary_image "$(PROJECT)-upgrade"; \
	  arch=$$($(TOOLS) dpkg --print-architecture); \
	  $(TOOLS) tar -cf - --transform="s|^target/release/|release/bin/$$arch/|" \
	    deploy/Dockerfile LICENSE THIRD_PARTY_NOTICES.md THIRD_PARTY_NOTICES.zh-CN.md \
	    licenses/GPL-3.0.txt licenses/LGPL-3.0.txt web/public/assets/third-party.html \
	    target/release/layernet-server | \
	    $(BUILD) $(TEMP_LABELS) --target packaged -t "$$resource" -f deploy/Dockerfile -; \
	  sh deploy/dev/upgrade.sh "$$resource"

.PHONY: capture-web compare-web bench-web
# PNGs stay in the current worktree, outside Git and the application bundle.
capture-web compare-web: test-dist image-browser
	@mkdir -p .local/web-baseline/ux-v1
	@$(TEST) -v "$(CURDIR)/.local/web-baseline/ux-v1:/work/visual" browser node web/tests/equivalence.mjs $@ "$(WEB_CASE)"

bench-web: test-dist image-browser
	@$(BROWSER) node web/tests/bench-web.mjs
	@$(BROWSER) node web/tests/bench-web-extra.mjs

.PHONY: review-ui
review-ui: test-dist test-debug image-browser
	@$(BROWSER) env LAYERNET_REDUCED_MOTION="$(LAYERNET_REDUCED_MOTION)" LAYERNET_INTERACTIONS="$(LAYERNET_INTERACTIONS)" python3 -B -m scripts.tests.lab --review

test-browser: test-dist test-debug image-browser
	@$(BROWSER) node web/tests/link-quality-ui.mjs
	@$(BROWSER) node web/tests/operator-flows.mjs
	@$(BROWSER) node web/tests/service-detail.mjs
	@$(BROWSER) node web/tests/access-check.mjs
	@$(BROWSER) node web/tests/deployment-progress.mjs
	@$(BROWSER) node web/tests/publication.mjs
	@$(BROWSER) node web/tests/publication-recovery.mjs
	@$(BROWSER) node web/tests/editor-lifetime.mjs
	@$(BROWSER) node web/tests/navigation-flow.mjs
	@$(BROWSER) node web/tests/list-history.mjs
	@$(BROWSER) node web/tests/compact-nodes.mjs
	@$(BROWSER) node web/tests/target-list.mjs
	@$(BROWSER) node web/tests/loading.mjs
	@$(BROWSER) node web/tests/system-commands.mjs
	@$(BROWSER) node web/tests/control-trend-ui.mjs
	@$(BROWSER) node web/tests/boundaries.mjs
	@$(BROWSER) node web/tests/routes.mjs
	@$(BROWSER) sh -ec 'for mode in BROWSER_ET RESOURCES SERVICE_BINDS OPS; do env LAYERNET_$$mode=1 node web/tests/smoke.mjs; done'

BUILD_LAB = $(TOOLS) tar -cf - -C /work/dev Dockerfile -C /work/target/release layernet-server | \
  $(BUILD) --target lab -t "$$DEV_LAB"
TEMP_LABELS = --label org.layernet.owner=$(LAYERNET_OWNER) --label org.layernet.kind=temporary

# An explicit build keeps its named image. Actual tests use a private tag.
test-lab-image: test-release image-driver
	@mkdir -p .local/docker-lab
	@$(BUILD_LAB) -

.PHONY: test-network-suite
test-network-suite test-network test-forwarding test-firewall $(NETWORK_CASES): test-release image-driver
	@mkdir -p .local/docker-lab
	@set -eu; . ./deploy/dev/temporary.sh; temporary_image "$(PROJECT)-test"; \
	  export DEV_LAB="$$resource"; \
	  $(BUILD_LAB) $(TEMP_LABELS) -; \
	  for item in $(if $(filter test-network-suite,$@),network $(NETWORK_CASES:test-%=%),$(@:test-%=%)); do \
	    case "$$item" in \
	      network) set -- scripts/network/docker_lab.py ;; \
	      forwarding|firewall) set -- scripts/network/docker_lab.py --case "$$item" ;; \
	      *) set -- "scripts/network/docker_$$item.py" ;; \
	    esac; \
	    $(TEST) driver python3 "$$@"; \
	  done

# Shared prerequisites run once. Build web assets before embedding the debug binary.
test-all: test-lint test-web test-dist test-server test-browser test-api test-release-tools test-client test-release test-upgrade test-network-suite
	@$(BROWSER) node web/tests/demo.mjs --release --chart --new-output
