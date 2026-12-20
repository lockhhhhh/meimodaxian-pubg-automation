/**
 * Electron 在线更新端到端验收：
 * 真实主进程 + 本地三镜像 HTTP 服务 + 真实应用数据目录。
 * 覆盖：自动检查 → 手动复查 → 慢速下载 → 取消 → 镜像回退下载 → 缓存校验 → 安装确认框取消。
 * 运行：node tests/desktop-updater.mjs
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PREVIEWS = path.join(ROOT, 'previews');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const RUNTIME = path.join(ROOT, '.desktop-updater-runtime');
const DATA_DIR = path.join(RUNTIME, 'user-data');
const NEXT_VERSION = '1.0.1';
const INSTALLER_NAME = `MeimoDaxian-Setup-${NEXT_VERSION}.exe`;
const RELEASE_URL = `https://github.com/lockhhhhh/meimodaxian-pubg-automation/releases/download/v${NEXT_VERSION}/${INSTALLER_NAME}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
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
  const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) {
    throw new Error(`Evaluation failed: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`);
  }
  return result.result?.value;
}

async function waitUntil(predicate, { timeout = 15000, interval = 100, label = 'condition' } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await predicate();
      lastError = null;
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
const updateState = (cdp) => evaluate(cdp, 'window.meimoDesktop.getUpdateState()');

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

// 2 MiB 伪安装包：只用于验证真实 HTTP 下载、断点中止、哈希和落盘，不会被执行。
const payload = Buffer.alloc(2 * 1024 * 1024);
for (let index = 0; index < payload.length; index += 1) payload[index] = (index * 31 + 17) & 0xff;
const payloadSha = createHash('sha256').update(payload).digest('hex');

const counts = { manifest: { 'mirror-a': 0, 'mirror-b': 0, 'mirror-c': 0 }, installer: { 'mirror-a': 0, 'mirror-b': 0, 'mirror-c': 0 } };
const installerModes = { 'mirror-a': 'ok', 'mirror-b': 'ok', 'mirror-c': 'ok' };
const events = [];

function manifest() {
  return {
    version: NEXT_VERSION,
    publishedAt: '2026-12-20T08:00:00.000Z',
    notes: '新增在线更新中心；支持 GitHub 镜像自动择优、下载校验与静默覆盖安装。',
    installer: { name: INSTALLER_NAME, url: RELEASE_URL, size: payload.length, sha256: payloadSha }
  };
}

const server = createHttpServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    const match = pathname.match(/^\/(mirror-[abc])\/(https:\/\/github\.com\/.+)$/);
    if (!match) {
      response.writeHead(404, { 'Content-Type': 'text/plain' });
      response.end('not found');
      return;
    }
    const mirror = match[1];
    const githubPath = match[2];
    if (githubPath.endsWith('/releases/latest/download/latest.json')) {
      counts.manifest[mirror] += 1;
      events.push(`manifest:${mirror}`);
      if (mirror === 'mirror-b') {
        await sleep(80);
        if (response.destroyed) return;
        response.writeHead(503, { 'Content-Type': 'text/plain' });
        response.end('mirror busy');
        return;
      }
      if (mirror === 'mirror-c') await sleep(160);
      if (response.destroyed) return;
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(manifest()));
      return;
    }
    if (githubPath !== RELEASE_URL) {
      response.writeHead(404, { 'Content-Type': 'text/plain' });
      response.end('asset not found');
      return;
    }

    counts.installer[mirror] += 1;
    const mode = installerModes[mirror];
    events.push(`installer:${mirror}:${mode}`);
    if (mode === '502') {
      response.writeHead(502, { 'Content-Type': 'text/plain' });
      response.end('bad gateway');
      return;
    }
    if (mode === 'slow') {
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': payload.length,
        'Cache-Control': 'no-store'
      });
      let sent = 0;
      const chunkSize = 64 * 1024;
      const timer = setInterval(() => {
        if (response.destroyed || response.writableEnded) {
          clearInterval(timer);
          return;
        }
        const end = Math.min(sent + chunkSize, payload.length);
        response.write(payload.subarray(sent, end));
        sent = end;
        if (sent >= payload.length) {
          clearInterval(timer);
          response.end();
          events.push('installer:slow-complete');
        }
      }, 90);
      response.on('close', () => {
        clearInterval(timer);
        if (!response.writableEnded) events.push('installer:slow-aborted');
      });
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': payload.length,
      'Cache-Control': 'no-store'
    });
    response.end(payload);
  } catch (error) {
    events.push(`server-error:${error.message}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const origin = `http://127.0.0.1:${server.address().port}`;

const port = await getFreePort();
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
Object.assign(childEnv, {
  MEIMO_USER_DATA: DATA_DIR,
  MEIMO_NO_TRAY: '1',
  MEIMO_UPDATE_TEST_ORIGIN: origin,
  MEIMO_UPDATE_AUTO_DELAY_MS: '450'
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
  await cdp.send('Page.bringToFront').catch(() => {});

  await waitUntil(async () => evaluate(cdp, `document.readyState === 'complete' && Boolean(window.meimoDesktop && window.meimoDesktop.isDesktop)`), {
    timeout: 20000, interval: 150, label: '桌面界面初始化'
  });

  await check('自动检查：启动后无需点击即发现新版本', async () => {
    const state = await waitUntil(async () => {
      const current = await updateState(cdp);
      return current && current.status === 'available' ? current : null;
    }, { timeout: 15000, interval: 100, label: '自动检查进入 available' });
    assert(state.currentVersion === '1.0.0' && state.latestVersion === NEXT_VERSION, `版本字段不符：${JSON.stringify({ current: state.currentVersion, latest: state.latestVersion })}`);
    assert(state.release && state.release.sha256 === payloadSha, '发布信息中缺少匹配的 SHA-256');
    assert(state.release.mirror && state.release.mirror.id === 'mirror-a', `首选镜像应为 mirror-a，实际 ${state.release?.mirror?.id}`);
    assert(state.mirrorCount === 3, `应显示 3 条测试线路，实际 ${state.mirrorCount}`);
    assert(counts.manifest['mirror-a'] >= 1 && counts.manifest['mirror-b'] >= 1 && counts.manifest['mirror-c'] >= 1, `并行探测次数异常：${JSON.stringify(counts.manifest)}`);
    assert(stdout.includes('开始检查更新（自动）'), '主进程日志缺少自动检查记录');
  });

  await check('更新中心 UI：可用状态与侧栏提示一致', async () => {
    await click(cdp, '.nav-item[data-page="log"]');
    await waitUntil(async () => textOf(cdp, '#updateStatusTitle').then((value) => value === `发现新版本 v${NEXT_VERSION}`), {
      timeout: 5000, label: '发现新版本标题'
    });
    const view = await evaluate(cdp, `({
      status: document.querySelector('#updateCenter').dataset.status,
      pill: document.querySelector('#updateStatusPill').textContent.trim(),
      action: document.querySelector('#updateActionBtn').hidden ? null : document.querySelector('#updateActionLabel').textContent.trim(),
      actionKind: document.querySelector('#updateActionBtn').dataset.action,
      progressHidden: document.querySelector('#updateProgress').hidden,
      cancelHidden: document.querySelector('#updateCancelBtn').hidden,
      header: document.querySelector('#checkUpdateLabel').textContent.trim(),
      navHot: document.querySelector('.nav-item[data-page="log"]').classList.contains('has-update')
    })`);
    assert(view.status === 'available' && view.pill === '发现新版', `可用状态不对：${JSON.stringify(view)}`);
    assert(view.action === '下载更新' && view.actionKind === 'download', `下载按钮不对：${JSON.stringify(view)}`);
    assert(view.progressHidden === true && view.cancelHidden === true, '可用状态不应显示进度条或取消按钮');
    assert(view.header === '重新检查' && view.navHot === true, `页头或侧栏提示不对：${JSON.stringify(view)}`);
    await screenshot(cdp, 'desktop-update-available.png');
  });

  await check('手动重新检查：重新探测镜像并恢复可用状态', async () => {
    const before = counts.manifest['mirror-a'];
    await click(cdp, '#checkUpdateBtn');
    await waitUntil(() => counts.manifest['mirror-a'] > before, { timeout: 5000, label: '手动检查请求到达首个镜像' });
    const state = await waitUntil(async () => {
      const current = await updateState(cdp);
      return current && current.status === 'available' ? current : null;
    }, { timeout: 8000, label: '手动检查恢复 available' });
    assert(state.latestVersion === NEXT_VERSION, '手动检查后版本信息丢失');
    const header = await textOf(cdp, '#checkUpdateLabel');
    assert(header === '重新检查', `手动检查后页头按钮文案异常：${header}`);
    assert(stdout.includes('开始检查更新（手动）'), '主进程日志缺少手动检查记录');
  });

  await check('下载中：实时进度、禁用重复检查并允许取消', async () => {
    installerModes['mirror-a'] = 'slow';
    installerModes['mirror-b'] = 'ok';
    await click(cdp, '#updateActionBtn');
    const state = await waitUntil(async () => {
      const current = await updateState(cdp);
      return current && current.status === 'downloading' && current.progress && current.progress.percent > 0 ? current : null;
    }, { timeout: 8000, interval: 80, label: '下载进度超过 0%' });
    assert(state.progress.mirrorId === 'mirror-a' || state.progress.mirrorName.includes('A'), `应从首选镜像 A 开始：${JSON.stringify(state.progress)}`);
    const view = await evaluate(cdp, `({
      percent: document.querySelector('#updateProgressPercent').textContent.trim(),
      fill: document.querySelector('#updateProgressFill').style.width,
      label: document.querySelector('#updateProgressLabel').textContent.trim(),
      bytes: document.querySelector('#updateProgressBytes').textContent.trim(),
      actionHidden: document.querySelector('#updateActionBtn').hidden,
      cancelHidden: document.querySelector('#updateCancelBtn').hidden,
      checkDisabled: document.querySelector('#checkUpdateBtn').disabled,
      header: document.querySelector('#checkUpdateLabel').textContent.trim()
    })`);
    assert(view.percent.endsWith('%') && parseFloat(view.fill) > 0, `进度 UI 未更新：${JSON.stringify(view)}`);
    assert(view.label.includes('线路 1/3') && view.bytes.includes('已下载'), `进度文案不对：${JSON.stringify(view)}`);
    assert(view.actionHidden === true && view.cancelHidden === false, '下载中应只显示取消按钮');
    assert(view.checkDisabled === true && view.header === '下载中…', '下载中应禁用顶部检查按钮');
    await screenshot(cdp, 'desktop-update-downloading.png');
  });

  await check('取消下载：中止请求、清理临时文件并回到可重试状态', async () => {
    await click(cdp, '#updateCancelBtn');
    const state = await waitUntil(async () => {
      const current = await updateState(cdp);
      return current && current.status === 'available' && !current.progress ? current : null;
    }, { timeout: 8000, label: '取消后恢复 available' });
    assert(typeof state.message === 'string' && state.message.includes('取消'), `取消提示缺失：${state.message}`);
    await waitUntil(() => events.includes('installer:slow-aborted'), { timeout: 4000, label: '服务端收到下载中止' });
    const view = await evaluate(cdp, `({
      title: document.querySelector('#updateStatusTitle').textContent.trim(),
      action: document.querySelector('#updateActionLabel').textContent.trim(),
      actionKind: document.querySelector('#updateActionBtn').dataset.action,
      progressHidden: document.querySelector('#updateProgress').hidden,
      cancelHidden: document.querySelector('#updateCancelBtn').hidden,
      checkDisabled: document.querySelector('#checkUpdateBtn').disabled
    })`);
    assert(view.title === `发现新版本 v${NEXT_VERSION}` && view.action === '下载更新' && view.actionKind === 'download', `取消后的操作按钮不对：${JSON.stringify(view)}`);
    assert(view.progressHidden === true && view.cancelHidden === true && view.checkDisabled === false, `取消后的状态展示不对：${JSON.stringify(view)}`);
  });

  await check('重试下载：首选镜像 502 后自动切换备用线路并校验落盘', async () => {
    installerModes['mirror-a'] = '502';
    installerModes['mirror-b'] = 'ok';
    await click(cdp, '#updateActionBtn');
    const state = await waitUntil(async () => {
      const current = await updateState(cdp);
      if (current && current.status === 'error') throw new Error(`下载失败：${current.error || current.message}`);
      return current && current.status === 'downloaded' ? current : null;
    }, { timeout: 25000, interval: 120, label: '回退备用镜像并下载完成' });
    assert(state.downloadReady === true && state.latestVersion === NEXT_VERSION, '下载完成状态不正确');
    assert(state.release && state.release.mirror && state.release.mirror.id === 'mirror-b', `应记录备用镜像 B：${JSON.stringify(state.release?.mirror)}`);
    assert(counts.installer['mirror-a'] >= 2 && counts.installer['mirror-b'] >= 1, `回退次数异常：${JSON.stringify(counts.installer)}`);

    const updatesDir = path.join(DATA_DIR, 'updates');
    const pending = JSON.parse(await readFile(path.join(updatesDir, 'pending.json'), 'utf8'));
    const installerPath = path.join(updatesDir, INSTALLER_NAME);
    const file = await readFile(installerPath);
    const actualSha = createHash('sha256').update(file).digest('hex');
    assert(pending.version === NEXT_VERSION && pending.sha256 === payloadSha && pending.size === payload.length, `pending.json 内容异常：${JSON.stringify(pending)}`);
    assert(file.length === payload.length && actualSha === payloadSha, `落盘文件校验异常：size=${file.length} sha=${actualSha}`);

    await waitUntil(async () => (await textOf(cdp, '#updateStatusTitle')) === `v${NEXT_VERSION} 已下载完成`, { timeout: 6000, label: 'UI 显示已下载完成' });
    const view = await evaluate(cdp, `({
      pill: document.querySelector('#updateStatusPill').textContent.trim(),
      action: document.querySelector('#updateActionLabel').textContent.trim(),
      actionKind: document.querySelector('#updateActionBtn').dataset.action,
      progressHidden: document.querySelector('#updateProgress').hidden,
      cancelHidden: document.querySelector('#updateCancelBtn').hidden,
      header: document.querySelector('#checkUpdateLabel').textContent.trim(),
      meta: document.querySelector('#updateMeta').textContent.trim()
    })`);
    assert(view.pill === '待安装' && view.action === '立即安装并重启' && view.actionKind === 'install', `已下载状态按钮不对：${JSON.stringify(view)}`);
    assert(view.progressHidden === true && view.cancelHidden === true && view.header === '待安装', `已下载状态展示不对：${JSON.stringify(view)}`);
    assert(view.meta.includes('SHA-256 已校验'), `校验状态文案缺失：${view.meta}`);
    await screenshot(cdp, 'desktop-update-downloaded.png');
  });

  await check('安装确认：展示覆盖重启说明，取消后保持待安装且不启动安装器', async () => {
    await click(cdp, '#updateActionBtn');
    await waitUntil(async () => evaluate(cdp, `document.querySelector('#confirmModal').hidden === false`), { timeout: 4000, label: '安装确认弹窗显示' });
    const modal = await evaluate(cdp, `({
      title: document.querySelector('#confirmTitle').textContent.trim(),
      desc: document.querySelector('#confirmDesc').textContent.trim(),
      ok: document.querySelector('#confirmOkBtn').textContent.trim()
    })`);
    assert(modal.title === `安装 v${NEXT_VERSION} 并重启`, `安装确认标题不对：${modal.title}`);
    assert(modal.ok === '立即安装' && modal.desc.includes('覆盖当前版本') && modal.desc.includes('重新启动'), `安装确认说明不对：${JSON.stringify(modal)}`);
    await screenshot(cdp, 'desktop-update-confirm.png');
    await click(cdp, '#confirmCancelBtn');
    await sleep(200);
    assert(await evaluate(cdp, `document.querySelector('#confirmModal').hidden === true`), '取消后安装确认框未关闭');
    const state = await updateState(cdp);
    assert(state.status === 'downloaded' && state.downloadReady === true, `取消安装后状态变化异常：${JSON.stringify({ status: state.status, ready: state.downloadReady })}`);
    assert(!exitInfo, '取消安装后应用不应退出');
  });

  await check('渲染进程与主进程日志无异常', async () => {
    assert(cdp.errors.length === 0, `渲染进程出现错误：\n${cdp.errors.join('\n')}`);
    assert(!stdout.includes('[updater] 自动检查异常'), '主进程自动检查抛出异常');
    assert(!stdout.includes('[updater] 自动更新安装失败'), '主进程自动安装失败');
    const warnings = stdout.split(/\r?\n/).filter((line) => line.startsWith('[updater:warn]'));
    assert(warnings.every((line) => line.includes('测试镜像 A 下载失败：HTTP 502')), `出现非预期更新警告：${warnings.join(' | ')}`);
    assert(!(stdout + stderr).includes('UnhandledPromiseRejection'), '主进程存在未处理 Promise 拒绝');
  });

  await check('正常退出：应用以退出码 0 结束', async () => {
    await evaluate(cdp, 'window.meimoDesktop.requestClose(); true');
    await waitUntil(async () => evaluate(cdp, `document.querySelector('#closeModal').hidden === false`), { timeout: 5000, label: '退出确认框显示' });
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
  await new Promise((resolve) => {
    server.close(resolve);
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
  await rm(RUNTIME, { recursive: true, force: true }).catch(() => {});
}

console.log(reports.join('\n'));
console.log(`\nElectron PID: ${child.pid} · 退出信息: ${JSON.stringify(exitInfo)}`);
console.log(`镜像请求统计：${JSON.stringify(counts)}`);
if (process.env.MEIMO_TEST_VERBOSE === '1' || failed > 0) {
  console.log('--- main stdout (tail) ---\n' + stdout.slice(-2600));
  console.log('--- main stderr (tail) ---\n' + stderr.slice(-2600));
}
console.log(failed === 0 ? `\n${reports.length} desktop updater checks passed, 0 failed.` : `\n${reports.filter((line) => line.startsWith('PASS')).length} passed, ${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
