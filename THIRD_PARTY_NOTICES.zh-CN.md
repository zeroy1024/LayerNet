# LayerNet 第三方声明

[English](THIRD_PARTY_NOTICES.md) · **简体中文**

LayerNet 自有代码采用 [Apache License 2.0](LICENSE)。第三方代码及资源的版权归各自权利人所有，适用其原有许可。

## EasyTier

LayerNet 服务端链接了 EasyTier 项目的 `easytier-core` 和 `easytier-proto` 两个 Rust 库。两个库均来自 EasyTier 2.7.2，采用 GNU Lesser General Public License v3.0（LGPL-3.0）。

- 对应源码：[EasyTier/EasyTier，提交 `2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c`](https://github.com/EasyTier/EasyTier/tree/2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c)
- 许可全文：[GNU LGPL v3](licenses/LGPL-3.0.txt) 和其纳入的 [GNU GPL v3](licenses/GPL-3.0.txt)

可以修改上述库、将修改后的库与 LayerNet 重新链接，并为调试这些修改进行逆向工程。

### 重新构建

使用与发布产物匹配的 LayerNet 源码、构建脚本和锁文件。在 LayerNet 源码根目录操作，准备 Rust 1.95、protoc、Node.js 和 pnpm。原始版本可直接按以下步骤构建。

```sh
pnpm --dir web install --frozen-lockfile
pnpm --dir web run build
cargo build --release --locked -p layernet-server
```

要替换 EasyTier 库，在相邻目录 `../EasyTier` 中准备上述提交的完整源码并应用修改。在 LayerNet 根目录的 `Cargo.toml` 中，将 `[workspace.dependencies]` 下两个库的 `git` 和 `rev` 改为以下本地路径，保留所需功能开关。

```toml
easytier-core = { path = "../EasyTier/easytier-core", default-features = false, features = ["aes-gcm", "chacha20", "web-client"] }
easytier-proto = { path = "../EasyTier/easytier-proto", default-features = false, features = ["api"] }
```

完成前端构建后运行 `cargo build --release -p layernet-server`，让 Cargo 根据新的依赖路径更新锁文件并重新链接。可执行文件位于 `target/release/layernet-server`。

## 前端资源

[前端第三方声明](web/public/assets/third-party.html)收录 shadcn/ui、Radix Colors 的 MIT 许可，以及 Lucide 图标的 ISC 和 MIT 许可与版权声明。

## 分发说明

分发可执行文件或容器镜像时，请随附本声明、上述许可文本及适用的版权声明，并在下载处提供与该版本匹配的 LayerNet 和 EasyTier 对应源码、修改及构建材料。发布前还需按实际打包的依赖核对其他第三方许可。
