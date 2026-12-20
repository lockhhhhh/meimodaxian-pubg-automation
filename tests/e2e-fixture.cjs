'use strict';

/**
 * 真机链路演练（合成 TslGame.exe 夹具）：
 *   真实 PowerShell 工作进程 → 查找进程 → GDI 截屏 → Windows OCR
 *   → 关键词定位 → Win32 鼠标点击 / 键盘输入 → 合成夹具状态推进
 *   → 奖励 OCR 解析 → 统计 → 点击返回大厅
 * 不读取任何真实游戏内存；夹具不随成品分发。
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { PubgEngine } = require(path.join(ROOT, 'electron', 'pubg-engine.cjs'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FIXTURE = path.join(__dirname, 'fixtures', 'TslGame.exe');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdsm-e2e-'));

async function main() {
  if (!fs.existsSync(FIXTURE)) throw new Error('缺少 tests/fixtures/TslGame.exe，请先编译 SyntheticGame.cs');
  const fixture = spawn(FIXTURE, [], { cwd: path.join(__dirname, 'fixtures'), stdio: 'ignore' });
  fixture.on('error', (error) => console.error('fixture spawn error:', error.message));

  const engine = new PubgEngine({
    dataDir,
    settings: {
      targetWindowTitle: 'Synthetic PUBG Fixture',
      loopDelayMs: 350,
      discoveryDelayMs: 450,
      attachDelayMs: 220,
      actionCooldownMs: 450,
      maxSnapshots: 12
    }
  });

  const logs = [];
  const seenStates = new Set();
  const stateLabels = [];
  engine.on('log', (entry) => {
    logs.push(entry);
    if (/已连接|界面识别|定位|离开飞机|防挂机|完成第|Windows OCR|异常|失败|断开/.test(entry.message)) {
      console.log(`[${entry.time}] ${entry.message}`);
    }
  });
  engine.on('status', (status) => {
    if (status.state && status.state !== 'unknown' && !seenStates.has(status.state)) {
      seenStates.add(status.state);
      stateLabels.push(status.state);
    }
  });

  let exitCode = 1;
  try {
    await sleep(500);
    await engine.start();
    const deadline = Date.now() + 65000;
    let success = null;
    while (Date.now() < deadline) {
      await sleep(300);
      const stats = engine.getStats();
      const status = engine.getStatus();
      if (status.status === 'error') throw new Error(`engine error: ${status.message}`);
      if (stats.completed >= 1) {
        success = stats;
        break;
      }
    }
    if (!success) {
      console.error('--- recent logs ---');
      for (const entry of logs.slice(-22)) console.error(`[${entry.time}] ${entry.message}`);
      throw new Error('真实链路在 65 秒内未完成一局');
    }

    // 等待点击“返回大厅”真正落地，确认合成夹具回到大厅。
    const returnDeadline = Date.now() + 8000;
    let returned = false;
    while (Date.now() < returnDeadline) {
      await sleep(250);
      const status = engine.getStatus();
      if (status.connection && status.connection.windowTitle === 'Synthetic PUBG Fixture' &&
          (status.state === 'lobby' || /大厅已识别/.test(status.message || ''))) {
        returned = true;
        break;
      }
    }

    assert.equal(success.completed, 1, '完成局数');
    assert.equal(success.bp, 320, 'BP');
    assert.equal(success.passXp, 1200, '通行证经验');
    assert.equal(success.survivalXp, 800, '生存经验');
    assert.equal(success.kills, 2, '击杀');
    assert.equal(success.damage, 185, '伤害');
    assert.equal(success.level, 12, '等级');
    assert.ok(success.clicks >= 1, '至少一次真实鼠标点击');
    assert.ok(success.keyActions >= 3, '至少包含 F / W / Space 键盘动作');
    assert.equal(success.recognizedRewards, 1, '识别到 1 次结算奖励');
    assert.ok(returned, '点击返回大厅后应识别到大厅');

    console.log(`\nPASS  真实链路：PID ${engine.connection.pid} · 状态序列 ${stateLabels.join(' → ')}`);
    console.log(`      统计：完成 ${success.completed} 局 · BP +${success.bp} · 通行证 +${success.passXp} · 生存 +${success.survivalXp} · 点击 ${success.clicks} · 按键 ${success.keyActions}`);
    console.log(`      耗时：${(success.durationMs / 1000).toFixed(1)} 秒 · OCR 可用：${engine.statusInfo.ocrAvailable}`);
    exitCode = 0;
  } catch (error) {
    console.error(`\nFAIL  ${error && error.stack ? error.stack : error}`);
    try {
      console.error('--- final status ---');
      console.error(JSON.stringify(engine.getStatus(), null, 2));
      console.error('--- final stats ---');
      console.error(JSON.stringify(engine.getStats(), null, 2));
    } catch { /* ignore */ }
  } finally {
    try { await engine.stop(); } catch { /* ignore */ }
    try { fixture.kill(); } catch { /* ignore */ }
    await sleep(400);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  process.exit(exitCode);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
