/**
 * 已打包产物的启动冒烟测试：
 * 启动真实 EXE（默认单文件便携版），通过 DevTools Protocol 验证页面、桥接与退出流程。
 * 运行：node tests/packaged-smoke.mjs [path\to\app.exe]
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PREVIEWS = path.join(ROOT, 'previews');
const RUNTIME = path.join(ROOT, '.packaged-test-runtime');
const DEFAULT_EXE = path.join(ROOT, 'dist', `MeimoDaxian-${JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version}-portable.exe`);
const exePath = path.resolve(process.argv[2] || DEFAULT_EXE);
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
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        this.errors.push(`Runtime.exceptionThrown: ${message.params?.exceptionDetails?.text || 'unknown'}`);
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        this.errors.push((message.params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' '));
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
  close() { try { this.ws.close(); } catch (error) { /* noop */ } }
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result?.value;
}

async function waitUntil(predicate, label, timeout = 15000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) { last = error; }
    await sleep(150);
  }
  throw new Error(`等待超时：${label}${last ? `（${last.message}）` : ''}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function screenshot(cdp, filename) {
  await mkdir(PREVIEWS, { recursive: true });
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await writeFile(path.join(PREVIEWS, filename), Buffer.from(data, 'base64'));
}

if (!existsSync(exePath)) {
  console.error(`找不到打包产物：${exePath}`);
  process.exit(1);
}

await rm(RUNTIME, { recursive: true, force: true });
await mkdir(RUNTIME, { recursive: true });
const port = await getFreePort();
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
Object.assign(env, { MEIMO_USER_DATA: path.join(RUNTIME, 'user-data'), MEIMO_NO_TRAY: '1', MEIMO_UPDATE_DISABLE_AUTO: '1' });

const child = spawn(exePath, [`--remote-debugging-port=${port}`], { env, stdio: 'ignore', windowsHide: false });
let exitInfo = null;
child.on('exit', (code, signal) => { exitInfo = { code, signal }; });
let cdp = null;
const failures = [];
let passedCount = 0;
const pass = (name) => console.log(`PASS  ${name}`);
const check = async (name, fn) => {
  try { await fn(); passedCount += 1; pass(name); }
  catch (error) { failures.push(name); console.error(`FAIL  ${name}\n      ${error.message}`); }
};
let targetUrl = '';

try {
  await check('打包 EXE 启动并暴露调试目标', async () => {
    const target = await waitUntil(async () => {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      return targets.find((item) => item.type === 'page' && item.url.includes('index.html'));
    }, '打包应用的页面目标', 45000);
    targetUrl = target.webSocketDebuggerUrl;
    assert(targetUrl, '缺少 webSocketDebuggerUrl');
  });
  if (!targetUrl) throw new Error('页面目标未就绪，后续检查跳过');

  cdp = new CDP(targetUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await waitUntil(async () => (await evaluate(cdp, 'document.readyState')) === 'complete', '页面加载完成');
  await sleep(600);

  await check('正式打包版本与预加载桥接', async () => {
    const info = await evaluate(cdp, `(async () => ({
      bridge: Boolean(window.meimoDesktop && window.meimoDesktop.isDesktop),
      platform: window.meimoDesktop?.platform,
      app: await window.meimoDesktop.getAppInfo(),
      brand: document.querySelector('.brand-name')?.textContent?.trim(),
      hotkeys: await window.meimoDesktop.getRegisteredHotkeys()
    }))()`);
    assert(info.bridge && info.platform === 'win32', `预加载桥接异常：${JSON.stringify(info)}`);
    assert(info.app.packaged === true && info.app.version === '1.0.0', `应用信息异常：${JSON.stringify(info.app)}`);
    assert(info.brand === '魅魔大仙', `品牌应为“魅魔大仙”，实际 ${info.brand}`);
    assert(info.hotkeys.length === 6, `默认全局热键数量异常：${JSON.stringify(info.hotkeys)}`);
    const removedLicense = await evaluate(cdp, `Boolean(document.querySelector('#licenseFooter')) || document.querySelector('.sidebar').innerText.includes('授权有效')`);
    assert(removedLicense === false, '打包版侧栏仍显示旧版授权信息');
  });

  await check('打包版外部引擎工作进程可调用', async () => {
    const bridge = await evaluate(cdp, `(async () => {
      const before = await window.meimoDesktop.getEngineStatus();
      const probe = await window.meimoDesktop.probePubg();
      return { before, probe, hasBridge: typeof window.meimoDesktop.startEngine === 'function' && typeof window.meimoDesktop.stopEngine === 'function' };
    })()`);
    assert(bridge.hasBridge, '打包版预加载桥缺少引擎接口');
    assert(bridge.before && bridge.before.status && bridge.before.status.status === 'stopped', `打包版初始引擎状态异常：${JSON.stringify(bridge.before)}`);
    assert(bridge.probe && bridge.probe.ok === true && Array.isArray(bridge.probe.processes), `打包版工作进程 probe 返回异常：${JSON.stringify(bridge.probe)}`);
  });

  await check('打包版页面截图', async () => {
    await screenshot(cdp, 'packaged-control.png');
    await evaluate(cdp, `document.querySelector('.nav-item[data-page="detail"]').click(); true`);
    await sleep(250);
    await screenshot(cdp, 'packaged-detail.png');
    await evaluate(cdp, `document.querySelector('.nav-item[data-page="control"]').click(); true`);
    await sleep(200);
  });

  await check('打包版自动化启动与停止', async () => {
    await evaluate(cdp, `document.querySelector('#startBtn').click(); true`);
    await waitUntil(async () => (await evaluate(cdp, `document.querySelector('#globalStatusText')?.textContent`)) === '运行中', '运行状态');
    assert(await evaluate(cdp, `document.querySelector('#globalStatus').classList.contains('running')`), '界面未进入运行态');
    await sleep(300);
    await evaluate(cdp, `document.querySelector('#stopBtn').click(); true`);
    await waitUntil(async () => (await evaluate(cdp, `document.querySelector('#globalStatusText')?.textContent`)) === '已停止', '停止状态');
  });

  await check('打包版页面零控制台错误', async () => {
    assert(cdp.errors.length === 0, cdp.errors.join(' | '));
  });

  await check('打包版原生关闭确认与正常退出', async () => {
    await evaluate(cdp, `document.querySelector('#closeBtn').click(); true`);
    await waitUntil(async () => await evaluate(cdp, `document.querySelector('#closeModal')?.hidden === false`), '关闭确认框');
    await evaluate(cdp, `document.querySelector('#confirmCloseBtn').click(); true`);
    await waitUntil(async () => exitInfo !== null, '进程退出', 20000);
    assert(exitInfo.code === 0, `退出码异常：${JSON.stringify(exitInfo)}`);
  });
} catch (error) {
  console.error(`FAIL  打包版冒烟测试异常\n      ${error.message}`);
  failures.push('fatal');
} finally {
  if (cdp) cdp.close();
  if (exitInfo === null && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  }
  await sleep(300);
}

console.log(failures.length === 0 ? `\n${passedCount} packaged checks passed, 0 failed.` : `\n${passedCount} passed, ${failures.length} check(s) failed: ${failures.join(', ')}`);
process.exit(failures.length === 0 ? 0 : 1);
