'use strict';

/**
 * PUBG 外部自动化的纯逻辑层：
 * - 把 Windows OCR 输出整理成可按文字定位的帧结构
 * - 识别当前大致界面（大厅 / 匹配 / 载入或航班 / 对局中 / 结算）
 * - 在 OCR 文本中定位可点击按钮的中心点（归一化坐标）
 * - 解析结算画面里的 BP / 经验等数字（识别不到就留空，不编造）
 *
 * 本模块不接触游戏内存，也不了解 Electron / PowerShell 的细节，便于单元测试。
 */

const STATE_RULES = [
  {
    state: 'result',
    patterns: [
      /返回大厅/, /返回游戏大厅/, /对局结算/, /比赛结果/, /最终排名/,
      /再来一局/, /获得(?:bp|经验)/, /生存经验/, /通行证经验/
    ]
  },
  {
    state: 'queue',
    patterns: [
      /正在匹配/, /匹配中/, /取消匹配/, /已找到对局/, /找到对局/,
      /等待(?:玩家|其他玩家)?确认/, /接受对局/, /预计等待/, /正在搜索(?:对局|玩家)/,
      /正在寻找(?:对局|玩家)/
    ]
  },
  {
    state: 'menu',
    patterns: [
      /退出至桌面/, /离开游戏/, /按键指南/, /系统菜单/,
      // Windows OCR 对低对比度大字偶发误识别：「系统菜单」→「一以菜单」。
      /[一以]以?菜单/, /一以菜单/
    ]
  },
  {
    state: 'spawner',
    patterns: [
      // 训练场“物品刷新器”全屏菜单：包含灵敏度面板与套装按钮，避免被误当成普通对局 HUD。
      /保存装备套装/, /读取装备套装/, /装备\s*3\s*级防具/
    ]
  },
  {
    state: 'loading',
    patterns: [
      /正在载入/, /载入中/, /正在加载/, /加载中/, /正在连接/, /连接中/,
      /初始化中/, /登录中/
    ]
  },
  {
    state: 'plane',
    patterns: [
      /离开飞机/, /跳出飞机/, /跟随跳伞/, /自动跳伞/, /准备起飞/,
      /正在登上飞机/, /登上飞机/, /等待其他玩家/
    ]
  },
  {
    state: 'ingame',
    patterns: [
      // 真实客户端 HUD 常是「95 存活」「剩余 94」，OCR 也可能在数字后加标点。
      /存\s*活\D{0,4}\d{1,3}/, /\d{1,3}\D{0,3}存\s*活/,
      /剩\s*余\D{0,4}\d{1,3}/, /\d{1,3}\D{0,3}剩\s*余/,
      /淘\s*汰\D{0,4}\d{1,3}/, /击\s*倒\D{0,4}\d{1,3}/,
      // 训练场 / 街机模式 HUD（已用 2560×1440 真实截帧校验）。
      /\d{1,3}\s*已加入/, /已加入/, /物品刷新器/, /治疗物品滚轮菜单/,
      /正在使用(?:能量饮料|急救包|绷带|止痛药|医疗箱)/
    ]
  },
  {
    state: 'lobby',
    patterns: [
      /开始游戏/, /开始匹配/, /寻找对局/, /大厅/, /战绩/, /仓库/,
      /通行证/, /商店/, /自定义/, /街机/, /训练场/
    ]
  }
];

const DEFAULT_TARGETS = {
  lobby: ['开始游戏', '开始匹配', '寻找对局', '准备', '开始'],
  queue: ['接受', '准备', '进入游戏', '加入对局', '确认进入', '确认', '确定'],
  result: ['返回游戏大厅', '返回大厅', '返回主大厅', '再来一局', '继续', '返回', '确认'],
  plane: [],
  ingame: [],
  spawner: [],
  unknown: []
};

const STANDALONE_KEYWORDS = new Set([
  '开始', '准备', '接受', '确认', '确定', '继续', '返回'
]);

