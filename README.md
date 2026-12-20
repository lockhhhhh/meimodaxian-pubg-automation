# 魅魔大仙 · PUBG AUTOMATION v1.0.2

基于两张参考截图复刻并扩展的 **Windows 原生桌面 GUI**，左上角品牌为 **魅魔大仙**。本版修复了 v1.0.1「只会点开始按钮，进入对局后角色不会动」的问题：对局内已接入真实的系统级键鼠动作循环，并在真实 PUBG 训练场完成移动、转向、跳跃、持枪点射与换弹验证。

> **诚实说明**：v1.0.2 是“真实键鼠宏 + OCR 状态机”的测试版，不是能稳定吃鸡的 AI 玩家。它已经能在训练场真实移动和开火，但不会识别敌人、不会地图寻路，也还不能保证每局都能自动拾取物资并稳定刷到 BP/经验。详见下方“能力边界”。

![v1.0.2 控制台](previews/packaged-control.png)

## 直接使用（Windows x64）

### 推荐：一键安装版

**→ [下载 MeimoDaxian-Setup-1.0.2.exe](dist/MeimoDaxian-Setup-1.0.2.exe)**

- 当前用户级 NSIS 安装包，默认安装到 `%LOCALAPPDATA%\Programs\meimodaxian-pubg-automation`，无需管理员权限。
- 自动创建桌面与开始菜单快捷方式「魅魔大仙」，安装完成后自动运行；卸载默认保留界面配置与自动化设置。
- 安装包未配置商业代码签名，Windows SmartScreen 可能提示“未知发布者”；点击“更多信息 → 仍要运行”即可。
- 已安装 v1.0.1 的用户可在应用内打开「更新日志 → 检查更新」，下载并安装 v1.0.2，无需手动卸载旧版。

### 备选：单文件便携版

**→ [下载 MeimoDaxian-1.0.2-portable.exe](dist/MeimoDaxian-1.0.2-portable.exe)**

- 无需安装、无需管理员权限；首次启动会解压到系统临时目录，通常数秒内出现窗口。
- 便携版同样可以检查更新、下载并校验新版；执行安装时会转入当前用户级安装版。

## 使用步骤

1. 正常启动 PUBG，进入 **训练场** 或简体中文 **游戏大厅**；推荐 2560×1440 或 16:9 的无边框窗口/窗口化全屏，保持游戏可见、不要最小化、不要用 HDR 过曝画面。
2. 打开魅魔大仙控制台，点击「启动 F10」或按全局热键 `F10`。引擎会自动探测 `TslGame.exe`，连接成功后控制台显示实时游戏画面、OCR 状态与动作日志。
3. 引擎按识别到的界面自动执行下表动作，直到按 `F9` 或点击「停止」。

| 识别状态 | 真实执行动作 |
| --- | --- |
| 大厅 `lobby` | 只在屏幕下半区寻找并点击「开始 / 开始游戏 / 开始匹配 / 准备」等按钮，优先左下角最低的「F 开始 / 开始」；不点击顶部导航。 |
| 匹配队列 `queue` | 查找并点击「接受 / 确认 / 进入游戏 / 准备」等按钮。 |
| 航班 `plane` | 自动按一次 `F` 离开飞机；随后在空中持续按 `W` 并交替小幅移动鼠标修正视角。 |
| 对局 / 训练场 `ingame` | 每约 0.55 秒执行一个动作宏：`Shift` 冲刺、`W/A/S/D` 移动、`Space` 跳跃、鼠标转向、`F` 拾取巡检、`1` 切枪、右键机瞄 + 左键点射、`R` 换弹。识别到屏幕交互提示时优先按 `F`。 |
| 系统菜单 / 物品刷新器 | OCR 识别到覆盖菜单后自动按 `Esc` 关闭，再恢复对局动作。 |
| 结算 `result` | 连续两帧稳定后从屏幕文字读取 BP、通行证经验、生存经验、当前等级、击杀、伤害，并点击「返回大厅 / 再来一局 / 继续 / 确认」等按钮。识别不到的数值保持为空或 0，不编造。 |

4. 输出：控制台统计运行时长、完成局数、BP、通行证经验、生存经验、当前等级、击杀与伤害；右侧日志实时滚动。输出文件/日志在用户数据目录（默认 `%APPDATA%\魅魔大仙`）。

## 真实环境验证（2026-12-20）

真实客户端：PUBG: BATTLEGROUNDS，`TslGame.exe`，训练场，2560×1440，SimpChinese HUD。

