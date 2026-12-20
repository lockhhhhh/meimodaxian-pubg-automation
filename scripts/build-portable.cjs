'use strict';

/**
 * Windows desktop build wrapper (portable / NSIS / unpacked directory).
 *
 * electron-builder normally downloads Electron again even when `npm install`
 * already placed the exact runtime in node_modules/electron/dist. On slow or
 * restricted networks that download can stall for ten minutes. This wrapper
 * reuses an existing official cache zip when present, and otherwise lets
 * electron-builder download the runtime as usual.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const electronVersion = String(pkg.devDependencies && pkg.devDependencies.electron || '')
  .replace(/^[^\d]*/, '');

function findCachedElectronZip() {
  const explicit = process.env.ELECTRON_ZIP_PATH;
  if (explicit && fs.existsSync(explicit)) return path.resolve(explicit);

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const cacheRoot = path.join(localAppData, 'electron', 'Cache');
  const fileName = `electron-v${electronVersion}-win32-x64.zip`;
  if (!fs.existsSync(cacheRoot)) return null;

  const candidates = [];
  for (const entry of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(cacheRoot, entry.name, fileName);
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && stat.size > 20 * 1024 * 1024) candidates.push(candidate);
    } catch {
      // Another Electron version or an incomplete cache entry.
    }
  }
  candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return candidates[0] || null;
}

const VALID_TARGETS = new Set(['nsis', 'portable', 'dir']);
const requested = process.argv.slice(2);
const targets = requested.filter((arg) => VALID_TARGETS.has(arg));
const passthrough = requested.filter((arg) => !VALID_TARGETS.has(arg));
const unknown = passthrough.filter((arg) => !arg.startsWith('-'));
if (unknown.length) {
  console.error(`[build] 未知构建目标：${unknown.join(', ')}。可用：nsis / portable / dir`);
  process.exit(1);
}
if (!targets.length) targets.push('portable');
const args = ['--win', ...targets, ...passthrough];
if (!args.some((arg) => arg.startsWith('--config.electronDist='))) {
  const zip = findCachedElectronZip();
  if (zip) {
    console.log(`[build] 使用本地 Electron 缓存：${zip}`);
    args.push(`--config.electronDist=${zip}`);
  } else {
    console.log('[build] 未发现本地 Electron 缓存，将由 electron-builder 自行下载。');
  }
}

const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
if (!fs.existsSync(cli)) {
  console.error('[build] 未安装 electron-builder，请先执行 npm install。');
  process.exit(1);
}

const result = spawnSync(process.execPath, [cli, ...args], {
  cwd: root,
  env: process.env,
  stdio: 'inherit'
});

if (result.error) {
  console.error(`[build] 启动 electron-builder 失败：${result.error.message}`);
  process.exit(1);
}
process.exit(result.status == null ? 1 : result.status);
