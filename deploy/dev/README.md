# Container development

**English** · [简体中文](README.zh-CN.md)

Start with `make help` at the repository root. Install Git, GNU Make and local Docker with Compose and Buildx. The official ET 2.7.2 image targets Linux ARM64. Use a Linux ARM64 Docker engine with TUN and kernel WireGuard for the VPN demo. Make selects the local Kiri socket on macOS or `/var/run/docker.sock` on Linux and ignores remote contexts.

## From development to preview

`make dev` starts or reuses Vite and Rust Debug. First startup downloads images and locked dependencies and compiles Rust. Open the printed URL, normally [127.0.0.1:5173](http://127.0.0.1:5173/) in the main checkout. Run `make login` privately and keep credentials out of code, logs and chat.

`make preview` includes development startup. It imports the OrbitLab network once through the API and connects eight separate official clients. It checks readiness and online status only. Later runs preserve edits. A name conflict, deleted network or revoked node never triggers replacement or automatic authorization. Check `make status` and node details for offline peers.

| Command | Effect |
| --- | --- |
| `make preview-lan` | Add five subnet echo services, each at .9 in its subnet. |
| `make preview-vpn` | Add mobile and laptop WireGuard clients using the initial Aero-Gateway configuration. |
| `make preview-all` | Add both sets without traffic or acceptance tests. |
| `make traffic` / `make traffic-stop` | Start nodes and demo UDP traffic, or stop just the traffic. |
| `make status` / `make logs` | Inspect workspace services and ET enrollment, or follow frontend and backend logs. |
| `make stop` | Stop this project's services, nodes and terminals. Keep volumes. |
| `make build` | Build `layernet:local` without starting or pushing it. |

Workspace volumes hold identities, settings, SQLite and keys. If an older preview uses a different node inventory, `make preview` stops before enrolling clients. Use a fresh worktree for OrbitLab to keep the original data intact.

Demo traffic and WireGuard devices assume initial addresses and portals. Update them manually if these change. ET reconnects after a backend restart. Sign in again when in-memory sessions expire.

**`make reset CONFIRM=reset` destroys this workspace's development database, admin credentials, ET identities, configuration and caches.** Use only when deliberately discarding that data. Test volumes, legacy host `.local` files and production are separate.

### Docker cleanup

`make docker-plan` lists eligible resources. `make docker-clean` rechecks ownership and use before reclaiming them. Neither starts development services. Preparation checks once per Make invocation and warns if the Docker disk has less than 6 GiB free with existing tools. A cold build may fail. Active caches stay intact.

| Resource | Lifetime |
| --- | --- |
| Development | Keep all volumes and networks including credentials, identity, data and caches. Cleanup stops no containers. |
| Test caches | Per-worktree Cargo, target, pnpm, modules and dist volumes carry repository labels when created. Reclaim unreferenced volumes only after Git unregisters the worktree. |
| Tool images | Reuse the current recipe. Remove old repository tags only when no registered worktree or container needs them. |
| Temporary | Containers exit after the command. Per-run bridges and test or package images are cleaned on success or failure. Network suites share one build. Unused interrupted resources become eligible after 24 hours. |

Ownership labels, names and purposes must match. Stopped containers retain references. Skip automatic cleanup if Git inventory fails. Keep unlabeled legacy caches and explicit `make build` and `make test-lab-image` images. Check protections with `make test-docker-cleanup`.

### Demo topology

The demo includes a signaling-only Gateway, five subnet routes, two forwards, one enabled and one disabled firewall rule and two WireGuard portals. The touring and design teams use separate address pools. Both initially use Aero-Gateway. The touring team can also use Sol-Gateway. Reimport profiles after switching. `make preview-lan` adds five services and `make preview-vpn` adds both terminals. NAT testing is separate.

Traffic defaults off. `make traffic` rotates UDP transfers among eight virtual IPs. A transfer starts about every two seconds, lasts 5–10 seconds and varies in rate. Each node reshuffles after visiting all seven peers.

## Runtime boundaries

- Node.js 26.15.1, pnpm 12.30.1 and Vite HMR serve the frontend. Changes to Rust, migrations, manifests or OpenAPI trigger incremental compile and restart. Styles leave Cargo idle. Rerun `make dev` after lockfile or image changes without clearing caches.
- Development uses dedicated persistent data and production authentication rules. Vite shares the server namespace, binds only the frontend interface and proxies `/api` and events to loopback 18080. Only Vite publishes to host loopback. ET management and Gateway share TCP 22020 on the isolated interface. Initial startup configures signaling-only Gateway via API. Later runs keep saved choices. New previews enable TCP/UDP punching. Only ET nodes receive TUN and NET_ADMIN.
- Absolute paths isolate Compose projects. Moving the directory changes the name. Extra worktrees get dynamic ports. Override with `DEV_PORT=5180 make preview`. Demo ranges span `10.<DEV_SLOT>.0.0/24` through `10.<DEV_SLOT>.4.0/24`. Choose an unused `DEV_SLOT` (100–199) before initialization if needed. Keep variables consistent and use separate browser profiles to prevent cookie collisions.

## Verification

`make ci` reproduces GitHub checks for formatting, Clippy, Web tests and build, Rust unit tests, API and [release rules](../../docs/release.md). Browser, ET, privileged networking, benchmarks and PostgreSQL are separate. Choose the smallest relevant target. All use isolated data.

| Target | Scope |
| --- | --- |
| `make unit-web CASE=traffic` | One `web/tests/traffic.mjs` file |
| `make unit-server CASE=test_name` | Matching Rust cases. Verify the match count. |
| `make check` | TypeScript and Cargo checks |
| `make test-architecture` | [Engine boundaries](../../docs/architecture.md) from Cargo metadata. Included in server tests. |
| `make test-web` / `make test-server` | Frontend behavior, dependencies, components and OpenAPI, or Rust workspace tests |
| `make test-api` | Contract, control plane, settings, sampling, migration and import |
| `make test-postgres` | Temporary PostgreSQL 18.7, TLS, transactions, ET readback, traffic and independent restore |
| `make test-upgrade` | Recreate the previous release with the candidate image. Check both databases, reconnection and a new rollout. |
| `make bench-storage` | Compare session lock waits, writes and overview scrolling in the same lab. See [benchmarks](../../docs/storage.md#benchmarks). |
| `make test-samples-scale` / `make test-postgres SCALE=1` | Matched synthetic SQLite and PostgreSQL workloads. PostgreSQL scale mode skips recovery. |
| `make test-client` / `make test-browser` | Offline client integration or Chromium workflows |
| `make test-forwarding` / `make test-firewall` | Dedicated forwarding or firewall topology |
| `make test-direct` | Two official ET clients on an isolated bridge. Enrollment, reconnect, independent revocation, rotation and bulk import, no host ports. |
| `make capture-web` / `make compare-web` | Capture or compare screenshots and accessibility trees on fixed fixtures in one browser image. |
| `make bench-web` | 8, 64 and 512 simulated nodes. Measure navigation, input, previews, matrix, firewall, nested object ordering, canvas disposal and listeners. |
| `make review-ui` | Eight-node UI review. Set `LAYERNET_INTERACTIONS=1` for interactions or `LAYERNET_REDUCED_MOTION=1` for reduced motion. |
| `make test-network` | Eight nodes, subnets, forwarding, rules, VPN, recovery and bidirectional traffic |
| `make test-routes` / `test-vpn` / `test-advanced` / `test-secure` / `test-nat` / `test-gateway` / `test-derp` | [Individual network suites](../lab/README.md) |
| `make test-all` | Formatting, lint, unit tests, Web, API, clients, browsers, Release, upgrades, network suites and eight-node traffic chart. Excludes benchmarks, public networks and production. |

The PostgreSQL suite uses `postgres:18.7-trixie` on temporary storage with shared loopback only. Trust authentication stays inside that isolated environment. The app connects as a normal database owner. Only the test container stops on exit. Development, preview and SQLite do not require PostgreSQL. Scale and standalone PostgreSQL suites run separately from `test-all`.

A separate Compose project supplies temporary credentials and caches. No-TUN policies disable TUN, P2P, punching and automatic listeners. Browser and loopback clients have no external network. Only the short-lived network driver mounts the Docker socket to orchestrate sibling containers. Run trusted checkouts only. Reports go to `.local/docker-lab/`. Serialize suites that share subnets.

### Cross-version upgrades

`make test-upgrade` finds the nearest stable tag starting at HEAD's parent, skipping a pending release tag. Override with `make test-upgrade UPGRADE_FROM=v0.1.1`. Keep the tag and history locally. Missing baseline images are pulled by exact version from GHCR. The declared commit must match the tag. The candidate uses the workspace Release binary and production Dockerfile's `packaged` stage. The test checks distinct image IDs and migration versions even when binary versions match.

SQLite uses a temporary anonymous volume. PostgreSQL uses an isolated TLS cluster. The old image creates a network, nodes, Gateway, routes, forwards, firewall and VPN through the API. Two official ET clients stay running with a manual UDP peer on shared isolated loopback while the controller container is replaced. The test checks settings, history, VPN profiles, client files, direct links, samples, new changes and Docker health. It cleans up containers, volumes and candidate image. Real LAN, TUN and end-to-end VPN traffic remain separate.

### Frontend regression comparisons

[Architecture tests](../../web/tests/architecture.mjs) parse sources with locked TypeScript and check dependency direction, query keys and runtime cycles. Run `make unit-web CASE=architecture`. Engine field changes also need `make unit-web CASE=config-contract` and `make unit-web CASE=policy-drafts`.

Capture before editing with `make capture-web`. Existing images in `.local/web-baseline/ux-v1/` are preserved. The parent holds 400 older scenarios. The current set retains those and adds 44 operator workflows with accessibility trees. Select `WEB_CASE=workflow` or a subset like `WEB_CASE=firewall`. Run `make compare-web` afterward and inspect reported files in `differences/`. Use identical browsers, fonts, themes and synthetic data. The harness intercepts API calls and checks the overview before and after chart loading. Avoid concurrent rebuilds.

`make test-browser` compares preview and submission bodies, order and counts. It covers conflicts, progress, linked resources, history navigation, narrow cards and 512 targets. Use the `make review-ui` modes above for interactions and motion. Check submissions and readback separately from visual comparison.

Compare `make bench-web` medians in the same image and load without concurrent builds or browser jobs. `editor_ms` includes details, opening and automation waits. `editor_paint_ms` measures two frames after Configure. `refresh_ms` includes 500 ms SSE coalescing. Verify graph disposal and track listener and heap trends.

### Test limits

`make test-derp` uses an untrusted temporary certificate to check delivery, dialing, handshake failure, route display and direct links. Relay traffic requires a trusted certificate and a working relay.

`test_resources.py` covers binding, release, routes, rules and WireGuard export and revocation. `test_observe.py` covers migration locks. `test_loopback.py` replays three read-back configurations from two official clients using loopback TCP and KCP with allow, deny, recovery and an independent positive control. [Docker acceptance](../lab/README.md) covers ordinary TCP, separate TUN and kernel WireGuard. Public results cover only the tested path. Verify production deployment, remote management and cutover separately. `demo.mjs` creates `.local/eight.png` and `.local/eight-routes.png`. With `--chart` it waits for two consecutive sampled minutes, checks traffic and saves `.local/eight-connections.png`.

## Commit messages

Write subjects, bodies and trailers in English. Use `type(scope): summary`. Omit the scope for cross-module work. Use lowercase letters, digits and hyphens in scopes. Separate the body or trailers with a blank line.

```text
fix(topology): align gateway icons with the node list
test(upgrade): verify client reconnection after a Docker upgrade
chore(release): release v0.1.2
feat(api)!: require a network revision
```

See [AGENTS.md](../../AGENTS.md#commit-messages) for types and breaking changes. [commit-msg](../../.githooks/commit-msg) checks structure, spacing and ASCII. Authors verify the language. Apply the rules to merges and reverts. Enable both hooks together.

## Pre-push checks

Cloning does not activate [pre-push](../../.githooks/pre-push). Check for existing hooks before setting `git config --local core.hooksPath .githooks`. Verify with `git config --get core.hooksPath`.

Push only the current HEAD. Checks depend on the destination. Failures block the push. Deleted refs are skipped.

- Branches and non-release tags run only `make check-push` for whitespace and conflict markers without containers. Existing refs use the previous remote commit. New refs use the merge base with `origin/main` or the full snapshot if unavailable. Uncommitted changes are excluded.
- A destination under `refs/tags/v*` adds one `make test-all` even with a simultaneous branch push. HEAD and inputs are checked before and after. Push main separately and wait for CI before pushing a version tag.

Without hooks run the same checks in the target worktree. Use `make check-push PUSH_BASE=<old-remote-commit>` for existing refs and `make check-push` for new ones. Keep release inputs clean, run `make test-all` once and push the tag only on success.

## Native builds

Use `make build` for a production Docker image. Native binaries require Rust 1.95+, protoc, Node.js and pnpm. Browser tests use Node.js 24+ and Chrome. Build the frontend first for embedding. The repository includes Cargo.lock and pnpm-lock.yaml.

```sh
mkdir -p .local/tmp
export CARGO_HOME="$PWD/.local/cargo" TMPDIR="$PWD/.local/tmp"
export CARGO_NET_GIT_FETCH_WITH_CLI=true
pnpm --dir web install --frozen-lockfile --store-dir "$PWD/.local/web-tools/store"
pnpm --dir web run build
cargo build --locked -p layernet-server
cargo build --release --locked -p layernet-server
```

The server uses Rust, Tokio, Axum, SQLite or [PostgreSQL](../README.md#postgresql). The console uses React 19, TypeScript, Vite, Tailwind CSS, shadcn/ui (Base UI), Lucide and TanStack. See the [design system](../../web/DESIGN.md). ET dependencies pin commit 2d5d1c9e of [2.7.2](https://github.com/EasyTier/EasyTier/releases/tag/v2.7.2). See [scripts](../../scripts/README.md).
