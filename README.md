# 魅魔大仙 · PUBG AUTOMATION v1.0.1

基于两张参考截图复刻并扩展的 **Windows 原生桌面 GUI**，左上角品牌为 **魅魔大仙**。本版包含九页界面、真实的 PUBG 外部自动化链路，以及带镜像测速、断线换线、SHA-256 校验和静默覆盖安装的**在线更新中心**。`v1.0.1` 修复了真实 PUBG 中文大厅中误点顶部“开始游戏”导航、导致一直卡住不进匹配的问题。

- 统一版本：`v1.0.1`（界面、包元数据、安装包、更新日志、测试断言均为 `1.0.1`）
- 左侧底栏：已移除“授权有效”卡片，保持留白
- 运行框架：Electron `45.8.2`（Windows x64）
- 基准界面：`840 × 560` 无边框窗口，可拖动、最小化、最大化与等比缩放

![v1.0.1 控制台](previews/packaged-control.png)

## 直接使用（Windows x64）

### 推荐：一键安装版

**→ [下载 MeimoDaxian-Setup-1.0.1.exe](dist/MeimoDaxian-Setup-1.0.1.exe)**（116.39 MiB）

- 当前用户级 NSIS 安装包，默认安装到 `%LOCALAPPDATA%\Programs\meimodaxian-pubg-automation`，无需管理员权限。
- 自动创建桌面与开始菜单快捷方式 `魅魔大仙`，安装完成后自动运行；可在“设置 → 应用”中卸载，卸载默认保留界面配置与自动化设置。
- 安装包未配置商业代码签名，Windows SmartScreen 可能提示“未知发布者”；点击“更多信息 → 仍要运行”即可。

### 备选：单文件便携版

**→ [下载 MeimoDaxian-1.0.1-portable.exe](dist/MeimoDaxian-1.0.1-portable.exe)**（105.75 MiB）

- 无需安装、无需管理员权限；首次启动会解压到系统临时目录，通常数秒内出现窗口。
- 便携版同样可以检查更新、下载并校验新版；执行安装时会转入当前用户级安装版，后续更新即可静默覆盖安装。
- 退出时点击右上角 `×`，在确认框中选择“退出程序”。选择“隐藏到托盘”后可从托盘图标恢复。

### 自动刷经验 / BP 使用步骤

1. 正常启动 PUBG，登录并停留在**游戏大厅**；建议先使用“无边框窗口”模式并保持简体中文界面。
2. 打开魅魔大仙控制台，点击“启动 F10”或按全局热键 `F10`。引擎会持续探测 `TslGame.exe`，连接成功后控制台“游戏画面”显示实时采集预览，底部状态变为运行状态。
3. 引擎进入自动循环，直到按 `F9` 或点击“停止”：

| 识别状态 | 动作 |
| --- | --- |
| 大厅 `lobby` | **只在下半屏**查找“开始 / 开始游戏 / 开始匹配 / 寻找对局 / 准备”等文字，并优先点击屏幕纵向位置最低的候选（左下角“F 开始 / 按 F 开始 / 开始”）；顶部导航“开始游戏”不参与点击，下半屏没有可用按钮时本帧跳过并告警。 |
| 匹配队列 `queue` | 查找“接受 / 确认 / 进入游戏 / 准备”等文字并点击，自动接受对局。 |
| 载入 / 航班 `plane` | 最多两次发送 `F` 键跳伞 / 离开飞机。 |
| 对局中 `ingame` | 每约 9 秒发送一次 `W` 前进并配合 `Space` 跳跃，作为防挂机巡检。 |
| 结算 `result` | 连续两帧识别稳定后，从可见文本读取 BP、通行证经验、生存经验、当前等级、击杀、伤害；点击“返回大厅 / 再来一局 / 继续 / 确认 / 返回”等按钮，随后回到大厅继续下一局。 |

4. 统计区显示运行时长、完成局数、获得 BP、通行证经验、生存经验、当前等级、击杀、伤害；识别不到的数值不会编造或累加。运行日志记录进程连接、OCR 状态变化、每次输入动作及异常重试。

