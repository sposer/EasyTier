# CI

[English](CI.md)

| 触发方式 | Core | GUI | Mobile |
| --- | --- | --- | --- |
| 目标为 `main`/`develop` 的 PR，或 push 到这两个分支 | Linux x64、Windows x64 的 Core/Web `cargo check` | Windows x64 前端构建和 Rust 检查 | Android ARM64 前端构建和 Rust 检查 |
| Push 到 `releases/**`，或手动触发 | Linux x64 musl 与 Windows x64 MSVC 二进制 | Windows x64 NSIS 安装程序 | Android arm64-v8a APK |

Test 运行 CI 脚本测试、fmt、clippy、Cargo.lock 检查、Linux x64 网络测试及 Windows x64 Web 测试。全量模式还逐个检查 `easytier` 的 feature，排除 `macos-ne`。

这些 workflow 跳过 draft PR。普通构建和 Rust 任务可因无关路径或重复内容而跳过。汇总检查为 `core-result`、`gui-result`、`mobile-result` 和 `test`。普通 push 不会取消全量构建。

PR 仅在前端、Core 配置源码、schema 或构建配置变化时构建 Web 前端。普通分支 push 仍构建 Web 前端。全量 Core 构建将前端产物交给 Linux 任务编译 `easytier-web-embed`。

## 手动发布

在同一个提交上运行 Core、GUI、Mobile，将三个成功的全量 run ID 和版本标签交给 Release。它在核验过的构建提交上创建发布草稿。两个 ZIP 均保留平台目录，内含 `easytier-core` 和 `easytier-cli`；Linux 另含内嵌前端的 Web 服务。Windows 安装程序和 Android APK 直接提供下载。`SHA256SUMS` 与 `manifest.json` 对应这四个包，构建时间取三个构建中最晚的更新时间。

Android 使用仓库内 Gradle 发布密钥库，无需额外仓库密钥；这不是 fork 独占的签名身份。

## 仅手动触发的工作流

在 `main` 上运行 Nightly，会补齐并等待 Core、GUI、Mobile、Test 的全量构建，失败后重试一次。另行运行 Nightly Release 才会发布当前 main 提交到滚动的 `nightly` 预发布版本，变更说明需要已发布的版本作为基线。Nightly Retry 接收首次失败的 main 手动构建 run ID。

Docker、Go、JavaScript Hosts、Nix 与 OHOS 同样只接受手动触发。
