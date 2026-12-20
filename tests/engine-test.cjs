'use strict';

/**
 * 自动化引擎测试
 * 1) 纯逻辑：OCR 归一化、界面识别、关键词定位、奖励解析
 * 2) 引擎状态机：用 mock worker 替换真实输入，验证跳伞/移动/结算计数链路
 * 3) 真实工作进程：PowerShell + WinRT OCR 的 ping / probe
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const { PubgEngine } = require(path.join(ROOT, 'electron', 'pubg-engine.cjs'));
const sm = require(path.join(ROOT, 'electron', 'pubg-state-machine.cjs'));

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`FAIL  ${name}\n      ${error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n      ') : error}`);
  }
}

function rawFrame(width, height, entries) {
  return {
    width,
    height,
    lines: entries.map((entry) => {
      if (typeof entry === 'string') return { text: entry, words: [] };
      return {
        text: entry.text,
        words: [{ text: entry.text, x: entry.x, y: entry.y, w: entry.w, h: entry.h }]
      };
    })
  };
}

function makeShot(phase) {
  if (phase === 'plane') {
    return {
      width: 1280, height: 720, brightness: 96, foreground: true, path: path.join(os.tmpdir(), 'fake-plane.png'),
      ocr: {
        available: true, text: '离开飞机',
        lines: [{ text: '离开飞机', words: [{ text: '离开飞机', x: 560, y: 600, w: 160, h: 42 }] }]
      }
    };
  }
  if (phase === 'ingame') {
    return {
      width: 1280, height: 720, brightness: 92, foreground: true, path: path.join(os.tmpdir(), 'fake-ingame.png'),
      ocr: {
        available: true, text: '剩余 30 存活 29',
        lines: [{ text: '剩余 30 存活 29', words: [{ text: '剩余', x: 28, y: 24, w: 60, h: 28 }, { text: '30', x: 96, y: 24, w: 30, h: 28 }] }]
      }
    };
  }
  if (phase === 'result') {
    return {
      width: 1280, height: 720, brightness: 84, foreground: true, path: path.join(os.tmpdir(), 'fake-result.png'),
      ocr: {
        available: true,
        text: '返回大厅 获得 BP 320 通行证经验 1200 生存经验 800 击杀 2 伤害 185 当前等级 12',
        lines: [
          { text: '返回大厅', words: [{ text: '返回大厅', x: 520, y: 100, w: 160, h: 42 }] },
          { text: '获得 BP 320', words: [] },
          { text: '通行证经验 1200', words: [] },
          { text: '生存经验 800', words: [] },
          { text: '击杀 2', words: [] },
          { text: '伤害 185', words: [] },
          { text: '当前等级 12', words: [] }
        ]
      }
    };
  }
  return {
    width: 1280, height: 720, brightness: 2, foreground: false, path: path.join(os.tmpdir(), 'fake-black.png'),
    ocr: { available: true, text: '', lines: [] }
  };
}

(async () => {
  await test('OCR 归一化与五类界面识别', () => {
    const lobby = sm.normalizeOcr(rawFrame(1280, 720, [{ text: '开始游戏', x: 500, y: 600, w: 160, h: 42 }]));
    assert.equal(sm.detectState(lobby), 'lobby');
    assert.equal(sm.detectState(rawFrame(1280, 720, ['正在匹配 取消匹配 预计等待 00:12'])), 'queue');
    assert.equal(sm.detectState(rawFrame(1280, 720, ['离开飞机'])), 'plane');
    assert.equal(sm.detectState(rawFrame(1280, 720, ['剩余 30 存活 29'])), 'ingame');
    assert.equal(sm.detectState(rawFrame(1280, 720, ['对局结算 返回大厅'])), 'result');
    assert.equal(sm.detectState(rawFrame(1280, 720, ['完全无关的文字'])), 'unknown');
    assert.equal(sm.describeState('result'), '结算画面');
  });

  await test('关键词定位、独立词约束与点击目标优先级', () => {
    const frame = sm.normalizeOcr(rawFrame(1280, 720, [
      { text: '开始游戏', x: 460, y: 560, w: 180, h: 50 },
      { text: '开始', x: 460, y: 300, w: 90, h: 30 }
    ]));
    const target = sm.chooseTarget(frame, 'lobby', { preferLower: true });
    assert.equal(target.keyword, '开始游戏');
    assert.ok(Math.abs(target.nx - (460 + 90) / 1280) < 0.001);
    assert.ok(Math.abs(target.ny - (560 + 25) / 720) < 0.001);

    const result = sm.normalizeOcr(rawFrame(1280, 720, [{ text: '返回', x: 500, y: 600, w: 120, h: 40 }]));
    assert.equal(sm.chooseTarget(result, 'result').keyword, '返回');
    const partial = sm.normalizeOcr(rawFrame(1280, 720, ['已返回']));
    assert.equal(sm.chooseTarget(partial, 'result'), null);
  });

  await test('真实大厅布局：排除顶部导航，优先点击左下角「F 开始」', () => {
    const frame = sm.normalizeOcr(rawFrame(1708, 960, [
      { text: '开始游戏', x: 560, y: 20, w: 150, h: 36 },
      { text: '通行证', x: 720, y: 20, w: 70, h: 36 },
      { text: '仓库', x: 810, y: 20, w: 54, h: 36 },
      { text: 'F 开始', x: 52, y: 846, w: 300, h: 54 }
    ]));
    assert.equal(sm.detectState(frame), 'lobby');
    const target = sm.chooseTarget(frame, 'lobby', { preferLower: true });
    assert.ok(target, '应定位到左下角的开始按钮');
    assert.equal(target.keyword, '开始');
    assert.ok(target.nx < 0.2, `按钮应位于左侧，实际 nx=${target.nx}`);
    assert.ok(target.ny > 0.88, `按钮应位于底部，实际 ny=${target.ny}`);

    // Windows OCR 把按键提示拆成独立词时，也应计算「开始」二字的边界框。
    const splitWords = {
      width: 1708,
      height: 960,
      lines: [
        { text: '开始游戏', words: [{ text: '开始游戏', x: 560, y: 20, w: 150, h: 36 }] },
        { text: 'F 开始', words: [
          { text: 'F', x: 60, y: 858, w: 26, h: 30 },
          { text: '开始', x: 104, y: 850, w: 180, h: 42 }
        ] }
      ]
    };
    const splitTarget = sm.chooseTarget(splitWords, 'lobby', { preferLower: true });
    assert.ok(splitTarget);
    assert.equal(splitTarget.keyword, '开始');
    assert.ok(splitTarget.nx < 0.2 && splitTarget.ny > 0.88);
    assert.ok(Math.abs(splitTarget.ny - (850 + 21) / 960) < 0.001, '坐标应落在「开始」文字上而非按键提示 F 上');
  });

  await test('大厅只有顶部「开始游戏」与聊天长句时返回空目标，不误点导航', () => {
    const topOnly = sm.normalizeOcr(rawFrame(1708, 960, [
      { text: '开始游戏', x: 560, y: 20, w: 150, h: 36 },
      { text: '仓库', x: 810, y: 20, w: 54, h: 36 },
      { text: '我们开始吧', x: 1320, y: 882, w: 200, h: 34 }
    ]));
    assert.equal(sm.detectState(topOnly), 'lobby');
    assert.equal(sm.chooseTarget(topOnly, 'lobby', { preferLower: true }), null);

    // 屏幕下方同时识别到多个有效按钮时，位置更低的那个胜出，与关键词顺序无关。
    const twoButtons = sm.normalizeOcr(rawFrame(1708, 960, [
      { text: '开始游戏', x: 560, y: 20, w: 150, h: 36 },
      { text: '开始匹配', x: 600, y: 640, w: 150, h: 42 },
      { text: 'F 开始', x: 52, y: 846, w: 300, h: 54 }
    ]));
    const lowest = sm.chooseTarget(twoButtons, 'lobby', { preferLower: true });
    assert.ok(lowest);
    assert.equal(lowest.keyword, '开始');
    assert.ok(lowest.ny > 0.88);
  });

  await test('结算奖励解析并对缺失字段保持留空', () => {
    const parsed = sm.parseRewards(rawFrame(1280, 720, [
      '对局结算', '获得 BP 320', '通行证经验 1200', '生存经验 800', '击杀 2', '伤害 185', '当前等级 12'
    ]));
    assert.deepEqual(parsed, { bp: 320, passXp: 1200, survivalXp: 800, level: 12, kills: 2, damage: 185 });
    const partial = sm.parseRewards(rawFrame(1280, 720, ['返回大厅', '胜利']));
    assert.deepEqual(partial, {});
  });

  await test('引擎 _tick：跳伞 → 移动/跳跃 → 结算计数 → 返回大厅（mock worker）', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdsm-engine-'));
    const engine = new PubgEngine({
      dataDir,
      settings: { actionCooldownMs: 0, loopDelayMs: 1, maxSnapshots: 2 }
    });
    let phase = 'plane';
    const calls = [];
    const inputs = [];
    engine._call = async (cmd, payload) => {
      calls.push({ cmd, payload });
      if (cmd === 'inspect') {
        return {
          alive: true, connected: true, exePath: 'C:\\PUBG\\TslGame.exe', windowTitle: 'PUBG',
          clientWidth: 1280, clientHeight: 720
        };
      }
      if (cmd === 'snapshot') return makeShot(phase);
      if (cmd === 'input') { inputs.push(payload); return { executed: payload.actions.length }; }
      throw new Error(`unexpected cmd ${cmd}`);
    };
    engine.running = true;
    engine._runToken = 5;
    engine.attachedPid = 4321;
    engine.stats.startedAt = Date.now();
    const token = 5;

    await engine._tick(token);
    const first = inputs[0];
    assert.equal(first.actions[0].type, 'key');
    assert.equal(first.actions[0].key, 'F');
    assert.equal(engine.stats.lastAction.type, 'key');
    assert.match(engine.stats.lastAction.label, /离开飞机/);
    assert.equal(engine._matchSeen, true);

    await engine._tick(token);
    const fCount = inputs.flatMap((call) => call.actions).filter((action) => action.type === 'key' && action.key === 'F').length;
    assert.equal(fCount, 1, '4 秒内不重复按 F');
    const wOnly = inputs[1];
    assert.equal(wOnly.actions.length, 1);
    assert.equal(wOnly.actions[0].key, 'W');
    assert.ok(wOnly.actions[0].holdMs >= 1200);

    // 进入对局，模拟距离上次移动已超过 9 秒，应触发 W + Space 防挂机动作
    phase = 'ingame';
    engine._lastDropCommandAt = Date.now() - 15000;
    engine._lastMoveCommandAt = 0;
    await engine._tick(token);
    const patrol = inputs[2].actions;
    assert.deepEqual(patrol.map((action) => action.type), ['key', 'wait', 'key']);
    assert.equal(patrol[0].key, 'W');
    assert.equal(patrol[2].key, 'Space');
    assert.equal(engine.stats.keyActions, 4, '应累计 F、W、W、Space 四次按键');

    // 结算第一帧：等待稳定，不点击也不计数
    phase = 'result';
    const inputCountBeforeResult = inputs.length;
    await engine._tick(token);
    assert.equal(inputs.length, inputCountBeforeResult, '结算首帧不点击');
    assert.equal(engine.stats.completed, 0);
    assert.equal(engine.latestFrame.target, null);

    // 结算第二帧：先计数奖励，再点击返回大厅
    await engine._tick(token);
    assert.equal(engine.stats.completed, 1);
    assert.equal(engine.stats.recognizedRewards, 1);
    assert.equal(engine.stats.bp, 320);
    assert.equal(engine.stats.passXp, 1200);
    assert.equal(engine.stats.survivalXp, 800);
    assert.equal(engine.stats.kills, 2);
    assert.equal(engine.stats.damage, 185);
    assert.equal(engine.stats.level, 12);
    assert.equal(engine.stats.clicks, 1);
    const clickCall = inputs[inputs.length - 1];
    assert.equal(clickCall.actions[0].type, 'click');
    assert.ok(clickCall.actions[0].nx > 0.4 && clickCall.actions[0].nx < 0.55);
    assert.equal(engine.stats.lastAction.type, 'click');
    assert.match(engine.stats.lastAction.label, /返回大厅/);

    // 结算停留多帧不会重复计数
    await engine._tick(token);
    await engine._tick(token);
    assert.equal(engine.stats.completed, 1);
    assert.equal(engine.stats.bp, 320);

    engine.running = false;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await test('引擎 _tick：接近全黑画面不点击并进入恢复状态', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdsm-engine-black-'));
    const engine = new PubgEngine({ dataDir, settings: { actionCooldownMs: 0, maxSnapshots: 2 } });
    let inputCalls = 0;
    engine._call = async (cmd) => {
      if (cmd === 'inspect') return { alive: true, connected: true, clientWidth: 1280, clientHeight: 720 };
      if (cmd === 'snapshot') return makeShot('black');
      if (cmd === 'input') { inputCalls += 1; return { executed: 1 }; }
      throw new Error(cmd);
    };
    engine.running = true;
    engine._runToken = 8;
    engine.attachedPid = 99;
    await engine._tick(8);
    assert.equal(inputCalls, 0);
    assert.equal(engine.statusInfo.status, 'recovering');
    assert.match(engine.statusInfo.message, /接近全黑/);
    engine.running = false;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await test('引擎 _tick：真实大厅布局只点左下角开始；仅顶部导航时告警且不点击', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdsm-engine-lobby-'));
    const engine = new PubgEngine({ dataDir, settings: { actionCooldownMs: 0, loopDelayMs: 1, maxSnapshots: 2 } });
    const logs = [];
    const inputs = [];
    let mode = 'topOnly';
    engine.on('log', (entry) => logs.push(entry));
    engine._call = async (cmd, payload) => {
      if (cmd === 'inspect') {
        return {
          alive: true, connected: true, exePath: 'C:\\PUBG\\TslGame.exe', windowTitle: 'PUBG',
          clientWidth: 1708, clientHeight: 960
        };
      }
      if (cmd === 'snapshot') {
        const lines = mode === 'topOnly'
          ? [
              { text: '开始游戏', words: [{ text: '开始游戏', x: 560, y: 20, w: 150, h: 36 }] },
              { text: '通行证', words: [{ text: '通行证', x: 720, y: 20, w: 70, h: 36 }] },
              { text: '我们开始吧', words: [{ text: '我们开始吧', x: 1320, y: 882, w: 200, h: 34 }] }
            ]
          : [
              { text: '开始游戏', words: [{ text: '开始游戏', x: 560, y: 20, w: 150, h: 36 }] },
              { text: '通行证', words: [{ text: '通行证', x: 720, y: 20, w: 70, h: 36 }] },
              { text: 'F 开始', words: [
                { text: 'F', x: 60, y: 858, w: 26, h: 30 },
                { text: '开始', x: 104, y: 850, w: 180, h: 42 }
              ] }
            ];
        return {
          width: 1708, height: 960, brightness: 112, foreground: true,
          path: path.join(os.tmpdir(), 'fake-lobby.png'),
          ocr: { available: true, text: lines.map((line) => line.text).join(' '), lines }
        };
      }
      if (cmd === 'input') { inputs.push(payload); return { executed: payload.actions.length }; }
      throw new Error(`unexpected cmd ${cmd}`);
    };
    engine.running = true;
    engine._runToken = 12;
    engine.attachedPid = 4321;
    const token = 12;

    try {
      await engine._tick(token);
      assert.equal(inputs.length, 0, '只有顶部导航时不应发送任何点击');
      assert.equal(engine.latestFrame.target, null);
      assert.match(engine.statusInfo.message, /等待定位下方「开始」按钮/);
      assert.ok(logs.some((entry) => entry.level === 'warn' && /下半屏未定位到可点击/.test(entry.message)), '应输出定位失败告警');

      mode = 'full';
      await engine._tick(token);
      assert.equal(inputs.length, 1, '出现左下角按钮后应发送一次点击');
      const click = inputs[0].actions[0];
      assert.equal(click.type, 'click');
      assert.ok(click.nx < 0.2 && click.ny > 0.88, `应点击左下角，实际 (${click.nx}, ${click.ny})`);
      assert.equal(engine.stats.lastAction.keyword, '开始');
      assert.match(logs.at(-1).message, /定位「开始」→ 已点击/);
      assert.match(engine.statusInfo.message, /正在点击下方开始按钮/);
    } finally {
      engine.running = false;
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  await test('真实 PowerShell 工作进程：ping 与 probe 可往返通信', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdsm-worker-'));
    const engine = new PubgEngine({ dataDir });
    const logs = [];
    engine.on('log', (entry) => logs.push(entry));
    try {
      const probe = await engine.probe();
      assert.ok(Array.isArray(probe.processes), 'probe.processes 应为数组');
      assert.ok(Array.isArray(probe.related), 'probe.related 应为数组');
      assert.ok(Number.isFinite(Number(probe.foregroundPid)), 'foregroundPid 应为数字');
      assert.notEqual(engine.statusInfo.ocrAvailable, null, 'ping 应回传 OCR 可用性');
      console.log(`      worker OCR: ${engine.statusInfo.ocrAvailable ? '可用' : '不可用'} · 当前 TslGame 进程数: ${probe.processes.length}`);
    } finally {
      await engine.stop();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const failed = results.filter((item) => !item.ok);
  console.log(`\n${results.length - failed.length} checks passed, ${failed.length} failed.`);
  process.exit(failed.length ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