## 在线更新中心

入口在侧栏“更新日志”页顶部。应用启动约 4 秒后后台检查一次，此后每 6 小时复查；也可以点击“检查更新 / 重新检查”。

1. **并行择优**：同时请求内置的 GitHub 镜像线路，采用最先成功返回且通过校验的 `latest.json`。
2. **发现新版**：只有远端语义化版本严格高于 `1.0.1` 才提示；卡片显示新版本号、发布说明、安装包大小、命中线路与“下载更新”按钮；也可以选择“跳过此版本”。
3. **下载与回退**：从清单命中的线路开始，失败、超时或中断后自动切换其余镜像与 GitHub 直连；进度条实时显示线路、百分比、已下载字节、速度与剩余时间，支持取消且不保留残留临时文件。
4. **校验与缓存**：下载完成后校验文件大小与 SHA-256，通过后才写入待安装缓存；重启后复用缓存前会重新校验，真正启动安装器前再次校验本地文件。
5. **确认并安装**：点击“立即安装并重启”，在二次确认框中确认后，主进程先停止自动化工作进程，再以静默参数 `/S --updated --force-run` 启动 NSIS 安装器。
6. **覆盖并重启**：安装器覆盖当前用户目录下的旧版本程序文件，随后自动重新启动魅魔大仙并带上 `--updated` 参数；新版本启动后提示“已更新至 vX.Y.Z”，并清理旧安装包缓存。界面配置、日志、账号备注与自动化参数保存在用户数据目录，不随程序文件覆盖而丢失。

实现与发布说明见 [docs/UPDATE.md](docs/UPDATE.md)。默认发布仓库配置在 [assets/update-config.json](assets/update-config.json)，当前为 `lockhhhhh/meimodaxian-pubg-automation`。

