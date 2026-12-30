# LayerNet frontend design system

**English** · [简体中文](DESIGN.zh-CN.md)

[App](src/app/) owns entry points and event subscriptions. [Features](src/features/) contain pages, [API](src/api/) defines contracts, [queries](src/queries/) own caching and refresh, and [engine](src/lib/engine/) owns field definitions and inheritance. See [frontend boundaries](../docs/architecture.md#frontend-boundaries).

Import controls from [`@/components/ui`](src/components/ui.tsx). Keep the shadcn/ui `base-mira` registry source on each file's first line. Use its ToggleGroup, Toast, Spinner and Tooltip for segmented choices, notifications, loading and hints. Use `lucide-react` icons and Layers for the site mark.

Follow [components.json](components.json) on upgrades. Compare upstream with local icons, Chinese assistive copy, sizes and `data-slot`. Compose existing controls. Maintain common styles in [controls.css](src/components/ui/controls.css).

## Information hierarchy and help

Order heading items as name, count, help icon, then actions at the far end. Apply the same rules in lists, drawers, forms and dialogs. Keep current state, action availability and consequences visible without opening help.

| Treatment | Content | Examples |
| --- | --- | --- |
| Show directly | Values, counts, source, version, sync, unsaved changes, loading and empty states | Six expected receivers, advertisement unseen, no report |
| Show inline | Validation errors, current permissions, blockers, risks and impact | Overlap, clearing stops listening, removal dependency |
| Put in help | Format, ranges, separators, blank values, metrics, matching, terms, inheritance and source | VPN prefix limits, route formats and advertisement evidence |
| Remove | Repeated titles, button descriptions, click and expand instructions | Omit instructions to select an actionable link row |

Separate status from explanations. Use one icon at the smallest applicable scope. Put shared explanations on group headings. Explain in one or two sentences. Keep steps, links, code and copyable information in the body or action area.

Review initial, invalid, changed and reverted states in create and edit forms. Avoid repeated static rules beneath normal inputs. Short dynamic counts can end the label row. Show specific failures by the field. Keep change-dependent risk notices through preview and remove them on revert. A VPN rename alone needs no profile reimport warning.

### Placeholders

- Give a short example for names, addresses and formatted fields. Show valid numeric ranges for ports and MTU. Preserve prefilled and allocated values.
- Prefer the outcome of leaving a value empty for allocation, inheritance or unrestricted options. Keep rules, errors and risks accessible after typing.
- Icon filters name searchable content. Dropdown inputs use “Search…”. Preserve separate labels and accessible names. Check side-by-side fields on narrow screens.
- Omit placeholders for credentials, deletion or takeover confirmation, read-only fields, uploads and native date/time controls. Put the name to confirm in the label.

### Help components

- Use [Header](src/components/feature-header.tsx) `help` and reserve `note` for dynamic state or restrictions. Use `.help-caption` to place [HelpTip](src/components/ui/tooltip.tsx) outside the heading, preserving its accessible name and hierarchy.
- [HelpLabel](src/components/ui/field.tsx) uses `htmlFor`. Include `descriptionId` in `aria-describedby` alongside visible constraints and errors. Keep descriptions readable when closed. Place icons beside labels, switches, buttons and triggers without nesting controls. Use `HintTrigger` on values and `TooltipTrigger` on actions.
- Use a muted 14 px Lucide Info without fill or border, blue on hover or focus with visible focus outline. Targets measure 24 px on desktop and 32 px for coarse pointers. Hover or focus opens help. Clicking the icon keeps it open without triggering rows. Leave or blur closes. Escape closes help first. Tap to view, tap outside to dismiss.
- Check desktop and mobile for unintended overlays or edits, overflow, risks and errors. See [route interactions](tests/routes.mjs).

## Information architecture and navigation

A full-width desktop header sits above left navigation and main content. The sidebar starts expanded. Its persistent bottom control collapses to a 64 px rail with right-side hover and focus labels. Retain that choice on navigation. Scroll the menu separately when height is constrained.

[Navigation](src/lib/navigation.ts) supplies desktop and mobile with Overview, Nodes, Connections, Routes, Services, Firewall, VPN, Activity and Settings, plus global System at the bottom, network management and search. The top picker creates, imports and manages networks. Group tabs appear in the header. VPN has Networks and Gateways. A network name opens its devices. Ctrl/Command+K finds nodes, IPs, networks, subnets, rules and pages.

The header ends with global search, theme and sign out for every session. System → Control plane shows versions and endpoints with automatic updates and inline retry. Mark alerts on Activity and mobile More.

Show global health, process trends, management connections and configuration convergence. Use shared colors and compact lines. Break gaps and mark expired values unknown. Show controller alerts under Activity → System events separately from network events. Keep backup and recovery in Maintenance.

Refresh live values every five seconds. Aggregate the last hour in 30-second buckets and daily minute snapshots in five-minute buckets. Use mean CPU, last RSS and maximum API p95. Hover or tap shows a single line of time and value. Keep gaps separate. Label the actual time range down to seconds for short histories.

### Overview and topology

With networks present, open Overview. Desktop places topology and live throughput above events and node traffic. Narrow screens order throughput, topology, events, traffic. Events and Activity → All share the latest 300 entries newest first. View all opens filtering and search.

Show Needs attention on Overview and network events only for current offline nodes, failed synchronization and confirmed quality problems. Keep historical disconnects and recoveries in events. Prioritize gateways. Choose path direction by severity and affected-channel loss. Mark stale snapshots on read failure. Show only locatable counts when detail is missing.

The preview shows up to eight nodes and links to pending enrollment beside the legend. Deduplicate unordered pairs. A direct channel qualifies as direct. A forwarding route alone indicates relay. Separate offline from missing reports. Use backend pair colors and distinct counts for partial, degraded and critical. Only confirmed problems enter Needs attention.

Overview shows nodes and live links. Full topology adds enabled proxy subnets with solid gray lines and VPN networks with dotted cyan lines. Render a shared VPN once and link it to all associated enabled gateways. Resource edges carry no latency, traffic or connectivity counts. Share role icons and colors across node lists, topology, inspectors and usage tables.

Place gateways near resources. Sampling never rearranges nodes. Group by kind and gateway when crowded and show members in the inspector. On phones show branches after gateway focus. Selecting resources highlights owners and links to routes or VPN. Bottom-left toggles for proxy networks, VPN, latency and motion remember choices within the tab.

Both maps share focus and link details. Keep the preview legend visible. Reselect a node or select empty space to clear. Preserve focus when expanding or opening from node detail or traffic. Search the inspector by name or virtual IP. Show identity, traffic, peers, resources and always-visible connection details. Scroll the whole desktop inspector. On narrow layouts scroll the page to the inspector below the map.

Show one latency per related link when enabled. Avoid nodes, resources and other labels. Fall back below the peer IP or, on phones and previews, below the name. For direct links prefer the focused side's default channel, then an active channel, then the fastest. Use the reverse report only when necessary. Use reported path latency for relays and preserve unknowns. Hover shows direction and metrics. Select for per-direction and per-channel details.

### Traffic charts

Mirror areas about a centered zero with symmetric ticks. Blue send rises and green receive falls. Fade toward zero. Display positive magnitudes on axes and tooltips. Break gaps and preserve isolated points. Live rates use consecutive peer counter deltas. Minute charts and daily totals use adjacent stored minutes. Leave resets and gaps empty. For new networks show local measured rates in the 15-minute view until history exists. Network totals count interfaces at both ends and may differ from ISP billing.

Use local time. Align 15-minute, one-hour, six-hour and daily views to 5-minute, 15-minute, hourly and four-hour ticks. Use hours and minutes with Now fixed on the right. Reduce ticks when tight. Show seconds for precise samples and month/day across midnight. Always list blue send before green receive.

## Page information and actions

Use Overview to discover problems, then link statuses and search hits to lists or details. Require explicit edit or toggle actions. Prioritize decision fields in tables and keep explanations, detail and rare actions near the record.

| Page | Question | Information and actions |
| --- | --- | --- |
| Overview | Are nodes online, synced and carrying expected traffic? | Counts link to online, synced and pending filters. Traffic rows focus nodes in topology. |
| Networks and import | Which subnet and how much room? | Row opens overview. Online/total opens nodes. Compare capacity, allocation, online and resource counts. Review addresses, overrides and enabled resources before import. |
| Nodes | Which nodes need action or inherit settings? | Separate management from readback. Filter by name, IP, role or status. When pending, offer a shortcut to reserved addresses and rotation. Support bulk overrides. Explain existing direct and DERP links before revocation. Filter revoked nodes and reauthorize with new credentials. Offer retry and takeover in detail alerts. Show relevant resources and effective policies below. |
| Topology and matrix | Which pair is affected? | Inspect direct and relay paths and directional protocol, delay and loss. Rows are sources, columns targets. Search and sort one source's targets or filter to excessive loss. |
| Path analysis | Do directions differ? | Show route, next hop, cost and latency for both. Separate channel roles, continuous observation, delay, jitter, loss, traffic and UDP FEC. Inspect trends, switches and reconnects by protocol and direction. Swap endpoints and retain them in the URL. |
| Node traffic | How much and when? | Load only on selection. Choose the shortest preset covering available samples. Offer 15 minutes, 1, 6 and 24 hours. Use the same range and server clock for totals and charts. |
| Routes and services | Who handles the traffic and where? | Search by target IP and show related services. List listener, scope, target and links. Readback alone cannot prove reachability. |
| Firewall | What matches first and what is the fallback? | Compare order, endpoints, protocols, both ports, action, hits and status. Locate without reordering. Drag, arrow moves and toggles update one local draft for preview and publication. |
| VPN | Which gateway and how much capacity? | Manage associations on networks, devices in detail and shared listeners under Gateways. Show only current portal and device IP matches. Missing reports remain unknown. |
| Activity | What happened and has it recovered? | Filter events to all, alerts or operations and locate nodes. Compare and restore revisions after checking blockers, impact and diffs. System events are global. |
| Settings | Which nodes inherit these settings? | General owns IPv4 allocation, IPv6, TUN and MTU. Require IP when automatic allocation is off. Mesh manages peers and DERP. DNS manages domains and zones. Security covers encryption, relay permissions, identities and pins. Transport covers proxies, forwarding, resilience and resources. |
| DERP | Which endpoints go where? | Under Mesh filter and select map entries, review endpoints and instances. Confirm master and address switches separately. Distinguish readback, internal adapter and routes. |
| System | Is the controller healthy and backed up? | Fixed at the bottom. Control plane, account and security, appearance and maintenance own connections, sessions, theme and snapshots. |

Global search opens node details or highlights a VPN device inside its network. Preview classifies effective changes as patch, rebuild or unchanged, marking pending enrollment, offline and observation separately. Switching networks clears node and device focus.

## Page hierarchy

Give each setting one editor. Cross-link actual associations or required prerequisites only. Carry network context, filter or highlight the target and preserve complete firewall order. Render zero and unknown as text. Hide empty related sections.

Back restores search, filters, page and scroll. Keep current selections per network so deselected nodes stay cleared. Show visible and hidden counts with actions to review all or keep visible results only. Allow undo of batch inheritance reset and review exact overrides and impact before confirmation.

Network names open overview and nonempty counts open nodes. Node names open details. Configure opens the drawer. Count and filter overrides only for editable fields, including Settings summaries. Edit identity in node details. Link names from the access table.

Node detail links associated routes, forwards, rules and VPN gateways read-only, including disabled references. Show reception, exclusion, exit provider or consumer and SOCKS5 links only when effective. Focus the node on arrival.

Page matrix axes independently at 16 × 16 and target lists at 16. Separate reported routes from direct channels. A single hop alone is insufficient evidence. Use server quality. Show minimum measured delay and maximum loss by default. Allow default or active loss scopes. Preserve raw channel warnings below alert thresholds. Show active FEC over UDP count. Sort missing after measured and preserve zeros. Show both directions separately.

Service names open read-only details alongside explicit editing. Classify routes as advertised, unseen or unreported from current receiver evidence. Link actual nodes, rules, routes and VPN devices. Listener events filter by node ID and cannot establish access to an individual service.

Offer entry checks only for enabled services with a known virtual listener. Prefill its virtual IP, protocol and port. Ask for source. Run published-policy simulation on explicit request. Reload changed entries. Verify host access, backend ports and service reachability separately.

Routes has Subnet routes and Exit gateways. In creation and edit drawers search names or virtual IPs and remove selection tags. Count primary and backup usage separately. Set each consumer's priority for that gateway while preserving other exits' relative order.

Each tab has one resource table. Policy settings opens a drawer defaulting to network defaults. Search and switch by node name or virtual IP and allow inheritance reset. Publish only the current target. Confirm before abandoning unsaved edits. `receive` and `consumers` deep links select the node.

List enabled VPN return routes after manual subnets, one system-generated row per pool. Show associated gateway count, system-maintained reception and a dash for gateway sync. Read-only details link to the VPN network. Policy settings, editors and publisher-filtered lists contain only manual routes.

Subnet reception supports automatic, exclusions, selection and extra prefixes. Combine default exit provision and order in one draft. Each node can set a primary and backups.

Before deleting an offline node read the latest policy and list blockers with resource links. Disabled references count. Literal IP matches in services and rules do not block deletion. Block confirmation during checks, failure, version change or reconnection. Revalidate revision, connection and remaining settings on the server.

VPN network names open devices. Put toggles in Status and edit/delete under Actions. An enabled network with no gateways stays enabled with a pending association label. Preserve filters. Gateway, online and total counts are statistics only. Use `vpn_network` for deep links. Clear on network switch and offer a return for expired links.

Keep device management and network context on the device page. Support search, add, switch, toggle, profile, edit and delete. Locate by VPN network or direct gateway and device ID. Show ownership during edits and confirmation. Global search locates names and addresses.

### VPN, settings and secondary views

VPN → Gateways owns create, edit, enable and delete. Preview lists linked networks. In network forms use searchable multiple selection by gateway, node, address or port. Show up to two tags plus +N when closed. Show capacity, disabled status and usage locks when open. Tooltips show address and local reference count. Prevent removing gateways still in use. Keep choices local until preview and save. Detach only from the current network. In node details use the same icon, count, summary and arrow rows as subnets. Summarize gateways by name and state. Open a single network directly or select among several by name and subnet. Highlight devices using that gateway.

Networks and gateways support many-to-many association. Each device has one current portal. Suggest the first free IP and preserve it while disabled. Preview and publish gateway switches without changing IP. Wait for both gateways to sync before downloading and importing the current profile. Empty device routes inherit from the VPN network. Empty network defaults include the main subnet, this pool and enabled proxy advertisements. Firewall selectors accept pool CIDRs and device IPs.

Use line-style [Tabs](src/components/ui/tabs.tsx) for distinct views. Preserve Connections, Routes, Services, Firewall, Activity, Settings and System through URL `section` including activity filters `events`, `alerts` and `audit`. Reload, forward and back restore the panel. Render only the selected tab. Share styles in [navigation.css](src/components/ui/navigation.css).

Configure the advertised address, Gateway and traffic relay only under System → Gateway. Settings → Mesh and relays summarizes connectivity. Entry points shows manual peers and pinned keys directly. Links from dependencies locate the correct row. Access and security summarizes bindings.

Network, node and batch editors share five categories and field order. Show each applicable group directly. Place cross-page search and overrides beside the Settings title. Keep node drafts across tabs, preview together and link errors to their category.

Use Collapsible for supporting information such as the source routing table. Keep the firewall default in the rules toolbar with preview and confirmation. Open access checks centered on desktop and from the bottom on mobile. Simulate published rules, retain local drafts and explain the scope. Close before locating a matching rule or opening a prefilled rule drawer. Retain input on editor exit. Import follows selection, review and confirmation, allowing file replacement during review.

## Selection and search

Use [Select](https://ui.shadcn.com/docs/components/base/select) for fixed choices including protocol and inheritance, IPv4 inputs for listener addresses and [Combobox](https://ui.shadcn.com/docs/components/base/combobox) for searchable objects. Search networks by name or subnet and nodes by name or virtual IP. Compare objects by ID across refreshes.

Service targets accept manual addresses. Choosing a suggestion writes its IP. Blur and dismissal keep typed values. Validate before preview. Use InputGroup for list search.

Manage network-local static address objects under Firewall → Address objects. Support IPv4, ranges, CIDRs and acyclic nested objects. Mix with manual addresses or use `*` alone. Show matching nodes, VPN devices, subnets and gateways beneath source and destination. Stored addresses never follow device renumbering.

Allow multiple TCP, UDP and ICMP tags in fixed order. Hide removal on the last tag. Any and specific protocols are mutually exclusive. Any or ICMP clears and hides both ports. Access checks use two literal IPs, one protocol and real ports except ICMP. Preserve the five-tuple when creating rules.

Render menus through Portal. Share size, selection and focus in [choices.css](src/components/ui/choices.css). Test visible combobox, listbox and option controls. UI checks reject native selects and browser suggestion lists.

## Layout and theme

[palette.mjs](src/palette.mjs) derives light and dark scales from [Arco Design](https://arco.design/react/docs/palette), [Radix's 12 steps](https://www.radix-ui.com/colors/docs/palette-composition/understanding-the-scale) and relative luminance. Use steps 1–2 for backgrounds, 3–5 for controls and selection, 6–8 for borders and links, 9–10 for solids and hover, 11–12 for text. Both themes use blue 9 (`#165DFF`) for primary actions. Preserve white text contrast on hover.

Use neutral backgrounds, blue for primary actions, navigation and send, green for online and receive, teal for subnet gateways and blue for VPN gateways. Dotted VPN associations mix blue and teal. Use orange for warnings and red for errors. Reference semantic variables only. After palette changes run `node src/palette.mjs` inside the frontend container's `web` directory. Replace the generated top section of [tokens.css](src/tokens.css) and check scales, luminance order and contrast with `make unit-web CASE=ui-contract`.

[Entry styles](src/main.tsx) load preview, settings, control plane, nodes and global base styles before [workspace layout](src/app/workspace.css). Preserve order across chunks. Topology, connections, overview and resource tables retain separate entry points. Tailwind scans only `src/` and `index.html`, excluding old `dist/` builds and tests.

[tokens.css](src/tokens.css) defines primitives, semantic variables and responsive dimensions. [style.css](src/style.css) maps Tailwind spacing to `--s1` in 4 px steps. Use one inset per container and parent `gap` for siblings.

| Use | Variable | Desktop | Mobile |
| --- | --- | --- | --- |
| Page | `--gutter` | 32 px, shrinking | 16 or 12 px |
| Overlay | `--panel-inset` | 24 px | 16 px |
| Card | `--card-inset` | 16 px | 16 or 12 px |
| Group | `--group-space` | 16 px | 16 px |
| Label to field | `--field-space` | 8 px | 8 px |
| Primary control height | `--control-height` | 36 px | 44 px |

Center content to the right of the sidebar. Standard pages cap at 90rem, Settings and System at 60rem. Topology and matrix use the entire inset width.

Share group headings, dividers and rows across Settings and System. Align desktop labels and help left and values and controls right. Stack long fields on narrow screens. Place search and add beside the corresponding list title. Show pending count and validation in the batch bottom bar. Keep independent confirmations separate.

System uses three trend columns and two metric columns, one on phones. Show bottom save bars when Gateway or backup settings change. Theme segments apply immediately. Group backup creation, download and restore copies in snapshots.

Use [ScrollArea](src/components/ui/scroll-area.tsx) with 6 px overlay scrollbars in both directions. Show on scroll or hover, reserve no track space and retain native touch. Use `#page-viewport` for pages and `ScrollPanel` around overlay bodies, with fixed headers and actions. Attach refs for positioning, focus and scroll reads to the `viewport` element.

Body text is 14 px, section headings 15 px semibold and overlay titles 16 px. Use 13 px for field labels and table headers and 12–13 px for secondary text, units and time. Reserve shared `--caption-height` across adjacent fields. Use tabular numerals, right-align numeric columns and lighten units. Mark send and receive in ranking headers using chart colors.

Use subtle table heads and row dividers with 8 px vertical padding. Use outline icons for nodes, gateways and actions. Pair status text with symbols. Distinguish hover, batch selection and current inspection. Share `--paper` across desktop header, rail and body. Use `--rail` and `--rail-active` below on mobile. Labels, controls, menus and dialogs have 4, 6, 10 and 14 px radii. Reserve shadows for overlays and keep context visible through drawer scrims.

Show reversible status with switch and text once. Use [TableAction](src/components/table-action.tsx) for other operations. Blue means view, edit, configure or download. Red means stop exit, delete, detach or rotate. Neutral means sorting or more. Provide accessible names and hover/focus tooltips. Explain disabled actions inline. Preserve original values in clickable names, counts and statuses. Menus keep action text.

Use `destructive` at entry and confirmation for delete, remove, detach, revoke, rotate active credentials and disable exit. Use red text on pale red or a red icon with background on hover/focus. Keep dismiss, deselect and clear filters neutral.

Inputs and selections use `--field`, `--field-hover` and clear focus/open outlines. Single-select segments share a background with `--surface` and blue text for the active choice. Multiple selections have independent backgrounds and checks. Color entire route rows to associate checkboxes with subnets.

Use `--group-fill` for summaries and optional disclosure headings. Emphasize only the open heading. Use `--action-fill` for bottom bars with counts, errors and actions.

Follow the OS initially. Toggle light/dark in the header and restore system preference under System → Appearance. [use-theme.ts](src/hooks/use-theme.ts) persists and synchronizes tabs. Canvas charts read computed colors and redraw on changes.

## Overlays, forms and motion

Use [AlertDialog](https://ui.shadcn.com/docs/components/base/alert-dialog) for deletion and credential rotation, Dialog for short forms and Sheet for long forms and previews. Use SheetTrigger for persistent menus and [useOverlay](src/hooks/use-overlay.ts) for lazy editors. Keep targets through close and release drafts on Base UI `onOpenChangeComplete(false)`. Stale callbacks cannot affect a new window. Ignore outside interactions for 260 ms after opening and block accidental close during submission.

[motion.css](src/components/ui/motion.css) relies on [Base UI transition states](https://base-ui.com/react/handbook/animation). Animate panels and scrims separately without unmount timers. Disable CSS transitions and animations for reduced motion.

| Interaction | Token | Duration |
| --- | --- | --- |
| Hover and focus | `--motion-hover` | 120 ms |
| Checkbox and switch | `--motion-control` | 150 ms |
| Menu and segments | `--motion-menu` | 160 ms |
| Dialog, toast and disclosure | `--motion-dialog`, `--motion-toast`, `--motion-collapse` | 200 ms |
| Drawer and bottom sheet | `--motion-sheet` | 200 ms with 16 px travel |

Follow [Field composition](https://ui.shadcn.com/docs/components/base/field). Pair FieldLabel with controls and associate help and errors via `aria-describedby`. Use FieldError locally and Alert across fields or for server errors. Reuse [network fields](src/lib/network-fields.ts) for names, MTU and IPv4. The server validates finally.

### Actions and confirmation

| Action | Feedback |
| --- | --- |
| Preferences | Apply filters and appearance immediately without dialogs. |
| Ordinary configuration | Checkbox for pending choices. Gateway and schedule switches reflect drafts with bottom save. Save renames, ordinary backup policies and new disabled resources directly. Creating a backup needs no confirmation. |
| Operational change | [EnableSwitch](src/components/confirm-action.tsx) for routes, services, VPN, Magic DNS and DERP. Confirm either direction in one dialog showing target, change and impact. Preserve saved switch state on cancellation, check failure or submission failure. |
| Destructive | AlertDialog and red action for delete, revoke, rotate and detach. Confirm the name for network deletion and node takeover. Neutral cancel. |
| Complex | Review diffs and affected nodes in a Sheet for multiple fields, batch publication and history restore. Confirmation executes directly. |

Order reviews by target, changes, risk and business impact, then runtime changes. Use [review components](src/components/review.tsx), short current → target rows and separate lines for route or exit lists. Count advertisement receivers separately from nodes requiring updates. Show risks directly and block stale or failed previews.

Keep all details and complete lists visible in confirmations. Scroll long bodies with fixed cancel, back and final actions. Include affected nodes and cleanup choices in the exit-disable confirmation. Reevaluate when choices change. The drawer preview is final, without another dialog.

Confirm discard on accidental close or navigation. Firewall toggles and order share a local draft. Require publish or undo before separate edits, deletion or default policy changes. Keep published state, order and hits distinct from draft activation, deactivation and moves.

On conflict retain the original error and draft summary. Block stale submission. Offer read-only comparison and explicit discard before editing the latest network or node version.

After publication or restore, track affected nodes by target instance, revision and matching readback. Separate offline, failed and superseded states. Allow dismissal and reopening under Activity → Configuration history. Keep the last five targeted operations per network in memory until reload.

Use server state. Lock submission, retain errors and context, limit risk notices to relevant changes and never allow confirmation after preview failure. Saving and synchronization are separate.

Use a distinct publish button. [useReviewStep](src/hooks/use-review-step.ts) focuses the preview title, waits 500 ms before confirmation and suppresses local key repetition. Ignore stale results while loading, failed, outdated or submitting. Hold one-time enrollment URLs only in memory. Prevent accidental dismissal and warn before leaving.

## Narrow layouts

[records.css](src/components/ui/records.css) converts tables to labeled cards at 960 px and below. Set `data-label` on TableCell and `data-kind="title"` or `data-kind="actions"` on special columns. Allow two cards across at 680–960 px. Use `data-layout="ordered"` for single-column firewall dragging and `data-layout="matrix"` for contained scrolling. At 760 px and below keep selection, node identity, status, address, source and actions visible. Expand references and direct counts on demand. Pending nodes keep reserved IP and credential operations.

At 760 px and below use bottom navigation and More, bottom-aligned short dialogs and full-width long forms. Scroll `.body-fields` independently with visible header and actions. Share page tabs across devices, using equal widths on phones. Keep disabled reasons visible.

## Verification

Follow [project guidance](../AGENTS.md). Inspect style changes on `make dev` and real topology with `make preview`. For a single logic file use e.g. `make unit-web CASE=connectivity`. Run `make test-web` or `make test-browser` only when their scope is needed.

[Capture and compare](../deploy/dev/README.md#frontend-regression-comparisons) fixed screenshots and accessibility trees with `make capture-web` and `make compare-web`. Capture chart loading and completion separately. Keep one-time credentials outside static screenshot fixtures.

### Optional UI review

Run these commands at the repository root as needed. They use a temporary database and eight official ET clients in a loopback-only test container. Read temporary admin credentials from a private file and pass via standard input. After login the browser sends only GET requests to the test controller. Simulate failures and submission responses.

```sh
make review-ui
make review-ui LAYERNET_REDUCED_MOTION=1
make review-ui LAYERNET_INTERACTIONS=1
```

The first two review normal and reduced motion across login, both themes and desktop, tablet and phone layouts. The third checks keyboard, repeated clicks, slow requests, retry and navigation. Use `make test-browser` for actual login and configuration writes against an isolated database.
