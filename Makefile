.DEFAULT_GOAL := help
# Always address the local daemon, even when a remote context is selected.
unexport DOCKER_CONTEXT
export DOCKER_HOST := unix://$(if $(wildcard $(HOME)/.kiri/run/docker.sock),$(HOME)/.kiri/run/docker.sock,/var/run/docker.sock)
export BUILDX_CONFIG := $(CURDIR)/.local/docker-config/buildx
export BUILDX_BUILDER := default
export COMPOSE_DISABLE_ENV_FILE := 1
export DEV_PORT ?= $(if $(wildcard .git/objects),5173,)
export DEV_WEB_LOCK := $(shell cat web/package.json web/pnpm-*.yaml | cksum | cut -d' ' -f1)
export DEV_SERVER_REV := $(shell cksum < deploy/dev/server.py | cut -d' ' -f1)
export DEV_RUST_LOCK := $(shell cksum < Cargo.lock | cut -d' ' -f1)
IMAGE_KEY := $(shell cksum < deploy/dev/Dockerfile | cut -d' ' -f1)
export DEV_TOOLS := layernet-dev:tools-$(IMAGE_KEY)
export DEV_ET := layernet-dev:et-$(IMAGE_KEY)
export DEV_CHECK := layernet-dev:check-$(IMAGE_KEY)
export DEV_BROWSER := layernet-dev:browser-$(IMAGE_KEY)
export DEV_DRIVER := layernet-dev:driver-$(IMAGE_KEY)
BUILD := docker buildx build --builder default --load
# Sibling worktrees share an owner, separate clones do not.
override LAYERNET_OWNER := $(shell sh deploy/dev/resources.sh owner)
export LAYERNET_OWNER
.NOTPARALLEL:
.PHONY: help image-tools image-et image-check image-browser image-driver reset build
help:
	@printf '%s\n' \
	  'make dev                 启动或复用 Vite 和 Rust 开发服务' \
	  'make preview             在开发环境接入 8 个官方 ET 客户端' \
	  'make preview-lan / preview-vpn / preview-all   追加子网、VPN 或两者' \
	  'make traffic / traffic-stop    开关预览流量' \
	  'make status / logs / login     状态、开发日志、本机管理员凭据' \
	  'make docker-plan / docker-clean  预览或回收已失效的本仓库测试缓存和旧工具镜像' \
	  'make test-docker-cleanup     验证 Docker 回收范围和退出处理' \
	  'make stop / reset        停止保留数据 / 显式清空开发环境' \
	  'make capture-web / compare-web   采集或逐像素核对本地前端基准' \
	  'make bench-web           固定样本的前端性能测量' \
	  'make review-ui           在临时八节点容器中审查界面' \
	  'make test-architecture   检查 Rust 工作区的引擎依赖边界' \
	  'make check               TypeScript 与 Rust 静态检查' \
	  'make ci                  GitHub 同款基础检查，不启动 ET 或组网环境' \
	  'make package             构建并验证当前 Linux 架构的发布包，不上传' \
	  'make unit-web CASE=traffic / make unit-server CASE=名称   单文件或单个用例' \
	  'make bench-preview       隔离控制面大策略并发预览内存测量' \
	  'make bench-storage       双后端会话锁、采样写入、滚动总览对比' \
	  'make test-samples-scale  SQLite 512 节点流量查询测量' \
	  'make test-postgres       隔离 PostgreSQL 后端、流量与客户端联调，SCALE=1 增加规模测试' \
	  'make test-upgrade        从上一正式镜像原地升级，核对双后端迁移和 ET 重连' \
	  'make test-web / test-server / test-api / test-browser / test-client' \
	  'make test-direct / test-network / test-routes / test-forwarding / test-firewall' \
	  'make test-vpn / test-advanced / test-secure / test-nat / test-gateway / test-derp' \
	  'make check-push          检查待推送提交的空白错误和冲突标记' \
	  'make test-all            完整本地验收，仅明确要求或推送 v* 标签前执行' \
	  'make build               构建本地生产镜像，不推送'

