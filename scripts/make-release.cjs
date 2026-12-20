'use strict';

/**
 * 根据已构建的 NSIS 安装包生成 GitHub Release 所需资产：
 *   dist/latest.json    —— 应用内更新中心读取的发布清单
 *   dist/SHA256SUMS.txt —— 人工核对与服务端留档
 *
 * 用法：
 *   node scripts/make-release.cjs
 *   node scripts/make-release.cjs --notes-file release-notes/1.0.1.md
 *   node scripts/make-release.cjs --check-tag   （仅 GitHub Actions 标签发布时使用）
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { validateManifest } = require('../electron/updater.cjs');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const updateConfig = JSON.parse(fs.readFileSync(path.join(root, 'assets', 'update-config.json'), 'utf8'));
const version = String(pkg.version || '').trim().replace(/^v/i, '');
const args = process.argv.slice(2);

function argValue(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : null;
}

function fail(message) {
  console.error(`[release] ${message}`);
  process.exit(1);
}

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) fail(`package.json 版本号无效：${version}`);
if (!/^[^/\s]+\/[^/\s]+$/.test(updateConfig.repository || '')) fail('assets/update-config.json 缺少有效的 repository');
if (args.includes('--check-tag')) {
  const refName = String(process.env.GITHUB_REF_NAME || '').trim();
  if (refName !== `v${version}`) fail(`Git tag ${refName || '(缺少)'} 与 package.json 版本 v${version} 不一致，请先统一版本号`);
}

const distDir = path.join(root, 'dist');
const installerName = `MeimoDaxian-Setup-${version}.exe`;
const installerPath = path.join(distDir, installerName);
if (!fs.existsSync(installerPath)) fail(`找不到安装包 ${installerName}，请先执行 npm run dist:nsis`);

let installer;
try {
  installer = fs.statSync(installerPath);
} catch (error) {
  fail(`读取安装包失败：${error.message}`);
}
if (!installer.isFile() || installer.size < 1024 * 1024) fail(`安装包体积异常：${installerPath}`);

const notesFile = argValue('--notes-file') || path.join('release-notes', `${version}.md`);
const notesPath = path.resolve(root, notesFile);
if (!fs.existsSync(notesPath)) fail(`找不到发布说明 ${notesPath}，请创建 release-notes/${version}.md 或传入 --notes-file`);

function toPlainNotes(markdown) {
  return String(markdown)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^#{1,6}\s/.test(line) && !/^[-*_]{3,}$/.test(line) && !/^```/.test(line))
    .map((line) => line.replace(/^[-*+]\s+/, '• ').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1400);
}

const notes = toPlainNotes(fs.readFileSync(notesPath, 'utf8'));
if (!notes) fail('发布说明为空');

const installerBuffer = fs.readFileSync(installerPath);
const sha256 = crypto.createHash('sha256').update(installerBuffer).digest('hex');
const installerUrl = `https://github.com/${updateConfig.repository}/releases/download/v${version}/${encodeURIComponent(installerName)}`;
const publishedAt = argValue('--published-at') || new Date().toISOString();
const manifest = {
  version,
  publishedAt,
  notes,
  installer: {
    name: installerName,
    url: installerUrl,
    size: installer.size,
    sha256
  }
};

try {
  validateManifest(manifest, { baseUrl: updateConfig.manifest, allowInsecure: false });
} catch (error) {
  fail(`生成的清单未通过更新器校验：${error.message}`);
}

const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
const manifestPath = path.join(distDir, 'latest.json');
const manifestSha = crypto.createHash('sha256').update(manifestText).digest('hex');
const sumsText = [
  `${sha256}  ${installerName}`,
  `${manifestSha}  latest.json`,
  ''
].join('\n');
fs.writeFileSync(manifestPath, manifestText, 'utf8');
fs.writeFileSync(path.join(distDir, 'SHA256SUMS.txt'), sumsText, 'utf8');

console.log('[release] 已生成发布资产');
console.log(`  版本：       v${version}`);
console.log(`  安装包：     ${installerName} (${(installer.size / 1024 / 1024).toFixed(2)} MiB)`);
console.log(`  SHA-256：    ${sha256}`);
console.log(`  清单：       dist/latest.json (sha256 ${manifestSha})`);
console.log(`  下载地址：   ${installerUrl}`);
console.log(`  清单地址：   https://github.com/${updateConfig.repository}/releases/latest/download/latest.json`);
console.log('[release] 将安装包、latest.json、SHA256SUMS.txt 一起上传到同一个 GitHub Release，并确认仓库与 Release 对外可见。');