> **上线状态（已发布）**：源码与 `v1.0.1` Release 已推送到公开仓库 [lockhhhhh/meimodaxian-pubg-automation](https://github.com/lockhhhhh/meimodaxian-pubg-automation)，最新发布页为 [Releases · v1.0.1](https://github.com/lockhhhhh/meimodaxian-pubg-automation/releases/tag/v1.0.1)，已上传安装包、便携版、`latest.json` 与 `SHA256SUMS.txt`。公网清单 `releases/latest/download/latest.json` 经直连与 GH Proxy 均返回 HTTP 200，1,473 字节、SHA-256 `e7ad0224…ff77`；真实更新器以 `1.0.0` 向公网检查成功发现 `1.0.1`，从 GH Proxy 镜像完整下载 122,042,893 字节安装包并通过 SHA-256 校验。本地多镜像 HTTP 服务完成检查 → 选择线路 → 断线回退 → 下载 → 校验 → 缓存复用 → 确认安装 → IPC 退出的端到端验证；真实 NSIS 安装包在临时目录静默安装成功，安装后的 EXE 通过 7 项冒烟检查。

## 连接机制与边界

- **进程连接**：PowerShell 工作进程 [automation/pubg-worker.ps1](automation/pubg-worker.ps1) 通过系统进程 API 查找 `TslGame.exe`，获取 PID、可执行路径、主窗口句柄、窗口标题与客户区尺寸；游戏退出后自动回到“搜索进程”，游戏重启后重新连接。附带列出 `BEService / BattlEye / TslGame_BE` 等关联进程名称仅用于诊断展示，不尝试访问或干预它们。
- **画面读取**：使用 Windows GDI 截取游戏客户区并送入系统自带 `Windows.Media.Ocr` 识别文字；不读取或修改游戏内存、不注入 DLL、不修改游戏文件、不拦截或伪造网络包。
- **动作执行**：通过 Win32 `SendInput` 移动真实鼠标、点击 OCR 找到的文字中心、发送键盘 `F` / `W` / `Space`。执行前会恢复并前置游戏窗口；不要最小化、遮挡游戏窗口或锁定桌面，否则截屏与输入会失败或命中错误窗口。
- **识别适配**：状态机关键词按简体中文界面编写，OCR 与坐标点击对界面文案、窗口比例和 HUD 布局敏感；首次实机使用建议在训练场或大厅逐步观察日志，必要时按实际客户端版本调整 [electron/pubg-state-machine.cjs](electron/pubg-state-machine.cjs) 中的关键词与按钮选择规则。此版本未对不同地区、不同语言、不同分辨率逐一手工校准。
- **没有包含**：内存改奖、数据包改奖、反作弊绕过、隐身/反检测、自动瞄准或透视。这里做的是外部界面级自动化（RPA），实际收益与稳定性取决于游戏客户端当前界面和反作弊策略，无法承诺零检测或 100% 识别。本项目未在真实 PUBG 对局中完成收益实测；本机探测到 `TslGame.exe` 数量为 0，验证使用了名称与窗口尺寸一致的测试桩进程。
- **仍是本地界面的部分**：细节设置中的地图、队伍、视角等选项是本地保存的偏好；自动换号的轮换逻辑、定时关机、待机局数、定时补给、通知设置、公告等是界面功能，不会登录或切换真实游戏账号，也不会直接改变 PUBG 客户端设置。实际自动化由控制台启停与引擎状态机执行。

## 桌面端与界面功能

| 页面 | 内容 |
| --- | --- |
| 控制台 | 参考图复刻并升级：自动连接 PUBG 进程、实时游戏画面预览、运行状态、计时、8 项统计、实时运行日志与清空。 |
| 细节设置 | 参考图复刻：普通/竞技/街机/本地坐标模式切换、地图与对局下拉、高级功能开关、二级密码显隐、定时关机、定时补给、待机局数。 |
| 按键设置 | 全局热键录制（支持组合键、冲突自动交换、Esc 取消）、操作键位参考、恢复默认。 |
| 通知设置 | 通知渠道、提示音音量、免打扰时段、事件开关、测试通知与预览、恢复默认。 |
| 公告活动 | 分类筛选、公告卡片、详情弹窗、Esc 关闭。 |
| 更新日志 | v1.0.1 修复记录、v1.0.0 历史版本与完整在线更新中心（检查、更新说明、下载进度、取消、跳过、立即安装确认、错误重试）。 |
| 自动换号 | 本地账号轮换列表、切换、新增/移除、轮换开关与间隔、策略选择、操作日志。 |
| 工具操作 | 导出/导入配置、导出运行日志、热键自检、截图测试、重置界面配置。 |
| 外观设置 | 5 套强调色、3 种背景基调、2 种圆角风格、动效开关、实时预览、保存外观。 |

桌面端保留无边框可拖动顶栏、最小化/最大化/还原、关闭确认、系统托盘、单实例唤起、原生文件对话框、Windows 系统通知、本地持久化。全局热键：`F10` 启动、`F9` 停止、`F8` 一键补给、`F7` 截图测试、`F6` 显示/隐藏面板、`F5` 切换本地账号。按键录制期间会暂停全局热键注册；如系统或其他程序占用了某个按键，会记录日志并自动换用备用组合，避免注册失败导致崩溃。

## 开发、测试与构建

环境要求：Windows x64、Node.js 22+、npm。Windows OCR 需要系统“中文（简体）”OCR 语言能力；在线构建首次会下载 Electron 与 NSIS 工具缓存。

```powershell
npm install                         # 已安装 Electron 45.8.2 / electron-builder 26.18.0 时可直接复用
npm start                           # 以真实 Electron 窗口运行源码
npm run test:all                    # 浏览器 + 引擎 + 合成游戏全链路 + 更新器 + 源码桌面 + 更新端到端
npm run test:packaged               # 对最终便携 EXE 执行 7 项真实启动检查（安装版见下方实测记录）
npm run dist                        # 一键构建 NSIS 安装包与便携版
npm run dist:nsis                   # 只构建 NSIS 安装包
npm run dist:portable               # 只构建便携版
npm run release:manifest            # 按安装包重新生成 latest.json 与 SHA256SUMS.txt
```

分项测试命令：

```powershell
npm test                            # 浏览器版 11 项冒烟检查（使用本机 Edge）
npm run test:engine                 # 引擎 9 项测试：OCR、状态机、大厅误点修复、奖励解析、真实 worker
npm run test:e2e                    # 合成 TslGame.exe 窗口的真实 worker + IPC 全链路测试
npm run test:updater                # 更新器 11 项单元测试：校验、镜像、下载、取消、缓存、安装参数
npm run test:desktop                # 源码版 Electron 11 项桌面端检查
npm run test:desktop:updater        # 真实 Electron + 本地镜像服务的更新端到端测试
```

- `npm start` 通过 [scripts/start-electron.cjs](scripts/start-electron.cjs) 启动并清除宿主可能继承的 `ELECTRON_RUN_AS_NODE`。
- `npm run dist` 通过 [scripts/build-portable.cjs](scripts/build-portable.cjs) 调用 electron-builder；检测到 `%LOCALAPPDATA%\electron\Cache` 中匹配版本的官方压缩包时优先复用，也可用环境变量 `ELECTRON_ZIP_PATH` 指定缓存 zip。
- 引擎为纯外部 RPA，入口 [electron/pubg-engine.cjs](electron/pubg-engine.cjs)；状态机与奖励解析 [electron/pubg-state-machine.cjs](electron/pubg-state-machine.cjs)；进程探测/截屏/OCR/键鼠工作进程 [automation/pubg-worker.ps1](automation/pubg-worker.ps1)。主进程退出前会同步终止工作进程，避免遗留 PowerShell 子进程。
- 在线更新核心在 [electron/updater.cjs](electron/updater.cjs)，渲染层通过 [electron/preload.cjs](electron/preload.cjs) 暴露的受限 IPC 调用。
- GitHub Actions 发布工作流模板在 [docs/github-release-workflow.yml](docs/github-release-workflow.yml)；`v1.0.0` 与 `v1.0.1` 均采用本机已验证的构建产物手工发布，模板尚未在 GitHub runner 实际执行。

## 项目结构

- [dist/MeimoDaxian-Setup-1.0.1.exe](dist/MeimoDaxian-Setup-1.0.1.exe)：推荐分发的 Windows x64 NSIS 安装包。
- [dist/MeimoDaxian-1.0.1-portable.exe](dist/MeimoDaxian-1.0.1-portable.exe)：Windows x64 单文件便携版。
- [dist/latest.json](dist/latest.json) / [dist/SHA256SUMS.txt](dist/SHA256SUMS.txt)：更新清单与校验值。
- [index.html](index.html) / [styles.css](styles.css) / [app.js](app.js)：渲染层页面、样式与交互。
- [electron/main.cjs](electron/main.cjs)：窗口、托盘、单实例、全局热键、原生对话框、通知、引擎与更新器 IPC 生命周期。
- [electron/preload.cjs](electron/preload.cjs)：`contextIsolation + sandbox` 预加载桥接，包含引擎、热键、文件与更新的受限 API。
- [electron/updater.cjs](electron/updater.cjs)：更新检查、镜像测速、下载回退、校验、缓存、安装启动。
- [electron/pubg-engine.cjs](electron/pubg-engine.cjs) / [electron/pubg-state-machine.cjs](electron/pubg-state-machine.cjs)：PUBG 外部自动化引擎、OCR 状态机、奖励解析。
- [automation/pubg-worker.ps1](automation/pubg-worker.ps1)：Windows 进程/窗口探查、GDI 截屏、Windows OCR、Win32 键鼠注入。
- [assets/](assets/)：`魅` 字品牌图标、更新线路配置；[scripts/make-icon.py](scripts/make-icon.py) 生成图标。
- [scripts/build-portable.cjs](scripts/build-portable.cjs) / [scripts/make-release.cjs](scripts/make-release.cjs)：构建脚本与发布清单生成。
- [tests/](tests/)：UI、引擎、合成游戏全链路、更新器、源码桌面、更新端到端、打包 EXE 测试。
- [previews/](previews/)：浏览器、源码桌面端、更新流程与安装版真实截图。

## 验证记录（2026-12-20）

| 测试 | 结果 |
| --- | --- |
| 浏览器版 `node tests/ui-smoke.mjs` | 11 项通过，0 项失败（9 页布局、本地交互、持久化、外观、导入导出校验） |
| 引擎 `node tests/engine-test.cjs` | 9 项通过，0 项失败（OCR 归一化、五类状态识别、真实大厅布局仅点左下角“开始”、顶部导航被排除、仅顶部导航时告警且不点击、奖励解析不编造、黑屏恢复、真实 PowerShell 工作进程 ping/probe） |
| 合成游戏全链路 `node tests/e2e-fixture.cjs` | PASS（真实 `TslGame.exe` 进程名与可见窗口：进程探查 → 截屏 → OCR → 大厅/队列/航班/对局/结算状态切换 → F / W / Space 输入 → 返回大厅并进入下一轮） |
| 更新器 `node tests/updater-test.cjs` | 11 项通过，0 项失败（语义化版本、清单字段与地址校验、镜像并行择优、下载回退与取消、SHA-256、缓存复用、安装参数固定） |
| Electron 源码版 `node tests/desktop-smoke.mjs` | 11 项通过，0 项失败（版本与移除授权块断言、桥接、工作进程探查、真实窗口、全局热键、通知、原生保存、最大化、最小化单实例、关闭确认、退出码 0） |
| 更新端到端 `node tests/desktop-updater.mjs` | 9 项通过，0 项失败（真实 Electron 窗口 + 本地 HTTP 镜像：自动/手动检查、下载进度、镜像 502 回退、取消、校验失败、缓存复用、安装确认、无未处理 Promise） |
| 便携版冒烟 `npm run test:packaged` | 7 项通过，0 项失败（v1.0.1 单文件 EXE 启动、版本桥接、引擎工作进程、截图、启停、零控制台错误、正常退出） |
| 真实 NSIS 安装（v1.0.1） | PASS：`MeimoDaxian-Setup-1.0.1.exe /S /D=<临时目录>` 退出码 0；安装后的 EXE 文件版本与产品版本均为 `1.0.1`，并单独通过 7 项打包冒烟检查。 |
| 公网更新链路（v1.0.0 → v1.0.1） | **通过**：`AppUpdater(currentVersion=1.0.0)` 检查公网 `latest.json` 发现 `1.0.1`（命中 GH Proxy 镜像）；`downloadUpdate()` 完整下载 122,042,893 字节，进度 100%，SHA-256 `8d6d26ed…f141` 与清单一致；取消、回退、缓存与安装参数由 9 项真实 Electron 更新端到端测试覆盖。 |
| 线上 GitHub Release | **通过**：`v1.0.1` 为最新正式 Release，4 个资产均为 uploaded 且 GitHub 记录的摘要与本地一致；公网 `latest.json` 直连与 GH Proxy 均返回 HTTP 200、1,473 字节、SHA-256 `e7ad0224…ff77`；安装包 HEAD 返回 HTTP 200。 |
| 真实 PUBG 客户端 | 修复依据来自用户提供的真实 PUBG 中文大厅截图与 OCR 布局复现；本机未安装/未运行真实 `TslGame.exe`，**未在真实对局中完成修复后的收益实测**，仍以合成窗口全链路验证为准。 |

### 最终产物校验（SHA-256）

```text
MeimoDaxian-Setup-1.0.1.exe     122,042,893 bytes
8d6d26ed3cd406f899462a7ce1a6266ddea5adf55c5acca780dbee6ad331f141

MeimoDaxian-1.0.1-portable.exe  110,885,308 bytes
3366cb583f5a8a22d7e16862c1e0dbc3195d8bc3995bceff53a35ae19d6cb0ee

latest.json                     1,473 bytes
e7ad0224a67a7d28ef292c9f725717ab95d210ca9243aa723b8952ac8a84ff77
```
