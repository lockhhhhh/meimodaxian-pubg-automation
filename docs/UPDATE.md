# 在线更新与发布流程

## 1. 用户侧流程

1. 应用启动约 4 秒后在后台静默检查，此后每 6 小时再次检查；也可以在“更新日志”页点击“重新检查”。
2. 更新器并行请求 `assets/update-config.json` 中配置的 GitHub 镜像。直连地址为：
   `https://github.com/lockhhhhh/meimodaxian-pubg-automation/releases/latest/download/latest.json`
3. 发现语义化版本更高的清单后，界面显示新版本号、发布说明、安装包大小与来源线路，点击“下载更新”。
4. 下载按“清单命中的镜像 → 其余镜像 → GitHub 直连”的顺序尝试；单条线路返回非 2xx、超时或中断时自动切换下一条，进度条实时显示线路、百分比、已下载字节、速度与预计剩余时间。下载过程可取消，取消后不会留下半成品。
5. 下载完成后校验文件大小和 SHA-256；校验通过才写入 `pending.json` 和安装包缓存。点击“立即安装并重启”，经过明确的二次确认后，主进程再次校验本地文件，再以静默参数 `/S --updated --force-run` 启动 NSIS 安装器。
6. 安装器覆盖当前用户目录下的旧版本程序文件（默认 `%LOCALAPPDATA%\Programs\meimodaxian-pubg-automation`），完成后重新启动魅魔大仙并带上 `--updated` 参数。应用启动时显示“已更新至 vX.Y.Z”，随后清理旧安装包缓存。界面配置、日志、账号备注与自动化参数保存在用户数据目录，不随程序文件覆盖而丢失。

## 2. 实现与安全校验

| 模块 | 职责 |
| --- | --- |
| [electron/updater.cjs](../electron/updater.cjs) | 版本比较、清单校验、镜像并行探测、下载与回退、进度/取消、SHA-256、缓存、安装器启动与二次校验 |
| [electron/main.cjs](../electron/main.cjs) | 创建更新器、自动检查定时器、IPC 转发、安装启动时停止自动化工作进程并退出旧版本 |
| [electron/preload.cjs](../electron/preload.cjs) | 向渲染层暴露受限的 `getUpdateState / checkForUpdates / downloadUpdate / cancelUpdateDownload / installUpdate / onUpdateState` |
| [assets/update-config.json](../assets/update-config.json) | 发布仓库、清单直连地址、检查间隔与镜像线路 |
| [app.js](../app.js) / [index.html](../index.html) / [styles.css](../styles.css) | “更新日志”页的在线更新卡片、状态、版本徽章、发布说明、进度条、操作按钮与确认弹窗 |
| [scripts/make-release.cjs](../scripts/make-release.cjs) | 根据已构建的 NSIS 安装包生成 `dist/latest.json` 与 `dist/SHA256SUMS.txt` |
| [docs/github-release-workflow.yml](github-release-workflow.yml) | 可选的 GitHub Actions 发布工作流模板；复制到 `.github/workflows/release.yml` 并启用后，推送 `v*` 标签会在 Windows runner 上回归、构建 NSIS、生成清单并创建 GitHub Release |

校验规则：

- 清单必须来自 HTTPS（自动化测试仅允许回环地址），版本号为合法语义化版本；只有严格高于当前版本才会提示更新。
- 安装包名只允许单个 `.exe` 文件名，拒绝 `../`、斜杠、控制字符、超长名称；大小必须为 1 B–1.5 GiB。
- SHA-256 必须为 64 位十六进制；下载流式写盘时同步计数并限长，大小或摘要不匹配时删除临时文件并报错。
- 下载完成后的缓存记录与重启后的缓存复用都会重新校验名称/版本/大小；真正启动安装器前再次计算本地文件 SHA-256，发现被篡改则清空缓存并拒绝执行。
- 安装器由 `electron-updater` 生态的 electron-builder NSIS 生成；`--updated` 与 `--force-run` 是 electron-builder 安装脚本内建参数，不引入任意 `shell` 命令执行。
- 镜像前缀来自内置配置的固定 HTTPS 白名单，安装包下载地址直接来自已校验清单的官方 GitHub Release URL，不接受清单里的镜像前缀覆盖。
- 仓库当前为 private 时，GitHub Release 对未登录的客户端不可见，线上检查会失败。正式对外分发前须把仓库设为 public（或把 `repository` / `manifest` 换成一个公开的发布仓库）。应用内不打包任何 GitHub Token。

