/* ═══════════════════════════════════════════════════════════════════
   魅魔大仙 · PUBG AUTOMATION — 桌面端控制界面
   浏览器模式仅用于界面预览；Electron 桌面端通过预加载桥接
   PUBG 外部自动化引擎（GDI 截屏 + Windows OCR + 系统输入）。
   ═══════════════════════════════════════════════════════════════════ */

(() => {
  'use strict';

  // ───────────────────────────── 基础工具 ─────────────────────────────

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const pad2 = (value) => String(value).padStart(2, '0');
  const deepCopy = (value) => JSON.parse(JSON.stringify(value));

  const STORAGE_KEY = 'meimodaxian-ui-v1';
  const MAX_ACCOUNTS = 8;
  const APP_NAME = '魅魔大仙';
  const APP_VERSION = 'v1.0.2';
  // Electron 预加载脚本会注入 window.meimoDesktop；普通浏览器中为 null。
  const desktop = window.meimoDesktop && window.meimoDesktop.isDesktop === true ? window.meimoDesktop : null;
  if (desktop) document.documentElement.classList.add('is-desktop');

  const MODE_KEYS = ['normal', 'ranked', 'arcade'];
  const THEME_IDS = ['berry', 'mist', 'pine', 'amber', 'ink'];
  const BACKDROP_IDS = ['default', 'blush', 'cool'];
  const RADIUS_IDS = ['soft', 'sharp'];
  const NOTIFY_CHANNELS = ['应用内提示', '系统通知', '静默记录'];

  const THEME_LABELS = { berry: '莓红', mist: '雾蓝', pine: '松绿', amber: '琥珀', ink: '墨黑' };
  const BACKDROP_LABELS = { default: '纯白', blush: '淡绯', cool: '冷灰' };
  const RADIUS_LABELS = { soft: '柔和', sharp: '利落' };

  const DEFAULT_HOTKEYS = {
    start: 'F10',
    stop: 'F9',
    supply: 'F8',
    capture: 'F7',
    panel: 'F6',
    switch: 'F5'
  };

  const HOTKEY_ACTIONS = ['start', 'stop', 'supply', 'capture', 'panel', 'switch'];
  const HOTKEY_META = {
    start: { name: '启动自动化', desc: '开始运行本轮任务' },
    stop: { name: '停止自动化', desc: '立即结束当前自动化流程' },
    supply: { name: '一键补给', desc: '切换定时补给的启用状态' },
    capture: { name: '截取当前画面', desc: '执行一次截图测试' },
    panel: { name: '显示 / 隐藏面板', desc: '显示或收起主面板' },
    switch: { name: '切换账号', desc: '立即切换到下一个可用账号' }
  };

  const NOTICE_ITEMS = [
    {
      id: 'notice-1',
      kind: '公告',
      kindKey: 'notice',
      pinned: true,
      title: 'PUBG 外部自动化引擎上线说明',
      summary: '自动连接 TslGame.exe，通过画面识别与系统输入执行挂机流程。',
      date: '2026-12-20',
      content: [
        '<p>v1.0.0 已将控制台接入<strong>外部自动化引擎</strong>，不再停留在界面演示。</p>',
        '<ul><li><strong>进程连接：</strong>自动探查 TslGame.exe 并连接游戏主窗口，游戏重启后会自动重连。</li><li><strong>画面识别：</strong>通过 GDI 截屏与 Windows OCR 判断大厅、匹配、载入、对局和结算界面。</li><li><strong>外部输入：</strong>使用系统级鼠标事件点击识别到的按钮，不读取或修改游戏内存。</li></ul>',
        '<p>运行日志与游戏画面预览会实时更新；识别不了的画面会等待或重试，结算数值只记录 OCR 真正读到的内容。</p>'
      ]
    },
    {
      id: 'notice-2',
      kind: '指南',
      kindKey: 'notice',
      title: '自动挂机前的准备清单',
      summary: '保持游戏前台运行，并确认 Windows 中文 OCR 与画面分辨率可用。',
      date: '2026-12-18',
      content: [
        '<p>启动自动化前，请先启动 PUBG 并登录到游戏大厅，窗口保持可见、不要最小化。</p>',
        '<ul><li><strong>推荐：</strong>使用无边框窗口或窗口化全屏，画面比例接近 16:9，避免 HDR 过曝或画面过暗。</li><li><strong>OCR：</strong>在 Windows「语言和区域」中安装中文语言包并确认 OCR 可用；工具页的「截图测试」会报告当前 OCR 状态。</li><li><strong>快捷键：</strong>默认 F10 启动、F9 停止、F7 单次截图；自动任务运行期间请勿同时手动操作游戏画面。</li></ul>',
        '<p>如果识别不到关键按钮，请查看右侧日志里的界面识别结果，并用「截图测试」确认识别环境。</p>'
      ]
    },
    {
      id: 'notice-3',
      kind: '公告',
      kindKey: 'notice',
      title: '自动换号功能使用说明',
      summary: '新增顺序轮换、最少对局优先与随机切换三种策略。',
      date: '2026-12-10',
      content: [
        '<p>「自动换号」用于管理多个账号的轮换顺序。你可以在账号列表中添加备注名，并选择最适合自己的轮换策略。</p>',
        '<ul><li><strong>顺序轮换：</strong>按列表顺序依次切换，适合固定安排。</li><li><strong>最少对局优先：</strong>优先选择当前完成局数最少的账号。</li><li><strong>随机切换：</strong>在未处于使用中的账号中随机选择。</li></ul>',
        '<p>本界面只保存账号备注与策略，不会读取或保存游戏账号密码。</p>'
      ]
    },
    {
      id: 'notice-4',
      kind: '更新',
      kindKey: 'update',
      title: 'v1.0.2 版本更新一览',
      summary: '对局内接入真实键鼠动作宏：移动、转向、切枪、机瞄点射、换弹、跳伞与空中前移。',
      date: '2026-12-20',
      content: [
        '<p>v1.0.2 修复“只点开始按钮、进入对局后角色不行动”的问题，把外部自动化从界面 RPA 扩展为真实键鼠宏。</p>',
        '<ul><li><strong>新增：</strong>对局内循环执行冲刺、斜向移动、鼠标转向、跳跃、拾取巡检、切枪、右键机瞄点射与换弹，全部通过系统级键鼠输入完成。</li><li><strong>新增：</strong>航班阶段自动按 F 跳伞，空中持续按 W 并交替修正视角；检测到系统菜单或物品刷新器菜单时自动按 Esc 返回对局。</li><li><strong>实测：</strong>已在真实 PUBG 训练场 2560×1440 下验证移动、转向、跳跃、持枪、机瞄射击（弹药 40→34）与换弹（34→40）；战斗中的动态寻路、精准索敌与稳定吃鸡仍不是成品级能力。</li></ul>',
        '<p>你可以在「更新日志」页面查看完整版本记录。</p>'
      ]
    }
  ];

  // ───────────────────────────── 默认状态与持久化 ─────────────────────────────

  const DEFAULT_STATE = {
    // 细节设置
    mode: 'normal',
    coordsEnabled: true,
    map: '萨诺',
    zone: '进毒圈',
    perspective: '第三人称',
    squad: '单人四排',
    controls: '方式一',
    capture: '方式二',
    teamEnabled: false,
    survivalFirst: true,
    autoReport: true,
    shutdownTime: '',
    shutdownEnabled: false,
    supplyValue: '1点',
    supplyEnabled: true,
    standbyValue: '10',
    // 通知
    notifyStartStop: true,
    notifyMatch: true,
    notifyError: true,
    notifyDaily: false,
    notifyChannel: '应用内提示',
    notifySound: true,
    notifyVolume: 70,
    dndEnabled: false,
    dndStart: '23:00',
    dndEnd: '08:00',
    // 按键
    hotkeys: { ...DEFAULT_HOTKEYS },
    // 外观
    theme: 'berry',
    backdrop: 'default',
    radiusStyle: 'soft',
    motionEnabled: true,
    // 自动换号
    autoSwitchEnabled: false,
    switchEvery: 5,
    switchStrategy: '顺序轮换',
    accounts: [
      { id: 'acc-main', name: '魅魔大仙', completed: 12 },
      { id: 'acc-spare-1', name: '小仙练习号', completed: 6 },
      { id: 'acc-spare-2', name: '周末小号', completed: 3 }
    ],
    activeAccount: 0
  };

  function sanitizeLoadedState(raw) {
    const next = deepCopy(DEFAULT_STATE);
    if (!raw || typeof raw !== 'object') return next;

    const boolKeys = [
      'coordsEnabled', 'teamEnabled', 'survivalFirst', 'autoReport', 'shutdownEnabled', 'supplyEnabled',
      'notifyStartStop', 'notifyMatch', 'notifyError', 'notifyDaily', 'notifySound', 'dndEnabled',
      'motionEnabled', 'autoSwitchEnabled'
    ];
    boolKeys.forEach((key) => {
      if (typeof raw[key] === 'boolean') next[key] = raw[key];
    });

    const stringKeys = [
      'map', 'zone', 'perspective', 'squad', 'controls', 'capture',
      'shutdownTime', 'supplyValue', 'standbyValue',
      'notifyChannel', 'dndStart', 'dndEnd',
      'theme', 'backdrop', 'radiusStyle', 'switchStrategy'
    ];
    stringKeys.forEach((key) => {
      if (typeof raw[key] === 'string') next[key] = raw[key];
    });

    if (MODE_KEYS.includes(raw.mode)) next.mode = raw.mode;
    if (!NOTIFY_CHANNELS.includes(next.notifyChannel)) next.notifyChannel = DEFAULT_STATE.notifyChannel;
    if (!THEME_IDS.includes(next.theme)) next.theme = DEFAULT_STATE.theme;
    if (!BACKDROP_IDS.includes(next.backdrop)) next.backdrop = DEFAULT_STATE.backdrop;
    if (!RADIUS_IDS.includes(next.radiusStyle)) next.radiusStyle = DEFAULT_STATE.radiusStyle;
    if (!['顺序轮换', '最少对局优先', '随机切换'].includes(next.switchStrategy)) next.switchStrategy = DEFAULT_STATE.switchStrategy;
    if (next.notifyChannel && !NOTIFY_CHANNELS.includes(next.notifyChannel)) next.notifyChannel = DEFAULT_STATE.notifyChannel;

    next.notifyVolume = clamp(Math.round(Number(raw.notifyVolume)), 0, 100);
    if (!Number.isFinite(next.notifyVolume)) next.notifyVolume = DEFAULT_STATE.notifyVolume;
    next.switchEvery = clamp(Math.round(Number(raw.switchEvery)), 1, 50);
    if (!Number.isFinite(next.switchEvery)) next.switchEvery = DEFAULT_STATE.switchEvery;

    next.hotkeys = { ...DEFAULT_HOTKEYS };
    if (raw.hotkeys && typeof raw.hotkeys === 'object') {
      HOTKEY_ACTIONS.forEach((action) => {
        if (typeof raw.hotkeys[action] === 'string' && raw.hotkeys[action].length <= 24) {
          next.hotkeys[action] = raw.hotkeys[action];
        } else if (raw.hotkeys[action] === null) {
          next.hotkeys[action] = null;
        }
      });
    }

    if (Array.isArray(raw.accounts) && raw.accounts.length) {
      const accounts = raw.accounts.slice(0, MAX_ACCOUNTS).map((item, index) => {
        if (!item || typeof item !== 'object') return null;
        const name = typeof item.name === 'string' ? item.name.trim().slice(0, 12) : '';
        if (!name) return null;
        return {
          id: typeof item.id === 'string' && item.id ? item.id : `acc-imported-${index}`,
          name,
          completed: clamp(Math.round(Number(item.completed) || 0), 0, 9999)
        };
      }).filter(Boolean);
      if (accounts.length) next.accounts = accounts;
    }
    next.activeAccount = clamp(Math.round(Number(raw.activeAccount)) || 0, 0, next.accounts.length - 1);

    // 空字符串或异常值回退
    if (!next.supplyValue) next.supplyValue = DEFAULT_STATE.supplyValue;
    if (!next.standbyValue) next.standbyValue = DEFAULT_STATE.standbyValue;
    if (!next.dndStart) next.dndStart = DEFAULT_STATE.dndStart;
    if (!next.dndEnd) next.dndEnd = DEFAULT_STATE.dndEnd;
    return next;
  }

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      return sanitizeLoadedState(saved);
    } catch (error) {
      return deepCopy(DEFAULT_STATE);
    }
  }

  let state = loadState();

  function persistedState() {
    // 二级密码不写入本地存储，刷新后恢复为默认演示值。
    const snapshot = deepCopy(state);
    return snapshot;
  }

  function persistState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persistedState()));
    } catch (error) {
      // 本地存储不可用时仍允许在当前会话内正常交互。
    }
  }

  let saveFeedbackTimer = null;
  function flashSaveNote() {
    const note = $('#saveState');
    if (!note) return;
    note.textContent = '正在保存…';
    note.classList.add('saving');
    clearTimeout(saveFeedbackTimer);
    saveFeedbackTimer = setTimeout(() => {
      note.textContent = '配置已自动保存';
      note.classList.remove('saving');
    }, 320);
  }

  function saveState(showFeedback = false) {
    persistState();
    syncDesktopHotkeys();
    if (showFeedback) flashSaveNote();
  }

  let lastDesktopHotkeys = '';
  function syncDesktopHotkeys(force = false) {
    if (!desktop || typeof desktop.updateHotkeys !== 'function') return;
    const snapshot = {};
    HOTKEY_ACTIONS.forEach((action) => { snapshot[action] = state.hotkeys[action] || null; });
    const serialized = JSON.stringify(snapshot);
    if (!force && serialized === lastDesktopHotkeys) return;
    lastDesktopHotkeys = serialized;
    desktop.updateHotkeys(snapshot);
  }

  let persistDebounce = null;
  function schedulePersist() {
    clearTimeout(persistDebounce);
    persistDebounce = setTimeout(() => {
      persistState();
    }, 220);
  }

  // ───────────────────────────── 元素缓存 ─────────────────────────────

  const app = $('#app');
  const crumbCurrent = $('#crumbCurrent');
  const versionTag = $('#versionTag');
  const globalStatus = $('#globalStatus');
  const globalStatusText = $('#globalStatusText');
  const automationTitle = $('#automationTitle');
  const automationSub = $('#automationSub');
  const startBtn = $('#startBtn');
  const stopBtn = $('#stopBtn');
  const statTime = $('#statTime');
  const statMatches = $('#statMatches');
  const statBp = $('#statBp');
  const statPass = $('#statPass');
  const statSurvival = $('#statSurvival');
  const statLevel = $('#statLevel');
  const statKills = $('#statKills');
  const statDamage = $('#statDamage');
  const gameStage = $('#gameStage');
  const gameFrame = $('#gameFrame');
  const gamePlaceholder = $('#gamePlaceholder');
  const gamePlaceholderTitle = $('#gamePlaceholderTitle');
  const gamePlaceholderDesc = $('#gamePlaceholderDesc');
  const gameHud = $('#gameHud');
  const gameHudState = $('#gameHudState');
  const gameHudSize = $('#gameHudSize');
  const gameStateChip = $('#gameStateChip');
  const gameFootText = $('#gameFootText');
  const gameFootDot = $('#gameFootDot');
  const gameTargetText = $('#gameTargetText');
  const logLines = $('#logLines');
  const logScroll = $('#logScroll');
  const clearLogBtn = $('#clearLogBtn');
  const toast = $('#toast');
  const minimizedOverlay = $('#minimizedOverlay');
  const closeModal = $('#closeModal');
  const closedScreen = $('#closedScreen');
  const infoModal = $('#infoModal');
  const confirmModal = $('#confirmModal');

  const notifyChannel = $('#notifyChannel');
  const notifyVolume = $('#notifyVolume');
  const notifyVolumeValue = $('#notifyVolumeValue');
  const volumeRow = $('#volumeRow');
  const dndTimeRow = $('#dndTimeRow');
  const dndStart = $('#dndStart');
  const dndEnd = $('#dndEnd');
  const notifyPreview = $('#notifyPreview');
  const notifyPreviewTitle = $('#notifyPreviewTitle');
  const notifyPreviewText = $('#notifyPreviewText');

  const switchEvery = $('#switchEvery');
  const switchStrategy = $('#switchStrategy');
  const accountList = $('#accountList');
  const accountAddForm = $('#accountAddForm');
  const accountAddInput = $('#accountAddInput');
  const accountLog = $('#accountLog');
  const accountSummaryText = $('#accountSummaryText');
  const lastToolRun = $('#lastToolRun');

  const NAV_META = {
    control: { title: '控制台', version: APP_VERSION },
    detail: { title: '细节设置', version: APP_VERSION },
    keys: { title: '按键设置', version: APP_VERSION },
    notify: { title: '通知设置', version: APP_VERSION },
    notice: { title: '公告活动', version: APP_VERSION },
    log: { title: '更新日志', version: APP_VERSION },
    account: { title: '自动换号', version: APP_VERSION },
    tools: { title: '工具操作', version: APP_VERSION },
    appearance: { title: '外观设置', version: APP_VERSION }
  };

  const navItems = $$('.nav-item');
  const pageElements = $$('.page');

  let currentPage = 'control';
  let currentInfoTrigger = null;

  // ───────────────────────────── 轻提示 ─────────────────────────────

  let toastTimer = null;
  function showToast(message, duration = 1900) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
  }

  // ───────────────────────────── 页面切换 ─────────────────────────────

  function cancelHotkeyCaptureSilently() {
    if (typeof capturingAction !== 'undefined' && capturingAction) {
      endHotkeyCapture(false);
    }
  }

  function showPage(pageId) {
    if (!NAV_META[pageId]) pageId = 'control';
    cancelHotkeyCaptureSilently();
    currentPage = pageId;
    navItems.forEach((item) => item.classList.toggle('active', item.dataset.page === pageId));
    pageElements.forEach((page) => page.classList.toggle('active', page.id === `page-${pageId}`));
    crumbCurrent.textContent = NAV_META[pageId].title;
    versionTag.textContent = NAV_META[pageId].version;
    app.dataset.page = pageId;
  }

  navItems.forEach((item) => item.addEventListener('click', () => showPage(item.dataset.page)));
  $('#brandBtn').addEventListener('click', () => showPage('control'));

  // ───────────────────────────── 控制台：自动化引擎 / 实时画面 / 统计 / 日志 ─────────────────────────────

  let running = false;
  let startPending = false;
  let elapsedSeconds = 0;
  let runTimer = null;
  let engineStatus = null;
  let engineStats = null;
  let lastFrameDataUrl = '';
  let lastFrameMeta = null;
  const MAX_LOG_LINES = 360;
  const DEFAULT_ENGINE_SUBTITLE = '外部 OCR 自动化 · 自动连接 TslGame.exe';

  function formatDuration(totalSeconds) {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  }

  function nowTimeString(date = new Date()) {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  }

  function dateStamp(date = new Date()) {
    return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  }

  function isoDate(date = new Date()) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function friendlyEngineError(error) {
    let text = String(error && error.message ? error.message : error || '未知错误');
    text = text
      .replace(/^Error invoking remote method '[^']+':\s*/i, '')
      .replace(/^Error:\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    return text || '未知错误';
  }

  function startElapsedTimer() {
    clearInterval(runTimer);
    runTimer = setInterval(() => {
      elapsedSeconds += 1;
      statTime.textContent = formatDuration(elapsedSeconds);
    }, 1000);
  }

  function stopElapsedTimer() {
    clearInterval(runTimer);
    runTimer = null;
  }

  function clearGameFrame() {
    lastFrameDataUrl = '';
    lastFrameMeta = null;
    if (!gameFrame) return;
    gameFrame.hidden = true;
    gameFrame.removeAttribute('src');
    if (gameHud) gameHud.hidden = true;
    if (gameStage) gameStage.classList.remove('is-live');
    if (gamePlaceholder) gamePlaceholder.hidden = false;
    if (gameTargetText) {
      gameTargetText.textContent = '';
      gameTargetText.removeAttribute('title');
    }
  }

  function renderStats(stats) {
    if (!stats) return;
    engineStats = stats;
    if (typeof stats.durationMs === 'number' && Number.isFinite(stats.durationMs)) {
      elapsedSeconds = Math.max(0, Math.floor(stats.durationMs / 1000));
    }
    statTime.textContent = formatDuration(elapsedSeconds);
    statMatches.textContent = String(Math.max(0, Number(stats.completed) || 0));
    statBp.textContent = String(Math.max(0, Number(stats.bp) || 0));
    statPass.textContent = String(Math.max(0, Number(stats.passXp) || 0));
    statSurvival.textContent = String(Math.max(0, Number(stats.survivalXp) || 0));
    statLevel.textContent = String(Math.max(0, Number(stats.level) || 0));
    statKills.textContent = String(Math.max(0, Number(stats.kills) || 0));
    statDamage.textContent = String(Math.max(0, Number(stats.damage) || 0));
  }

  function renderRunState() {
    const hasError = !running && engineStatus && engineStatus.status === 'error';
    startBtn.disabled = running || startPending;
    stopBtn.disabled = !running;
    globalStatus.classList.toggle('running', running);
    globalStatus.classList.toggle('error', Boolean(hasError));
    globalStatusText.textContent = running ? '运行中' : hasError ? '启动失败' : '已停止';
    automationTitle.textContent = running ? '自动化运行中' : hasError ? '自动化启动失败' : '自动化待启动';
    app.dataset.running = running ? '1' : '0';
    statTime.textContent = formatDuration(elapsedSeconds);
  }

  function appendLog(message, tone = '', timeText = '') {
    if (!logLines) return;
    const allowedTones = ['success', 'warn', 'error', 'muted'];
    const safeTone = allowedTones.includes(tone) ? tone : '';
    const row = document.createElement('div');
    row.className = `log-line${safeTone ? ` is-${safeTone}` : ''}`;
    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = `[${timeText || nowTimeString()}]`;
    const body = document.createElement('span');
    body.textContent = message;
    row.append(time, document.createTextNode(' '), body);
    logLines.appendChild(row);
    while (logLines.children.length > MAX_LOG_LINES) logLines.firstElementChild.remove();
    logScroll.scrollTop = logScroll.scrollHeight;
  }

  function appendEngineLog(entry) {
    if (!entry || typeof entry.message !== 'string' || !entry.message.trim()) return;
    const levelToTone = { success: 'success', warn: 'warn', warning: 'warn', error: 'error' };
    let timeText = '';
    if (entry.time) {
      const parsed = new Date(entry.time);
      if (!Number.isNaN(parsed.getTime())) timeText = nowTimeString(parsed);
    }
    appendLog(entry.message, levelToTone[entry.level] || '', timeText);
  }

  function updateGameFromStatus(status) {
    if (!status) return;
    const conn = status.connection || {};
    const isRunning = running;
    let chipText = '待连接';
    let chipClass = '';
    let footDot = '';
    let footText = '等待自动化启动';
    let placeholderTitle = '尚未连接游戏';
    let placeholderDesc = '启动后自动查找 TslGame.exe<br>实时截屏 · OCR 识别 · 外部输入';

    if (isRunning) {
      if (conn.attached) {
        chipText = status.stateLabel || '已连接';
        chipClass = 'is-live';
        footDot = 'is-live';
        footText = status.message || `已连接 PUBG · PID ${conn.pid || '—'}`;
      } else if (status.status === 'error') {
        chipText = '启动失败';
        chipClass = 'is-error';
        footText = status.message || '自动化引擎启动失败';
        placeholderTitle = '引擎启动失败';
        placeholderDesc = '请查看右侧运行日志';
      } else if (status.status === 'connecting') {
        chipText = '等待窗口';
        chipClass = 'is-busy';
        footDot = 'is-busy';
        footText = status.message || '已发现 TslGame.exe，等待游戏主窗口…';
        placeholderTitle = '已发现 TslGame.exe';
        placeholderDesc = '正在等待游戏主窗口就绪…<br>请保持 PUBG 在前台运行';
      } else {
        chipText = status.status === 'recovering' ? '自动重试' : '查找进程';
        chipClass = 'is-busy';
        footDot = 'is-busy';
        footText = status.message || '正在查找 PUBG 游戏进程…';
        placeholderTitle = '正在查找游戏';
        placeholderDesc = '请先启动 PUBG 并登录大厅<br>引擎会自动连接 TslGame.exe';
      }
    } else if (status.status === 'error') {
      chipText = '启动失败';
      chipClass = 'is-error';
      footText = status.message || '自动化引擎启动失败';
      placeholderTitle = '引擎启动失败';
      placeholderDesc = '请查看右侧运行日志';
    } else if (lastFrameDataUrl) {
      chipText = '已停止';
      footText = status.message || '自动化已停止';
    }

    if (gameStateChip) {
      gameStateChip.textContent = chipText;
      gameStateChip.className = `game-state${chipClass ? ` ${chipClass}` : ''}`;
    }
    if (gamePlaceholderTitle) gamePlaceholderTitle.textContent = placeholderTitle;
    if (gamePlaceholderDesc) gamePlaceholderDesc.innerHTML = placeholderDesc;
    if (gameFootDot) gameFootDot.className = `game-foot-dot${footDot ? ` ${footDot}` : ''}`;
    if (gameFootText) {
      gameFootText.textContent = footText;
      gameFootText.title = footText;
    }
    if (status.lastAction && gameTargetText) {
      const lastAction = status.lastAction;
      const actionLabel = lastAction.label || (lastAction.keyword ? `已点击「${lastAction.keyword}」` : '');
      if (actionLabel) {
        gameTargetText.textContent = lastAction.type === 'key' ? `最近动作：${actionLabel}` : `最近${actionLabel}`;
        gameTargetText.title = gameTargetText.textContent;
      }
    }
  }

  function applyEngineStatus(status) {
    if (!status || typeof status !== 'object') return;
    const wasRunning = running;
    engineStatus = { ...(engineStatus || {}), ...status };
    running = Boolean(status.running);
    if (running) {
      if (!wasRunning) {
        elapsedSeconds = 0;
        clearGameFrame();
      }
      if (!runTimer) startElapsedTimer();
    } else {
      stopElapsedTimer();
    }
    if (automationSub) {
      automationSub.textContent = running || engineStatus.status === 'error'
        ? (engineStatus.message || DEFAULT_ENGINE_SUBTITLE)
        : DEFAULT_ENGINE_SUBTITLE;
    }
    renderRunState();
    updateGameFromStatus(engineStatus);
  }

  function applyEngineStats(stats) {
    if (!stats || typeof stats !== 'object') return;
    renderStats(stats);
  }

  function applyEngineFrame(frame) {
    if (!frame || typeof frame !== 'object') return;
    lastFrameMeta = frame;
    if (frame.dataUrl) {
      lastFrameDataUrl = frame.dataUrl;
      gameFrame.src = frame.dataUrl;
      gameFrame.hidden = false;
      gamePlaceholder.hidden = true;
      gameStage.classList.add('is-live');
      gameHud.hidden = false;
      if (gameHudState) gameHudState.textContent = frame.stateLabel || '画面更新';
      if (gameHudSize) gameHudSize.textContent = `${Number(frame.width) || 0}×${Number(frame.height) || 0}`;
      if (running) {
        gameStateChip.textContent = frame.stateLabel || '已连接';
        gameStateChip.className = 'game-state is-live';
        const offline = frame.foreground === false;
        const lineCount = Array.isArray(frame.lines) ? frame.lines.length : 0;
        const foot = offline ? '实时预览 · 游戏窗口不在前台' : `实时预览 · OCR ${lineCount ? `识别 ${lineCount} 行` : '暂无文本'}`;
        if (gameFootDot) gameFootDot.className = 'game-foot-dot is-live';
        if (gameFootText) {
          gameFootText.textContent = foot;
          gameFootText.title = foot;
        }
      }
    }
    if (gameTargetText) {
      let targetText = '';
      if (frame.actionTaken && frame.actionTaken.label) targetText = frame.actionTaken.label;
      else if (frame.actionTaken && frame.actionTaken.keyword) targetText = `已点击「${frame.actionTaken.keyword}」`;
      else if (frame.target && frame.target.keyword) targetText = `目标「${frame.target.keyword}」`;
      else if (Array.isArray(frame.lines) && frame.lines.length) targetText = `OCR ${frame.lines.length} 行`;
      gameTargetText.textContent = targetText;
      if (targetText) gameTargetText.title = targetText;
      else gameTargetText.removeAttribute('title');
    }
  }

  function buildEngineSettings() {
    return {
      mode: state.mode,
      coordsEnabled: state.coordsEnabled,
      map: state.map,
      zone: state.zone,
      perspective: state.perspective,
      squad: state.squad,
      teamEnabled: state.teamEnabled,
      survivalFirst: state.survivalFirst,
      autoReport: state.autoReport,
      supplyEnabled: state.supplyEnabled,
      supplyValue: state.supplyValue,
      standbyValue: state.standbyValue,
      autoSwitchEnabled: state.autoSwitchEnabled,
      switchEvery: state.switchEvery,
      switchStrategy: state.switchStrategy,
      loopDelayMs: 650,
      discoveryDelayMs: 1200
    };
  }

  async function startAutomation(source = 'button') {
    if (running || startPending) return false;
    const triggerNote = source === 'hotkey' ? '（快捷键触发）' : '';
    if (!desktop || typeof desktop.startEngine !== 'function') {
      running = true;
      elapsedSeconds = 0;
      startElapsedTimer();
      renderRunState();
      appendLog(`自动化流程已启动${triggerNote} · 浏览器预览模式，仅演示计时与界面`);
      showToast('浏览器预览：仅演示界面，请在桌面端运行');
      return true;
    }

    startPending = true;
    startBtn.disabled = true;
    elapsedSeconds = 0;
    clearGameFrame();
    if (automationSub) automationSub.textContent = '正在启动外部自动化引擎…';
    if (gameStateChip) {
      gameStateChip.textContent = '启动中';
      gameStateChip.className = 'game-state is-busy';
    }
    if (gamePlaceholderTitle) gamePlaceholderTitle.textContent = '正在启动自动化引擎';
    if (gamePlaceholderDesc) gamePlaceholderDesc.innerHTML = '正在准备截屏、OCR 与输入组件…';
    if (gameFootDot) gameFootDot.className = 'game-foot-dot is-busy';
    if (gameFootText) gameFootText.textContent = '正在启动外部自动化引擎…';
    appendLog(`正在启动外部自动化引擎${triggerNote}…`);

    try {
      const result = await desktop.startEngine(buildEngineSettings());
      if (result && result.stats) applyEngineStats(result.stats);
      if (result && result.status) applyEngineStatus(result.status);
      if (result && result.status && result.status.status === 'error') {
        throw new Error(result.status.message || '引擎启动失败');
      }
      if (!running) {
        // 部分快速失败路径只通过事件回报错误，这里兜底读取最终状态。
        throw new Error((engineStatus && engineStatus.message) || '引擎启动失败');
      }
      return true;
    } catch (error) {
      const message = friendlyEngineError(error);
      running = false;
      stopElapsedTimer();
      engineStatus = { ...(engineStatus || {}), running: false, status: 'error', message: `启动失败：${message}` };
      renderRunState();
      updateGameFromStatus(engineStatus);
      if (automationSub) automationSub.textContent = engineStatus.message;
      appendLog(`引擎启动失败：${message}`, 'error');
      showToast(`启动失败：${message}`, 3200);
      return false;
    } finally {
      startPending = false;
      renderRunState();
    }
  }

  async function stopAutomation(source = 'button') {
    if (!running) return false;
    const triggerNote = source === 'hotkey' ? '（快捷键触发）' : '';
    if (!desktop || typeof desktop.stopEngine !== 'function') {
      running = false;
      stopElapsedTimer();
      renderRunState();
      appendLog(`自动化流程已停止${triggerNote} · 本轮运行 ${formatDuration(elapsedSeconds)}（浏览器预览）`);
      showToast('已停止');
      return true;
    }

    appendLog(`正在停止自动化${triggerNote}…`);
    try {
      const result = await desktop.stopEngine();
      if (result && result.stats) applyEngineStats(result.stats);
      if (result && result.status) engineStatus = { ...(engineStatus || {}), ...result.status };
    } catch (error) {
      appendLog(`停止时收到异常回报：${friendlyEngineError(error)}`, 'warn');
    }
    running = false;
    stopElapsedTimer();
    if (engineStatus) engineStatus.running = false;
    if (!engineStatus) engineStatus = { running: false, status: 'stopped', message: '已停止' };
    renderRunState();
    updateGameFromStatus(engineStatus);
    if (automationSub) automationSub.textContent = DEFAULT_ENGINE_SUBTITLE;
    appendLog(`自动化已停止${triggerNote} · 本轮运行 ${formatDuration(elapsedSeconds)}`);
    showToast('已停止');
    return true;
  }

  startBtn.addEventListener('click', () => startAutomation('button'));
  stopBtn.addEventListener('click', () => stopAutomation('button'));

  clearLogBtn.addEventListener('click', () => {
    logLines.innerHTML = '';
    showToast('运行日志已清空');
  });

  // ───────────────────────────── 细节设置 ─────────────────────────────

  const modeCards = $$('.mode-card');
  const settingSelects = $$('select[data-setting]');
  const toggleButtons = $$('[data-toggle]');

  function renderModes() {
    modeCards.forEach((card) => {
      const key = card.dataset.mode;
      const isOn = key === 'coords' ? state.coordsEnabled : state.mode === key;
      card.setAttribute('aria-pressed', String(isOn));
      const switchEl = $('.switch', card);
      if (switchEl) switchEl.classList.toggle('on', isOn);
    });
  }

  modeCards.forEach((card) => {
    card.addEventListener('click', () => {
      const key = card.dataset.mode;
      if (key === 'coords') {
        state.coordsEnabled = !state.coordsEnabled;
      } else {
        state.mode = key;
      }
      renderModes();
      saveState(true);
    });
  });

  function syncSettingSelects() {
    settingSelects.forEach((select) => {
      const key = select.dataset.setting;
      if (typeof state[key] === 'string') select.value = state[key];
    });
  }

  settingSelects.forEach((select) => {
    select.addEventListener('change', () => {
      state[select.dataset.setting] = select.value;
      saveState(true);
    });
  });

  function renderToggles() {
    toggleButtons.forEach((button) => {
      const key = button.dataset.toggle;
      const isOn = Boolean(state[key]);
      button.setAttribute('aria-checked', String(isOn));
      button.classList.toggle('on', isOn);
    });
  }

  function applyNotifyControls() {
    notifyChannel.value = state.notifyChannel;
    notifyVolume.value = String(state.notifyVolume);
    notifyVolumeValue.textContent = `${state.notifyVolume}%`;
    dndStart.value = state.dndStart;
    dndEnd.value = state.dndEnd;
  }

  function updateNotifyUI() {
    notifyVolumeValue.textContent = `${state.notifyVolume}%`;
    volumeRow.style.opacity = state.notifySound ? '1' : '0.46';
    volumeRow.style.pointerEvents = state.notifySound ? 'auto' : 'none';
    dndTimeRow.style.opacity = state.dndEnabled ? '1' : '0.46';
    dndStart.disabled = !state.dndEnabled;
    dndEnd.disabled = !state.dndEnabled;
    if (notifyChannel.value !== state.notifyChannel) notifyChannel.value = state.notifyChannel;
    if (Number(notifyVolume.value) !== state.notifyVolume) notifyVolume.value = String(state.notifyVolume);

    if (state.notifyChannel === '系统通知') {
      notifyPreviewTitle.textContent = `${APP_NAME} · 对局完成`;
      notifyPreviewText.textContent = '本轮完成 1 局 · 点击查看本次统计';
    } else if (state.notifyChannel === '静默记录') {
      notifyPreviewTitle.textContent = '已记录到通知中心';
      notifyPreviewText.textContent = '每日任务汇总 · 新增 1 条静默记录';
    } else {
      notifyPreviewTitle.textContent = '自动化任务已完成';
      notifyPreviewText.textContent = '本轮完成 1 局 · 预计获得 BP 420 · 点击查看统计';
    }
  }

  function syncTaskInputs() {
    const shutdown = $('#shutdownTime');
    const supply = $('#supplyValue');
    const standby = $('#standbyValue');
    if (shutdown) shutdown.value = state.shutdownTime;
    if (supply) supply.value = state.supplyValue;
    if (standby) standby.value = state.standbyValue;
  }

  function syncPasswordToDefault() {
    const pwd = $('#secondPassword');
    const eye = $('#eyeBtn');
    if (pwd) {
      pwd.type = 'text';
      pwd.value = '050312';
    }
    if (eye) {
      eye.setAttribute('aria-pressed', 'false');
      eye.setAttribute('aria-label', '隐藏二级密码');
    }
  }

  // 二级密码：仅用于界面演示显示/隐藏，不写入本地存储。
  const passwordInput = $('#secondPassword');
  const eyeBtn = $('#eyeBtn');
  eyeBtn.addEventListener('click', () => {
    const willHide = passwordInput.type === 'text';
    passwordInput.type = willHide ? 'password' : 'text';
    eyeBtn.setAttribute('aria-pressed', String(willHide));
    eyeBtn.setAttribute('aria-label', willHide ? '显示二级密码' : '隐藏二级密码');
  });

  const shutdownTime = $('#shutdownTime');
  const supplyValue = $('#supplyValue');
  const standbyValue = $('#standbyValue');

  shutdownTime.addEventListener('input', () => {
    state.shutdownTime = shutdownTime.value.replace(/[^\d:：]/g, '').slice(0, 5).replace('：', ':');
    if (shutdownTime.value !== state.shutdownTime) shutdownTime.value = state.shutdownTime;
    schedulePersist();
  });
  supplyValue.addEventListener('input', () => {
    state.supplyValue = supplyValue.value.slice(0, 3);
    schedulePersist();
  });
  standbyValue.addEventListener('input', () => {
    const cleaned = standbyValue.value.replace(/\D/g, '').slice(0, 4);
    if (standbyValue.value !== cleaned) standbyValue.value = cleaned;
    state.standbyValue = cleaned;
    schedulePersist();
  });

  // ───────────────────────────── 通知设置 ─────────────────────────────

  notifyChannel.addEventListener('change', () => {
    state.notifyChannel = notifyChannel.value;
    updateNotifyUI();
    saveState(false);
  });

  notifyVolume.addEventListener('input', () => {
    state.notifyVolume = clamp(Number(notifyVolume.value) || 0, 0, 100);
    notifyVolumeValue.textContent = `${state.notifyVolume}%`;
    schedulePersist();
  });

  dndStart.addEventListener('change', () => {
    state.dndStart = dndStart.value || DEFAULT_STATE.dndStart;
    saveState(false);
  });
  dndEnd.addEventListener('change', () => {
    state.dndEnd = dndEnd.value || DEFAULT_STATE.dndEnd;
    saveState(false);
  });

  let audioContext = null;
  function playChime() {
    if (!state.notifySound || state.notifyVolume <= 0) return;
    try {
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return;
      if (!audioContext) audioContext = new AudioCtor();
      if (audioContext.state === 'suspended') audioContext.resume();
      const startAt = audioContext.currentTime + 0.02;
      const master = audioContext.createGain();
      master.gain.value = Math.max(0.0001, (state.notifyVolume / 100) * 0.09);
      master.connect(audioContext.destination);
      [
        { frequency: 880, offset: 0, duration: 0.16 },
        { frequency: 659.25, offset: 0.13, duration: 0.22 }
      ].forEach((note) => {
        const osc = audioContext.createOscillator();
        const gain = audioContext.createGain();
        osc.type = 'sine';
        osc.frequency.value = note.frequency;
        const at = startAt + note.offset;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.85, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + note.duration);
        osc.connect(gain);
        gain.connect(master);
        osc.start(at);
        osc.stop(at + note.duration + 0.03);
      });
    } catch (error) {
      // 某些浏览器在未交互前会暂缓播放，此处保持静默。
    }
  }

  $('#testNotifyBtn').addEventListener('click', () => {
    if (state.notifyChannel === '静默记录') {
      showToast('测试通知已写入静默记录');
    } else if (state.notifyChannel === '系统通知') {
      if (desktop && typeof desktop.notify === 'function') {
        desktop.notify(APP_NAME, '这是一条来自魅魔大仙的测试通知').then((result) => {
          if (result && result.shown) {
            appendLog('已发送系统测试通知', 'success');
            showToast('测试通知已发送 · 系统通知');
          } else {
            showToast('系统通知不可用，已改用应用内提示');
          }
        }).catch(() => {
          showToast('系统通知发送失败，已改用应用内提示');
        });
      } else {
        showToast('测试通知已发送 · 应用内提示（浏览器预览）');
      }
    } else {
      showToast('测试通知已发送 · 应用内提示');
    }
    if (state.notifySound) playChime();
    if (state.motionEnabled && notifyPreview && typeof notifyPreview.animate === 'function') {
      notifyPreview.animate(
        [
          { transform: 'translateY(0)', boxShadow: '0 0 0 0 color-mix(in srgb, var(--accent) 28%, transparent)' },
          { transform: 'translateY(-2px)', boxShadow: '0 5px 16px color-mix(in srgb, var(--accent) 14%, transparent)' },
          { transform: 'translateY(0)', boxShadow: '0 0 0 0 transparent' }
        ],
        { duration: 420, easing: 'cubic-bezier(.3,.7,.3,1)' }
      );
    }
  });

  $('#notifyResetBtn').addEventListener('click', () => {
    [
      'notifyStartStop', 'notifyMatch', 'notifyError', 'notifyDaily', 'notifyChannel',
      'notifySound', 'notifyVolume', 'dndEnabled', 'dndStart', 'dndEnd'
    ].forEach((key) => { state[key] = deepCopy(DEFAULT_STATE[key]); });
    renderToggles();
    applyNotifyControls();
    updateNotifyUI();
    saveState(false);
    showToast('通知设置已恢复默认');
  });

  // ───────────────────────────── 按键设置：热键录制 ─────────────────────────────

  let capturingAction = null;
  let capturePreviousFocus = null;

  function boundHotkeyCount() {
    return HOTKEY_ACTIONS.filter((action) => Boolean(state.hotkeys[action])).length;
  }

  function isDefaultHotkeys() {
    return HOTKEY_ACTIONS.every((action) => state.hotkeys[action] === DEFAULT_HOTKEYS[action]);
  }

  function renderHotkeys() {
    HOTKEY_ACTIONS.forEach((action) => {
      const row = $(`.hotkey-row[data-action="${action}"]`);
      if (!row) return;
      const key = state.hotkeys[action];
      const cap = $('.key-cap', row);
      const clear = $('.key-clear', row);
      row.classList.toggle('capturing', capturingAction === action);
      if (capturingAction === action) {
        cap.textContent = '按下按键…';
      } else {
        cap.textContent = key || '未绑定';
      }
      cap.title = key ? `当前热键：${key}，点击重新录制` : '点击录制热键';
      clear.hidden = !key;
      clear.disabled = !key;
    });
    const help = $('#hotkeyProfileHelp');
    if (help) {
      help.textContent = isDefaultHotkeys()
        ? `默认方案 · ${boundHotkeyCount()} 个全局热键`
        : `自定义方案 · ${boundHotkeyCount()} 个全局热键已生效`;
    }
  }

  function startHotkeyCapture(action) {
    if (!HOTKEY_ACTIONS.includes(action)) return;
    if (capturingAction) endHotkeyCapture(false);
    capturingAction = action;
    if (desktop && typeof desktop.setHotkeyRecording === 'function') desktop.setHotkeyRecording(true);
    capturePreviousFocus = document.activeElement;
    renderHotkeys();
    const row = $(`.hotkey-row[data-action="${action}"]`);
    if (row) $('.key-cap', row).focus({ preventScroll: true });
    showToast('请按下新的按键，按 Esc 取消');
  }

  function endHotkeyCapture(showCancelToast = false) {
    if (!capturingAction) return;
    const prior = capturePreviousFocus;
    capturingAction = null;
    if (desktop && typeof desktop.setHotkeyRecording === 'function') desktop.setHotkeyRecording(false);
    renderHotkeys();
    if (showCancelToast) showToast('已取消热键录制');
    if (prior && typeof prior.focus === 'function') {
      try { prior.focus({ preventScroll: true }); } catch (error) { /* noop */ }
    }
    capturePreviousFocus = null;
  }

  function normalizeKeyName(key) {
    if (key === ' ') return 'Space';
    if (key === 'Esc') return 'Escape';
    if (typeof key === 'string' && key.length === 1) return key.toUpperCase();
    return key;
  }

  function comboFromEvent(event) {
    const base = normalizeKeyName(event.key);
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(base)) return null;
    const parts = [];
    if (event.ctrlKey) parts.push('Ctrl');
    if (event.altKey) parts.push('Alt');
    if (event.shiftKey && base !== 'Shift') parts.push('Shift');
    if (event.metaKey) parts.push('Meta');
    parts.push(base);
    return parts.join('+');
  }

  function assignHotkey(action, combo) {
    let swappedAction = null;
    const oldKey = state.hotkeys[action];
    if (oldKey === combo) {
      endHotkeyCapture(false);
      showToast(`「${HOTKEY_META[action].name}」已使用 ${combo}`);
      return;
    }
    HOTKEY_ACTIONS.forEach((other) => {
      if (other !== action && state.hotkeys[other] === combo) {
        swappedAction = other;
        state.hotkeys[other] = oldKey || null;
      }
    });
    state.hotkeys[action] = combo;
    endHotkeyCapture(false);
    renderHotkeys();
    saveState(false);
    if (swappedAction) {
      showToast(`已绑定 ${combo}，并与「${HOTKEY_META[swappedAction].name}」自动交换`);
    } else {
      showToast(`「${HOTKEY_META[action].name}」已绑定为 ${combo}`);
    }
  }

  $$('.key-cap[data-key-action]').forEach((cap) => {
    cap.addEventListener('click', () => {
      const action = cap.dataset.keyAction;
      if (capturingAction === action) {
        endHotkeyCapture(true);
      } else {
        startHotkeyCapture(action);
      }
    });
  });

  $$('.key-clear').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.clearAction;
      if (!state.hotkeys[action]) return;
      if (capturingAction === action) endHotkeyCapture(false);
      state.hotkeys[action] = null;
      renderHotkeys();
      saveState(false);
      showToast(`已清除「${HOTKEY_META[action].name}」热键`);
    });
  });

  $('#resetHotkeysBtn').addEventListener('click', () => {
    endHotkeyCapture(false);
    state.hotkeys = { ...DEFAULT_HOTKEYS };
    renderHotkeys();
    saveState(false);
    showToast('已恢复默认热键方案');
  });

  // ───────────────────────────── 自动换号 ─────────────────────────────

  let accountLogs = [];

  function appendAccountLog(text) {
    accountLogs.unshift({ time: nowTimeString(), text });
    if (accountLogs.length > 30) accountLogs.length = 30;
    renderAccountLog();
  }

  function renderAccountLog() {
    if (!accountLog) return;
    accountLog.innerHTML = '';
    if (!accountLogs.length) {
      const empty = document.createElement('div');
      empty.className = 'account-log-line';
      empty.textContent = '暂无轮换记录';
      accountLog.appendChild(empty);
      return;
    }
    accountLogs.forEach((entry) => {
      const row = document.createElement('div');
      row.className = 'account-log-line';
      const time = document.createElement('span');
      time.className = 'account-log-time';
      time.textContent = `[${entry.time}]`;
      const text = document.createElement('span');
      text.textContent = entry.text;
      row.append(time, text);
      accountLog.appendChild(row);
    });
  }

  function activeAccount() {
    return state.accounts[state.activeAccount] || state.accounts[0];
  }

  function accountRemaining(account) {
    const completed = Math.max(0, Number(account.completed) || 0);
    return state.switchEvery - (completed % state.switchEvery);
  }

  function renderAccountSummary() {
    if (!accountSummaryText) return;
    accountSummaryText.textContent = '';
    const prefix = state.autoSwitchEnabled
      ? `下次切换：完成 ${accountRemaining(activeAccount())} 局后 · ${state.switchStrategy}`
      : `自动换号未启用 · 当前策略：${state.switchStrategy}`;
    accountSummaryText.textContent = prefix;
    if (state.autoSwitchEnabled) {
      const strong = document.createElement('strong');
      strong.textContent = `${accountRemaining(activeAccount())}`;
      accountSummaryText.textContent = '';
      accountSummaryText.append('下次切换：完成 ', strong, ` 局后 · ${state.switchStrategy}`);
    }
  }

  function renderAccounts() {
    if (!accountList) return;
    accountList.innerHTML = '';
    state.accounts.forEach((account, index) => {
      const card = document.createElement('div');
      card.className = `account-card${index === state.activeAccount ? ' active' : ''}`;
      card.dataset.index = String(index);
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `${account.name}，已完成 ${account.completed} 局，点击设为当前账号`);

      const avatar = document.createElement('span');
      avatar.className = 'account-avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = Array.from(account.name || '号')[0] || '号';

      const info = document.createElement('div');
      info.className = 'account-info';
      const nameRow = document.createElement('div');
      nameRow.className = 'account-name-row';
      const name = document.createElement('span');
      name.className = 'account-name';
      name.textContent = account.name;
      nameRow.appendChild(name);
      if (index === state.activeAccount) {
        const badge = document.createElement('span');
        badge.className = 'account-current';
        badge.textContent = '使用中';
        nameRow.appendChild(badge);
      }
      const meta = document.createElement('div');
      meta.className = 'account-meta';
      meta.textContent = index === state.activeAccount
        ? `当前账号 · 已完成 ${account.completed} 局`
        : `已完成 ${account.completed} 局 · 轮换可用`;
      info.append(nameRow, meta);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'account-remove';
      remove.dataset.index = String(index);
      remove.title = '移除账号';
      remove.setAttribute('aria-label', `移除账号 ${account.name}`);
      remove.disabled = state.accounts.length <= 1;
      remove.innerHTML = '<svg viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2 2l6 6M8 2 2 8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>';

      card.append(avatar, info, remove);
      accountList.appendChild(card);
    });
    renderAccountSummary();
  }

  accountList.addEventListener('click', (event) => {
    const remove = event.target.closest('.account-remove');
    if (remove) {
      removeAccount(Number(remove.dataset.index));
      return;
    }
    const card = event.target.closest('.account-card');
    if (card) switchToAccount(Number(card.dataset.index), '手动选择');
  });

  accountList.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('.account-card');
    if (!card) return;
    event.preventDefault();
    switchToAccount(Number(card.dataset.index), '手动选择');
  });

  function pickNextAccountIndex() {
    const total = state.accounts.length;
    if (total < 2) return state.activeAccount;
    if (state.switchStrategy === '随机切换') {
      const candidates = state.accounts.map((_, index) => index).filter((index) => index !== state.activeAccount);
      return candidates[Math.floor(Math.random() * candidates.length)];
    }
    if (state.switchStrategy === '最少对局优先') {
      let bestIndex = -1;
      let bestCompleted = Infinity;
      state.accounts.forEach((account, index) => {
        if (index === state.activeAccount) return;
        const completed = Number(account.completed) || 0;
        if (completed < bestCompleted) {
          bestCompleted = completed;
          bestIndex = index;
        }
      });
      return bestIndex >= 0 ? bestIndex : (state.activeAccount + 1) % total;
    }
    return (state.activeAccount + 1) % total;
  }

  function switchToAccount(targetIndex, reason = '手动切换') {
    if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= state.accounts.length) return false;
    if (targetIndex === state.activeAccount) {
      showToast(`「${activeAccount().name}」已是当前账号`);
      return false;
    }
    const from = activeAccount().name;
    state.activeAccount = targetIndex;
    const to = activeAccount().name;
    appendAccountLog(`${reason}：从「${from}」切换到「${to}」`);
    renderAccounts();
    saveState(false);
    showToast(`已切换到「${to}」`);
    return true;
  }

  function cycleAccount(reason = '手动切换') {
    if (state.accounts.length < 2) {
      showToast('请先添加至少两个账号');
      return false;
    }
    return switchToAccount(pickNextAccountIndex(), reason);
  }

  function removeAccount(index) {
    if (state.accounts.length <= 1) {
      showToast('至少保留一个账号');
      return;
    }
    if (!Number.isInteger(index) || index < 0 || index >= state.accounts.length) return;
    const [removed] = state.accounts.splice(index, 1);
    if (index < state.activeAccount) state.activeAccount -= 1;
    if (state.activeAccount >= state.accounts.length) state.activeAccount = state.accounts.length - 1;
    appendAccountLog(`已移除账号「${removed.name}」，当前账号：${activeAccount().name}`);
    renderAccounts();
    saveState(false);
    showToast(`已移除「${removed.name}」`);
  }

  accountAddForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = accountAddInput.value.trim();
    if (!name) {
      showToast('请输入账号备注名');
      accountAddInput.focus();
      return;
    }
    if (state.accounts.some((account) => account.name === name)) {
      showToast('该备注名已存在，请换一个');
      accountAddInput.select();
      return;
    }
    if (state.accounts.length >= MAX_ACCOUNTS) {
      showToast(`账号列表最多保留 ${MAX_ACCOUNTS} 个账号`);
      return;
    }
    state.accounts.push({ id: `acc-${Date.now().toString(36)}`, name, completed: 0 });
    accountAddInput.value = '';
    appendAccountLog(`已添加账号「${name}」`);
    renderAccounts();
    saveState(false);
    showToast(`已添加账号「${name}」`);
  });

  function adjustSwitchEvery(delta) {
    const next = clamp(state.switchEvery + delta, 1, 50);
    if (next === state.switchEvery) {
      showToast(next === 1 ? '每轮最少为 1 局' : '每轮最多为 50 局');
      return;
    }
    state.switchEvery = next;
    switchEvery.value = String(next);
    renderAccountSummary();
    saveState(false);
  }

  $('#switchEveryMinus').addEventListener('click', () => adjustSwitchEvery(-1));
  $('#switchEveryPlus').addEventListener('click', () => adjustSwitchEvery(1));
  switchEvery.addEventListener('change', () => {
    const parsed = parseInt(switchEvery.value, 10);
    state.switchEvery = clamp(Number.isFinite(parsed) ? parsed : DEFAULT_STATE.switchEvery, 1, 50);
    switchEvery.value = String(state.switchEvery);
    renderAccountSummary();
    saveState(false);
  });

  switchStrategy.addEventListener('change', () => {
    state.switchStrategy = switchStrategy.value;
    appendAccountLog(`切换策略已调整为「${state.switchStrategy}」`);
    renderAccountSummary();
    saveState(false);
    showToast(`切换策略：${state.switchStrategy}`);
  });

  $('#switchNowBtn').addEventListener('click', () => cycleAccount('手动立即切换'));
  $('#switchNowBtn2').addEventListener('click', () => cycleAccount('手动立即切换'));

  // ───────────────────────────── 外观设置 ─────────────────────────────

  const themeSwatches = $$('.theme-swatch');
  const backdropButtons = $$('[data-backdrop-id]');
  const radiusButtons = $$('[data-radius-id]');

  function applyAppearance() {
    app.dataset.theme = state.theme;
    app.dataset.backdrop = state.backdrop;
    app.dataset.radius = state.radiusStyle;
    app.dataset.motion = state.motionEnabled ? 'on' : 'off';
  }

  function renderAppearanceUI() {
    themeSwatches.forEach((button) => {
      const isActive = button.dataset.themeId === state.theme;
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    });
    backdropButtons.forEach((button) => {
      const isActive = button.dataset.backdropId === state.backdrop;
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    });
    radiusButtons.forEach((button) => {
      const isActive = button.dataset.radiusId === state.radiusStyle;
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    });
    const summary = $('#appearanceSummary');
    if (summary) {
      summary.textContent = `${THEME_LABELS[state.theme]} · ${BACKDROP_LABELS[state.backdrop]} · ${RADIUS_LABELS[state.radiusStyle]}`;
    }
    const names = $('#appearanceSwatchNames');
    if (names) {
      names.innerHTML = `${THEME_LABELS[state.theme]}强调色<br>${BACKDROP_LABELS[state.backdrop]}背景`;
    }
  }

  themeSwatches.forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.themeId;
      if (!THEME_IDS.includes(next)) return;
      state.theme = next;
      applyAppearance();
      renderAppearanceUI();
      saveState(false);
      showToast(`已切换为「${THEME_LABELS[next]}」强调色`);
    });
  });

  backdropButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.backdropId;
      if (!BACKDROP_IDS.includes(next)) return;
      state.backdrop = next;
      applyAppearance();
      renderAppearanceUI();
      saveState(false);
      showToast(`已切换为「${BACKDROP_LABELS[next]}」背景`);
    });
  });

  radiusButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.radiusId;
      if (!RADIUS_IDS.includes(next)) return;
      state.radiusStyle = next;
      applyAppearance();
      renderAppearanceUI();
      saveState(false);
      showToast(`已切换为「${RADIUS_LABELS[next]}」圆角`);
    });
  });

  $('#resetAppearanceBtn').addEventListener('click', () => {
    state.theme = DEFAULT_STATE.theme;
    state.backdrop = DEFAULT_STATE.backdrop;
    state.radiusStyle = DEFAULT_STATE.radiusStyle;
    state.motionEnabled = DEFAULT_STATE.motionEnabled;
    applyAppearance();
    renderAppearanceUI();
    renderToggles();
    saveState(false);
    showToast('已恢复默认外观');
  });

  $('#applyAppearanceBtn').addEventListener('click', () => {
    persistState();
    showToast('当前外观已保存到本机');
  });

  // ───────────────────────────── 公告活动 ─────────────────────────────

  let noticeFilter = 'all';
  const noticeTabs = $('#noticeTabs');
  const noticeList = $('#noticeList');
  const noticeCount = $('#noticeCount');

  function renderNotices() {
    if (!noticeList) return;
    const filtered = noticeFilter === 'all'
      ? NOTICE_ITEMS
      : NOTICE_ITEMS.filter((item) => item.kindKey === noticeFilter);
    noticeList.innerHTML = '';
    if (noticeCount) {
      const typeLabel = noticeFilter === 'all' ? '消息' : ({ notice: '公告', activity: '活动', update: '更新' }[noticeFilter] || '消息');
      noticeCount.textContent = `共 ${filtered.length} 条${typeLabel}`;
    }
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'notice-empty';
      empty.textContent = '该分类下暂时没有消息';
      noticeList.appendChild(empty);
      return;
    }
    filtered.forEach((item, index) => {
      const card = document.createElement('article');
      card.className = 'notice-card';
      card.dataset.noticeId = item.id;
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `${item.kind}：${item.title}，点击查看详情`);
      card.style.animationDelay = `${index * 45}ms`;

      const badge = document.createElement('span');
      badge.className = `notice-badge${item.kindKey === 'activity' ? ' activity' : item.kindKey === 'update' ? ' update' : ''}`;
      badge.textContent = item.kind;

      const main = document.createElement('div');
      main.className = 'notice-main';
      const titleRow = document.createElement('div');
      titleRow.className = 'notice-title-row';
      const title = document.createElement('span');
      title.className = 'notice-title';
      title.textContent = item.title;
      titleRow.appendChild(title);
      if (item.pinned) {
        const pin = document.createElement('span');
        pin.className = 'notice-pin';
        pin.textContent = '置顶';
        titleRow.appendChild(pin);
      }
      const summary = document.createElement('div');
      summary.className = 'notice-summary';
      summary.textContent = item.summary;
      main.append(titleRow, summary);

      const side = document.createElement('div');
      side.className = 'notice-side';
      const date = document.createElement('span');
      date.className = 'notice-date';
      date.textContent = item.date;
      const arrow = document.createElement('span');
      arrow.className = 'notice-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.innerHTML = '<svg viewBox="0 0 10 10" fill="none"><path d="M3.6 1.8 7 5l-3.4 3.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      side.append(date, arrow);

      card.append(badge, main, side);
      noticeList.appendChild(card);
    });
  }

  noticeTabs.addEventListener('click', (event) => {
    const tab = event.target.closest('.seg-tab');
    if (!tab) return;
    noticeFilter = tab.dataset.filter || 'all';
    $$('.seg-tab', noticeTabs).forEach((item) => {
      const active = item === tab;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', String(active));
    });
    renderNotices();
  });

  function openInfoModal({ kind = '公告', date = '', title = '', html = '' }) {
    $('#infoKind').textContent = kind;
    $('#infoDate').textContent = date;
    $('#infoTitle').textContent = title;
    $('#infoBody').innerHTML = html;
    infoModal.hidden = false;
    const body = $('#infoBody');
    if (body) body.scrollTop = 0;
    requestAnimationFrame(() => {
      const closeBtn = $('#infoCloseBtn');
      if (closeBtn) closeBtn.focus({ preventScroll: true });
    });
  }

  function closeInfoModal() {
    if (infoModal.hidden) return;
    infoModal.hidden = true;
    if (currentInfoTrigger && typeof currentInfoTrigger.focus === 'function') {
      try { currentInfoTrigger.focus({ preventScroll: true }); } catch (error) { /* noop */ }
    }
    currentInfoTrigger = null;
  }

  function openNoticeById(id) {
    const item = NOTICE_ITEMS.find((notice) => notice.id === id);
    if (!item) return;
    currentInfoTrigger = document.activeElement;
    openInfoModal({
      kind: item.kind,
      date: item.date,
      title: item.title,
      html: item.content.join('')
    });
  }

  noticeList.addEventListener('click', (event) => {
    const card = event.target.closest('.notice-card');
    if (card) openNoticeById(card.dataset.noticeId);
  });

  noticeList.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('.notice-card');
    if (!card) return;
    event.preventDefault();
    openNoticeById(card.dataset.noticeId);
  });

  $('#infoCloseBtn').addEventListener('click', closeInfoModal);
  $('#infoCloseX').addEventListener('click', closeInfoModal);
  infoModal.addEventListener('click', (event) => {
    if (event.target === infoModal) closeInfoModal();
  });

  // ───────────────────────────── 更新日志 ─────────────────────────────

  const checkUpdateBtn = $('#checkUpdateBtn');
  const checkUpdateLabel = $('#checkUpdateLabel');
  const updateCenter = $('#updateCenter');
  const updateStatusTitle = $('#updateStatusTitle');
  const updateStatusPill = $('#updateStatusPill');
  const updateSummary = $('#updateSummary');
  const updateCurrentVersion = $('#updateCurrentVersion');
  const updateLatestVersion = $('#updateLatestVersion');
  const updateReleaseNotes = $('#updateReleaseNotes');
  const updateReleaseNotesText = $('#updateReleaseNotesText');
  const updateProgress = $('#updateProgress');
  const updateProgressLabel = $('#updateProgressLabel');
  const updateProgressPercent = $('#updateProgressPercent');
  const updateProgressTrack = $('#updateProgressTrack');
  const updateProgressFill = $('#updateProgressFill');
  const updateProgressBytes = $('#updateProgressBytes');
  const updateProgressSpeed = $('#updateProgressSpeed');
  const updateError = $('#updateError');
  const updateMeta = $('#updateMeta');
  const updateActionBtn = $('#updateActionBtn');
  const updateActionLabel = $('#updateActionLabel');
  const updateCancelBtn = $('#updateCancelBtn');
  const logNavItem = $('.nav-item[data-page="log"]');
  let lastUpdaterState = null;
  let updaterTransitionTimer = null;

  function versionText(value) {
    const text = String(value == null ? '' : value).trim().replace(/^v/i, '');
    return text ? `v${text}` : '—';
  }

  function formatByteSize(value) {
    let bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) bytes = 0;
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatTransferSpeed(bytesPerSecond) {
    const value = Number(bytesPerSecond);
    if (!Number.isFinite(value) || value <= 0) return '—';
    if (value < 1024) return `${Math.round(value)} B/s`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB/s`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB/s`;
  }

  function formatRemainingSeconds(seconds) {
    const value = Number(seconds);
    if (!Number.isFinite(value) || value < 0) return '';
    if (value < 60) return `${Math.max(1, Math.round(value))} 秒`;
    const minutes = Math.floor(value / 60);
    const rest = Math.round(value % 60);
    return `${minutes} 分 ${String(rest).padStart(2, '0')} 秒`;
  }

  function formatUpdateTime(value) {
    if (!value) return '尚未检查';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '尚未检查';
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  }

  function notifyUpdaterTransition(previous, next) {
    if (!previous || !next) return;
    const from = previous.status;
    const to = next.status;
    const latest = versionText(next.latestVersion || (next.release && next.release.version));
    if (from === 'checking' && to === 'available') {
      showToast(`发现新版本 ${latest}，可在更新日志下载`, 2600);
    } else if (from === 'checking' && to === 'up-to-date' && next.manual) {
      showToast(`当前已是最新版本 ${versionText(next.currentVersion)}`);
    } else if (from === 'checking' && to === 'error' && next.manual) {
      showToast('检查更新失败，请检查网络或稍后重试', 3200);
    } else if (from === 'downloading' && to === 'downloaded') {
      showToast(`更新包 ${latest} 下载完成，已通过 SHA-256 校验`, 2600);
    } else if (from === 'downloading' && to === 'available' && next.cancelled) {
      showToast('已取消下载');
    } else if (from === 'downloading' && to === 'error') {
      showToast('更新包下载失败，可点击重试下载', 3000);
    } else if (from === 'installing' && to === 'error') {
      showToast(next.error || '启动安装程序失败', 3400);
    }
  }

  function renderUpdaterState(state) {
    if (!state || typeof state !== 'object') return;
    const previous = lastUpdaterState;
    lastUpdaterState = state;
    const status = ['idle', 'checking', 'available', 'downloading', 'downloaded', 'installing', 'up-to-date', 'error'].includes(state.status)
      ? state.status
      : 'idle';
    const release = state.release && typeof state.release === 'object' ? state.release : null;
    const progress = state.progress && typeof state.progress === 'object' ? state.progress : null;
    const latestValue = state.latestVersion || (release && release.version) || '';
    const latestText = versionText(latestValue);
    const currentText = versionText(state.currentVersion || APP_VERSION);

    updateCenter.dataset.status = status;
    updateCurrentVersion.textContent = currentText;
    updateLatestVersion.textContent = latestText;
    updateLatestVersion.classList.toggle(
      'has-update',
      Boolean(latestValue && String(latestValue).replace(/^v/i, '') !== String(state.currentVersion || '').replace(/^v/i, '')
        && ['available', 'downloading', 'downloaded', 'installing'].includes(status))
    );

    const statusCopy = {
      idle: ['在线更新', '待检查'],
      checking: ['正在检查更新', '检查中'],
      available: [`发现新版本 ${latestText}`, '发现新版'],
      downloading: [`正在下载 ${latestText}`, '下载中'],
      downloaded: [`${latestText} 已下载完成`, '待安装'],
      installing: [`正在安装 ${latestText}`, '安装中'],
      'up-to-date': ['当前已是最新版本', '已是最新'],
      error: ['更新未完成', state.phase === 'check' ? '检查失败' : state.phase === 'install' ? '安装失败' : '下载失败']
    };
    const [titleText, pillText] = statusCopy[status] || statusCopy.idle;
    updateStatusTitle.textContent = titleText;
    updateStatusPill.textContent = pillText;

    const summaryCopy = {
      idle: '通过多条 GitHub 镜像线路检查新版本，下载后校验并覆盖安装。',
      checking: '正在并行连接镜像线路，先返回有效清单的线路将被采用。',
      available: '新版本已发布，下载后会自动校验完整性，再静默覆盖旧版本。',
      downloading: '正在通过镜像下载安装包；当前线路不可用时会自动尝试下一条。',
      downloaded: '安装包已保存并通过完整性校验，可以立即覆盖安装。',
      installing: '安装程序将替换旧版本文件，完成后自动重新启动。',
      'up-to-date': `当前版本 ${currentText} 已是最新，无需更新。`,
      error: state.message || '请稍后重试。'
    };
    updateSummary.textContent = summaryCopy[status] || summaryCopy.idle;

    const notesText = release && typeof release.notes === 'string' ? release.notes.trim() : '';
    const showNotes = Boolean(notesText) && ['available', 'downloading', 'downloaded', 'installing', 'error'].includes(status);
    updateReleaseNotes.hidden = !showNotes;
    if (showNotes) updateReleaseNotesText.textContent = notesText;

    const showProgress = status === 'downloading' && Boolean(progress);
    updateProgress.hidden = !showProgress;
    if (showProgress) {
      const percent = clamp(Number(progress.percent) || 0, 0, 100);
      const index = Number(progress.candidateIndex) || 1;
      const count = Number(progress.candidateCount) || 1;
      updateProgressLabel.textContent = release
        ? `正在下载 ${versionText(release.version)} · 线路 ${index}/${count}`
        : `正在下载更新 · 线路 ${index}/${count}`;
      updateProgressPercent.textContent = `${percent.toFixed(0)}%`;
      updateProgressFill.style.width = `${percent.toFixed(1)}%`;
      updateProgressTrack.setAttribute('aria-valuenow', String(Math.round(percent)));
      updateProgressBytes.textContent = `已下载 ${formatByteSize(progress.transferred)} / ${formatByteSize(progress.total)}`;
      const eta = formatRemainingSeconds(progress.etaSeconds);
      updateProgressSpeed.textContent = `${formatTransferSpeed(progress.speedBps)}${eta ? ` · 剩余 ${eta}` : ''}`;
    } else {
      updateProgressFill.style.width = '0%';
      updateProgressTrack.setAttribute('aria-valuenow', '0');
    }

    const errorText = status === 'error' && typeof state.error === 'string' ? state.error.trim() : '';
    updateError.hidden = !errorText;
    if (errorText) updateError.textContent = errorText;

    const mirrorCount = Number(state.mirrorCount) || 0;
    let metaText = '多线路镜像择优 · SHA-256 完整性校验';
    if (status === 'checking') {
      metaText = `正在并行探测 ${mirrorCount} 条线路 · GitHub 镜像自动择优`;
    } else if (status === 'available' && release) {
      metaText = `更新清单来源：${(release.mirror && release.mirror.name) || 'GitHub'} · 安装包 ${formatByteSize(release.size)}`;
    } else if (status === 'downloading' && progress) {
      metaText = `当前线路：${progress.mirrorName || 'GitHub 镜像'}（${progress.candidateIndex || 1}/${progress.candidateCount || 1}）· 失败自动回退`;
    } else if (status === 'downloaded' && release) {
      metaText = `下载线路：${(release.mirror && release.mirror.name) || '本地缓存'} · SHA-256 已校验 · 安装时自动覆盖旧版`;
    } else if (status === 'installing') {
      metaText = '安装程序已启动 · 正在退出旧版本并等待自动重启…';
    } else if (status === 'up-to-date') {
      metaText = `上次检查：${formatUpdateTime(state.checkedAt)} · 已探测 ${mirrorCount} 条更新线路`;
    } else if (status === 'error') {
      metaText = state.phase === 'check'
        ? `上次检查：${formatUpdateTime(state.checkedAt)} · 可点击右上角「检查更新」重试`
        : state.downloadReady
          ? '安装包已通过校验 · 点击「重新安装」再次启动安装程序'
          : '可点击下方按钮重试 · 下载会从首选镜像切换到备用线路';
    }
    updateMeta.textContent = metaText;

    updateActionBtn.hidden = true;
    updateActionBtn.disabled = false;
    updateActionBtn.removeAttribute('data-action');
    updateCancelBtn.hidden = true;
    updateCancelBtn.disabled = false;
    if (status === 'available') {
      updateActionBtn.hidden = false;
      updateActionBtn.dataset.action = 'download';
      updateActionLabel.textContent = '下载更新';
    } else if (status === 'downloading') {
      updateCancelBtn.hidden = false;
    } else if (status === 'downloaded') {
      updateActionBtn.hidden = false;
      updateActionBtn.dataset.action = 'install';
      updateActionLabel.textContent = '立即安装并重启';
    } else if (status === 'installing') {
      updateActionBtn.hidden = false;
      updateActionBtn.disabled = true;
      updateActionLabel.textContent = '正在安装…';
    } else if (status === 'error') {
      if (state.downloadReady) {
        updateActionBtn.hidden = false;
        updateActionBtn.dataset.action = 'install';
        updateActionLabel.textContent = '重新安装';
      } else if (release && (state.phase === 'download' || state.phase === 'install')) {
        updateActionBtn.hidden = false;
        updateActionBtn.dataset.action = 'download';
        updateActionLabel.textContent = '重试下载';
      }
    }

    const busy = ['checking', 'downloading', 'installing', 'downloaded'].includes(status);
    const lockedError = status === 'error' && state.phase !== 'check' && Boolean(release);
    checkUpdateBtn.disabled = busy || lockedError;
    const headerLabel = {
      idle: '检查更新',
      checking: '检查中…',
      available: '重新检查',
      downloading: '下载中…',
      downloaded: '待安装',
      installing: '安装中…',
      'up-to-date': '再次检查',
      error: '检查更新'
    }[status] || '检查更新';
    checkUpdateLabel.textContent = headerLabel;
    if (logNavItem) {
      logNavItem.classList.toggle('has-update', ['available', 'downloading', 'downloaded'].includes(status));
    }

    clearTimeout(updaterTransitionTimer);
    if (status === 'up-to-date') {
      updaterTransitionTimer = setTimeout(() => {
        if (!lastUpdaterState || lastUpdaterState.status !== 'up-to-date') return;
        checkUpdateLabel.textContent = '再次检查';
      }, 2200);
    }

    notifyUpdaterTransition(previous, state);
  }

  checkUpdateBtn.addEventListener('click', async () => {
    if (checkUpdateBtn.disabled) return;
    if (!desktop || typeof desktop.checkForUpdates !== 'function') {
      showToast('在线更新需在桌面端使用，请运行安装版或桌面开发版', 2600);
      return;
    }
    checkUpdateBtn.disabled = true;
    checkUpdateLabel.textContent = '检查中…';
    try {
      const state = await desktop.checkForUpdates();
      if (state) renderUpdaterState(state);
    } catch (error) {
      checkUpdateBtn.disabled = false;
      checkUpdateLabel.textContent = '检查更新';
      showToast(`检查更新失败${error && error.message ? `：${error.message}` : ''}`, 3200);
    }
  });

  updateActionBtn.addEventListener('click', () => {
    if (!desktop || updateActionBtn.disabled) return;
    const state = lastUpdaterState;
    if (!state) return;
    const action = updateActionBtn.dataset.action;
    if (action === 'download') {
      if (typeof desktop.downloadUpdate !== 'function') return;
      updateActionBtn.disabled = true;
      Promise.resolve(desktop.downloadUpdate()).then((finalState) => {
        if (finalState) renderUpdaterState(finalState);
      }).catch((error) => {
        updateActionBtn.disabled = false;
        showToast(`下载更新失败${error && error.message ? `：${error.message}` : ''}`, 3200);
      });
      return;
    }
    if (action === 'install') {
      if (typeof desktop.installUpdate !== 'function') return;
      const version = versionText(state.latestVersion || (state.release && state.release.version));
      openConfirm({
        title: `安装 ${version} 并重启`,
        desc: '安装程序会覆盖当前版本的程序文件，应用将自动退出，并在安装完成后重新启动。已保存的界面配置与日志会保留。',
        okLabel: '立即安装',
        action: () => {
          Promise.resolve(desktop.installUpdate()).then((result) => {
            if (result && result.state) renderUpdaterState(result.state);
            if (!result || !result.ok) {
              showToast((result && result.error) || '启动安装程序失败', 3400);
            }
          }).catch((error) => {
            showToast(`启动安装程序失败${error && error.message ? `：${error.message}` : ''}`, 3400);
          });
        }
      });
    }
  });

  updateCancelBtn.addEventListener('click', () => {
    if (!desktop || typeof desktop.cancelUpdateDownload !== 'function') return;
    updateCancelBtn.disabled = true;
    Promise.resolve(desktop.cancelUpdateDownload()).then((accepted) => {
      if (!accepted) updateCancelBtn.disabled = false;
    }).catch(() => {
      updateCancelBtn.disabled = false;
    });
  });

  if (desktop && typeof desktop.getUpdateState === 'function') {
    if (typeof desktop.onUpdateState === 'function') {
      desktop.onUpdateState((state) => renderUpdaterState(state));
    }
    Promise.resolve(desktop.getUpdateState()).then((state) => {
      if (state) renderUpdaterState(state);
    }).catch((error) => {
      console.warn('[updater] 读取更新状态失败：', error);
    });
    if (typeof desktop.getAppInfo === 'function') {
      Promise.resolve(desktop.getAppInfo()).then((info) => {
        if (info && info.updated) {
          setTimeout(() => showToast(`已更新至 ${versionText(info.version)}`), 600);
        }
      }).catch(() => {});
    }
  }

  // ───────────────────────────── 通用确认弹窗 ─────────────────────────────

  let confirmAction = null;
  let confirmPreviousFocus = null;

  function openConfirm({ title, desc, okLabel = '确认', action }) {
    $('#confirmTitle').textContent = title;
    $('#confirmDesc').textContent = desc;
    $('#confirmOkBtn').textContent = okLabel;
    confirmAction = action;
    confirmPreviousFocus = document.activeElement;
    confirmModal.hidden = false;
    requestAnimationFrame(() => {
      const cancel = $('#confirmCancelBtn');
      if (cancel) cancel.focus({ preventScroll: true });
    });
  }

  function closeConfirm() {
    if (confirmModal.hidden) return;
    confirmModal.hidden = true;
    confirmAction = null;
    if (confirmPreviousFocus && typeof confirmPreviousFocus.focus === 'function') {
      try { confirmPreviousFocus.focus({ preventScroll: true }); } catch (error) { /* noop */ }
    }
    confirmPreviousFocus = null;
  }

  $('#confirmCancelBtn').addEventListener('click', closeConfirm);
  $('#confirmOkBtn').addEventListener('click', () => {
    const action = confirmAction;
    closeConfirm();
    if (typeof action === 'function') action();
  });
  confirmModal.addEventListener('click', (event) => {
    if (event.target === confirmModal) closeConfirm();
  });

  // ───────────────────────────── 工具操作 ─────────────────────────────

  async function downloadFile(filename, content, mimeType) {
    if (desktop && typeof desktop.saveFile === 'function') {
      const extension = (filename.split('.').pop() || 'txt').toLowerCase();
      const isJson = extension === 'json' || /json/i.test(mimeType || '');
      const filters = isJson
        ? [{ name: 'JSON 配置文件', extensions: ['json'] }]
        : [{ name: '文本文件', extensions: ['txt'] }];
      try {
        const result = await desktop.saveFile({ defaultName: filename, content, filters });
        return result && typeof result === 'object' ? result : { saved: false };
      } catch (error) {
        return { saved: false, error: error && error.message ? error.message : '保存对话框不可用' };
      }
    }
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    setTimeout(() => {
      anchor.remove();
      URL.revokeObjectURL(url);
    }, 500);
    return { saved: true, browser: true };
  }

  function handleExportFailure(result) {
    if (result && result.canceled) showToast('已取消导出');
    else showToast(`导出失败${result && result.error ? '：' + result.error : ''}`);
  }

  function updateLastTool(label) {
    if (lastToolRun) lastToolRun.textContent = `最近操作：${label} · ${nowTimeString()}`;
  }

  $('#exportConfigBtn').addEventListener('click', async () => {
    const payload = {
      app: APP_NAME,
      kind: 'meimodaxian-ui-config',
      version: 1,
      exportedAt: new Date().toISOString(),
      config: persistedState()
    };
    const result = await downloadFile(`meimodaxian-config-${dateStamp()}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    if (!result || !result.saved) {
      handleExportFailure(result);
      return;
    }
    updateLastTool('导出配置');
    appendLog('已生成配置备份文件', 'success');
    showToast('配置备份已生成');
  });

  const importFileInput = $('#importFileInput');
  $('#importConfigBtn').addEventListener('click', () => importFileInput.click());
  importFileInput.addEventListener('change', async () => {
    const file = importFileInput.files && importFileInput.files[0];
    if (!file) return;
    try {
      if (file.size > 256 * 1024) throw new Error('file-too-large');
      const text = await file.text();
      const parsed = JSON.parse(text);
      const candidate = parsed && parsed.config && typeof parsed.config === 'object' ? parsed.config : parsed;
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new Error('invalid');
      const allowedKeys = Object.keys(DEFAULT_STATE);
      const hasKnownKey = Object.keys(candidate).some((key) => allowedKeys.includes(key));
      if (!hasKnownKey) throw new Error('invalid');
      state = sanitizeLoadedState(candidate);
      syncAllControlsFromState();
      renderAll();
      saveState(false);
      accountLogs = [];
      appendAccountLog(`已导入配置，当前账号：${activeAccount().name}`);
      appendLog('已导入本地配置备份', 'success');
      updateLastTool('导入配置');
      showToast('配置已导入并应用');
    } catch (error) {
      showToast('配置文件格式无效，请选择正确的备份文件');
    } finally {
      importFileInput.value = '';
    }
  });

  $('#exportLogBtn').addEventListener('click', async () => {
    const content = logLines.innerText.trim();
    const text = [
      `${APP_NAME} · 运行日志`,
      `导出时间：${isoDate()} ${nowTimeString()}`,
      '',
      content || '（暂无日志）',
      ''
    ].join('\r\n');
    const result = await downloadFile(`meimodaxian-log-${dateStamp()}.txt`, text, 'text/plain;charset=utf-8');
    if (!result || !result.saved) {
      handleExportFailure(result);
      return;
    }
    updateLastTool('导出运行日志');
    showToast('运行日志已导出');
  });

  $('#hotkeyCheckBtn').addEventListener('click', () => {
    currentInfoTrigger = document.activeElement;
    const seen = new Map();
    const conflicts = [];
    HOTKEY_ACTIONS.forEach((action) => {
      const key = state.hotkeys[action];
      if (!key) return;
      if (seen.has(key)) conflicts.push(`${key}（${HOTKEY_META[seen.get(key)].name} / ${HOTKEY_META[action].name}）`);
      else seen.set(key, action);
    });
    const rows = HOTKEY_ACTIONS.map((action) => {
      const key = state.hotkeys[action];
      return `<div class="diagnostic-row"><span class="diagnostic-name">${HOTKEY_META[action].name}</span><span class="diagnostic-state">${key ? key : '未绑定'}</span></div>`;
    }).join('');
    const summary = conflicts.length
      ? `<p>发现 <strong>${conflicts.length}</strong> 处按键冲突：${conflicts.join('、')}。建议重新录制其中一个热键。</p>`
      : `<p>共检查 <strong>${HOTKEY_ACTIONS.length}</strong> 个全局热键，已绑定 <strong>${boundHotkeyCount()}</strong> 个，未发现冲突。</p>`;
    openInfoModal({
      kind: '自检结果',
      date: `${isoDate()} ${nowTimeString()}`,
      title: '快捷键自检报告',
      html: `${summary}<div class="diagnostic-list">${rows}</div><p style="margin-top: 10px;">提示：如果某个热键显示为「未绑定」，可以在「按键设置」中重新录制。</p>`
    });
    updateLastTool('快捷键自检');
    showToast(conflicts.length ? '自检完成：发现热键冲突' : '自检完成：热键状态正常');
  });

  let screenshotTesting = false;
  async function runScreenshotTest(source = 'button') {
    if (screenshotTesting) {
      showToast('截图测试正在进行中');
      return;
    }
    screenshotTesting = true;
    const button = $('#screenshotTestBtn');
    if (button) button.disabled = true;
    const triggerNote = source === 'hotkey' ? '（快捷键触发）' : '';
    appendLog(`开始真实截图测试 · 当前方式：${state.capture}${triggerNote}`);
    if (!desktop || typeof desktop.capturePubg !== 'function') {
      screenshotTesting = false;
      if (button) button.disabled = false;
      appendLog('截图测试需要在桌面端运行，浏览器预览模式不会抓取游戏画面');
      showToast('请在桌面端运行截图测试');
      return;
    }
    showToast('正在查找 PUBG 并截取画面…', 2600);
    try {
      const result = await desktop.capturePubg();
      if (!result || !result.ok || !result.capture) {
        throw new Error((result && result.error) || '截图返回为空');
      }
      const capture = result.capture;
      applyEngineFrame({
        serial: Date.now(),
        at: Date.now(),
        width: capture.width,
        height: capture.height,
        brightness: capture.brightness,
        foreground: capture.foreground,
        state: capture.state,
        stateLabel: capture.stateLabel,
        lines: [],
        target: null,
        actionTaken: null,
        dataUrl: capture.dataUrl
      });
      if (capture.dataUrl) {
        // 确保截图测试的结果在控制台实时画面中可见，即使当前停在工具页。
        gameTargetText.textContent = `测试截图 · ${capture.width}×${capture.height}`;
        gameTargetText.title = gameTargetText.textContent;
      }
      const ocrNote = capture.ocrAvailable ? `识别 ${Number(capture.ocrLineCount) || 0} 行` : 'OCR 不可用';
      appendLog(
        `截图测试完成 · PID ${capture.pid} · ${capture.width}×${capture.height} · 亮度 ${Number(capture.brightness || 0).toFixed(1)} · 画面：${capture.stateLabel || capture.state || '未知'} · ${ocrNote}`,
        capture.dataUrl ? 'success' : 'warn'
      );
      if (capture.ocrError) appendLog(`OCR 提示：${capture.ocrError}`, 'warn');
      showToast(`截图成功 · ${capture.width}×${capture.height} · ${capture.stateLabel || '画面已捕获'}`, 2600);
      updateLastTool('截图测试');
    } catch (error) {
      const message = friendlyEngineError(error);
      appendLog(`截图测试未完成：${message}`, 'warn');
      showToast(`截图未完成：${message}`, 3200);
    } finally {
      screenshotTesting = false;
      if (button) button.disabled = false;
    }
  }
  $('#screenshotTestBtn').addEventListener('click', () => runScreenshotTest('button'));

  function resetInterfaceConfig() {
    const savedAccounts = deepCopy(state.accounts);
    const savedActive = state.activeAccount;
    state = deepCopy(DEFAULT_STATE);
    state.accounts = savedAccounts;
    state.activeAccount = clamp(savedActive, 0, savedAccounts.length - 1);
    endHotkeyCapture(false);
    syncAllControlsFromState();
    renderAll();
    saveState(false);
    accountLogs = [];
    appendAccountLog(`已恢复默认配置，当前账号：${activeAccount().name}`);
    updateLastTool('重置界面配置');
    appendLog('已恢复默认界面配置（账号列表已保留）');
    showToast('界面配置已恢复默认');
  }

  $('#resetConfigBtn').addEventListener('click', () => {
    openConfirm({
      title: '恢复默认界面配置？',
      desc: '主题、热键、通知、细节设置与轮换策略会回到初始状态；已添加的账号列表会保留。',
      okLabel: '确认恢复',
      action: resetInterfaceConfig
    });
  });

  // ───────────────────────────── 全局热键 ─────────────────────────────

  function isTypingTarget(target) {
    if (!(target instanceof Element)) return false;
    if (target.isContentEditable) return true;
    const tag = target.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const type = (target.getAttribute('type') || 'text').toLowerCase();
      return ['text', 'number', 'password', 'time', 'search', 'email', 'url', 'tel'].includes(type);
    }
    return false;
  }

  function togglePanelByHotkey() {
    if (closedScreen.hidden === false) return;
    minimizedOverlay.hidden = !minimizedOverlay.hidden;
    if (minimizedOverlay.hidden) {
      showToast('面板已恢复显示');
    }
  }

  function triggerHotkeyAction(action) {
    if (closedScreen.hidden === false) return;
    switch (action) {
      case 'start':
        if (!startAutomation('hotkey')) showToast('自动化流程已在运行中');
        break;
      case 'stop':
        if (!stopAutomation('hotkey')) showToast('当前没有正在运行的自动化流程');
        break;
      case 'supply':
        state.supplyEnabled = !state.supplyEnabled;
        renderToggles();
        saveState(false);
        showToast(`定时补给已${state.supplyEnabled ? '开启' : '关闭'}`);
        break;
      case 'capture':
        runScreenshotTest('hotkey');
        break;
      case 'panel':
        togglePanelByHotkey();
        break;
      case 'switch':
        cycleAccount('快捷键切换');
        break;
      default:
        break;
    }
  }

  window.addEventListener('keydown', (event) => {
    // 弹窗优先处理
    if (!confirmModal.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeConfirm();
      } else if (event.key === 'Tab') {
        // 简单的两按钮焦点循环
        const focusables = [$('#confirmCancelBtn'), $('#confirmOkBtn')];
        const currentIndex = focusables.indexOf(document.activeElement);
        if (currentIndex !== -1) {
          event.preventDefault();
          const nextIndex = (currentIndex + (event.shiftKey ? -1 : 1) + focusables.length) % focusables.length;
          focusables[nextIndex].focus();
        }
      }
      return;
    }
    if (!infoModal.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeInfoModal();
      }
      return;
    }
    if (!closeModal.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeModal.hidden = true;
        $('#closeBtn').focus();
      }
      return;
    }
    if (closedScreen.hidden === false) return;

    if (capturingAction) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        endHotkeyCapture(true);
        return;
      }
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const combo = comboFromEvent(event);
      if (combo) assignHotkey(capturingAction, combo);
      return;
    }

    if (event.repeat) return;
    if (isTypingTarget(event.target)) return;

    const combo = comboFromEvent(event);
    if (!combo) return;
    const matchedAction = HOTKEY_ACTIONS.find((action) => state.hotkeys[action] && state.hotkeys[action] === combo);
    if (matchedAction) {
      event.preventDefault();
      event.stopPropagation();
      // 桌面端由主进程的 globalShortcut 统一触发，避免焦点在窗口内时重复执行。
      if (!desktop) triggerHotkeyAction(matchedAction);
    }
  }, true);

  // ───────────────────────────── 通用开关事件 ─────────────────────────────

  toggleButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset.toggle;
      if (!(key in DEFAULT_STATE) || typeof DEFAULT_STATE[key] !== 'boolean') return;
      state[key] = !state[key];
      renderToggles();
      if (key === 'motionEnabled') applyAppearance();
      if (key === 'dndEnabled' || key === 'notifySound') updateNotifyUI();
      if (key === 'autoSwitchEnabled') {
        appendAccountLog(`自动换号已${state[key] ? '启用' : '关闭'}`);
        renderAccountSummary();
        showToast(state[key] ? `自动换号已启用 · 每 ${state.switchEvery} 局切换` : '自动换号已关闭');
      }
      if (key === 'supplyEnabled') {
        showToast(`定时补给已${state[key] ? '开启' : '关闭'}`);
      }
      saveState(true);
    });
  });

  // ───────────────────────────── 弹窗与窗口按钮 ─────────────────────────────

  function openCloseModal() {
    if (!infoModal.hidden) infoModal.hidden = true;
    if (!confirmModal.hidden) {
      confirmModal.hidden = true;
      confirmAction = null;
      confirmPreviousFocus = null;
    }
    if (closedScreen.hidden === false) return;
    closeModal.hidden = false;
    requestAnimationFrame(() => {
      const cancel = $('#cancelCloseBtn');
      if (cancel) cancel.focus({ preventScroll: true });
    });
  }

  $('#minBtn').addEventListener('click', () => {
    if (desktop && typeof desktop.minimize === 'function') {
      desktop.minimize();
      return;
    }
    minimizedOverlay.hidden = false;
  });
  const maxBtn = $('#maxBtn');
  if (maxBtn) {
    maxBtn.addEventListener('click', () => {
      if (desktop && typeof desktop.toggleMaximize === 'function') desktop.toggleMaximize();
    });
  }
  $('#restoreBtn').addEventListener('click', () => {
    minimizedOverlay.hidden = true;
  });

  $('#closeBtn').addEventListener('click', openCloseModal);
  $('#cancelCloseBtn').addEventListener('click', () => {
    closeModal.hidden = true;
    $('#closeBtn').focus({ preventScroll: true });
  });
  $('#confirmCloseBtn').addEventListener('click', () => {
    closeModal.hidden = true;
    if (desktop && typeof desktop.confirmClose === 'function') {
      try { persistState(); } catch (error) { /* 存储不可用时仍可退出 */ }
      desktop.confirmClose();
      return;
    }
    if (running) {
      running = false;
      stopElapsedTimer();
      renderRunState();
    }
    closedScreen.hidden = false;
  });
  closeModal.addEventListener('click', (event) => {
    if (event.target === closeModal) {
      closeModal.hidden = true;
      $('#closeBtn').focus({ preventScroll: true });
    }
  });
  $('#reopenBtn').addEventListener('click', () => {
    closedScreen.hidden = true;
    minimizedOverlay.hidden = true;
    showPage('control');
    showToast('欢迎回来');
  });

  if (desktop) {
    const closeTitle = $('#closeTitle');
    const closeDesc = $('#closeDesc');
    const confirmCloseBtn = $('#confirmCloseBtn');
    const minimizedDesc = $('#minimizedDesc');
    const toolsFooterText = $('#toolsFooterText');
    if (closeTitle) closeTitle.textContent = '退出魅魔大仙？';
    if (closeDesc) closeDesc.textContent = '退出后将停止后台运行并注销全局热键；本机配置已自动保存。';
    if (confirmCloseBtn) confirmCloseBtn.textContent = '退出程序';
    if (minimizedDesc) minimizedDesc.textContent = '面板已收起 · 按面板热键恢复显示';
    if (toolsFooterText) toolsFooterText.textContent = '导出的文件会通过系统保存对话框写入本机，不会上传到网络。';

    function applyMaximizedState(isMaximized) {
      app.classList.toggle('is-maximized', Boolean(isMaximized));
      if (!maxBtn) return;
      maxBtn.setAttribute('aria-label', isMaximized ? '还原窗口' : '最大化窗口');
      maxBtn.title = isMaximized ? '还原' : '最大化';
    }

    if (typeof desktop.isMaximized === 'function') {
      desktop.isMaximized().then(applyMaximizedState).catch(() => applyMaximizedState(false));
    }
    if (typeof desktop.onMaximizedChanged === 'function') desktop.onMaximizedChanged(applyMaximizedState);
    if (typeof desktop.onCloseRequested === 'function') desktop.onCloseRequested(openCloseModal);
    if (typeof desktop.onPanelRestored === 'function') {
      desktop.onPanelRestored(() => {
        minimizedOverlay.hidden = true;
        if (closedScreen.hidden === false) return;
        showToast('面板已恢复显示');
      });
    }
    if (typeof desktop.onHotkeyTriggered === 'function') {
      desktop.onHotkeyTriggered((action) => {
        if (capturingAction) return;
        if (closedScreen.hidden === false) return;
        if (!confirmModal.hidden || !infoModal.hidden || !closeModal.hidden) return;
        triggerHotkeyAction(action);
      });
    }
    if (typeof desktop.onEngineStatus === 'function') desktop.onEngineStatus(applyEngineStatus);
    if (typeof desktop.onEngineStats === 'function') desktop.onEngineStats(applyEngineStats);
    if (typeof desktop.onEngineLog === 'function') desktop.onEngineLog(appendEngineLog);
    if (typeof desktop.onEngineFrame === 'function') desktop.onEngineFrame(applyEngineFrame);
    if (typeof desktop.getEngineStatus === 'function') {
      desktop.getEngineStatus().then((snapshot) => {
        if (!snapshot) return;
        if (snapshot.stats) applyEngineStats(snapshot.stats);
        if (snapshot.status) applyEngineStatus(snapshot.status);
      }).catch((error) => {
        appendLog(`读取自动化引擎状态失败：${friendlyEngineError(error)}`, 'warn');
      });
    }
    // 录制期间如果窗口失焦，恢复全局热键注册，避免快捷键长期处于暂停状态。
    window.addEventListener('blur', () => {
      if (capturingAction) endHotkeyCapture(false);
    });
  }

  // ───────────────────────────── 渲染全部 ─────────────────────────────

  function syncAllControlsFromState() {
    syncSettingSelects();
    syncTaskInputs();
    syncPasswordToDefault();
    applyNotifyControls();
    switchEvery.value = String(state.switchEvery);
    switchStrategy.value = state.switchStrategy;
    // 通知与任务输入由 state 驱动，避免导入或恢复默认后残留旧值。
    const daily = $('#shutdownTime');
    if (daily) daily.value = state.shutdownTime;
  }

  function renderAll() {
    renderRunState();
    renderModes();
    renderToggles();
    renderHotkeys();
    applyNotifyControls();
    updateNotifyUI();
    renderAccounts();
    renderAccountLog();
    applyAppearance();
    renderAppearanceUI();
    renderNotices();
  }

  function boot() {
    applyAppearance();
    syncAllControlsFromState();
    renderAll();
    showPage('control');
    if (desktop && typeof desktop.setHotkeyRecording === 'function') desktop.setHotkeyRecording(false);
    syncDesktopHotkeys(true);
    accountLogs = [];
    appendAccountLog(`已载入 ${state.accounts.length} 个账号，当前账号：${activeAccount().name}`);
    // 预加载完成后，将焦点保持在合理位置，避免打开页面自动选中输入框。
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  boot();
})();
