# CI and releases

**English** · [简体中文](release.zh-CN.md)

[CI](../.github/workflows/ci.yml) uses read-only permissions. [Release](../.github/workflows/release.yml) processes newly created `v*` tags. Branch pushes, PRs and local packages do not publish images.

## Local checks

Run at the repository root using the [development prerequisites](../deploy/dev/README.md). Targets use isolated test volumes.

| Command | Checks |
| --- | --- |
| `make ci` | Formatting, Clippy, frontend tests, components, types, build, Rust tests, APIs, backup, migration and release rules |
| `make test-release-tools` | Project version, tags and channels |
| `make test-upgrade` | [Upgrade both databases](../deploy/dev/README.md#cross-version-upgrades) from the previous stable image. Included in pre-release `make test-all`. |
| `make package` | Native Linux archive, version, temporary login and embedded homepage |
| `make build` | Local source image for deployment or debugging |

Git ignores `release/`. To check an archive against its image, supply the actual version and architecture, e.g. `make verify-package RELEASE_TAG=v0.1.0 RELEASE_ARCH=arm64`. This checks the version, compares binary SHA-256 hashes and waits for `healthy` in an isolated container with a temporary database and custom HTTP port.

## First GitHub setup

1. Initialize a fresh repository without prior history. Use `main`, keep `.github/` and `.githooks/`, and [enable local hooks](../deploy/dev/README.md#pre-push-checks).
2. Allow the commit-pinned GitHub and Docker actions and hosted `ubuntu-24.04` and `ubuntu-24.04-arm` runners. After the first success consider requiring `LayerNet CI` on main.
3. Restrict creation, updates and deletion of `v*` tags to maintainers. Tags must reference main history. Only publication requests `contents: write` and `packages: write`. Use the supplied `GITHUB_TOKEN`.
4. Allow GHCR package creation and repository Actions write access to existing packages. Check visibility and anonymous read access for public images after publishing.

## CI triggers

Pushes and PRs to main run checks. Later PR commits cancel obsolete runs. With a known base, documentation and asset paths listed in the workflow still produce a check result but skip compilation. First pushes, unknown bases, OpenAPI changes and releases run the full baseline.

One cloud CI job reuses Rust outputs and frontend dependencies. Architecture-specific caches hold image layers and Cargo and pnpm downloads, excluding credentials, databases and build outputs. Browser, ET client, TUN, WireGuard, NAT and upgrade tests run locally in `make test-all`. Dependabot checks Actions, Cargo and frontend dependencies weekly. Keep both EasyTier libraries pinned together and verify upgrades separately.

## Publish a version

1. Update the workspace version in `Cargo.toml`, `web/package.json`, `docs/openapi.json` and `docs/openapi.zh-CN.json` without the `v` prefix. Update workspace entries in `Cargo.lock` and commit to main. Prereleases must match exactly too.
2. Push main separately and wait for CI on that commit. Create the tag there. Follow [pre-push checks](../deploy/dev/README.md#pre-push-checks). The hook runs lightweight checks and adds one `make test-all` for version tags. Run equivalent checks manually only if hooks are disabled. **The second command below publishes a real release.** Verify the repository and version first.

```sh
git tag -a v0.1.0 -m "LayerNet v0.1.0"
git push origin refs/tags/v0.1.0
```

3. The workflow checks the tag, main ancestry and versions, then runs CI on that commit. Both native architectures download identical CI web assets and build one Release binary each. Each verifies a temporary instance and image. After both pass, the publishing job extracts binaries, generates checksums, publishes the multi-architecture image, verifies its index, creates the GitHub Release and finally updates floating tags.

| Git tag | GitHub Release | GHCR tags |
| --- | --- | --- |
| `v0.1.0-alpha.1`, `v0.1.0-beta.1`, `v0.1.0-rc.1` | Prerelease | Exact only, e.g. `0.1.0-rc.1` |
| `v0.1.0` | Stable | `0.1.0` plus `0.1` and `latest` for the first stable release |
| `v0.1.2` after `v0.2.0` | Maintenance | `0.1.2` plus `0.1` if newest in series. Keep `latest`. |

Use three numeric components with an optional numbered prerelease suffix as above. Publish serially. Existing versions cannot be overwritten. After an interruption check the exact image, Release and aliases separately. Once a Release exists, use its recorded digest to repair missing aliases only. Never move the Git tag.

## Download and verify

Download `layernet-vX.Y.Z-linux-amd64.tar.gz` or `layernet-vX.Y.Z-linux-arm64.tar.gz` with `SHA256SUMS`. On Linux run `sha256sum --ignore-missing --check SHA256SUMS`. Archives include the binary, launch instructions, systemd sample, license and third-party notices.

Use lowercase `ghcr.io/<owner>/<repo>:<version>` without the leading `v`. Pin an exact tag or the published digest. Replace `image` in [Compose](../deploy/compose.yaml) or set `LAYERNET_IMAGE`. Preserve `./data`. Use [the build template](../deploy/compose.build.yaml) for source builds. [Back up](backup.md) before upgrades.

Review [third-party notices](../THIRD_PARTY_NOTICES.md) and provide corresponding source and build materials before public distribution.
