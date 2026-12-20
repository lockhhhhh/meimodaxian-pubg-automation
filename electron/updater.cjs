'use strict';

/**
 * 魅魔大仙 · 在线更新服务
 *
 * 流程：
 *   1. 并行请求多条 GitHub 镜像线路上的 latest.json（先到先得）；
 *   2. 比较语义化版本，有新版本时返回更新说明与安装包信息；
 *   3. 按线路优先级下载 NSIS 安装包到用户数据目录，支持取消与镜像回退；
 *   4. 校验大小与 SHA-256，通过后静默启动安装程序覆盖旧版并自动重启。
 *
 * 本模块不依赖 Electron API，可在 Node.js 中直接做单元测试。
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const MAX_MANIFEST_BYTES = 512 * 1024;
const MAX_INSTALLER_BYTES = 1536 * 1024 * 1024;
const MANIFEST_TIMEOUT_MS = 12000;
const HEADERS_TIMEOUT_MS = 30000;
const STALL_TIMEOUT_MS = 30000;
const PROGRESS_INTERVAL_MS = 90;
const USER_AGENT = 'MeimoDaxian-Updater/1.0';

class UpdateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UpdateError';
  }
}

function abortError(message = '操作已取消') {
  const error = new UpdateError(message);
  error.name = 'AbortError';
  error.code = 'ABORT_ERR';
  return error;
}

// ───────────────────────────── 版本比较 ─────────────────────────────

function normalizeVersion(value) {
  return String(value == null ? '' : value).trim().replace(/^v/i, '');
}

function parseVersion(value) {
  const normalized = normalizeVersion(value);
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(normalized);
  if (!match) return null;
  return {
    normalized,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  };
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) throw new Error(`版本号格式无效：${left} / ${right}`);
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0;
  if (!a.prerelease.length) return 1;
  if (!b.prerelease.length) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) return Number(leftPart) > Number(rightPart) ? 1 : -1;
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

function isNewerVersion(remote, current) {
  try {
    return compareVersions(remote, current) > 0;
  } catch {
    return false;
  }
}

// ───────────────────────────── 配置与校验 ─────────────────────────────

function isLocalHostname(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
}

function assertSafeUrl(value, { allowInsecure = false, label = '更新地址' } = {}) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    throw new UpdateError(`${label}格式无效`);
  }
  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:' && (allowInsecure || isLocalHostname(parsed.hostname))) return parsed;
  throw new UpdateError(`${label}必须使用 HTTPS`);
}

function joinMirror(prefix, originalUrl) {
  const text = String(prefix || '');
  if (!text) return originalUrl;
  return `${text.replace(/\/+$/, '')}/${originalUrl}`;
}

function normalizeUpdateConfig(raw, { allowInsecure = false } = {}) {
  if (!raw || typeof raw !== 'object') throw new UpdateError('更新配置缺失');
  const manifest = String(raw.manifest || '').trim();
  if (!manifest) throw new UpdateError('更新配置缺少 manifest 地址');
  const sourceMirrors = Array.isArray(raw.mirrors) ? raw.mirrors : [];
  const mirrors = [];
  const seen = new Set();
  for (const item of sourceMirrors) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim().slice(0, 40) || `mirror-${mirrors.length + 1}`;
    if (seen.has(id)) continue;
    const prefix = String(item.prefix || '').trim();
    if (prefix) {
      try {
        assertSafeUrl(prefix, { allowInsecure, label: `镜像 ${id} 前缀` });
      } catch {
        continue;
      }
    }
    const name = String(item.name || id).trim().slice(0, 40) || id;
    seen.add(id);
    mirrors.push({ id, name, prefix });
  }
  if (!mirrors.length) mirrors.push({ id: 'direct', name: 'GitHub 直连', prefix: '' });
  const interval = Number(raw.checkIntervalHours);
  return {
    repository: String(raw.repository || '').trim() || 'lockhhhhh/meimodaxian-pubg-automation',
    manifest,
    mirrors,
    allowInsecure: Boolean(allowInsecure),
    checkIntervalHours: Number.isFinite(interval) && interval > 0 ? Math.min(interval, 168) : 6
  };
}

function resolveUpdateConfig(env = process.env, rootDir = path.join(__dirname, '..')) {
  const configPath = path.join(rootDir, 'assets', 'update-config.json');
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new UpdateError(`读取更新配置失败：${error.message}`);
  }

  // 自动化测试或内部验收：把 GitHub 原地址与镜像前缀整体指向本地模拟源。
  const testOrigin = String(env.MEIMO_UPDATE_TEST_ORIGIN || '').trim();
  if (testOrigin) {
    let base;
    try {
      base = new URL(testOrigin);
    } catch {
      throw new UpdateError('MEIMO_UPDATE_TEST_ORIGIN 格式无效');
    }
    if (!isLocalHostname(base.hostname)) throw new UpdateError('测试更新源只允许本机回环地址');
    const origin = base.origin;
    raw = {
      ...raw,
      // 保留 GitHub 原始地址，仅把镜像前缀替换为本地回环，完整模拟线上 URL 拼接方式。
      manifest: raw.manifest,
      mirrors: [
        { id: 'mirror-a', name: '测试镜像 A', prefix: `${origin}/mirror-a/` },
        { id: 'mirror-b', name: '测试镜像 B', prefix: `${origin}/mirror-b/` },
        { id: 'mirror-c', name: '测试镜像 C', prefix: `${origin}/mirror-c/` }
      ]
    };
    return normalizeUpdateConfig(raw, { allowInsecure: true });
  }
  return normalizeUpdateConfig(raw, { allowInsecure: false });
}

function validateManifest(raw, { baseUrl, allowInsecure = false } = {}) {
  if (!raw || typeof raw !== 'object') throw new UpdateError('更新清单不是有效对象');
  const parsedVersion = parseVersion(raw.version);
  if (!parsedVersion) throw new UpdateError('更新清单缺少有效的 version');
  const installer = raw.installer && typeof raw.installer === 'object' ? raw.installer : {};
  let resolvedUrl;
  try {
    resolvedUrl = new URL(String(installer.url || ''), baseUrl || undefined).toString();
  } catch {
    throw new UpdateError('更新清单缺少有效的 installer.url');
  }
  assertSafeUrl(resolvedUrl, { allowInsecure, label: '安装包下载地址' });
  let derivedName = '';
  try {
    derivedName = decodeURIComponent(path.posix.basename(new URL(resolvedUrl).pathname));
  } catch {
    derivedName = '';
  }
  const rawName = installer.name == null || installer.name === '' ? derivedName : String(installer.name);
  const validRawName = Boolean(rawName) && rawName.length <= 120
    && rawName === path.basename(rawName)
    && rawName !== '.' && rawName !== '..'
    && /\.exe$/i.test(rawName)
    && !/[<>:"/\\|?*\u0000-\u001f]/.test(rawName);
  if (!validRawName) {
    throw new UpdateError('更新清单中的安装包文件名无效');
  }
  const installerName = rawName;
  const sha256 = String(installer.sha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new UpdateError('更新清单缺少有效的 SHA-256 校验值');
  const size = Number(installer.size);
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_INSTALLER_BYTES) {
    throw new UpdateError('更新清单中的安装包大小无效');
  }
  let publishedAt = null;
  if (raw.publishedAt) {
    const date = new Date(raw.publishedAt);
    if (Number.isFinite(date.getTime())) publishedAt = date.toISOString();
  }
  return {
    version: parsedVersion.normalized,
    publishedAt,
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 16000) : '',
    installer: { name: installerName, url: resolvedUrl, size, sha256 }
  };
}

// ───────────────────────────── 网络请求 ─────────────────────────────

function friendlyNetworkError(error) {
  if (!error) return '网络请求失败';
  const code = error.cause && (error.cause.code || error.cause.name);
  if (code) return `网络请求失败（${code}）`;
  if (/fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN/i.test(error.message || '')) return '网络连接失败或被镜像线路拒绝';
  return error.message || '网络请求失败';
}

function linkAbort(externalSignal, controller) {
  if (!externalSignal) return () => {};
  const onAbort = () => controller.abort();
  if (externalSignal.aborted) {
    controller.abort();
    return () => {};
  }
  externalSignal.addEventListener('abort', onAbort, { once: true });
  return () => externalSignal.removeEventListener('abort', onAbort);
}

async function fetchBuffer(fetchImpl, url, options = {}) {
  const {
    signal,
    timeoutMs = MANIFEST_TIMEOUT_MS,
    maxBytes = MAX_MANIFEST_BYTES,
    headers = {}
  } = options;
  assertSafeUrl(url, { allowInsecure: true, label: '请求地址' });
  if (signal && signal.aborted) throw abortError();
  const controller = new AbortController();
  const unlink = linkAbort(signal, controller);
  let timedOut = false;
  let timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  try {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          'Cache-Control': 'no-cache',
          'Accept': 'application/json, text/plain, */*',
          ...headers
        }
      });
    } catch (error) {
      if (controller.signal.aborted) {
        if (signal && signal.aborted) throw abortError();
        throw new UpdateError(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
      }
      throw new UpdateError(friendlyNetworkError(error));
    }
    if (!response || !response.ok) {
      const status = response ? response.status : '未知';
      try { if (response && response.body) await response.body.cancel(); } catch { /* noop */ }
      throw new UpdateError(`HTTP ${status}`);
    }
    const contentLength = Number(response.headers && response.headers.get ? response.headers.get('content-length') : 0);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      try { if (response.body) await response.body.cancel(); } catch { /* noop */ }
      throw new UpdateError('响应内容超过大小限制');
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      if (buffer.length > maxBytes) throw new UpdateError('响应内容超过大小限制');
      return buffer;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* noop */ }
        throw new UpdateError('响应内容超过大小限制');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    if (error instanceof UpdateError) throw error;
    if (controller.signal.aborted) {
      if (signal && signal.aborted) throw abortError();
      if (timedOut) throw new UpdateError(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw new UpdateError(friendlyNetworkError(error));
  } finally {
    clearTimeout(timer);
    timer = null;
    unlink();
  }
}