| 验证项 | 结果 |
| --- | --- |
| 进程连接与实时画面 | PASS：真实 `TslGame.exe` PID 1120，GDI 截屏 2560×1440，Windows OCR 可用，识别 30–38 行文字。 |
| 地面连续动作 | PASS：真实训练场连续执行 7 个动作宏；截帧显示角色从站立到持枪、冲刺移动、镜头转向、跳跃并跨越场地。 |
| 自动开火 | PASS：右键机瞄 + 左键点射后弹药从 40 降到 34，角色进入机瞄姿态。 |
| 自动换弹 | PASS：随后 `R` 换弹让弹药从 34 回到 40。 |
| 系统/物品刷新器菜单 | PASS：自动识别「物品刷新器」菜单并按 `Esc` 返回对局；手动按 `,` 打开的刷新器也被 OCR 识别。 |
| 训练场物品拾取 | 部分：会持续按 `F` 巡检并在 OCR 检测到「拾取」提示时按 `F`；未对复杂物品分布做视觉追踪，不能保证每次拾取。 |
| 正式大逃杀全流程 | **未完成实测**：本机只在训练场验证了真实输入链，没有验证完整一局的跳伞落点、随机搜刮、遇敌、毒圈、吃鸡与稳定 BP/经验收益。 |

实机截帧证据：

- 移动前后：[real-training-move-before.png](previews/real-training-move-before.png) → [real-training-move-after.png](previews/real-training-move-after.png)
- 机瞄射击前后弹药 40 → 28：[real-training-fire-before.png](previews/real-training-fire-before.png) → [real-training-fire-after.png](previews/real-training-fire-after.png)
- 真实动作宏开火后弹药 40 → 34：[real-training-ammo-34.png](previews/real-training-ammo-34.png)
- 训练场物品刷新器菜单：[real-training-item-menu.png](previews/real-training-item-menu.png)

## 能力边界

- **已经做到的**：连接真实 PUBG 进程；外部截屏 + OCR 识别大厅/队列/航班/对局/结算/系统菜单；通过 Win32 `SendInput` 真实移动鼠标、按键、开火；真实训练场验证了动作链。
- **没做到的**：不读取也不修改游戏内存、不注入 DLL、不拦截网络包；没有敌人目标检测、自动瞄准、地图寻路、复杂地形避障、智能舔包、武器切换策略、毒圈路线、反作弊对抗或反检测。
- **为什么还不能保证自动刷 BP/经验**：普通大逃杀里落地后没有训练场默认武器，角色需要真正找到并接近物资、识别敌情、进圈存活并完成结算。目前版本只有周期性 `F` 盲扫与 `W` 冲刺等固定宏，不能保证一局内稳定存活到结算。工具只能记录 OCR 在结算界面真正读到的奖励，不会伪造进度。
- **反作弊与账号风险**：这是未经游戏官方认可的外部自动化工具，仍可能被游戏反作弊判定为异常输入并导致封号或限制；工具本身没有做反检测。请自行评估账号风险。
- **适配范围**：中文 OCR 按键绑定为默认键位、2560×1440 训练场已实测；其他分辨率、语言、HUD 布局、地图与游戏版本可能需要调整状态规则与按键参数。
- **界面中的本地偏好**：地图、队伍、视角、定时关机、定时补给、待机局数、自动换号、通知与外观等仍属于本地配置/辅助功能，不会登录真实账号或直接修改游戏设置。

## 在线更新中心

入口在侧栏「更新日志」页顶部。应用启动约 4 秒后自动检查一次，此后每 6 小时复查；也可以点击「检查更新 / 重新检查」。

1. 并行请求内置 GitHub 镜像，采用最先成功且通过校验的 `latest.json`。
2. 远端版本严格高于当前 `1.0.2` 时显示更新说明、大小、线路与「下载更新」。
3. 下载失败或超时自动切换其余镜像与 GitHub 直连；支持取消、实时进度与速度。
4. 下载完成后校验大小与 SHA-256，通过才进入待安装缓存；启动安装器前再次校验。
5. 二次确认后停止自动化工作进程，以 `/S --updated --force-run` 启动 NSIS 安装器，覆盖安装并自动重启，保留用户配置与日志。

配置在 [assets/update-config.json](assets/update-config.json)，发布流程见 [docs/UPDATE.md](docs/UPDATE.md)。

> **v1.0.2 上线状态**：源码已推送到公开仓库 `lockhhhhh/meimodaxian-pubg-automation`，Release `v1.0.2` 已发布安装包、便携版、`latest.json` 与 `SHA256SUMS.txt`。公网最新清单返回 `version=1.0.2`；真实更新器以 `currentVersion=1.0.1` 检查成功进入 `available`，命中 GH Proxy 镜像并匹配安装包大小 `122046705` 字节与 SHA-256 `f345ba82…0a96`。

