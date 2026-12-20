'use strict';

/**
 * 在线更新模块单元/集成测试（真实本地 HTTP 镜像，不打外网）。
 * 运行：node tests/updater-test.cjs
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
  AppUpdater, UpdateError, normalizeVersion, compareVersions, isNewerVersion,
  normalizeUpdateConfig, resolveUpdateConfig, validateManifest, joinMirror
} = require('../electron/updater.cjs');

const GOOD_INSTALLER = Buffer.alloc(2 * 1024 * 1024 + 13579, 0x5a);
for (let index = 0; index < GOOD_INSTALLER.length; index += 4096) GOOD_INSTALLER[index] = index % 251;
const CORRUPT_INSTALLER = Buffer.from(GOOD_INSTALLER);
CORRUPT_INSTALLER[0] ^= 0xff;
const GOOD_SHA = crypto.createHash('sha256').update(GOOD_INSTALLER).digest('hex');
const INSTALLER_NAME = 'MeimoDaxian-Setup-1.0.1.exe';
const INSTALLER_URL = `https://github.com/test-owner/test-repo/releases/download/v1.0.1/${INSTALLER_NAME}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeManifest(overrides = {}) {
  return {
    version: '1.0.1',
    publishedAt: '2026-12-21T08:00:00.000Z',
    notes: '新增：在线更新中心。\n优化：安装包体积与启动速度。',
    installer: {
      name: INSTALLER_NAME,
      url: INSTALLER_URL,
      size: GOOD_INSTALLER.length,
      sha256: GOOD_SHA
    },
    ...overrides
  };
}

async function main() {
  let passed = 0;
  let failed = 0;
  const tests = [];
  function test(name, fn) { tests.push({ name, fn }); }

  // ───────────── 版本语义与清单校验 ─────────────
  test('版本比较：语义化排序、v 前缀与预发布版本', () => {
    assert.equal(normalizeVersion(' v1.2.3 '), '1.2.3');
    assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
    assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
    assert.equal(compareVersions('v2.0.0', '2.0.0'), 0);
    assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
    assert.equal(compareVersions('1.0.0-beta.1', '1.0.0'), -1);
    assert.equal(compareVersions('1.0.0-beta.2', '1.0.0-beta.1'), 1);
    assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-beta.9'), 1);
    assert.equal(isNewerVersion('1.0.1', '1.0.0'), true);
    assert.equal(isNewerVersion('1.0.0', '1.0.0'), false);
    assert.equal(isNewerVersion('0.9.9', '1.0.0'), false);
    assert.equal(isNewerVersion('bad', '1.0.0'), false);
  });

  test('清单校验：拒绝无效版本、非 HTTPS、坏哈希、越界大小与路径穿越文件名', () => {
    const valid = validateManifest(makeManifest(), { allowInsecure: false });
    assert.equal(valid.version, '1.0.1');
    assert.equal(valid.installer.sha256, GOOD_SHA);
    assert.equal(joinMirror('https://ghfast.top/', INSTALLER_URL), `https://ghfast.top/${INSTALLER_URL}`);
    assert.equal(joinMirror('', INSTALLER_URL), INSTALLER_URL);
    for (const bad of ['', 'v1', '1.0', '1.0.0.0', 'abc']) {
      assert.throws(() => validateManifest(makeManifest({ version: bad })), UpdateError);
    }
    assert.throws(() => validateManifest(makeManifest({ installer: { ...makeManifest().installer, url: 'http://example.com/a.exe' } })), /HTTPS/);
    assert.throws(() => validateManifest(makeManifest({ installer: { ...makeManifest().installer, sha256: '123' } })), /SHA-256/);
    assert.throws(() => validateManifest(makeManifest({ installer: { ...makeManifest().installer, size: -1 } })), /大小/);
    assert.throws(() => validateManifest(makeManifest({ installer: { ...makeManifest().installer, name: '../evil.exe' } })), /文件名/);
    assert.throws(() => validateManifest(makeManifest({ installer: { ...makeManifest().installer, name: 'setup.msi' } })), /文件名/);
    assert.throws(() => normalizeUpdateConfig({ manifest: '', mirrors: [] }), /manifest/);
    const local = resolveUpdateConfig({ MEIMO_UPDATE_TEST_ORIGIN: 'http://127.0.0.1:4789' }, path.resolve(__dirname, '..'));
    assert.equal(local.mirrors.length, 3);
    assert.ok(local.mirrors[0].prefix.startsWith('http://127.0.0.1:4789/mirror-a/'));
    assert.ok(local.manifest.startsWith('https://github.com/'));
    assert.equal(local.allowInsecure, true);
    assert.throws(() => resolveUpdateConfig({ MEIMO_UPDATE_TEST_ORIGIN: 'http://example.com' }, path.resolve(__dirname, '..')), /回环/);
  });

  // ───────────── 本地镜像服务 ─────────────
  const scenario = {
    manifestVersion: '1.0.1',
    manifestBehaviors: { 'mirror-a': 'ok', 'mirror-b': 'ok', 'mirror-c': 'ok' },
    manifestDelays: { 'mirror-a': 0, 'mirror-b': 25, 'mirror-c': 25 },
    installerBehaviors: { 'mirror-a': 'ok', 'mirror-b': 'ok', 'mirror-c': 'ok' },
    counts: { manifest: {}, installer: {} }
  };

  function resetScenario() {
    scenario.manifestVersion = '1.0.1';
    scenario.manifestBehaviors = { 'mirror-a': 'ok', 'mirror-b': 'ok', 'mirror-c': 'ok' };
    scenario.manifestDelays = { 'mirror-a': 0, 'mirror-b': 25, 'mirror-c': 25 };
    scenario.installerBehaviors = { 'mirror-a': 'ok', 'mirror-b': 'ok', 'mirror-c': 'ok' };
    scenario.counts = { manifest: {}, installer: {} };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      const mirrorMatch = /^\/mirror-(a|b|c)\//.exec(pathname);
      if (!mirrorMatch) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      const mirror = `mirror-${mirrorMatch[1]}`;
      if (pathname.endsWith('/latest.json')) {
        scenario.counts.manifest[mirror] = (scenario.counts.manifest[mirror] || 0) + 1;
        const behavior = scenario.manifestBehaviors[mirror] || 'ok';
        await sleep(scenario.manifestDelays[mirror] || 0);
        if (behavior === '500') {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('mirror busy');
          return;
        }
        if (behavior === 'invalid') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{not-json');
          return;
        }
        const payload = makeManifest({ version: scenario.manifestVersion });
        const body = Buffer.from(JSON.stringify(payload));
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          'Cache-Control': 'no-store'
        });
        res.end(body);
        return;
      }
      if (pathname.endsWith(`/${INSTALLER_NAME}`)) {
        scenario.counts.installer[mirror] = (scenario.counts.installer[mirror] || 0) + 1;
        const behavior = scenario.installerBehaviors[mirror] || 'ok';
        if (behavior === '500') {
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('mirror upstream error');
          return;
        }
        if (behavior === 'notfound') {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('not found');
          return;
        }
        const payload = behavior === 'corrupt' ? CORRUPT_INSTALLER : GOOD_INSTALLER;
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': payload.length,
          'Cache-Control': 'no-store'
        });
        if (behavior === 'slow') {
          const chunkSize = 64 * 1024;
          for (let offset = 0; offset < payload.length; offset += chunkSize) {
            if (res.destroyed) return;
            res.write(payload.subarray(offset, offset + chunkSize));
            await sleep(18);
          }
          if (!res.destroyed) res.end();
          return;
        }
        res.end(payload);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    } catch (error) {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
      if (!res.destroyed) res.end(String(error && error.message));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  const config = {
    repository: 'test-owner/test-repo',
    manifest: 'https://github.com/test-owner/test-repo/releases/latest/download/latest.json',
    checkIntervalHours: 6,
    allowInsecure: true,
    mirrors: [
      { id: 'mirror-a', name: '镜像 A', prefix: `${origin}/mirror-a/` },
      { id: 'mirror-b', name: '镜像 B', prefix: `${origin}/mirror-b/` },
      { id: 'mirror-c', name: '镜像 C', prefix: `${origin}/mirror-c/` }
    ]
  };
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'meimo-updater-test-'));
  let counter = 0;

  function createUpdater(overrides = {}) {
    counter += 1;
    const userDataPath = path.join(tempRoot, `case-${counter}`);
    const states = [];
    const logs = [];
    let launchedResolve;
    const launched = new Promise((resolve) => { launchedResolve = resolve; });
    const spawnCalls = [];
    const updater = new AppUpdater({
      currentVersion: '1.0.0',
      userDataPath,
      config,
      allowInsecure: true,
      onState: (state) => states.push(state),
      onLog: (entry) => logs.push(entry),
      onInstallLaunched: () => launchedResolve('launched'),
      spawnInstaller: (file, args, options) => {
        spawnCalls.push({ file, args, options });
        return { unref() {} };
      },
      ...overrides
    });
    return { updater, userDataPath, states, logs, launched, spawnCalls };
  }

  test('检查更新：并行请求镜像，自动跳过 503/无效响应并采用最先成功的线路', async () => {
    resetScenario();
    scenario.manifestBehaviors['mirror-a'] = '500';
    scenario.manifestBehaviors['mirror-c'] = 'invalid';
    const { updater, states } = createUpdater();
    const state = await updater.checkForUpdates({ manual: true });
    assert.equal(state.status, 'available');
    assert.equal(state.latestVersion, '1.0.1');
    assert.equal(state.release.mirror.id, 'mirror-b');
    assert.equal(state.release.installerName, INSTALLER_NAME);
    assert.equal(state.release.size, GOOD_INSTALLER.length);
    assert.match(state.release.notes, /在线更新中心/);
    assert.equal(scenario.counts.manifest['mirror-a'], 1);
    assert.equal(scenario.counts.manifest['mirror-b'], 1);
    assert.ok(states.some((item) => item.status === 'checking'));
    updater.dispose();
  });

  test('检查更新：远端版本等于当前版本时判定已是最新', async () => {
    resetScenario();
    scenario.manifestVersion = '1.0.0';
    const { updater } = createUpdater();
    const state = await updater.checkForUpdates({ manual: true });
    assert.equal(state.status, 'up-to-date');
    assert.equal(state.latestVersion, '1.0.0');
    assert.equal(state.release, null);
    updater.dispose();
  });

  test('检查更新：所有线路失败时返回可读错误并保留手动标记', async () => {
    resetScenario();
    scenario.manifestBehaviors = { 'mirror-a': '500', 'mirror-b': '500', 'mirror-c': 'invalid' };
    const { updater } = createUpdater();
    const state = await updater.checkForUpdates({ manual: true });
    assert.equal(state.status, 'error');
    assert.equal(state.phase, 'check');
    assert.equal(state.manual, true);
    assert.match(state.error, /全部 3 条更新线路均不可用/);
    assert.match(state.message, /检查更新失败/);
    updater.dispose();
  });

  test('下载更新：首选镜像 502 时自动回退；进度、大小、SHA-256、pending.json 全部正确', async () => {
    resetScenario();
    scenario.manifestBehaviors['mirror-b'] = '500';
    scenario.manifestBehaviors['mirror-c'] = '500';
    scenario.installerBehaviors['mirror-a'] = '500';
    const { updater, userDataPath, states } = createUpdater();
    let state = await updater.checkForUpdates({ manual: true });
    assert.equal(state.release.mirror.id, 'mirror-a');
    state = await updater.downloadUpdate();
    assert.equal(state.status, 'downloaded');
    assert.equal(state.downloadReady, true);
    assert.equal(state.progress.percent, 100);
    assert.equal(state.progress.transferred, GOOD_INSTALLER.length);
    assert.equal(state.progress.mirrorId, 'mirror-b');
    assert.equal(scenario.counts.installer['mirror-a'], 1);
    assert.equal(scenario.counts.installer['mirror-b'], 1);
    assert.equal(scenario.counts.installer['mirror-c'] || 0, 0);
    assert.equal(state.release.sha256, GOOD_SHA);
    const updatesDir = path.join(userDataPath, 'updates');
    const finalPath = path.join(updatesDir, INSTALLER_NAME);
    assert.deepEqual(await fsp.readFile(finalPath), GOOD_INSTALLER);
    assert.equal(fs.existsSync(`${finalPath}.part`), false);
    const pending = JSON.parse(await fsp.readFile(path.join(updatesDir, 'pending.json'), 'utf8'));
    assert.equal(pending.version, '1.0.1');
    assert.equal(pending.sha256, GOOD_SHA);
    assert.equal(pending.mirror.id, 'mirror-b');
    const progressEvents = states.filter((item) => item.status === 'downloading' && item.progress);
    assert.ok(progressEvents.length >= 2);
    assert.ok(progressEvents.some((item) => item.progress.percent > 0 && item.progress.percent < 100));
    updater.dispose();
  });

  test('下载校验：所有镜像返回被篡改的安装包时拒绝落盘并给出 SHA-256 错误', async () => {
    resetScenario();
    scenario.manifestBehaviors['mirror-b'] = '500';
    scenario.manifestBehaviors['mirror-c'] = '500';
    scenario.installerBehaviors = { 'mirror-a': 'corrupt', 'mirror-b': '500', 'mirror-c': 'notfound' };
    const { updater, userDataPath } = createUpdater();
    await updater.checkForUpdates({ manual: true });
    const state = await updater.downloadUpdate();
    assert.equal(state.status, 'error');
    assert.equal(state.phase, 'download');
    assert.equal(state.downloadReady, false);
    assert.match(state.error, /SHA-256/);
    assert.equal(scenario.counts.installer['mirror-a'], 1);
    assert.equal(scenario.counts.installer['mirror-b'], 1);
    assert.equal(scenario.counts.installer['mirror-c'], 1);
    const updatesDir = path.join(userDataPath, 'updates');
    const files = fs.existsSync(updatesDir) ? await fsp.readdir(updatesDir) : [];
    assert.equal(files.some((name) => name.endsWith('.exe') || name.endsWith('.part') || name === 'pending.json'), false);
    updater.dispose();
  });

  test('取消下载：中止进行中的回退下载、清理临时文件并恢复为可重试状态', async () => {
    resetScenario();
    scenario.manifestBehaviors['mirror-b'] = '500';
    scenario.manifestBehaviors['mirror-c'] = '500';
    scenario.installerBehaviors = { 'mirror-a': 'slow', 'mirror-b': 'slow', 'mirror-c': 'slow' };
    const { updater, userDataPath } = createUpdater();
    await updater.checkForUpdates({ manual: true });
    const downloadPromise = updater.downloadUpdate();
    const started = Date.now();
    while (Date.now() - started < 4000) {
      const current = updater.getState();
      if (current.status === 'downloading' && current.progress && current.progress.transferred > 0) break;
      await sleep(15);
    }
    assert.equal(updater.cancelUpdateDownload(), true);
    const state = await downloadPromise;
    assert.equal(state.status, 'available');
    assert.equal(state.cancelled, true);
    assert.equal(state.downloadReady, false);
    assert.match(state.message, /已取消下载/);
    assert.equal(updater.cancelUpdateDownload(), false);
    const updatesDir = path.join(userDataPath, 'updates');
    const files = fs.existsSync(updatesDir) ? await fsp.readdir(updatesDir) : [];
    assert.equal(files.some((name) => name.endsWith('.part') || name.endsWith('.exe')), false);
    updater.dispose();
  });

  test('断点缓存：重启后识别已下载安装包；升级完成后自动清理旧安装包', async () => {
    resetScenario();
    scenario.manifestBehaviors['mirror-b'] = '500';
    scenario.manifestBehaviors['mirror-c'] = '500';
    const first = createUpdater();
    await first.updater.checkForUpdates({ manual: true });
    let state = await first.updater.downloadUpdate();
    assert.equal(state.status, 'downloaded');
    first.updater.dispose();

    const second = new AppUpdater({
      currentVersion: '1.0.0',
      userDataPath: first.userDataPath,
      config,
      allowInsecure: true,
      spawnInstaller: () => ({ unref() {} })
    });
    const restored = second.getState();
    assert.equal(restored.status, 'downloaded');
    assert.equal(restored.downloadReady, true);
    assert.equal(restored.latestVersion, '1.0.1');
    assert.equal(restored.release.sha256, GOOD_SHA);
    second.dispose();

    const afterUpgrade = new AppUpdater({
      currentVersion: '1.0.1',
      userDataPath: first.userDataPath,
      config,
      allowInsecure: true
    });
    const started = Date.now();
    const pendingPath = path.join(first.userDataPath, 'updates', 'pending.json');
    const finalPath = path.join(first.userDataPath, 'updates', INSTALLER_NAME);
    while (Date.now() - started < 1500 && (fs.existsSync(pendingPath) || fs.existsSync(finalPath))) await sleep(20);
    assert.equal(fs.existsSync(pendingPath), false);
    assert.equal(fs.existsSync(finalPath), false);
    assert.equal(afterUpgrade.getState().status, 'idle');
    afterUpgrade.dispose();
  });

  test('安装更新：二次校验安装包，以 /S --updated --force-run 启动并触发退出回调', async () => {
    resetScenario();
    scenario.manifestBehaviors['mirror-b'] = '500';
    scenario.manifestBehaviors['mirror-c'] = '500';
    scenario.installerBehaviors['mirror-a'] = '500';
    const { updater, spawnCalls, launched, userDataPath } = createUpdater();
    const noPending = await updater.installUpdate();
    assert.equal(noPending.ok, false);
    assert.match(noPending.error, /尚未下载/);
    await updater.checkForUpdates({ manual: true });
    await updater.downloadUpdate();
    const result = await updater.installUpdate();
    assert.equal(result.ok, true);
    assert.equal(updater.getState().status, 'installing');
    const launch = await Promise.race([launched, sleep(2500).then(() => 'timeout')]);
    assert.equal(launch, 'launched');
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].file, path.join(userDataPath, 'updates', INSTALLER_NAME));
    assert.deepEqual(spawnCalls[0].args, ['/S', '--updated', '--force-run']);
    assert.equal(spawnCalls[0].options.detached, true);
    assert.equal(spawnCalls[0].options.windowsHide, true);
    assert.match(updater.getState().message, /正在安装 v1\.0\.1/);
    updater.dispose();
  });

  test('安装更新：安装前发现本地安装包被篡改时拒绝执行并提示重新下载', async () => {
    resetScenario();
    scenario.manifestBehaviors['mirror-b'] = '500';
    scenario.manifestBehaviors['mirror-c'] = '500';
    const { updater, spawnCalls, userDataPath } = createUpdater();
    await updater.checkForUpdates({ manual: true });
    await updater.downloadUpdate();
    await fsp.writeFile(path.join(userDataPath, 'updates', INSTALLER_NAME), CORRUPT_INSTALLER);
    const result = await updater.installUpdate();
    assert.equal(result.ok, false);
    assert.match(result.error, /SHA-256/);
    assert.equal(spawnCalls.length, 0);
    assert.equal(updater.getState().status, 'error');
    assert.equal(updater.getState().phase, 'install');
    updater.dispose();
  });

  try {
    for (const item of tests) {
      try {
        await item.fn();
        passed += 1;
        console.log(`PASS  ${item.name}`);
      } catch (error) {
        failed += 1;
        console.error(`FAIL  ${item.name}`);
        console.error(error && error.stack ? error.stack : error);
        resetScenario();
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
  console.log(`\n${passed} checks passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
