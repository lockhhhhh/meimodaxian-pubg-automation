/**
 * 无依赖 UI 冒烟测试：通过 Edge DevTools Protocol 驱动真实浏览器。
 * 运行：node tests/ui-smoke.mjs
 * 输出：previews/*.png 与终端测试结果。
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PREVIEWS = path.join(ROOT, 'previews');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PAGE_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

class CDP {
  constructor(url) {
    this.nextId = 1;
    this.pending = new Map();
    this.eventWaiters = new Map();
    this.errors = [];
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${message.error.message} (${JSON.stringify(message.error.data || '')})`));
        else pending.resolve(message.result);
        return;
      }
      const waiters = this.eventWaiters.get(message.method);
      if (waiters && waiters.length) {
        waiters.shift()(message.params);
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params?.exceptionDetails;
        this.errors.push(`Runtime.exceptionThrown: ${details?.text || 'unknown'} ${details?.exception?.description || ''}`);
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        const text = (message.params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ');
        if (text) this.errors.push(`console.error: ${text}`);
      }
      if (message.method === 'Log.entryAdded' && message.params?.entry?.level === 'error') {
        this.errors.push(`Log: ${message.params.entry.text}`);
      }
    });
  }

  async send(method, params = {}) {
    await this.opened;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitEvent(method, timeout = 8000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), timeout);
      const handler = (params) => {
        clearTimeout(timer);
        resolve(params);
      };
      if (!this.eventWaiters.has(method)) this.eventWaiters.set(method, []);
      this.eventWaiters.get(method).push(handler);
    });
  }

  close() {
    try { this.ws.close(); } catch (error) { /* noop */ }
  }
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (result.exceptionDetails) {
    throw new Error(`Evaluation failed: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`);
  }
  return result.result?.value;
}

async function waitForReady(cdp) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const ready = await evaluate(cdp, 'document.readyState');
    if (ready === 'complete') return;
    await sleep(100);
  }
  throw new Error('Page did not finish loading');
}

async function navigate(cdp, url) {
  const loaded = cdp.waitEvent('Page.loadEventFired', 12000);
  await cdp.send('Page.navigate', { url });
  await loaded;
  await waitForReady(cdp);
  await sleep(120);
}

async function screenshot(cdp, filename) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await writeFile(path.join(PREVIEWS, filename), Buffer.from(data, 'base64'));
}