async function downloadFileStream(fetchImpl, url, destPath, options = {}) {
  const {
    signal,
    expectedSize = 0,
    onProgress,
    headersTimeoutMs = HEADERS_TIMEOUT_MS,
    stallTimeoutMs = STALL_TIMEOUT_MS,
    headers = {}
  } = options;
  assertSafeUrl(url, { allowInsecure: true, label: '下载地址' });
  if (signal && signal.aborted) throw abortError();
  const controller = new AbortController();
  const unlink = linkAbort(signal, controller);
  let abortReason = '';
  let timer = null;
  let handle = null;
  const arm = (ms, reason) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      abortReason = reason;
      controller.abort();
    }, Math.max(1, ms));
  };
  arm(headersTimeoutMs, 'headers-timeout');

  try {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'application/octet-stream, */*',
          ...headers
        }
      });
    } catch (error) {
      if (controller.signal.aborted) {
        if (signal && signal.aborted) throw abortError();
        if (abortReason === 'headers-timeout') throw new UpdateError('连接下载服务器超时');
      }
      throw new UpdateError(friendlyNetworkError(error));
    }
    if (!response || !response.ok) {
      const status = response ? response.status : '未知';
      try { if (response && response.body) await response.body.cancel(); } catch { /* noop */ }
      throw new UpdateError(`HTTP ${status}`);
    }
    const contentLength = Number(response.headers && response.headers.get ? response.headers.get('content-length') : 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_INSTALLER_BYTES) {
      try { if (response.body) await response.body.cancel(); } catch { /* noop */ }
      throw new UpdateError('安装包超过允许的最大体积');
    }
    const total = expectedSize > 0 ? expectedSize : (contentLength > 0 ? contentLength : 0);
    if (!response.body || typeof response.body.getReader !== 'function') {
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > MAX_INSTALLER_BYTES) throw new UpdateError('安装包超过允许的最大体积');
      handle = await fsp.open(destPath, 'w');
      await handle.writeFile(buffer);
      const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
      if (onProgress) onProgress({ transferred: buffer.length, total: total || buffer.length });
      return { size: buffer.length, sha256 };
    }
    const reader = response.body.getReader();
    handle = await fsp.open(destPath, 'w');
    const hash = crypto.createHash('sha256');
    let transferred = 0;
    let lastProgressAt = 0;
    arm(stallTimeoutMs, 'stall-timeout');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      const chunk = Buffer.from(value);
      transferred += chunk.byteLength;
      if (transferred > MAX_INSTALLER_BYTES) {
        try { await reader.cancel(); } catch { /* noop */ }
        throw new UpdateError('安装包超过允许的最大体积');
      }
      await handle.write(chunk);
      hash.update(chunk);
      arm(stallTimeoutMs, 'stall-timeout');
      if (onProgress) {
        const now = Date.now();
        if (now - lastProgressAt >= 40 || !total || transferred >= total) {
          lastProgressAt = now;
          onProgress({ transferred, total });
        }
      }
    }
    if (expectedSize > 0 && transferred !== expectedSize) {
      throw new UpdateError(`安装包大小不符（期望 ${expectedSize} 字节，实际 ${transferred} 字节）`);
    }
    if (onProgress) onProgress({ transferred, total: total || transferred });
    return { size: transferred, sha256: hash.digest('hex') };
  } catch (error) {
    if (error instanceof UpdateError && error.name === 'AbortError') throw error;
    if (controller.signal.aborted) {
      if (signal && signal.aborted) throw abortError();
      if (abortReason === 'stall-timeout') throw new UpdateError('下载长时间没有数据，已超时');
      if (abortReason === 'headers-timeout') throw new UpdateError('连接下载服务器超时');
    }
    if (error instanceof UpdateError) throw error;
    throw new UpdateError(friendlyNetworkError(error));
  } finally {
    if (timer) clearTimeout(timer);
    timer = null;
    unlink();
    if (handle) {
      try { await handle.close(); } catch { /* noop */ }
    }
  }
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function publicRelease(release, mirror) {
  return {
    version: release.version,
    publishedAt: release.publishedAt || null,
    notes: release.notes || '',
    installerName: release.installerName || (release.installer && release.installer.name) || '',
    size: release.size || (release.installer && release.installer.size) || 0,
    sha256: release.sha256 || (release.installer && release.installer.sha256) || '',
    mirror: mirror ? { id: mirror.id, name: mirror.name } : { id: 'local', name: '本地缓存' }
  };
}

