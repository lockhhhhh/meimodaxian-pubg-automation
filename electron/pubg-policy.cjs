'use strict';

/**
 * 可测试的对局动作策略。
 *
 * 这里生成的是“外部输入宏”：只用真实键盘/鼠标事件驱动已经在前台的游戏，
 * 不读取或修改游戏内存。对局中每个循环只执行一个短宏，让引擎有机会在宏与宏之间
 * 重新截屏、读取 HP/存活 HUD 和交互提示。
 */

function lootSweep(dir, presses = 3) {
  const actions = [
    { type: 'moveRelative', dx: dir * 620, dy: 0, steps: 26, stepMs: 15 },
    { type: 'wait', ms: 160 }
  ];
  for (let i = 0; i < presses; i += 1) {
    actions.push({ type: 'key', key: 'F', holdMs: 85 });
    if (i + 1 < presses) {
      actions.push({ type: 'wait', ms: 220 });
      actions.push({ type: 'moveRelative', dx: dir * 150, dy: 0, steps: 8, stepMs: 15 });
      actions.push({ type: 'wait', ms: 100 });
    }
  }
  return {
    tag: dir > 0 ? 'loot-sweep-right' : 'loot-sweep-left',
    label: `旋转观察 + F 拾取巡检（${dir > 0 ? '右' : '左'}）`,
    actions
  };
}

function groundMacro(index) {
  const i = ((Number(index) || 0) % 10 + 10) % 10;
  switch (i) {
    case 0:
      return {
        tag: 'sprint-arc-right',
        label: 'Shift 冲刺推进 + 鼠标右转扫描',
        actions: [
          { type: 'key', key: '1', holdMs: 80 },
          { type: 'wait', ms: 130 },
          { type: 'keyDown', key: 'SHIFT' },
          { type: 'keyDown', key: 'W' },
          { type: 'moveRelative', dx: 260, dy: 0, steps: 12, stepMs: 16 },
          { type: 'wait', ms: 1450 },
          { type: 'keyUp', key: 'W' },
          { type: 'keyUp', key: 'SHIFT' }
        ]
      };
    case 1:
      return lootSweep(1, 3);
    case 2:
      return {
        tag: 'strafe-left-sprint',
        label: 'Shift + W + A 斜向冲刺并回扫视野',
        actions: [
          { type: 'keyDown', key: 'SHIFT' },
          { type: 'keyDown', key: 'W' },
          { type: 'keyDown', key: 'A' },
          { type: 'moveRelative', dx: -210, dy: 0, steps: 10, stepMs: 16 },
          { type: 'wait', ms: 1000 },
          { type: 'keyUp', key: 'A' },
          { type: 'keyUp', key: 'W' },
          { type: 'keyUp', key: 'SHIFT' }
        ]
      };
    case 3:
      return {
        tag: 'ads-burst-reload',
        label: '右键机瞄 + 左键 3 发点射 + R 换弹',
        actions: [
          { type: 'key', key: '1', holdMs: 80 },
          { type: 'wait', ms: 170 },
          { type: 'mouseDown', button: 'right' },
          { type: 'wait', ms: 190 },
          { type: 'click', nx: 0.5, ny: 0.5, button: 'left', count: 3, holdMs: 115 },
          { type: 'wait', ms: 90 },
          { type: 'mouseUp', button: 'right' },
          { type: 'wait', ms: 120 },
          { type: 'key', key: 'R', holdMs: 90 }
        ]
      };
    case 4:
      return {
        tag: 'sprint-arc-left',
        label: 'Shift 冲刺推进 + 鼠标左转扫描',
        actions: [
          { type: 'keyDown', key: 'SHIFT' },
          { type: 'keyDown', key: 'W' },
          { type: 'moveRelative', dx: -320, dy: 0, steps: 14, stepMs: 16 },
          { type: 'wait', ms: 1450 },
          { type: 'keyUp', key: 'W' },
          { type: 'keyUp', key: 'SHIFT' }
        ]
      };
    case 5:
      return lootSweep(-1, 2);
    case 6:
      return {
        tag: 'sprint-jump',
        label: 'Shift 冲刺 + Space 翻越/跳跃 + 反向拉视角',
        actions: [
          { type: 'keyDown', key: 'SHIFT' },
          { type: 'keyDown', key: 'W' },
          { type: 'key', key: 'SPACE', holdMs: 85 },
          { type: 'moveRelative', dx: -230, dy: 0, steps: 10, stepMs: 16 },
          { type: 'wait', ms: 1000 },
          { type: 'keyUp', key: 'W' },
          { type: 'keyUp', key: 'SHIFT' }
        ]
      };
    case 7:
      return {
        tag: 'strafe-right-sprint',
        label: 'Shift + W + D 斜向冲刺并右转',
        actions: [
          { type: 'keyDown', key: 'SHIFT' },
          { type: 'keyDown', key: 'W' },
          { type: 'keyDown', key: 'D' },
          { type: 'moveRelative', dx: 260, dy: 0, steps: 12, stepMs: 16 },
          { type: 'wait', ms: 1000 },
          { type: 'keyUp', key: 'D' },
          { type: 'keyUp', key: 'W' },
          { type: 'keyUp', key: 'SHIFT' }
        ]
      };
    case 8:
      return {
        tag: 'hip-burst-switch',
        label: '主武器腰射 4 发 + 1 切枪 + R 换弹',
        actions: [
          { type: 'key', key: '1', holdMs: 85 },
          { type: 'wait', ms: 180 },
          { type: 'click', nx: 0.5, ny: 0.5, button: 'left', count: 4, holdMs: 105 },
          { type: 'wait', ms: 100 },
          { type: 'key', key: 'R', holdMs: 90 }
        ]
      };
    default:
      return lootSweep(1, 3);
  }
}

function airMacro(index) {
  const i = Math.abs(Number(index) || 0);
  const dir = i % 2 === 0 ? 1 : -1;
  return {
    tag: 'air-glide-steer',
    label: '空中按住 W 前移 + 小幅转向',
    actions: [
      { type: 'keyDown', key: 'W' },
      { type: 'moveRelative', dx: dir * 170, dy: 0, steps: 9, stepMs: 17 },
      { type: 'wait', ms: 1050 },
      { type: 'keyUp', key: 'W' }
    ]
  };
}

function estimateDuration(actions) {
  return (Array.isArray(actions) ? actions : []).reduce((sum, action) => {
    if (action.type === 'wait') return sum + Math.max(0, Number(action.ms) || 0);
    if (action.type === 'key') return sum + Math.max(25, Number(action.holdMs) || 0);
    if (action.type === 'click') {
      const hold = Math.max(20, Number(action.holdMs) || 0);
      const count = Math.max(1, Number(action.count) || 1);
      return sum + hold * count + 90 * (count - 1);
    }
    if (action.type === 'moveRelative') {
      const steps = Math.max(1, Number(action.steps) || 1);
      return sum + Math.max(0, Number(action.stepMs) || 0) * Math.max(0, steps - 1);
    }
    return sum + 60;
  }, 0);
}

module.exports = { groundMacro, airMacro, lootSweep, estimateDuration };