const click = (cdp, selector) => evaluate(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Missing ${selector}'); el.click(); return true; })()`);

const textOf = (cdp, selector) => evaluate(cdp, `document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? null`);

const keydown = (cdp, init) => evaluate(cdp, `(() => { window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ bubbles: true, cancelable: true, ...init })})); return true; })()`);

const reports = [];
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    reports.push(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    reports.push(`FAIL  ${name}\n      ${error.message}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function equal(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function main() {
  await mkdir(PREVIEWS, { recursive: true });
  const port = await getFreePort();
  const profile = await mkdtemp(path.join(tmpdir(), 'mmdx-edge-'));
  const edge = spawn(EDGE, [
    `--remote-debugging-port=${port}`,
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-features=Translate,msEdgeSplitScreen',
    '--force-device-scale-factor=1',
    `--user-data-dir=${profile}`,
    'about:blank'
  ], { stdio: 'ignore' });

  let cdp = null;
  try {
    let version = null;
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (response.ok) {
          version = await response.json();
          break;
        }
      } catch (error) { /* not ready yet */ }
      await sleep(150);
    }
    if (!version) throw new Error('Edge remote debugging endpoint did not start');

    const targetResponse = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    const target = await targetResponse.json();
    cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 840, height: 560, deviceScaleFactor: 1, mobile: false
    });
    await navigate(cdp, PAGE_URL);
    await evaluate(cdp, "localStorage.clear(); true");
    await navigate(cdp, PAGE_URL);

    // ── 干净状态下的逐页截图与静态布局检查 ──
    const pageIds = ['control', 'detail', 'keys', 'notify', 'notice', 'log', 'account', 'tools', 'appearance'];
    for (const pageId of pageIds) {
      await click(cdp, `.nav-item[data-page="${pageId}"]`);
      await sleep(260);
      const active = await evaluate(cdp, `(() => { const p = document.querySelector('#page-${pageId}'); return p && p.classList.contains('active'); })()`);
      assert(active, `${pageId} page not active after nav click`);
      const overflow = await evaluate(cdp, `(() => ({ docW: document.documentElement.scrollWidth, innerW: window.innerWidth, docH: document.documentElement.scrollHeight, innerH: window.innerHeight }))()`);
      await screenshot(cdp, `${pageId}.png`);
      reports.push(`INFO  ${pageId}: doc ${overflow.docW}x${overflow.docH}, viewport ${overflow.innerW}x${overflow.innerH}`);
    }

    await check('控制台初始状态与基准布局', async () => {
      await click(cdp, '.brand');
      await sleep(120);
      equal(await textOf(cdp, '#globalStatusText'), '已停止', 'status');
      equal(await textOf(cdp, '#automationTitle'), '自动化待启动', 'automation title');
      equal(await textOf(cdp, '#statTime'), '00:00:00', 'stat time');
      equal(await textOf(cdp, '.brand-name'), '魅魔大仙', 'brand');
      const dims = await evaluate(cdp, `(() => { const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return {x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height)}; }; return { app: r('#app'), sidebar: r('.sidebar'), stats: r('.stats-panel'), log: r('.log-panel') }; })()`);
      equal(dims.app.w, 840, 'app width');
      equal(dims.app.h, 560, 'app height');
      assert(dims.sidebar.w >= 156 && dims.sidebar.w <= 162, `sidebar width ${dims.sidebar.w}`);
      assert(dims.log.y > dims.stats.y && dims.log.h >= 250, 'log panel below stats and has height');
    });

    await check('控制台启动 / 计时 / 停止 / 清空日志', async () => {
      await click(cdp, '#startBtn');
      await sleep(1150);
      equal(await textOf(cdp, '#globalStatusText'), '运行中', 'running status');
      equal(await evaluate(cdp, "document.querySelector('#startBtn').disabled"), true, 'start disabled');
      equal(await evaluate(cdp, "document.querySelector('#stopBtn').disabled"), false, 'stop enabled');
      const time = await textOf(cdp, '#statTime');
      assert(time !== '00:00:00', `timer should advance, got ${time}`);
      await click(cdp, '#stopBtn');
      await sleep(120);
      equal(await textOf(cdp, '#globalStatusText'), '已停止', 'stopped status');
      const logCount = await evaluate(cdp, "document.querySelectorAll('#logLines .log-line').length");
      assert(logCount >= 2, `log lines should grow, got ${logCount}`);
      await click(cdp, '#clearLogBtn');
      equal(await evaluate(cdp, "document.querySelectorAll('#logLines .log-line').length"), 0, 'cleared logs');
    });

    await check('细节设置：模式互斥、坐标开关、下拉与持久化', async () => {
      await click(cdp, '.nav-item[data-page="detail"]');
      await sleep(120);
      await click(cdp, '.mode-card[data-mode="ranked"]');
      equal(await evaluate(cdp, "document.querySelector('.mode-card[data-mode=\"ranked\"]').getAttribute('aria-pressed')"), 'true', 'ranked on');
      equal(await evaluate(cdp, "document.querySelector('.mode-card[data-mode=\"normal\"]').getAttribute('aria-pressed')"), 'false', 'normal off');
      equal(await evaluate(cdp, "document.querySelector('.mode-card[data-mode=\"coords\"]').getAttribute('aria-pressed')"), 'true', 'coords stays on');
      await click(cdp, '.mode-card[data-mode="coords"]');
      equal(await evaluate(cdp, "document.querySelector('.mode-card[data-mode=\"coords\"]').getAttribute('aria-pressed')"), 'false', 'coords off');
      await evaluate(cdp, `(() => { const s = document.querySelector('#paramMap'); s.value = '米拉玛'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      await click(cdp, '[data-toggle="teamEnabled"]');
      equal(await evaluate(cdp, "document.querySelector('[data-toggle=\"teamEnabled\"]').getAttribute('aria-checked')"), 'true', 'team enabled');
      await navigate(cdp, PAGE_URL);
      await click(cdp, '.nav-item[data-page="detail"]');
      equal(await evaluate(cdp, "document.querySelector('.mode-card[data-mode=\"ranked\"]').getAttribute('aria-pressed')"), 'true', 'ranked persisted');
      equal(await evaluate(cdp, "document.querySelector('.mode-card[data-mode=\"coords\"]').getAttribute('aria-pressed')"), 'false', 'coords persisted');
      equal(await evaluate(cdp, "document.querySelector('#paramMap').value"), '米拉玛', 'map persisted');
      equal(await evaluate(cdp, "document.querySelector('[data-toggle=\"teamEnabled\"]').getAttribute('aria-checked')"), 'true', 'team persisted');
      // 二级密码显示/隐藏切换，刷新后恢复演示默认值
      await click(cdp, '#eyeBtn');
      equal(await evaluate(cdp, "document.querySelector('#secondPassword').type"), 'password', 'password hidden');
      await click(cdp, '#eyeBtn');
      equal(await evaluate(cdp, "document.querySelector('#secondPassword').type"), 'text', 'password shown');
      equal(await evaluate(cdp, "document.querySelector('#secondPassword').value"), '050312', 'password demo default');
    });

    await check('通知设置：通道预览、音量、免打扰、提示音与恢复默认', async () => {
      await click(cdp, '.nav-item[data-page="notify"]');
      await sleep(100);
      await evaluate(cdp, `(() => { const s = document.querySelector('#notifyChannel'); s.value = '系统通知'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      assert((await textOf(cdp, '#notifyPreviewTitle')).includes('魅魔大仙'), 'system preview uses brand');
      await evaluate(cdp, `(() => { const s = document.querySelector('#notifyChannel'); s.value = '静默记录'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      equal(await textOf(cdp, '#notifyPreviewTitle'), '已记录到通知中心', 'silent preview');
      await evaluate(cdp, `(() => { const r = document.querySelector('#notifyVolume'); r.value = '35'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      equal(await textOf(cdp, '#notifyVolumeValue'), '35%', 'volume label');
      await click(cdp, '[data-toggle="notifySound"]');
      equal(await evaluate(cdp, "document.querySelector('#volumeRow').style.pointerEvents"), 'none', 'volume row locked when muted');
      await click(cdp, '[data-toggle="dndEnabled"]');
      equal(await evaluate(cdp, "document.querySelector('#dndStart').disabled"), false, 'dnd inputs enabled');
      await click(cdp, '#notifyResetBtn');
      await sleep(80);
      equal(await evaluate(cdp, "document.querySelector('#notifyChannel').value"), '应用内提示', 'channel reset');
      equal(await textOf(cdp, '#notifyVolumeValue'), '70%', 'volume reset');
      equal(await evaluate(cdp, "document.querySelector('#dndStart').disabled"), true, 'dnd disabled after reset');
    });

    await check('按键设置：录制、组合键、重复交换、取消、清除与恢复默认', async () => {
      await click(cdp, '.nav-item[data-page="keys"]');
      await sleep(100);
      equal(await textOf(cdp, '.hotkey-row[data-action="start"] .key-cap'), 'F10', 'default start key');
      await click(cdp, '.hotkey-row[data-action="start"] .key-cap');
      assert(await evaluate(cdp, "document.querySelector('.hotkey-row[data-action=\"start\"]').classList.contains('capturing')"), 'capturing class');
      await keydown(cdp, { key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: true });
      await sleep(80);
      equal(await textOf(cdp, '.hotkey-row[data-action="start"] .key-cap'), 'Ctrl+Shift+K', 'combo recorded');
      // 再录制 stop 为 F10，不与 start 冲突
      await click(cdp, '.hotkey-row[data-action="stop"] .key-cap');
      await keydown(cdp, { key: 'F10', code: 'F10' });
      equal(await textOf(cdp, '.hotkey-row[data-action="stop"] .key-cap'), 'F10', 'stop rebound to F10');
      // 把 start 重新绑定为 F10，应和 stop 自动交换
      await click(cdp, '.hotkey-row[data-action="start"] .key-cap');
      await keydown(cdp, { key: 'F10', code: 'F10' });
      await sleep(60);
      equal(await textOf(cdp, '.hotkey-row[data-action="start"] .key-cap'), 'F10', 'start F10');
      equal(await textOf(cdp, '.hotkey-row[data-action="stop"] .key-cap'), 'Ctrl+Shift+K', 'stop received old start combo');
      // Esc 取消录制
      await click(cdp, '.hotkey-row[data-action="capture"] .key-cap');
      await keydown(cdp, { key: 'Escape', code: 'Escape' });
      equal(await textOf(cdp, '.hotkey-row[data-action="capture"] .key-cap'), 'F7', 'escape keeps old capture key');
      // 清除与恢复默认
      await click(cdp, '.hotkey-row[data-action="supply"] .key-clear');
      equal(await textOf(cdp, '.hotkey-row[data-action="supply"] .key-cap'), '未绑定', 'clear hotkey');
      await click(cdp, '#resetHotkeysBtn');
      equal(await textOf(cdp, '.hotkey-row[data-action="start"] .key-cap'), 'F10', 'reset start');
      equal(await textOf(cdp, '.hotkey-row[data-action="supply"] .key-cap'), 'F8', 'reset supply');
      // 快捷键触发控制台
      await keydown(cdp, { key: 'F10', code: 'F10' });
      await sleep(150);
      equal(await textOf(cdp, '#globalStatusText'), '运行中', 'hotkey starts automation');
      await keydown(cdp, { key: 'F9', code: 'F9' });
      await sleep(120);
      equal(await textOf(cdp, '#globalStatusText'), '已停止', 'hotkey stops automation');
      await keydown(cdp, { key: 'F8', code: 'F8' });
      equal(await evaluate(cdp, "document.querySelector('[data-toggle=\"supplyEnabled\"]').getAttribute('aria-checked')"), 'false', 'F8 toggles supply');
      await keydown(cdp, { key: 'F8', code: 'F8' });
      // F6 面板隐藏/恢复
      await keydown(cdp, { key: 'F6', code: 'F6' });
      equal(await evaluate(cdp, "document.querySelector('#minimizedOverlay').hidden"), false, 'F6 hides panel');
      await keydown(cdp, { key: 'F6', code: 'F6' });
      equal(await evaluate(cdp, "document.querySelector('#minimizedOverlay').hidden"), true, 'F6 restores panel');
    });

    await check('公告活动：分类筛选与详情弹窗（Esc 关闭）', async () => {
      await click(cdp, '.nav-item[data-page="notice"]');
      await sleep(100);
      equal(await evaluate(cdp, "document.querySelectorAll('#noticeList .notice-card').length"), 4, 'all notices');
      await click(cdp, '#noticeTabs .seg-tab[data-filter="activity"]');
      equal(await evaluate(cdp, "document.querySelectorAll('#noticeList .notice-card').length"), 0, 'activity filter empty');
      assert((await textOf(cdp, '#noticeList')).includes('暂时没有消息'), 'activity empty hint');
      await click(cdp, '#noticeTabs .seg-tab[data-filter="notice"]');
      equal(await evaluate(cdp, "document.querySelectorAll('#noticeList .notice-card').length"), 3, 'notice filter');
      await click(cdp, '#noticeTabs .seg-tab[data-filter="update"]');
      equal(await evaluate(cdp, "document.querySelectorAll('#noticeList .notice-card').length"), 1, 'update filter');
      await click(cdp, '#noticeList .notice-card');
      equal(await evaluate(cdp, "document.querySelector('#infoModal').hidden"), false, 'detail modal open');
      equal(await textOf(cdp, '#infoTitle'), 'v1.0.0 版本更新一览', 'modal title');
      assert((await textOf(cdp, '#infoBody')).includes('外部自动化流程'), 'modal content');
      await sleep(260);
      await screenshot(cdp, 'notice-detail.png');
      await keydown(cdp, { key: 'Escape', code: 'Escape' });
      equal(await evaluate(cdp, "document.querySelector('#infoModal').hidden"), true, 'modal closed by Esc');
      await click(cdp, '#noticeTabs .seg-tab[data-filter="all"]');
    });

    await check('更新日志：浏览器预览的在线更新降级提示', async () => {
      await click(cdp, '.nav-item[data-page="log"]');
      await sleep(100);
      equal(await textOf(cdp, '#updateStatusTitle'), '在线更新', 'update center idle title');
      equal(await textOf(cdp, '#updateCurrentVersion'), 'v1.0.0', 'update center current version');
      equal(await textOf(cdp, '#updateMeta'), '多线路镜像择优 · SHA-256 完整性校验', 'update center idle meta');
      await click(cdp, '#checkUpdateBtn');
      await sleep(80);
      equal(await textOf(cdp, '#checkUpdateLabel'), '检查更新', 'browser preview keeps idle label');
      assert((await textOf(cdp, '#toast')).includes('桌面端'), 'browser preview explains desktop-only updater');
    });

    await check('自动换号：切换、策略、新增、移除与开关', async () => {
      await click(cdp, '.nav-item[data-page="account"]');
      await sleep(100);
      equal(await evaluate(cdp, "document.querySelectorAll('#accountList .account-card').length"), 3, 'initial accounts');
      equal(await textOf(cdp, '#accountList .account-card.active .account-name'), '魅魔大仙', 'active initial');
      await click(cdp, '#switchNowBtn');
      await sleep(80);
      equal(await textOf(cdp, '#accountList .account-card.active .account-name'), '小仙练习号', 'sequential next');
      await evaluate(cdp, `(() => { const s = document.querySelector('#switchStrategy'); s.value = '最少对局优先'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      await click(cdp, '#switchNowBtn');
      equal(await textOf(cdp, '#accountList .account-card.active .account-name'), '周末小号', 'least completed next');
      await evaluate(cdp, `(() => { const i = document.querySelector('#accountAddInput'); i.value = '凌晨摸鱼号'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#accountAddForm').requestSubmit(); return true; })()`);
      equal(await evaluate(cdp, "document.querySelectorAll('#accountList .account-card').length"), 4, 'account added');
      equal(await textOf(cdp, '#accountList .account-card:last-child .account-name'), '凌晨摸鱼号', 'added name');
      // 重名拦截
      await evaluate(cdp, `(() => { const i = document.querySelector('#accountAddInput'); i.value = '凌晨摸鱼号'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#accountAddForm').requestSubmit(); return true; })()`);
      equal(await evaluate(cdp, "document.querySelectorAll('#accountList .account-card').length"), 4, 'duplicate blocked');
      // 移除最后一项
      await click(cdp, '#accountList .account-card:last-child .account-remove');
      equal(await evaluate(cdp, "document.querySelectorAll('#accountList .account-card').length"), 3, 'account removed');
      // 步进器与开关
      await click(cdp, '#switchEveryPlus');
      equal(await evaluate(cdp, "document.querySelector('#switchEvery').value"), '6', 'stepper plus');
      await click(cdp, '[data-toggle="autoSwitchEnabled"]');
      assert((await textOf(cdp, '#accountSummaryText')).includes('下次切换'), 'enabled summary');
      // 热键 F5 切换
      const before = await textOf(cdp, '#accountList .account-card.active .account-name');
      await keydown(cdp, { key: 'F5', code: 'F5' });
      await sleep(80);
      const after = await textOf(cdp, '#accountList .account-card.active .account-name');
      const switchDiag = await evaluate(cdp, `(() => {
        const saved = JSON.parse(localStorage.getItem('meimodaxian-ui-v1') || 'null') || {};
        return JSON.stringify({ strategy: saved.switchStrategy, active: saved.activeAccount, accounts: saved.accounts, hotkeys: saved.hotkeys });
      })()`);
      assert(before !== after, `F5 should switch account (${before} -> ${after}) :: ${switchDiag}`);
    });

    await check('外观设置：主题、背景、圆角、动效与恢复默认', async () => {
      await click(cdp, '.nav-item[data-page="appearance"]');
      await sleep(100);
      await click(cdp, '.theme-swatch[data-theme-id="pine"]');
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.theme"), 'pine', 'theme dataset');
      await click(cdp, '[data-backdrop-id="blush"]');
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.backdrop"), 'blush', 'backdrop dataset');
      await click(cdp, '[data-radius-id="sharp"]');
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.radius"), 'sharp', 'radius dataset');
      await click(cdp, '[data-toggle="motionEnabled"]');
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.motion"), 'off', 'motion dataset');
      const computed = await evaluate(cdp, `(() => { const s = getComputedStyle(document.querySelector('#app')); return { accent: s.getPropertyValue('--accent').trim(), mainBg: s.getPropertyValue('--bg').trim(), sideBg: s.getPropertyValue('--sidebar-bg').trim() }; })()`);
      assert(computed.accent && computed.mainBg && computed.sideBg, 'theme variables applied');
      await sleep(220);
      await screenshot(cdp, 'appearance-themed.png');
      await click(cdp, '#resetAppearanceBtn');
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.theme"), 'berry', 'theme reset');
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.radius"), 'soft', 'radius reset');
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.motion"), 'on', 'motion reset');
    });

    await check('工具操作：热键自检、配置导入校验与回滚、截图测试、重置与窗口控制', async () => {
      await click(cdp, '.nav-item[data-page="tools"]');
      await sleep(100);
      await click(cdp, '#hotkeyCheckBtn');
      equal(await evaluate(cdp, "document.querySelector('#infoModal').hidden"), false, 'self-check modal open');
      equal(await textOf(cdp, '#infoTitle'), '快捷键自检报告', 'self-check title');
      assert((await textOf(cdp, '#infoBody')).includes('未发现冲突'), 'self-check reports no conflicts');
      await click(cdp, '#infoCloseBtn');
      equal(await evaluate(cdp, "document.querySelector('#infoModal').hidden"), true, 'self-check closed');
      await click(cdp, '#resetConfigBtn');
      equal(await evaluate(cdp, "document.querySelector('#confirmModal').hidden"), false, 'confirm modal open');
      equal(await textOf(cdp, '#confirmTitle'), '恢复默认界面配置？', 'confirm title');
      await click(cdp, '#confirmCancelBtn');
      equal(await evaluate(cdp, "document.querySelector('#confirmModal').hidden"), true, 'confirm cancelled');
      // 非法配置被拦截且不污染现有设置
      await evaluate(cdp, `(() => {
        const file = new File(['{ not valid json'], 'bad-config.json', { type: 'application/json' });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        const input = document.querySelector('#importFileInput');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      await sleep(240);
      equal(await textOf(cdp, '#toast'), '配置文件格式无效，请选择正确的备份文件', 'invalid import feedback');
      // 合法配置导入：主题、通知、轮换间隔与外观立即生效
      await evaluate(cdp, `(() => {
        const payload = {
          kind: 'meimodaxian-ui-config',
          version: 1,
          config: {
            theme: 'mist', backdrop: 'cool', radiusStyle: 'sharp', motionEnabled: false,
            notifyChannel: '系统通知', notifyVolume: 42, switchEvery: 7, switchStrategy: '随机切换'
          }
        };
        const file = new File([JSON.stringify(payload)], 'good-config.json', { type: 'application/json' });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        const input = document.querySelector('#importFileInput');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      await sleep(360);
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.theme"), 'mist', 'imported theme');
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.radius"), 'sharp', 'imported radius');
      equal(await evaluate(cdp, "document.querySelector('#notifyChannel').value"), '系统通知', 'imported notify channel');
      equal(await evaluate(cdp, "document.querySelector('#switchEvery').value"), '7', 'imported switch interval');
      equal(await evaluate(cdp, "document.querySelector('#switchStrategy').value"), '随机切换', 'imported strategy');
      assert((await textOf(cdp, '#toast')) === '配置已导入并应用', 'valid import feedback');
      // 重置确认并检查账号保留、配置恢复默认
      await click(cdp, '#resetConfigBtn');
      await click(cdp, '#confirmOkBtn');
      await sleep(80);
      await click(cdp, '.nav-item[data-page="detail"]');
      equal(await evaluate(cdp, "document.querySelector('.mode-card[data-mode=\"normal\"]').getAttribute('aria-pressed')"), 'true', 'normal restored');
      equal(await evaluate(cdp, "document.querySelector('#paramMap').value"), '萨诺', 'map restored');
      await click(cdp, '.nav-item[data-page="account"]');
      equal(await evaluate(cdp, "document.querySelectorAll('#accountList .account-card').length"), 3, 'accounts preserved after reset');
      equal(await evaluate(cdp, "document.querySelector('#app').dataset.theme"), 'berry', 'theme reset via tools');
      await click(cdp, '.nav-item[data-page="tools"]');
      // 浏览器预览模式下截图测试会明确提示需要桌面端，不伪造抓取结果
      await click(cdp, '#screenshotTestBtn');
      await sleep(260);
      assert((await textOf(cdp, '#toast')).includes('桌面端'), 'screenshot test toast');
      assert((await textOf(cdp, '#logLines')).includes('截图测试需要在桌面端运行'), 'screenshot test log');
      // 最小化与关闭确认
      await click(cdp, '#minBtn');
      equal(await evaluate(cdp, "document.querySelector('#minimizedOverlay').hidden"), false, 'minimized overlay');
      await click(cdp, '#restoreBtn');
      equal(await evaluate(cdp, "document.querySelector('#minimizedOverlay').hidden"), true, 'restored from overlay');
      await click(cdp, '#closeBtn');
      equal(await evaluate(cdp, "document.querySelector('#closeModal').hidden"), false, 'close confirm');
      await click(cdp, '#cancelCloseBtn');
      equal(await evaluate(cdp, "document.querySelector('#closeModal').hidden"), true, 'close cancelled');
      await click(cdp, '#closeBtn');
      await click(cdp, '#confirmCloseBtn');
      equal(await evaluate(cdp, "document.querySelector('#closedScreen').hidden"), false, 'closed screen');
      await click(cdp, '#reopenBtn');
      equal(await evaluate(cdp, "document.querySelector('#closedScreen').hidden"), true, 'reopened');
      equal(await textOf(cdp, '#crumbCurrent'), '控制台', 'reopen lands on control');
    });

    await check('浏览器控制台零报错', async () => {
      assert(cdp.errors.length === 0, `browser errors: ${cdp.errors.join(' | ')}`);
    });

    console.log(reports.join('\n'));
    console.log(`\n${reports.filter((r) => r.startsWith('PASS')).length} checks passed, ${failed} failed.`);
    if (failed) process.exitCode = 1;
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch (error) { /* noop */ }
      cdp.close();
    }
    try { edge.kill(); } catch (error) { /* noop */ }
    await sleep(500);
    try { await rm(profile, { recursive: true, force: true }); } catch (error) { /* Edge may hold files briefly */ }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