class AppUpdater {
  constructor(options = {}) {
    if (!options.currentVersion) throw new Error('AppUpdater 需要 currentVersion');
    if (!options.userDataPath) throw new Error('AppUpdater 需要 userDataPath');
    this.currentVersion = normalizeVersion(options.currentVersion);
    if (!parseVersion(this.currentVersion)) throw new Error(`当前版本号无效：${options.currentVersion}`);
    this.userDataPath = path.resolve(options.userDataPath);
    this.updatesDir = options.updatesDir ? path.resolve(options.updatesDir) : path.join(this.userDataPath, 'updates');
    const rawConfig = options.config || JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'update-config.json'), 'utf8'));
    this.config = normalizeUpdateConfig(rawConfig, { allowInsecure: Boolean(options.allowInsecure || rawConfig.allowInsecure) });
    this._fetch = options.fetchImpl || globalThis.fetch;
    if (typeof this._fetch !== 'function') throw new Error('当前运行环境缺少 fetch 实现');
    this._spawnInstaller = options.spawnInstaller || spawn;
    this._onState = typeof options.onState === 'function' ? options.onState : () => {};
    this._onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
    this._onInstallLaunched = typeof options.onInstallLaunched === 'function' ? options.onInstallLaunched : null;
    this._isPackaged = Boolean(options.isPackaged);
    this._platform = options.platform || process.platform;
    this._state = {
      status: 'idle',
      phase: '',
      currentVersion: this.currentVersion,
      latestVersion: null,
      checkedAt: null,
      release: null,
      progress: null,
      message: `当前版本 v${this.currentVersion}`,
      error: '',
      manual: false,
      cancelled: false,
      downloadReady: false,
      isPackaged: this._isPackaged,
      mirrorCount: this.config.mirrors.length,
      autoCheck: Boolean(options.autoCheck),
      checkIntervalHours: this.config.checkIntervalHours
    };
    this._release = null;
    this._pending = null;
    this._downloadController = null;
    this._downloadCancelled = false;
    this._installTimer = null;
    this._installStarted = false;
    this._disposed = false;
    this._loadPendingSync();
    this._cleanupStaleFiles().catch(() => {});
  }

  _log(level, message) {
    try {
      this._onLog({ level, message, at: new Date().toISOString() });
    } catch { /* noop */ }
  }

  _publicState() {
    return JSON.parse(JSON.stringify(this._state));
  }

  getState() {
    return this._publicState();
  }

  _emit() {
    try {
      this._onState(this._publicState());
    } catch (error) {
      this._log('warn', `发送更新状态失败：${error.message}`);
    }
  }

  _update(patch) {
    Object.assign(this._state, patch);
    this._emit();
    return this._publicState();
  }

  _pendingFile() {
    return path.join(this.updatesDir, 'pending.json');
  }

  _normalizePending(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const version = normalizeVersion(raw.version);
    if (!parseVersion(version) || !isNewerVersion(version, this.currentVersion)) return null;
    const installerName = path.basename(String(raw.installerName || ''));
    if (!installerName || installerName !== String(raw.installerName || '') || !/\.exe$/i.test(installerName)) return null;
    const sha256 = String(raw.sha256 || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) return null;
    const size = Number(raw.size);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_INSTALLER_BYTES) return null;
    const mirror = raw.mirror && typeof raw.mirror === 'object'
      ? { id: String(raw.mirror.id || 'local').slice(0, 40), name: String(raw.mirror.name || '本地缓存').slice(0, 40) }
      : { id: 'local', name: '本地缓存' };
    return {
      version,
      installerName,
      installerPath: path.join(this.updatesDir, installerName),
      size,
      sha256,
      publishedAt: raw.publishedAt || null,
      notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 16000) : '',
      downloadedAt: raw.downloadedAt || null,
      mirror
    };
  }

  _loadPendingSync() {
    try {
      const pendingPath = this._pendingFile();
      if (!fs.existsSync(pendingPath)) return;
      const raw = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
      const pending = this._normalizePending(raw);
      if (!pending) {
        fs.rmSync(pendingPath, { force: true });
        this._log('info', '忽略已过期的本地更新缓存');
        return;
      }
      const stat = fs.statSync(pending.installerPath);
      if (!stat.isFile() || stat.size !== pending.size) {
        fs.rmSync(pendingPath, { force: true });
        fs.rmSync(pending.installerPath, { force: true });
        this._log('warn', '本地更新包不完整，已清理');
        return;
      }
      this._pending = pending;
      this._state.status = 'downloaded';
      this._state.latestVersion = pending.version;
      this._state.release = publicRelease(pending, pending.mirror);
      this._state.downloadReady = true;
      this._state.message = '更新包已下载并通过校验，可立即安装';
      this._release = {
        version: pending.version,
        publishedAt: pending.publishedAt,
        notes: pending.notes,
        installer: { name: pending.installerName, size: pending.size, sha256: pending.sha256, url: null },
        mirror: pending.mirror
      };
    } catch (error) {
      this._log('warn', `读取本地更新缓存失败：${error.message}`);
    }
  }

  async _cleanupStaleFiles() {
    try {
      await fsp.mkdir(this.updatesDir, { recursive: true });
      const entries = await fsp.readdir(this.updatesDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const full = path.join(this.updatesDir, entry.name);
        if (entry.name.endsWith('.part')) {
          await fsp.rm(full, { force: true });
          continue;
        }
        if (/^MeimoDaxian-Setup-.*\.exe$/i.test(entry.name)) {
          if (!this._pending || path.basename(this._pending.installerPath) !== entry.name) {
            await fsp.rm(full, { force: true });
          }
        }
      }
    } catch (error) {
      this._log('warn', `清理旧更新缓存失败：${error.message}`);
    }
  }

  async _fetchManifestAttempt(mirror, url, signal) {
    const buffer = await fetchBuffer(this._fetch, url, {
      signal,
      timeoutMs: MANIFEST_TIMEOUT_MS,
      maxBytes: MAX_MANIFEST_BYTES
    });
    let parsed;
    try {
      parsed = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      throw new UpdateError('返回内容不是有效的 JSON');
    }
    const manifest = validateManifest(parsed, {
      baseUrl: url,
      allowInsecure: this.config.allowInsecure
    });
    return { manifest, mirror };
  }

  async _raceManifest() {
    const attempts = this.config.mirrors.map((mirror) => ({
      mirror,
      url: joinMirror(mirror.prefix, this.config.manifest)
    }));
    const controllers = attempts.map(() => new AbortController());
    return new Promise((resolve, reject) => {
      let pendingCount = attempts.length;
      let settled = false;
      const errors = [];
      attempts.forEach((attempt, index) => {
        this._fetchManifestAttempt(attempt.mirror, attempt.url, controllers[index].signal).then((result) => {
          if (settled) return;
          settled = true;
          controllers.forEach((controller, otherIndex) => {
            if (otherIndex !== index) controller.abort();
          });
          resolve(result);
        }).catch((error) => {
          errors[index] = `${attempt.mirror.name}: ${error && error.message ? error.message : '请求失败'}`;
          pendingCount -= 1;
          if (!settled && pendingCount === 0) {
            settled = true;
            const detail = errors.filter(Boolean).slice(0, 3).join('；');
            reject(new UpdateError(`全部 ${attempts.length} 条更新线路均不可用（${detail}）`));
          }
        });
      });
    });
  }

  async checkForUpdates({ manual = false } = {}) {
    if (this._disposed) return this.getState();
    const busy = ['checking', 'downloading', 'installing', 'downloaded'].includes(this._state.status);
    if (busy) return this.getState();
    this._update({
      status: 'checking',
      phase: 'check',
      manual: Boolean(manual),
      latestVersion: null,
      release: null,
      progress: null,
      error: '',
      cancelled: false,
      downloadReady: false,
      message: '正在通过 GitHub 镜像检查更新…'
    });
    this._release = null;
    this._log('info', `开始检查更新（${manual ? '手动' : '自动'}），共 ${this.config.mirrors.length} 条线路`);
    try {
      const { manifest, mirror } = await this._raceManifest();
      const checkedAt = new Date().toISOString();
      if (!isNewerVersion(manifest.version, this.currentVersion)) {
        this._release = null;
        this._log('info', `当前已是最新版本 v${this.currentVersion}（远端 v${manifest.version}，线路 ${mirror.name}）`);
        return this._update({
          status: 'up-to-date',
          phase: 'check',
          latestVersion: manifest.version,
          checkedAt,
          release: null,
          progress: null,
          message: `当前已是最新版本 v${this.currentVersion}`,
          error: '',
          manual: Boolean(manual)
        });
      }
      this._release = { ...manifest, mirror };
      this._log('info', `发现新版本 v${manifest.version}（线路 ${mirror.name}）`);
      return this._update({
        status: 'available',
        phase: 'check',
        latestVersion: manifest.version,
        checkedAt,
        release: publicRelease(manifest, mirror),
        progress: null,
        message: `发现新版本 v${manifest.version}`,
        error: '',
        manual: Boolean(manual)
      });
    } catch (error) {
      this._release = null;
      const message = error && error.message ? error.message : '检查更新失败';
      this._log('warn', `检查更新失败：${message}`);
      return this._update({
        status: 'error',
        phase: 'check',
        checkedAt: new Date().toISOString(),
        latestVersion: null,
        release: null,
        progress: null,
        error: message.slice(0, 600),
        message: '检查更新失败，请检查网络后重试',
        manual: Boolean(manual)
      });
    }
  }

  _orderedDownloadMirrors() {
    const winner = this._release && this._release.mirror ? this._release.mirror.id : '';
    const ordered = [];
    for (const mirror of this.config.mirrors) {
      if (mirror.id === winner) ordered.unshift(mirror);
      else ordered.push(mirror);
    }
    return ordered;
  }

  async downloadUpdate() {
    if (this._disposed) return this.getState();
    if (this._state.status === 'downloaded' && this._pending) return this.getState();
    if (['checking', 'downloading', 'installing'].includes(this._state.status)) return this.getState();
    if (!this._release || !['available', 'error'].includes(this._state.status)
        || !this._release.installer || !this._release.installer.url) {
      const message = '请先检查更新并发现可用新版本';
      return this._update({
        status: 'error',
        phase: 'download',
        error: message,
        message: '无法下载更新',
        downloadReady: false
      });
    }

    const release = this._release;
    const mirrors = this._orderedDownloadMirrors();
    const destPath = path.join(this.updatesDir, release.installer.name);
    const partPath = `${destPath}.part`;
    const controller = new AbortController();
    this._downloadController = controller;
    this._downloadCancelled = false;
    const errors = [];
    try {
      await fsp.mkdir(this.updatesDir, { recursive: true });
      for (let index = 0; index < mirrors.length; index += 1) {
        if (controller.signal.aborted || this._disposed) break;
        const mirror = mirrors[index];
        await fsp.rm(partPath, { force: true });
        const mirrorUrl = joinMirror(mirror.prefix, release.installer.url);
        try {
          assertSafeUrl(mirrorUrl, { allowInsecure: this.config.allowInsecure, label: '安装包下载地址' });
        } catch (error) {
          errors.push(`${mirror.name}: ${error.message}`);
          continue;
        }
        this._update({
          status: 'downloading',
          phase: 'download',
          progress: {
            percent: 0,
            transferred: 0,
            total: release.installer.size,
            speedBps: 0,
            etaSeconds: null,
            mirrorId: mirror.id,
            mirrorName: mirror.name,
            candidateIndex: index + 1,
            candidateCount: mirrors.length
          },
          error: '',
          cancelled: false,
          downloadReady: false,
          message: `正在通过 ${mirror.name} 下载更新（线路 ${index + 1}/${mirrors.length}）…`
        });
        this._log('info', `开始从 ${mirror.name} 下载 v${release.version} 安装包`);
        const startedAt = Date.now();
        let lastEmit = 0;
        let finalMoved = false;
        try {
          const result = await downloadFileStream(this._fetch, mirrorUrl, partPath, {
            signal: controller.signal,
            expectedSize: release.installer.size,
            onProgress: ({ transferred, total }) => {
              const elapsed = Math.max(0.15, (Date.now() - startedAt) / 1000);
              const speedBps = transferred / elapsed;
              const denominator = total || release.installer.size || 0;
              const percent = denominator > 0 ? Math.min(100, (transferred / denominator) * 100) : 0;
              const etaSeconds = speedBps > 0 && denominator > 0
                ? Math.max(0, Math.round((denominator - transferred) / speedBps))
                : null;
              this._state.progress = {
                percent,
                transferred,
                total: denominator,
                speedBps,
                etaSeconds,
                mirrorId: mirror.id,
                mirrorName: mirror.name,
                candidateIndex: index + 1,
                candidateCount: mirrors.length
              };
              const now = Date.now();
              if (now - lastEmit >= PROGRESS_INTERVAL_MS || (denominator > 0 && transferred >= denominator)) {
                lastEmit = now;
                this._emit();
              }
            }
          });
          if (result.size !== release.installer.size || result.sha256 !== release.installer.sha256) {
            throw new UpdateError('安装包校验失败（SHA-256 或文件大小不匹配）');
          }
          await fsp.rm(destPath, { force: true });
          await fsp.rename(partPath, destPath);
          finalMoved = true;
          const pending = {
            version: release.version,
            installerName: release.installer.name,
            size: release.installer.size,
            sha256: release.installer.sha256,
            publishedAt: release.publishedAt || null,
            notes: release.notes || '',
            downloadedAt: new Date().toISOString(),
            mirror: { id: mirror.id, name: mirror.name }
          };
          const pendingPath = this._pendingFile();
          const pendingTemp = `${pendingPath}.tmp`;
          await fsp.writeFile(pendingTemp, JSON.stringify(pending, null, 2), 'utf8');
          await fsp.rename(pendingTemp, pendingPath);
          this._pending = this._normalizePending(pending);
          // 记录实际成功的下载线路：清单可能来自 A，但安装包回退后由 B/C 交付。
          this._release = { ...release, mirror };
          this._downloadController = null;
          this._log('info', `更新包 v${release.version} 下载完成并通过 SHA-256 校验`);
          const elapsed = Math.max(0.15, (Date.now() - startedAt) / 1000);
          return this._update({
            status: 'downloaded',
            phase: 'download',
            progress: {
              percent: 100,
              transferred: result.size,
              total: release.installer.size,
              speedBps: result.size / elapsed,
              etaSeconds: 0,
              mirrorId: mirror.id,
              mirrorName: mirror.name,
              candidateIndex: index + 1,
              candidateCount: mirrors.length
            },
            message: '更新包下载并校验完成，可以安装',
            error: '',
            cancelled: false,
            downloadReady: true,
            release: publicRelease(release, mirror),
            checkedAt: new Date().toISOString()
          });
        } catch (error) {
          await fsp.rm(partPath, { force: true }).catch(() => {});
          if (finalMoved) await fsp.rm(destPath, { force: true }).catch(() => {});
          if (controller.signal.aborted || this._disposed || (error && error.name === 'AbortError')) {
            this._downloadController = null;
            return this._update({
              status: 'available',
              phase: 'download',
              progress: null,
              message: '已取消下载，更新包未安装',
              error: '',
              cancelled: true,
              downloadReady: false
            });
          }
          const reason = error && error.message ? error.message : '下载失败';
          errors.push(`${mirror.name}: ${reason}`);
          this._log('warn', `${mirror.name} 下载失败：${reason}`);
          await fsp.rm(destPath, { force: true }).catch(() => {});
        }
      }
      this._downloadController = null;
      if (controller.signal.aborted || this._disposed) {
        return this._update({
          status: 'available',
          phase: 'download',
          progress: null,
          message: '已取消下载，更新包未安装',
          error: '',
          cancelled: true,
          downloadReady: false
        });
      }
      const detail = errors.join('；').slice(0, 560);
      return this._update({
        status: 'error',
        phase: 'download',
        progress: null,
        error: `已尝试 ${mirrors.length} 条线路，均未取得有效安装包。${detail}`,
        message: '更新包下载失败，可重试或更换网络',
        cancelled: false,
        downloadReady: false
      });
    } catch (error) {
      this._downloadController = null;
      await fsp.rm(partPath, { force: true }).catch(() => {});
      return this._update({
        status: 'error',
        phase: 'download',
        progress: null,
        error: error && error.message ? error.message : '下载更新失败',
        message: '更新包下载失败',
        downloadReady: false
      });
    }
  }

  cancelUpdateDownload() {
    if (this._downloadController && this._state.status === 'downloading') {
      this._downloadCancelled = true;
      this._downloadController.abort();
      return true;
    }
    return false;
  }

  async installUpdate() {
    if (this._disposed) return { ok: false, error: '更新服务已关闭', state: this.getState() };
    if (this._state.status === 'installing') return { ok: false, error: '安装程序正在启动', state: this.getState() };
    const pending = this._pending;
    if (!pending || !this._state.downloadReady) {
      const message = '尚未下载可用的更新包，请先下载更新';
      const state = this._update({
        status: 'error',
        phase: 'install',
        error: message,
        message: '没有可安装的更新包',
        downloadReady: false
      });
      return { ok: false, error: message, state };
    }
    if (this._platform !== 'win32') {
      const message = '当前平台不支持自动覆盖安装';
      const state = this._update({
        status: 'error',
        phase: 'install',
        error: message,
        message: '自动安装不可用',
        downloadReady: true
      });
      return { ok: false, error: message, state };
    }
    try {
      const stat = await fsp.stat(pending.installerPath);
      if (!stat.isFile() || stat.size !== pending.size) {
        throw new UpdateError('安装包大小校验失败，请重新下载');
      }
      const digest = await sha256File(pending.installerPath);
      if (digest !== pending.sha256) {
        throw new UpdateError('安装包 SHA-256 校验失败，请重新下载');
      }
      const args = ['/S', '--updated', '--force-run'];
      const child = this._spawnInstaller(pending.installerPath, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      this._log('info', `已启动安装程序覆盖安装 v${pending.version}`);
      if (child && typeof child.once === 'function' && typeof child.pid === 'number') {
        child.once('spawn', () => {
          try { if (typeof child.unref === 'function') child.unref(); } catch { /* noop */ }
          this._beginInstalling(pending);
        });
        child.once('error', (error) => {
          this._installFailed(`无法启动安装程序：${error.message}`);
        });
      } else {
        try { if (child && typeof child.unref === 'function') child.unref(); } catch { /* noop */ }
        this._beginInstalling(pending);
      }
      return { ok: true, accepted: true, state: this.getState() };
    } catch (error) {
      const message = error && error.message ? error.message : '启动安装程序失败';
      if (/校验失败/.test(message)) {
        this._pending = null;
        this._release = null;
        fs.rmSync(pending.installerPath, { force: true });
        fs.rmSync(this._pendingFile(), { force: true });
        this._update({ release: null, latestVersion: null });
      }
      this._installFailed(message);
      return { ok: false, error: message, state: this.getState() };
    }
  }

  _beginInstalling(pending) {
    if (this._installStarted || this._disposed) return;
    this._installStarted = true;
    this._update({
      status: 'installing',
      phase: 'install',
      message: `正在安装 v${pending.version}，程序即将退出并自动重启…`,
      error: '',
      progress: null,
      downloadReady: true
    });
    if (this._onInstallLaunched) {
      this._installTimer = setTimeout(() => {
        this._installTimer = null;
        try {
          this._onInstallLaunched();
        } catch (error) {
          this._log('warn', `安装切换回调失败：${error.message}`);
        }
      }, 450);
    }
  }

  _installFailed(message) {
    this._installStarted = false;
    const hasFile = Boolean(this._pending && fs.existsSync(this._pending.installerPath));
    this._update({
      status: 'error',
      phase: 'install',
      error: message,
      message: '无法启动安装程序',
      downloadReady: hasFile
    });
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._installTimer) {
      clearTimeout(this._installTimer);
      this._installTimer = null;
    }
    if (this._downloadController) {
      this._downloadController.abort();
      this._downloadController = null;
    }
  }
}

module.exports = {
  AppUpdater,
  UpdateError,
  normalizeVersion,
  parseVersion,
  compareVersions,
  isNewerVersion,
  normalizeUpdateConfig,
  resolveUpdateConfig,
  validateManifest,
  joinMirror,
  fetchBuffer,
  downloadFileStream,
  sha256File,
  MAX_INSTALLER_BYTES,
  MAX_MANIFEST_BYTES
};
