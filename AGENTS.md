# Working on LayerNet

Start with `make help` at the repository root and follow the [development guide](deploy/dev/README.md). Communicate in Simplified Chinese. Preserve business logic, validation and isolation boundaries.

## Documentation

Keep `AGENTS.md` in English only. For other project documentation, use English at the canonical path and Simplified Chinese in the adjacent `.zh-CN.md` file. Update both together, link to the other edition and keep navigation in the reader's language. Keep `docs/openapi.json` and `docs/openapi.zh-CN.json` structurally identical. Preserve upstream license texts.

## Commit messages

- Write the subject, body, and trailers in English only. Use plain ASCII punctuation. Keep a blank line between the subject and any body or trailers.
- Use `type(scope): summary` with a concise, imperative summary. Choose a lowercase module name such as `nodes`, `routing`, `firewall`, `vpn`, `topology`, `settings`, `gateway`, `storage`, or `docker`. For cross-module changes, use `web`, `server`, or omit the scope.
- Allowed types are `feat`, `fix`, `refactor`, `perf`, `style`, `docs`, `test`, `build`, `ci`, `chore`, and `revert`. Use `style` for formatting only.
- Use `chore(release): release v0.1.2` for a release, substituting the actual version. Mark breaking changes with `!` before the colon, as in `feat(api)!: require a network revision`. Explain the migration in English.
- Apply the same rules to merge and revert messages. Keep published history intact. See [commit checks](deploy/dev/README.md#commit-messages).

## Follow the current request

| Request | Default action |
| --- | --- |
| Advice, assessment or review | Read only. Do not start services or tests. |
| Code or feature change | Check `make status` and reuse existing services. Run `make dev` if needed. Verify only the affected behavior. |
| Preview | Run `make preview` to reuse or start development services and connect eight ET clients. Return the local URL and node status. Leave them running. |
| Demo traffic, LANs or VPN | Use `make traffic`, `make preview-lan` or `make preview-vpn` as needed. Use `make preview-all` for the complete topology. |
| Specific verification | Run only the requested case or suite, such as `make test-vpn`. For a generic test request choose the smallest relevant scope. |
| Explicit full acceptance | Run `make test-all` once for this request. |
| Commit, local merge or branch switch | No full acceptance or push authorization. |
| Authorized normal push | Run `make check-push` only. GitHub CI follows pushes to main and PR updates. |
| Authorized v* tag publication | Verify main CI for that commit first. Run the lightweight check and `make test-all` once on tag push. |

Stop on push check failure. Delegate to the project pre-push hook when enabled. Otherwise use the [manual equivalent](deploy/dev/README.md#pre-push-checks). Never duplicate the hook.

**Test instructions apply to this request only** unless the user explicitly makes them ongoing. Never infer standing instructions from earlier conversations, test runs or patch size. Retest individual failures first. Verify the exact revision on the next push. Tests do not authorize pushes, deployment or public network operations.

## Development and verification boundaries

- Run code, dependencies, builds, browser automation and ET integration in containers. Keep editing, Git, Make and Docker on the host. Use existing Make targets when available.
- Check text and documentation directly. Inspect relevant hot-reloaded areas for style changes. Prefer `make unit-web CASE=filename` or `make unit-server CASE=test_name` for logic. Static checks, module regressions, browser suites and real networks are optional unless requested.
- Development and preview exclude Release builds, acceptance scripts, communication matrices, specialist suites and full regressions. Preview establishes service availability and node enrollment only.
- Never automatically reset databases, reimport a network under the same name, rotate keys, clear volumes, stop another workspace or modify production nodes. Use `make reset CONFIRM=reset` only after the user explicitly requests this workspace reset and understands the impact.
- Require administrator login everywhere. HTTP defaults to loopback. The Docker image uses `0.0.0.0:18080` with port mappings controlling exposure. ET management and Gateway share one TCP port. The binary defaults to loopback. Configure non-loopback listeners explicitly and set the endpoint under System → Gateway before issuing credentials. Preserve mandatory encryption, per-node credentials and machine binding. Use dedicated development identities and isolated networks. Restrict no-TUN tests with temporary policies. Never bypass authentication. Keep credentials, enrollment addresses, WireGuard profiles and raw sensitive logs out of chats and commits.
- Before committing, summarize changes, actual verification and consequential gaps. Distinguish environment readiness, individual results and earlier runs from full acceptance.

## Feature ownership and navigation

- Each setting has one editor. Nodes own configuration, identity and lifecycle. Routes, services, firewall and VPN have dedicated pages. Do not duplicate their actions in node settings or menus.
- Link only to associated resources or necessary prerequisites. Carry network and object IDs. Filter or mark the destination. Hide empty relationships and use plain text for zero or unknown counts.
- Derive sources, override counts and filters from fields the form manages. Check both linked and unlinked objects. See [Page hierarchy](web/DESIGN.md#page-hierarchy).

## Information hierarchy and help

- Follow the [copy guidelines](web/DESIGN.md#information-hierarchy-and-help) for pages, drawers, dialogs and forms. Use object names and counts in headings. Keep values, states and actions in the body. Remove redundant instructions.
- Place definitions, behavior and inheritance rules beside the nearest heading or field. Use one `Header` help icon, `HelpTip` or `HelpLabel`. Reserve `note` for dynamic summaries and constraints. Preserve labels and `aria-describedby`.
- Put static formatting, ranges, separators and empty-value behavior in field help. Show actual errors, permissions, blockers, risks, pending changes and impact inline. Hide change notices when the original value returns.
- Review lists, details, create and edit forms together, including `FieldDescription`, paragraphs and conditional messages. Separate mixed copy and preserve data, empty states and required next actions.
- Support hover, keyboard focus and touch. Clicking a help icon must keep the tip open without changing a field or triggering row actions. Verify affected interactions using the test rules above.