## 桌面端与界面功能

| 页面 | 内容 |
| --- | --- |
| 控制台 | 参考图复刻并升级：连接 PUBG 进程、实时游戏画面预览、识别状态、8 项统计、实时日志与清空。 |
| 细节设置 | 普通/竞技/街机/本地坐标模式、地图与对局下拉、高级功能、二级密码、定时关机/补给、待机局数。 |
| 按键设置 | 全局热键录制、组合键、冲突交换、Esc 取消、恢复默认。 |
| 通知设置 | 通知渠道、音量、免打扰、事件开关、测试通知、恢复默认。 |
| 公告活动 | 分类筛选、公告卡片、详情弹窗。 |
| 更新日志 | v1.0.2 / v1.0.1 / v1.0.0 版本记录与完整在线更新中心。 |
| 自动换号 | 本地账号备注轮换、策略、新增/移除、操作日志。 |
| 工具操作 | 导出/导入配置、导出日志、热键自检、截图测试、恢复默认。 |
| 外观设置 | 5 套强调色、3 种背景、2 种圆角、动效开关、实时预览。 |

桌面端支持无边框拖动、最小化/最大化/还原、关闭确认、系统托盘、单实例唤起、原生文件对话框、Windows 通知与本地持久化。默认全局热键：`F10` 启动、`F9` 停止、`F8` 一键补给、`F7` 截图测试、`F6` 显示/隐藏面板、`F5` 切换本地账号。

## 开发、测试与构建

环境要求：Windows x64、Node.js 22+、npm；Windows OCR 需要安装「中文（简体）」OCR 语言能力。

```powershell
npm install
npm start                           # 以真实 Electron 窗口运行源码
npm run test:all                    # UI + 引擎 + 合成全链路 + 更新器 + 桌面端 + 更新端到端
npm run dist                        # 构建 NSIS 安装包与便携版
npm run release:manifest            # 生成 dist/latest.json 与 SHA256SUMS.txt
npm run test:packaged               # 对打包 EXE 执行真实冒烟检查
```

### 核心模块

- [electron/pubg-engine.cjs](electron/pubg-engine.cjs)：自动探测/连接进程、OCR 状态循环、跳伞与对局动作调度。
- [electron/pubg-policy.cjs](electron/pubg-policy.cjs)：对局地面/空中键鼠动作宏与预计时长。
- [electron/pubg-state-machine.cjs](electron/pubg-state-machine.cjs)：大厅/队列/航班/对局/结算/系统菜单/物品刷新器识别与奖励解析。
- [automation/pubg-worker.ps1](automation/pubg-worker.ps1)：进程与窗口查询、GDI 截屏、Windows OCR、Win32 `SendInput` 键鼠输入。
- [electron/updater.cjs](electron/updater.cjs)：镜像测速、下载回退、SHA-256 校验、缓存与安装启动。
- [electron/main.cjs](electron/main.cjs) / [electron/preload.cjs](electron/preload.cjs)：窗口、托盘、热键、通知、文件对话框与受限 IPC 桥接。
- [tests/](tests/)：UI、引擎、合成对局全链路、更新器、桌面端与打包版回归测试。
- [previews/](previews/)：界面、真实训练场运动/开火/菜单识别截图。

## 回归结果

- `npm test`：11 项通过，0 失败。
- `npm run test:engine`：9 项通过，0 失败（含真实 PowerShell worker ping/probe）。
- `npm run test:e2e`：通过（测试夹具限定窗口标题 `Synthetic PUBG Fixture`，不受本机真实游戏干扰）。
- `npm run test:updater`：11 项通过，0 失败。
- `npm run test:desktop`：11 项通过，0 失败。
- `npm run test:desktop:updater`：9 项通过，0 失败。
- `npm run test:packaged`：7 项通过，0 失败（v1.0.2 便携版真实启动、版本桥接、引擎工作进程、截图、启停、零控制台错误、正常退出）。
- v1.0.2 的 NSIS 安装包已构建并上传 GitHub Release；本轮未单独执行静默安装复测，安装器配置与已实测的 v1.0.1 相同。

### v1.0.2 发布产物（SHA-256）

```text
MeimoDaxian-Setup-1.0.2.exe     122,046,705 bytes  f345ba82d192168c7a4c71524d042647ff4fff44c9e97de54d689aabd7340a96
MeimoDaxian-1.0.2-portable.exe  110,889,062 bytes  04288873ef87a3bb9c06c03961546fab23d111edf820b2d19d06e383d09335aa
latest.json                     1,739 bytes        d645a01235204fe7d6fd5d1dd1982551279606601589413a5c5606a57f8b2713
```
