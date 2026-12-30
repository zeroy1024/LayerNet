# LayerNet third-party notices

**English** · [简体中文](THIRD_PARTY_NOTICES.zh-CN.md)

LayerNet code is licensed under the [Apache License 2.0](LICENSE). Third-party code and assets remain the property of their respective rights holders and retain their original licenses.

## EasyTier

The server links the `easytier-core` and `easytier-proto` Rust libraries from EasyTier 2.7.2 under the GNU Lesser General Public License v3.0 (LGPL-3.0).

- [Corresponding EasyTier source at `2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c`](https://github.com/EasyTier/EasyTier/tree/2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c)
- [GNU LGPL v3](licenses/LGPL-3.0.txt) and the incorporated [GNU GPL v3](licenses/GPL-3.0.txt)

You may modify these libraries, relink LayerNet with your modified libraries and reverse engineer the result to debug those modifications.

### Rebuild

Use the source, build scripts and lockfiles matching your distribution. With Rust 1.95, protoc, Node.js and pnpm, run these commands from the repository root for an unmodified build.

```sh
pnpm --dir web install --frozen-lockfile
pnpm --dir web run build
cargo build --release --locked -p layernet-server
```

To replace the libraries, put the full source at the commit above in `../EasyTier` and apply your changes. In the root `Cargo.toml` under `[workspace.dependencies]`, replace `git` and `rev` for both libraries with local paths and retain the required features.

```toml
easytier-core = { path = "../EasyTier/easytier-core", default-features = false, features = ["aes-gcm", "chacha20", "web-client"] }
easytier-proto = { path = "../EasyTier/easytier-proto", default-features = false, features = ["api"] }
```

After building the frontend, run `cargo build --release -p layernet-server` to update the lockfile for the new paths and relink. Find the executable at `target/release/layernet-server`.

## Frontend assets

The [frontend notices](web/public/assets/third-party.html) include MIT terms for shadcn/ui and Radix Colors and the ISC and MIT licenses and copyright notices for Lucide.

## Distribution

Include these notices, the licenses above and applicable copyright notices with binaries and images. Make matching LayerNet and EasyTier source, modifications and build materials available at the download location. Review other dependency licenses against the actual package before release.