## 3. 发布一个新版本

以 `1.0.1` 为例：

1. 将 `package.json` 的 `version` 改为 `1.0.1`。
2. 同步版本展示：`app.js` 的 `APP_VERSION`、`index.html` 的 `#versionTag` / 更新页版本与变更记录、`tests/desktop-smoke.mjs` 等断言中的版本号。
3. 新建 `release-notes/1.0.1.md` 写发布说明（会转换为纯文本进入清单并用于 GitHub Release 正文）。
4. 本地完整回归并构建：

   ```powershell
   npm run test:all
   npm run dist
   node scripts/make-release.cjs
   ```

   产物位于 `dist/`：`MeimoDaxian-Setup-1.0.1.exe`、`MeimoDaxian-1.0.1-portable.exe`、`latest.json`、`SHA256SUMS.txt`。

5. 提交版本改动并推送到 GitHub：

   ```powershell
   git add -A
   git commit -m "release: v1.0.1"
   git push origin main
   ```

6. 保证仓库可见性与 Release 状态：

   - 仓库处于 public 状态，或使用公开镜像仓库；
   - Release 已正式发布（不是草稿，也不是预发布）；
   - `latest.json` 在 `releases/latest/download/latest.json` 可匿名访问；
   - 将 `assets/update-config.json` 的 `repository` 与 `manifest` 改成实际仓库地址后重新打包。

7. 使用本机已验证的构建产物发布（推荐，`v1.0.0` 与 `v1.0.1` 均采用的方式）：

   ```powershell
   gh release create v1.0.1 `
     dist/MeimoDaxian-Setup-1.0.1.exe `
     dist/latest.json `
     dist/SHA256SUMS.txt `
     --title "魅魔大仙 v1.0.1" `
     --notes-file release-notes/1.0.1.md `
     --target main
   ```

   首次发布后，在仓库仍是 private 的情况下匿名客户端读不到 Release；需要执行 `gh repo edit lockhhhhh/meimodaxian-pubg-automation --visibility public` 或在网页中改为 public。发布后可用 `curl -L https://github.com/lockhhhhh/meimodaxian-pubg-automation/releases/latest/download/latest.json` 验证匿名可达。

8. 可选：启用 GitHub Actions 自动发布。把 [docs/github-release-workflow.yml](github-release-workflow.yml) 复制到 `.github/workflows/release.yml`，用具备 `workflow` 权限的 GitHub 凭据或网页端提交。之后推送与 `package.json` 版本一致的标签即可触发：

   ```powershell
   git tag v1.0.1
   git push origin v1.0.1
   ```

   工作流会校验 `GITHUB_REF_NAME == v${package.json.version}`、运行回归、重新构建应用并创建 Release，上传安装包、`latest.json` 与 `SHA256SUMS.txt`。该工作流模板尚未在 GitHub 托管 runner 上实际执行，首次启用时建议在 Actions 页面确认结果；`v1.0.0` 与 `v1.0.1` 使用上一步的本机产物手工发布。

## 4. 本地验证

```powershell
npm run test:updater              # 更新器 11 项单元测试（无网络依赖）
npm run test:desktop:updater      # 真实 Electron + 本地三镜像 HTTP 端到端
```

桌面端测试使用 `MEIMO_UPDATE_TEST_ORIGIN=http://127.0.0.1:<port>` 将内置镜像前缀改写到本机测试服务，仍然验证原始 GitHub URL 的拼接方式；`MEIMO_UPDATE_DISABLE_AUTO=1` 仅用于隔离不涉及更新的旧桌面测试。