.PHONY: check-push
PUSH_HEAD ?= HEAD
check-push:
	@set -eu; base="$(PUSH_BASE)"; \
	if [ -z "$$base" ]; then \
	  base=$$(git merge-base origin/main "$(PUSH_HEAD)" 2>/dev/null || git hash-object -t tree /dev/null); \
	fi; \
	git diff --check "$$base" "$(PUSH_HEAD)" --

.PHONY: docker-plan docker-clean docker-maintenance
docker-plan docker-clean docker-maintenance:
	@sh deploy/dev/resources.sh $(@:docker-%=%)

image-tools: IMAGE = $(DEV_TOOLS)
image-et: IMAGE = $(DEV_ET)
image-check: IMAGE = $(DEV_CHECK)
image-browser: IMAGE = $(DEV_BROWSER)
image-driver: IMAGE = $(DEV_DRIVER)
image-tools image-et image-check image-browser image-driver: docker-maintenance
	@docker image inspect "$(IMAGE)" >/dev/null 2>&1 || \
	  $(BUILD) --label org.layernet.owner=$(LAYERNET_OWNER) --label org.layernet.kind=tool \
	    --target $(@:image-%=%) -t "$(IMAGE)" -f deploy/dev/Dockerfile deploy/dev

build:
	@$(BUILD) -t layernet:local -f deploy/Dockerfile .

PROJECT := layernet-$(shell pwd -P | cksum | cut -d' ' -f1)
export DEV_SLOT ?= $(shell echo $(PROJECT) | cksum | awk '{print 100 + $$1 % 100}')
DC := docker compose -p $(PROJECT) --progress quiet -f deploy/dev/compose.yaml -f deploy/dev/preview.yaml
PREVIEW := $(DC) --profile preview
.PHONY: dev status logs login stop
dev: image-tools
	@$(DC) up -d --wait --wait-timeout 900 server web
	@$(DC) exec -T server python3 dev/seed.py gateway
	@addr=$$($(DC) port server 5173) && echo "http://$$addr/ · 本机查看密码请运行 make login"
status:
	@$(PREVIEW) ps -a
	@if $(DC) ps --status running --services | grep -qx server; then \
	  $(DC) exec -T server python3 dev/seed.py status; fi
logs:
	@$(DC) logs -f --tail=80 server web
login:
	@$(DC) exec -T server cat /data/admin
	@echo
stop:
	@$(PREVIEW) stop -t 12

NODES := atlas ceres lyra nova orion vega aero-gateway sol-gateway
SEED := $(PREVIEW) run --rm --no-deps -T seed
.PHONY: preview preview-all preview-vpn preview-lan traffic traffic-stop
preview: dev image-et
	@$(SEED) init
	@$(PREVIEW) up -d $(NODES)
	@$(DC) exec -T server python3 dev/seed.py wait

preview-lan: preview
	@$(PREVIEW) up -d target0 target1 target2 target3 target4

preview-vpn: preview
	@$(PREVIEW) up -d mobile laptop
	@set -e; for peer in mobile laptop; do \
	  $(DC) exec -T server python3 dev/seed.py $$peer | $(PREVIEW) exec -T $$peer python3 /devtools/peer.py vpn $$peer; \
	done

preview-all: preview-lan preview-vpn

traffic: preview
traffic traffic-stop:
	@set -e; for node in $(NODES); do \
	  $(PREVIEW) exec -T $$node python3 /devtools/peer.py traffic $(if $(filter traffic,$@),on,off); \
	done

reset:
	@test "$(CONFIRM)" = reset || { echo "将清空当前工作区开发库、密钥、ET 身份和缓存。确认后用 make reset CONFIRM=reset"; exit 2; }
	@$(PREVIEW) down --volumes

include deploy/dev/tests.mk
include deploy/release.mk