// PUBG 大厅顶部导航里也有「开始游戏」，真正提交匹配的是屏幕下方的黄色开始按钮。
// 大厅动作只允许在画面下半区寻找，避免把顶部页签当成按钮点击。
const LOBBY_ACTION_MIN_Y = 0.55;
const INTERACTION_PATTERN = /拾取|捡起|捡取|装备|使用(?:医疗箱|急救包|绷带|能量饮料|止痛药)|打开|关门|开门|驾驶|乘坐|救援|补给|更换/;
const HOTKEY_PREFIXED_STANDALONE = /^(?:按)?[a-z0-9]{1,4}(?:键)?$/;

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function stripSpaces(value) {
  return String(value == null ? '' : value).replace(/\s+/g, '');
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function unionBounds(boxes) {
  const valid = boxes.filter((box) => box && box.w > 0 && box.h > 0);
  if (!valid.length) return { x: 0, y: 0, w: 0, h: 0 };
  const left = Math.min(...valid.map((box) => box.x));
  const top = Math.min(...valid.map((box) => box.y));
  const right = Math.max(...valid.map((box) => box.x + box.w));
  const bottom = Math.max(...valid.map((box) => box.y + box.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/**
 * 将 OCR 输出转成内部帧。坐标均为 0..1 的归一化值，便于适配任意分辨率。
 * 同时兼容 {lines:[{text,words:[{text,x,y,width,height}]}]} 与已经归一化的测试夹具。
 */
function normalizeOcr(raw) {
  const width = Math.max(1, toNumber(raw && raw.width, 1));
  const height = Math.max(1, toNumber(raw && raw.height, 1));
  const lines = asArray(raw && raw.lines).map((line) => {
    const text = typeof line.text === 'string'
      ? line.text
      : asArray(line.words).map((word) => word.text || '').join('');
    const words = asArray(line.words).map((word) => {
      const isNormalized = word.nx != null || word.ny != null;
      const nx = isNormalized ? toNumber(word.nx) : toNumber(word.x) / width;
      const ny = isNormalized ? toNumber(word.ny) : toNumber(word.y) / height;
      const nw = isNormalized ? toNumber(word.nw) : toNumber(word.w != null ? word.w : word.width) / width;
      const nh = isNormalized ? toNumber(word.nh) : toNumber(word.h != null ? word.h : word.height) / height;
      return {
        text: typeof word.text === 'string' ? word.text : '',
        norm: stripSpaces(word.text).toLowerCase(),
        x: nx,
        y: ny,
        w: nw,
        h: nh
      };
    }).filter((word) => word.norm.length > 0);

    let bounds = line.bounds;
    if (bounds && bounds.nx != null) {
      bounds = { x: toNumber(bounds.nx), y: toNumber(bounds.ny), w: toNumber(bounds.nw), h: toNumber(bounds.nh) };
    } else if (bounds) {
      bounds = { x: toNumber(bounds.x), y: toNumber(bounds.y), w: toNumber(bounds.w), h: toNumber(bounds.h) };
    } else if (words.length) {
      bounds = unionBounds(words);
    } else {
      bounds = { x: toNumber(line.x) / width, y: toNumber(line.y) / height, w: toNumber(line.w) / width, h: toNumber(line.h) / height };
    }

    return {
      text,
      norm: stripSpaces(text).toLowerCase(),
      words,
      bounds
    };
  }).filter((line) => line.norm.length > 0);

  return { width, height, lines };
}

function getFullText(frame) {
  return frame.lines.map((line) => line.norm).join('|');
}

function isNormalizedFrame(input) {
  if (!input || !Array.isArray(input.lines)) return false;
  if (!input.lines.length) return input.width != null && input.height != null;
  const first = input.lines[0];
  return Boolean(first && typeof first.norm === 'string' && first.bounds && Array.isArray(first.words));
}

function asFrame(input) {
  return isNormalizedFrame(input) ? input : normalizeOcr(input);
}

function detectState(input) {
  const frame = asFrame(input);
  const full = getFullText(frame);
  if (!full) return 'unknown';
  for (const rule of STATE_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(full))) return rule.state;
  }
  return 'unknown';
}

/**
 * 找出屏幕中下部由瞄准/靠近物体触发的交互提示（如「F 拾取」）。
 * 屏幕右侧的药品/按键常驻列表不属于交互提示，避免在训练场或背包界面误按 F。
 */
function findInteractionHint(input) {
  const frame = asFrame(input);
  for (const line of frame.lines) {
    const bounds = line.bounds;
    if (!bounds || bounds.w <= 0 || bounds.h <= 0) continue;
    const cx = bounds.x + bounds.w / 2;
    const cy = bounds.y + bounds.h / 2;
    if (cx < 0.18 || cx > 0.8 || cy < 0.32 || cy > 0.93) continue;
    const compact = stripSpaces(line.norm);
    if (compact.length > 36) continue;
    if (!INTERACTION_PATTERN.test(compact)) continue;
    return {
      text: line.text,
      nx: clamp01(cx),
      ny: clamp01(cy),
      bounds
    };
  }
  return null;
}

function cleanStandalone(text) {
  return String(text || '').replace(/[.,，。:：!！?？\-—_·'"“”‘’()（）\[\]【】<>《》]/g, '');
}

/**
 * 独立按钮词默认要求整行等于关键词；同时允许带一个很短的手柄/键盘提示前缀，
 * 例如截图中的「F 开始」「按 F 开始」「Esc 返回」。带聊天内容的长行不会被误当成按钮。
 */
function matchesStandalone(cleaned, keywordNorm) {
  if (cleaned === keywordNorm) return true;
  if (!cleaned.endsWith(keywordNorm)) return false;
  const prefix = cleaned.slice(0, -keywordNorm.length);
  return HOTKEY_PREFIXED_STANDALONE.test(prefix);
}

/**
 * 在一行 OCR 文本里找出关键词覆盖的字词边界框。
 * Windows OCR 会在汉字之间插入空格，内部统一去掉空格后匹配。
 */
function locateInLine(line, keyword) {
  const keywordNorm = stripSpaces(keyword).toLowerCase();
  if (!keywordNorm) return null;
  const index = line.norm.indexOf(keywordNorm);
  if (index < 0) return null;

  const charWords = [];
  for (const word of line.words) {
    for (let i = 0; i < word.norm.length; i += 1) charWords.push(word);
  }
  if (charWords.length >= index + keywordNorm.length) {
    return unionBounds(charWords.slice(index, index + keywordNorm.length));
  }
  return line.bounds;
}

function findTargets(input, keywords, options = {}) {
  const frame = asFrame(input);
  const list = asArray(keywords).filter(Boolean);
  const preferLower = options.preferLower !== false;
  const yMin = options.yMin == null ? 0 : options.yMin;
  const yMax = options.yMax == null ? 1 : options.yMax;
  const minW = options.minW == null ? 0 : options.minW;
  const minH = options.minH == null ? 0 : options.minH;
  const standaloneSet = new Set([...STANDALONE_KEYWORDS, ...asArray(options.standalone)]);

  const results = [];
  for (const keyword of list) {
    const keywordNorm = stripSpaces(keyword).toLowerCase();
    const standalone = standaloneSet.has(keyword);
    const candidates = [];

    for (const line of frame.lines) {
      let bounds = null;
      if (standalone) {
        const cleaned = cleanStandalone(line.norm);
        if (!matchesStandalone(cleaned, keywordNorm)) continue;
        bounds = locateInLine(line, keyword);
      } else {
        bounds = locateInLine(line, keyword);
      }
      if (!bounds || bounds.w <= 0 || bounds.h <= 0) continue;
      const cx = bounds.x + bounds.w / 2;
      const cy = bounds.y + bounds.h / 2;
      if (cy < yMin || cy > yMax) continue;
      if (bounds.w < minW || bounds.h < minH) continue;

      const lowerScore = preferLower ? cy : 1 - cy;
      const score = lowerScore * 2 + Math.min(0.8, bounds.w * bounds.h * 12) + Math.min(0.4, bounds.h * 3);
      candidates.push({
        keyword,
        lineText: line.text,
        nx: clamp01(cx),
        ny: clamp01(cy),
        bounds,
        score
      });
    }

    if (candidates.length) {
      candidates.sort((a, b) => b.score - a.score);
      results.push(candidates[0]);
    }
  }

  // 结果顺序沿用关键词优先级：数组第一个就是最想点击的按钮。
  return results;
}

function chooseTarget(input, state, options = {}) {
  const keywordMap = options.keywords || DEFAULT_TARGETS;
  const keywords = keywordMap[state] || [];
  if (!keywords.length) return null;
  const requestedYMin = options.yMin == null ? 0 : Number(options.yMin);
  const yMin = state === 'lobby'
    ? Math.max(Number.isFinite(requestedYMin) ? requestedYMin : 0, LOBBY_ACTION_MIN_Y)
    : (Number.isFinite(requestedYMin) ? requestedYMin : 0);
  const targets = findTargets(input, keywords, { ...options, yMin });
  if (state === 'lobby' && targets.length > 1) {
    // 跨关键词比较位置：真实按钮在左下/下方，永远优先屏幕位置更低的候选。
    targets.sort((a, b) => (b.ny - a.ny) || (b.score - a.score));
  }
  return targets[0] || null;
}

function grabNumber(compact, patterns) {
  for (const pattern of patterns) {
    const match = compact.match(pattern);
    if (match && match[1] != null) {
      const digits = String(match[1]).replace(/[^\d]/g, '');
      if (digits) {
        const value = Number(digits);
        if (Number.isFinite(value)) return value;
      }
    }
  }
  return null;
}

/**
 * 从结算画面的 OCR 文本中读取可见数字。识别不到返回 null，不推算、不伪造。
 */
function parseRewards(input) {
  const frame = asFrame(input);
  const raw = frame.lines.map((line) => line.text).join(' ');
  const compact = raw.replace(/\s+/g, '');

  const bp = grabNumber(compact, [
    /(?:获得|奖励|结算|共获得|总计)?bp[:：]?(\d{1,7})/i,
    /(?:^|[^a-z])bp[:：]?(\d{1,7})/i,
    /(\d{1,7})bp/i
  ]);
  const passXp = grabNumber(compact, [
    /通行证(?:经验|经验值|xp)[:：]?(\d{1,8})/i,
    /(?:bp|经验)[^\d]{0,3}(\d{1,7})[^\d]{0,3}通行证/i
  ]);
  const survivalXp = grabNumber(compact, [
    /生存(?:经验|经验值|经验奖励|xp)[:：]?(\d{1,8})/i,
    /(?:生存)[^\d]{0,4}(\d{1,7})/i
  ]);
  const level = grabNumber(compact, [
    /(?:当前等级|等级|level)[:：]?(\d{1,3})/i
  ]);
  const kills = grabNumber(compact, [
    /(?:击杀(?:数)?|淘汰(?:数)?|kills?)[:：]?(\d{1,3})/i
  ]);
  const damage = grabNumber(compact, [
    /(?:伤害(?:量)?|damage)[:：]?(\d{1,6})/i
  ]);

  const rewards = {};
  if (bp != null) rewards.bp = bp;
  if (passXp != null) rewards.passXp = passXp;
  if (survivalXp != null) rewards.survivalXp = survivalXp;
  if (level != null) rewards.level = level;
  if (kills != null) rewards.kills = kills;
  if (damage != null) rewards.damage = damage;
  return rewards;
}

function describeState(state) {
  switch (state) {
    case 'lobby': return '大厅';
    case 'queue': return '匹配队列';
    case 'menu': return '系统菜单';
    case 'spawner': return '物品刷新器菜单';
    case 'loading': return '载入中';
    case 'plane': return '航班/跳伞';
    case 'ingame': return '对局中';
    case 'result': return '结算画面';
    case 'unknown': return '等待画面';
    default: return String(state || '等待画面');
  }
}

module.exports = {
  STATE_RULES,
  DEFAULT_TARGETS,
  normalizeOcr,
  getFullText,
  detectState,
  findTargets,
  chooseTarget,
  findInteractionHint,
  parseRewards,
  describeState
};
