/**
 * Electron 桌面端端到端冒烟测试：
 * 启动真实桌面进程，通过 DevTools Protocol 驱动界面并验证主进程 IPC。
 * 运行：node tests/desktop-smoke.mjs（需先完成 npm install）
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PREVIEWS = path.join(ROOT, 'previews');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const RUNTIME = path.join(ROOT, '.desktop-test-runtime');
const DATA_DIR = path.join(RUNTIME, 'user-data');
const SAVE_DIR = path.join(RUNTIME, 'exports');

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
    this.errors = [];
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.closed = new Promise((resolve) => this.ws.addEventListener('close', resolve));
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
    this.ws.addEventListener('close', () => {
      for (const pending of this.pending.values()) pending.reject(new Error('DevTools connection closed'));
      this.pending.clear();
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

async function waitUntil(predicate, { timeout = 10000, interval = 100, label = 'condition' } = {}) {
  const started = Date.now();
  let lastError = null;
  let lastValue = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await predicate();
      lastError = null;
      lastValue = value;
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function screenshot(cdp, filename) {
  await mkdir(PREVIEWS, { recursive: true });
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await writeFile(path.join(PREVIEWS, filename), Buffer.from(data, 'base64'));
}

const click = (cdp, selector) => evaluate(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Missing ${selector}'); el.click(); return true; })()`);
const textOf = (cdp, selector) => evaluate(cdp, `document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? null`);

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

if (!existsSync(ELECTRON)) {
  console.error(`Electron 可执行文件不存在：${ELECTRON}\n请先运行 npm install。`);
  process.exit(1);
}

await rm(RUNTIME, { recursive: true, force: true });
await mkdir(DATA_DIR, { recursive: true });
await mkdir(SAVE_DIR, { recursive: true });

const port = await getFreePort();
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
Object.assign(childEnv, {
  MEIMO_USER_DATA: DATA_DIR,
  MEIMO_TEST_SAVE_DIR: SAVE_DIR,
  MEIMO_TEST_NOTIFY_STUB: '1',
  MEIMO_UPDATE_DISABLE_AUTO: '1'
});

const child = spawn(ELECTRON, [ROOT, `--remote-debugging-port=${port}`], {
  env: childEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: false
});
let stdout = '';
let stderr = '';
let exitInfo = null;
child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
const exitPromise = new Promise((resolve) => {
  child.once('exit', (code, signal) => {
    exitInfo = { code, signal };
    resolve(exitInfo);
  });
});

let cdp = null;
let finishedNormally = false;

try {
  const target = await waitUntil(async () => {
    if (exitInfo) throw new Error(`Electron 提前退出：${JSON.stringify(exitInfo)}\n${stderr.slice(-1200)}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      return targets.find((item) => item.type === 'page' && item.url.includes('index.html')) || null;
    } catch (error) {
      return null;
    }
  }, { timeout: 30000, interval: 250, label: 'Electron 窗口 DevTools 目标' });

  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.opened;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.bringToFront').catch(() => {});

  await waitUntil(async () => evaluate(cdp, `document.readyState === 'complete' && Boolean(window.meimoDesktop && window.meimoDesktop.isDesktop) && document.documentElement.classList.contains('is-desktop')`), {
    timeout: 20000,
    interval: 150,
    label: '桌面界面初始化'
  });
  await sleep(350);

  await check('Electron 窗口与预加载桥接', async () => {
    const info = await evaluate(cdp, 'window.meimoDesktop.getAppInfo()');
    assert(info && info.name === '魅魔大仙' && info.version === '1.0.2', `应用信息不符：${JSON.stringify(info)}`);
    const initial = await evaluate(cdp, `(() => {
      const maxBtn = document.querySelector('#maxBtn');
      return {
        title: document.title,
        brand: document.querySelector('.brand-name')?.textContent?.trim(),
        hasLicenseFooter: Boolean(document.querySelector('#licenseFooter')),
        sidebarHasLicenseText: document.querySelector('.sidebar')?.innerText?.includes('授权有效') || false,
        hasEngineBridge: typeof window.meimoDesktop.startEngine === 'function' && typeof window.meimoDesktop.stopEngine === 'function',
        isDesktop: document.documentElement.classList.contains('is-desktop'),
        maxDisplay: maxBtn ? getComputedStyle(maxBtn).display : null,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        userAgent: navigator.userAgent
      };
    })()`);
    assert(initial.isDesktop, '缺少 is-desktop 标记');
    assert(initial.title.includes('魅魔大仙'), '窗口标题不正确');
    assert(initial.brand === '魅魔大仙', '品牌名不正确');
    assert(initial.hasLicenseFooter === false && initial.sidebarHasLicenseText === false, '侧栏左下角仍显示旧版授权信息');
    assert(initial.hasEngineBridge, '预加载桥接缺少 PUBG 引擎接口');
    assert(initial.maxDisplay === 'grid', '最大化按钮未显示');
    assert(initial.innerWidth === 840 && initial.innerHeight === 560, `初始设计区域应为 840×560，实际 ${initial.innerWidth}×${initial.innerHeight}`);
    assert(initial.userAgent.includes('Electron'), '页面并非运行在 Electron 中');
  });

  await check('PUBG 外部引擎桥接与 PowerShell 工作进程', async () => {
    const bridge = await evaluate(cdp, `(async () => {
      const status = await window.meimoDesktop.getEngineStatus();
      const probe = await window.meimoDesktop.probePubg();
      return { status, probe };
    })()`);
    assert(bridge.status && bridge.status.status && bridge.status.status.status === 'stopped', `引擎初始状态异常：${JSON.stringify(bridge.status)}`);
    assert(bridge.probe && bridge.probe.ok === true && Array.isArray(bridge.probe.processes), `工作进程 probe 返回异常：${JSON.stringify(bridge.probe)}`);
    const footer = await textOf(cdp, '.sidebar-footer');
    assert(!footer || !footer.includes('授权有效'), '侧栏授权信息仍可见');
  });

  await check('桌面首屏与细节页截图', async () => {
    const icons = await evaluate(cdp, `(() => ({
      max: getComputedStyle(document.querySelector('#maxBtn .max-icon')).display,
      restore: getComputedStyle(document.querySelector('#maxBtn .restore-icon')).display
    }))()`);
    assert(icons.max !== 'none' && icons.restore === 'none', `默认应只显示最大化图标：${JSON.stringify(icons)}`);
    await screenshot(cdp, 'desktop-control.png');
    await click(cdp, '.nav-item[data-page="detail"]');
    await sleep(220);
    await screenshot(cdp, 'desktop-detail.png');
    await click(cdp, '.nav-item[data-page="control"]');
    await sleep(120);
  });

  await check('全局热键：默认注册、录制暂停与重新绑定', async () => {
    const defaults = await evaluate(cdp, 'window.meimoDesktop.getRegisteredHotkeys()');
    assert(defaults.slice().sort().join(',') === 'F10,F5,F6,F7,F8,F9', `默认全局热键不完整：${JSON.stringify(defaults)}`);

    await click(cdp, '.nav-item[data-page="keys"]');
    await sleep(100);
    await click(cdp, '.key-cap[data-key-action="supply"]');
    await waitUntil(async () => (await evaluate(cdp, 'window.meimoDesktop.getRegisteredHotkeys()')).length === 0, {
      timeout: 5000, label: '录制时全局热键暂停'
    });

    await evaluate(cdp, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true, cancelable: true })); true`);
    await waitUntil(async () => {
      const registered = await evaluate(cdp, 'window.meimoDesktop.getRegisteredHotkeys()');
      return registered.includes('F4') && !registered.includes('F8');
    }, { timeout: 8000, label: 'F4 全局热键注册' });
    const cap = await textOf(cdp, '.hotkey-row[data-action="supply"] .key-cap');
    assert(cap === 'F4', `一键补给热键应显示 F4，实际 ${cap}`);

    await click(cdp, '#resetHotkeysBtn');
    await waitUntil(async () => {
      const registered = await evaluate(cdp, 'window.meimoDesktop.getRegisteredHotkeys()');
      return registered.slice().sort().join(',') === 'F10,F5,F6,F7,F8,F9';
    }, { timeout: 8000, label: '恢复默认全局热键' });
  });

  await check('系统通知 IPC（测试桩验证调用链）', async () => {
    await click(cdp, '.nav-item[data-page="notify"]');
    await sleep(100);
    await evaluate(cdp, `(() => {
      const select = document.querySelector('#notifyChannel');
      select.value = '系统通知';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return select.value;
    })()`);
    await click(cdp, '#testNotifyBtn');
    await waitUntil(async () => (await textOf(cdp, '#toast')) === '测试通知已发送 · 系统通知', {
      timeout: 6000, label: '系统通知发送反馈'
    });
    const log = await evaluate(cdp, `document.querySelector('#logLines').innerText`);
    assert(log.includes('已发送系统测试通知'), '系统通知日志未写入');
    assert(stdout.includes('[notify:test-stub]') && stdout.includes('魅魔大仙'), '主进程未收到通知 IPC');
    await click(cdp, '#notifyResetBtn');
    await sleep(150);
  });

  await check('原生保存 IPC：配置与日志落地校验', async () => {
    await click(cdp, '.nav-item[data-page="tools"]');
    await sleep(100);
    const footer = await textOf(cdp, '#toolsFooterText');
    assert(footer && footer.includes('系统保存对话框'), '工具页桌面端说明未更新');

    await click(cdp, '#exportConfigBtn');
    let configFile = null;
    await waitUntil(async () => {
      const files = await readdir(SAVE_DIR);
      configFile = files.find((name) => /^meimodaxian-config-.*\.json$/.test(name));
      return Boolean(configFile);
    }, { timeout: 8000, label: '配置 JSON 文件落盘' });
    const configText = await readFile(path.join(SAVE_DIR, configFile), 'utf8');
    const payload = JSON.parse(configText);
    assert(payload.app === '魅魔大仙', '导出配置缺少应用名称');
    assert(payload.kind === 'meimodaxian-ui-config', '导出配置类型不正确');
    assert(payload.config && payload.config.hotkeys && payload.config.hotkeys.start === 'F10', '导出配置内容缺少默认热键');
    await waitUntil(async () => (await textOf(cdp, '#toast')) === '配置备份已生成', { timeout: 4000, label: '导出配置提示' });

    await click(cdp, '#exportLogBtn');
    let logFile = null;
    await waitUntil(async () => {
      const files = await readdir(SAVE_DIR);
      logFile = files.find((name) => /^meimodaxian-log-.*\.txt$/.test(name));
      return Boolean(logFile);
    }, { timeout: 8000, label: '运行日志文件落盘' });
    const logText = await readFile(path.join(SAVE_DIR, logFile), 'utf8');
    assert(logText.includes('魅魔大仙 · 运行日志'), '日志文件缺少标题');
    assert(logText.includes('已生成配置备份文件'), '日志文件内容不完整');
    await waitUntil(async () => (await textOf(cdp, '#toast')) === '运行日志已导出', { timeout: 4000, label: '导出日志提示' });
  });

  await check('窗口最大化 / 还原（真实 BrowserWindow 状态）', async () => {
    await click(cdp, '#maxBtn');
    await waitUntil(async () => {
      const state = await evaluate(cdp, 'window.meimoDesktop.getWindowState()');
      const flagged = await evaluate(cdp, `document.querySelector('#app').classList.contains('is-maximized')`);
      return Boolean(state && state.maximized && flagged);
    }, { timeout: 8000, interval: 150, label: '窗口最大化' });
    const label = await evaluate(cdp, `document.querySelector('#maxBtn').getAttribute('aria-label')`);
    assert(label === '还原窗口', `最大化后按钮标签应为“还原窗口”，实际 ${label}`);
    const maxIcons = await evaluate(cdp, `(() => ({
      max: getComputedStyle(document.querySelector('#maxBtn .max-icon')).display,
      restore: getComputedStyle(document.querySelector('#maxBtn .restore-icon')).display
    }))()`);
    assert(maxIcons.max === 'none' && maxIcons.restore !== 'none', `最大化后应只显示还原图标：${JSON.stringify(maxIcons)}`);

    await click(cdp, '#maxBtn');
    await waitUntil(async () => {
      const state = await evaluate(cdp, 'window.meimoDesktop.getWindowState()');
      const flagged = await evaluate(cdp, `document.querySelector('#app').classList.contains('is-maximized')`);
      return Boolean(state && !state.maximized && !flagged);
    }, { timeout: 8000, interval: 150, label: '窗口还原' });
    await waitUntil(async () => (await evaluate(cdp, '({ w: innerWidth, h: innerHeight })')).w === 840, {
      timeout: 4000, label: '还原后缩放复位'
    });
  });

  await check('最小化与单实例唤起恢复', async () => {
    await click(cdp, '#minBtn');
    await waitUntil(async () => {
      const state = await evaluate(cdp, 'window.meimoDesktop.getWindowState()');
      return Boolean(state && state.minimized);
    }, { timeout: 5000, label: '窗口最小化' });

    const second = spawn(ELECTRON, [ROOT], { env: childEnv, stdio: 'ignore', windowsHide: false });
    const secondExit = await Promise.race([
      new Promise((resolve) => second.once('exit', (code) => resolve({ code }))),
      sleep(10000).then(() => ({ timeout: true }))
    ]);
    if (secondExit.timeout) {
      try { second.kill(); } catch (error) { /* noop */ }
      throw new Error('第二个实例未按预期退出');
    }
    assert(secondExit.code === 0, `第二个实例退出码 ${secondExit.code}`);

    await waitUntil(async () => {
      const state = await evaluate(cdp, 'window.meimoDesktop.getWindowState()');
      return Boolean(state && !state.minimized && state.visible);
    }, { timeout: 8000, label: '单实例唤起后窗口恢复' });
  });

  await check('关闭拦截：原生关闭请求 → 自定义确认框 → 取消/退出', async () => {
    await evaluate(cdp, 'window.meimoDesktop.requestClose(); true');
    await waitUntil(async () => (await evaluate(cdp, `document.querySelector('#closeModal').hidden === false`)), {
      timeout: 5000, label: '关闭确认框显示'
    });
    const title = await textOf(cdp, '#closeTitle');
    const okLabel = await textOf(cdp, '#confirmCloseBtn');
    assert(title === '退出魅魔大仙？', `关闭确认标题不正确：${title}`);
    assert(okLabel === '退出程序', `关闭确认按钮不正确：${okLabel}`);
    await click(cdp, '#cancelCloseBtn');
    await sleep(120);
    assert(await evaluate(cdp, `document.querySelector('#closeModal').hidden === true`), '取消后关闭确认框未隐藏');
    assert(!exitInfo, '取消关闭后进程不应退出');
  });

  await check('页面控制台与主进程关键日志', async () => {
    assert(cdp.errors.length === 0, `渲染进程出现错误：\n${cdp.errors.join('\n')}`);
    for (const marker of ['[tray] 系统托盘初始化失败', '[hotkeys] 注册失败', '[hotkeys] 无效快捷键', '[file:save] 保存失败', '[notify] 系统通知发送失败']) {
      assert(!(stdout + stderr).includes(marker), `主进程日志出现异常：${marker}`);
    }
  });

  await check('确认退出：主进程正常结束', async () => {
    await evaluate(cdp, 'window.meimoDesktop.requestClose(); true');
    await waitUntil(async () => (await evaluate(cdp, `document.querySelector('#closeModal').hidden === false`)), {
      timeout: 5000, label: '退出确认框再次显示'
    });
    await click(cdp, '#confirmCloseBtn').catch(() => {});
    const result = await Promise.race([exitPromise, sleep(10000).then(() => null)]);
    if (!result) throw new Error('确认退出后进程未在 10 秒内结束');
    assert(result.code === 0, `退出码应为 0，实际 ${JSON.stringify(result)}`);
    finishedNormally = true;
  });
} catch (error) {
  failed += 1;
  reports.push(`FAIL  测试执行异常\n      ${error.stack || error.message}`);
} finally {
  if (cdp) cdp.close();
  if (!finishedNormally && !exitInfo) {
    try { child.kill(); } catch (error) { /* noop */ }
    await Promise.race([exitPromise, sleep(3000)]);
  }
  await rm(RUNTIME, { recursive: true, force: true }).catch(() => {});
}

console.log(reports.join('\n'));
console.log(`\nElectron PID: ${child.pid} · 退出信息: ${JSON.stringify(exitInfo)}`);
if (process.env.MEIMO_TEST_VERBOSE === '1') {
  console.log('--- main stdout ---\n' + stdout);
  console.log('--- main stderr ---\n' + stderr);
} else if (failed > 0) {
  console.log('--- main stdout (tail) ---\n' + stdout.slice(-1200));
  console.log('--- main stderr (tail) ---\n' + stderr.slice(-2000));
}
console.log(failed === 0 ? `\n${reports.length} desktop checks passed, 0 failed.` : `\n${reports.filter((line) => line.startsWith('PASS')).length} passed, ${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
