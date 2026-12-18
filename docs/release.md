# 发版与 Changelog 规范

Pig 使用双语 `CHANGELOG.md`（英文）+ `CHANGELOG.zh-CN.md`（简体中文）作为所有版本更新说明的唯一事实来源，并由 GitHub Actions 在构建安装包前强制校验，自动渲染到 GitHub Release 页面。

## 文件与命令

| 位置 / 命令 | 职责 |
| --- | --- |
| `CHANGELOG.md` | 英文更新日志（Keep a Changelog 格式） |
| `CHANGELOG.zh-CN.md` | 简体中文更新日志（与英文版本章节 1:1 对应） |
| `bun run release:prepare <version>` | 同步 `package.json` 版本号，将 `[Unreleased]`（若为空则按上个 tag 起的 Conventional Commits 生成草稿）提升为 `## [<version>] - YYYY-MM-DD` 并更新对比链接 |
| `bun run release:notes <version> --check-package` | 校验 `package.json` 与双语 changelog 章节均存在且非空，并生成完整的双语 Release 正文 |
| `.github/workflows/release.yml` | 推送 `v*` tag 后触发：先运行 `prepare` 门禁，再构建 macOS / Windows 安装包并发布带双语更新说明的 GitHub Release |

## 升级版本 / 发版流程（Agent 与人工共用）

每次用户要求**升级版本**或**准备发版**时，按以下顺序执行，**不可漏掉双语 Changelog 或打 tag**：

1. **梳理变更**：运行 `git log --oneline <上一tag>..HEAD` 审视自上一版本以来的所有提交，合并同类增量提交，提炼成**面向用户**的条目（不要直接把开发态重构/杂项 commit 原样堆进日志）。
2. **准备版本号与双语 Changelog**：
   - 运行 `bun run release:prepare <version>`（或手动按 Keep a Changelog 格式更新 `package.json`、`CHANGELOG.md`、`CHANGELOG.zh-CN.md` 及底部 compare 链接）。
   - 确认中英文两个文件的 `## [<version>] - YYYY-MM-DD` 章节内容完整、语义一致、分类清晰（英文 `Added` / `Improved` / `Fixed`，中文 `新增` / `优化` / `修复`），并将 `## [Unreleased]` 清空留给下一版本。
3. **本地校验**：
   ```bash
   bun run release:notes <version> --check-package
   bun run typecheck
   bun run test
   ```
4. **提交与打 Tag**：
   - 将 `package.json`、`CHANGELOG.md`、`CHANGELOG.zh-CN.md` 合并提交：
     ```bash
     git commit -m "chore(release): set version to <version>"
     ```
   - 在该提交上打附注 tag：
     ```bash
     git tag -a v<version> -m "Release v<version>"
     ```
5. **推送触发 CI（需用户确认或明确指令）**：
   ```bash
   git push origin main
   git push origin v<version>
   ```

## CI 硬门禁与 Release 页面结构

推送 `v<version>` tag 后，`.github/workflows/release.yml` 会执行：

1. **`prepare` 门禁**（几秒内拦截错误，不浪费双平台构建时间）：
   - 校验 tag 符合 `v<semver>` 格式；
   - 运行 `bun scripts/release-notes.ts "$TAG" --check-package --repo "$GITHUB_REPOSITORY" --out release-notes.md`，要求 `package.json` 的 `version` 与 tag 严格一致，且 `CHANGELOG.md` 与 `CHANGELOG.zh-CN.md` 均包含对应版本的非空更新说明，任意缺失直接报错退出。
2. **`build-mac` / `build-win`**：并行构建 macOS（arm64 + x64 DMG）与 Windows（x64 + arm64 NSIS）。
3. **`publish`**：
   - 生成 `SHA256SUMS.txt`；
   - 将双语更新内容（`What's New` + `更新内容` + `Full Changelog`）放在顶部，下方附 `Downloads` 安装包清单与首次启动说明；
   - 若对应 tag 的 Release 已存在，重传附件并调用 `gh release edit --notes-file` 同步刷新正文。
