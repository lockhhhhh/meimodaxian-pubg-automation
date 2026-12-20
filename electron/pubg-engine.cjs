'use strict';

/**
 * PUBG 外部自动化引擎（主进程侧）
 *
 * 设计边界：
 * - 只连接 Windows 上正在运行的 TslGame.exe 可见窗口；
 * - 只通过 GDI 截屏 + Windows OCR 读取界面，不读取/修改游戏内存、不注入；
 * - 通过系统鼠标键盘事件操作真实游戏界面；
 * - 所有识别与点击都会写入日志；识别不到就等待或重试，不编造收益数字。
 */

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const stateMachine = require('./pubg-state-machine.cjs');
const policy = require('./pubg-policy.cjs');

const DEFAULT_SETTINGS = {
  // 测试夹具可限定窗口标题；正式运行时为空字符串，连接第一个可见的 PUBG 窗口。
  targetWindowTitle: '',
  loopDelayMs: 850,
  discoveryDelayMs: 2200,
  actionCooldownMs: 1300,
  workerCallTimeoutMs: 14000,
  snapshotTimeoutMs: 18000,
  attachDelayMs: 500,
  maxSnapshots: 8
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function manualClock(date = new Date()) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function createEmptyStats() {
  return {
    startedAt: null,
    durationMs: 0,
    completed: 0,
    bp: 0,
    passXp: 0,
    survivalXp: 0,
    level: 0,
    kills: 0,
    damage: 0,
    clicks: 0,
    keyActions: 0,
    recognizedRewards: 0,
    lastRewards: null,
    rewardHistory: []
  };
}

class PubgEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    const devWorkerPath = path.join(__dirname, '..', 'automation', 'pubg-worker.ps1');
    const packagedWorkerPath = process.resourcesPath
      ? path.join(process.resourcesPath, 'automation', 'pubg-worker.ps1')
      : '';
    const defaultWorkerPath = fs.existsSync(devWorkerPath)
      ? devWorkerPath
      : (packagedWorkerPath && fs.existsSync(packagedWorkerPath) ? packagedWorkerPath : devWorkerPath);
    this.workerPath = options.workerPath || process.env.PUBG_WORKER_PATH || defaultWorkerPath;
    this.workerCommand = options.workerCommand || process.env.PUBG_WORKER_COMMAND || 'powershell.exe';
    this.workerArgs = options.workerArgs || [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', this.workerPath
    ];
    this.dataDir = options.dataDir || path.join(os.homedir(), 'AppData', 'Roaming', 'MeimoDaxian');
    this.snapshotDir = options.snapshotDir || path.join(this.dataDir, 'snapshots');
    this.settings = { ...DEFAULT_SETTINGS, ...(options.settings || {}) };

    this.running = false;
    this._runToken = 0;
    this._worker = null;
    this._workerReady = null;
    this._stderrTail = [];
    this._pending = new Map();
    this._nextRequestId = 1;
    this._stdoutBuffer = '';

    this.attachedPid = null;
    this.connection = {
      attached: false,
      status: 'disconnected',
      pid: null,
      exePath: '',
      windowTitle: '',
      clientWidth: 0,
      clientHeight: 0
    };
    this.stats = createEmptyStats();
    this.statusInfo = {
      running: false,
      status: 'stopped',
      message: '自动化待启动',
      connection: this.connection,
      state: 'unknown',
      stateLabel: stateMachine.describeState('unknown'),
      lastFrameAt: null,
      lastAction: null,
      ocrAvailable: null
    };
    this.latestFrame = null;

    this._rawState = 'unknown';
    this._stableState = 'unknown';
    this._candidateState = 'unknown';
    this._candidateCount = 0;
    this._stateSince = Date.now();
    this._lastActionAt = 0;
    this._pendingPid = null;
    this._matchSeen = false;
    this._resultCounted = false;
    this._debugCountExpanded = false;
    this._matchActive = false;
    this._dropCommandCount = 0;
    this._lastDropCommandAt = 0;
    this._lastMoveCommandAt = 0;
    this._moveCommandCount = 0;
    this._logTimes = new Map();
    this._stopping = false;
    this._logFilePath = options.logFilePath || path.join(this.dataDir, 'automation.log');
    this._fileLogging = options.fileLogging !== false;
    this._matchStartedAt = 0;
    this._dropStartedAt = 0;
    this._lastPlaneSeenAt = 0;
    this._groundMode = false;
    this._groundStartedAt = 0;
    this._lastGroundActionAt = 0;
    this._groundActionIndex = 0;
    this._groundActionCount = 0;
    this._lastAirActionAt = 0;
    this._airActionCount = 0;
    this._lastInteractionAt = 0;
    this._interactionCount = 0;
    this._lastMenuCloseAt = 0;
    this._menuCloseCount = 0;
  }

  // ------------------------------------------------------------------ events / logs

  _emitLog(message, level = 'info') {
    const entry = { time: manualClock(), level, message: String(message) };
    if (this._fileLogging) {
      try {
        fs.mkdirSync(path.dirname(this._logFilePath), { recursive: true });
        fs.appendFileSync(this._logFilePath, `[${new Date().toISOString()}] [${entry.level}] ${entry.message}\n`, 'utf8');
      } catch { /* 日志文件写入失败不影响自动化 */ }
    }
    this.emit('log', entry);
  }

  _resetRoundState() {
    this._dropCommandCount = 0;
    this._lastDropCommandAt = 0;
    this._lastMoveCommandAt = 0;
    this._moveCommandCount = 0;
    this._matchStartedAt = 0;
    this._dropStartedAt = 0;
    this._lastPlaneSeenAt = 0;
    this._groundMode = false;
    this._groundStartedAt = 0;
    this._lastGroundActionAt = 0;
    this._groundActionIndex = 0;
    this._groundActionCount = 0;
    this._lastAirActionAt = 0;
    this._airActionCount = 0;
    this._lastInteractionAt = 0;
    this._interactionCount = 0;
    this._lastMenuCloseAt = 0;
    this._menuCloseCount = 0;
  }

  _logThrottled(key, intervalMs, message, level = 'info') {
    const now = Date.now();
    const last = this._logTimes.get(key) || 0;
    if (now - last < intervalMs) return;
    this._logTimes.set(key, now);
    this._emitLog(message, level);
  }

  _setStatus(patch) {
    this.statusInfo = {
      ...this.statusInfo,
      ...patch,
      running: this.running,
      connection: this.connection,
      stateLabel: stateMachine.describeState(patch.state != null ? patch.state : this.statusInfo.state)
    };
    this.emit('status', this.getStatus());
  }

  _setConnection(patch) {
    this.connection = { ...this.connection, ...patch };
    this._setStatus({});
    this.emit('connection', this.connection);
  }

  _emitStats() {
    if (this.stats.startedAt && this.running) {
      this.stats.durationMs = Date.now() - this.stats.startedAt;
    }
    this.emit('stats', this.getStats());
  }

  getStatus() {
    return JSON.parse(JSON.stringify(this.statusInfo));
  }

  getStats() {
    if (this.stats.startedAt && this.running) {
      this.stats.durationMs = Date.now() - this.stats.startedAt;
    }
    return JSON.parse(JSON.stringify(this.stats));
  }

  // ------------------------------------------------------------------ worker RPC

  _spawnWorker() {
    if (this._worker && this._worker.exitCode === null && !this._worker.killed) {
      return this._workerReady || Promise.resolve(this._worker);
    }
    fs.mkdirSync(this.snapshotDir, { recursive: true });
    this._stdoutBuffer = '';
    this._stderrTail = [];
    const child = spawn(this.workerCommand, this.workerArgs, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this._worker = child;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this._stdoutBuffer += chunk;
      let newlineIndex;
      while ((newlineIndex = this._stdoutBuffer.indexOf('\n')) >= 0) {
        const line = this._stdoutBuffer.slice(0, newlineIndex).trim();
        this._stdoutBuffer = this._stdoutBuffer.slice(newlineIndex + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          this._emitLog(`工作进程输出非 JSON：${line.slice(0, 160)}`, 'warn');
          continue;
        }
        const pending = this._pending.get(message.id);
        if (!pending) continue;
        this._pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.ok) pending.resolve(message.data);
        else pending.reject(new Error(message.error || 'WORKER_ERROR'));
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (!text) return;
      this._stderrTail.push(text);
      if (this._stderrTail.length > 6) this._stderrTail.shift();
    });

    child.on('error', (error) => {
      this._emitLog(`PowerShell 工作进程启动失败：${error.message}`, 'error');
      if (this._worker === child) this._worker = null;
      this._rejectAllPending(new Error(`WORKER_START_FAILED:${error.message}`));
    });

    child.on('exit', (code) => {
      if (this._worker === child) this._worker = null;
      const detail = this._stderrTail.join(' | ').slice(-300);
      if (!this._stopping && this.running && code !== 0) {
        this._emitLog(`PowerShell 工作进程已退出（代码 ${code}）${detail ? `：${detail}` : ''}`, 'warn');
      }
      this._rejectAllPending(new Error(`WORKER_EXITED:${code}`));
    });

    this._workerReady = this._callInternal('ping', {}, 15000)
      .then((data) => {
        if (this.statusInfo.ocrAvailable !== !!data.ocrAvailable) {
          this._setStatus({ ocrAvailable: !!data.ocrAvailable });
        }
        if (!data.ocrAvailable) {
          this._emitLog(`Windows OCR 初始化未完成：${data.ocrError || '未知原因'}，将只保留截图与连接诊断`, 'warn');
        }
        return child;
      })
      .catch((error) => {
        if (this._worker === child) {
          try { child.kill(); } catch { /* ignore */ }
          this._worker = null;
        }
        this._workerReady = null;
        throw error;
      });
    return this._workerReady;
  }

  _rejectAllPending(error) {
    for (const pending of this._pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this._pending.clear();
  }

  _callInternal(cmd, payload = {}, timeoutMs = this.settings.workerCallTimeoutMs) {
    return new Promise((resolve, reject) => {
      const child = this._worker;
      if (!child || child.exitCode !== null || child.killed) {
        reject(new Error('WORKER_NOT_RUNNING'));
        return;
      }
      const id = this._nextRequestId++;
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`WORKER_TIMEOUT:${cmd}`));
        if (cmd === 'snapshot') this._killWorker();
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`);
      } catch (error) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  async _call(cmd, payload = {}, timeoutMs) {
    await this._spawnWorker();
    return this._callInternal(cmd, payload, timeoutMs);
  }

  _killWorker() {
    const child = this._worker;
    this._worker = null;
    this._workerReady = null;
    this._rejectAllPending(new Error('WORKER_STOPPED'));
    if (child) {
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
    }
  }

  // ------------------------------------------------------------------ public control

  async start() {
    if (this.running) return this.getStatus();
    this.running = true;
    this._stopping = false;
    this._runToken += 1;
    const token = this._runToken;
    this.attachedPid = null;
    this._pendingPid = null;
    this._resultCounted = false;
    this._matchSeen = false;
    this._rawState = 'unknown';
    this._stableState = 'unknown';
    this._candidateState = 'unknown';
    this._candidateCount = 0;
    this._lastActionAt = 0;
    this._resetRoundState();
    this._matchActive = false;
    this._debugCountExpanded = false;
    this._logTimes.clear();
    this.stats = createEmptyStats();
    this.stats.startedAt = Date.now();
    this._emitStats();

    this._setConnection({
      attached: false, status: 'searching', pid: null, exePath: '', windowTitle: '', clientWidth: 0, clientHeight: 0
    });
    this._setStatus({ running: true, status: 'searching', message: '正在查找 PUBG 游戏进程…', state: 'unknown', lastAction: null });
    this._emitLog('自动化引擎已启动，正在查找 TslGame.exe 进程…');

    this._runLoop(token).catch((error) => {
      if (token === this._runToken) {
        this._emitLog(`自动化循环异常终止：${error.message}`, 'error');
        this.running = false;
        this._setStatus({ running: false, status: 'error', message: `自动化循环异常：${error.message}` });
      }
    });

    // 异步预启动工作进程，提前暴露 PowerShell / OCR 环境问题。
    this._spawnWorker().catch((error) => {
      if (token !== this._runToken) return;
      this._emitLog(`自动化工作进程不可用：${error.message}`, 'error');
      this._setStatus({ running: false, status: 'error', message: `自动化工作进程不可用：${error.message}` });
      this.running = false;
      this._runToken += 1;
    });

    return this.getStatus();
  }

  async stop() {
    if (!this.running && !this._worker) return this.getStatus();
    this.running = false;
    this._stopping = true;
    this._runToken += 1;
    this._killWorker();
    if (this.stats.startedAt) {
      this.stats.durationMs = Date.now() - this.stats.startedAt;
    }
    this._emitStats();
    this.attachedPid = null;
    this._pendingPid = null;
    this._setConnection({ attached: false, status: 'disconnected' });
    this._setStatus({
      running: false,
      status: 'stopped',
      message: '已手动停止',
      state: 'unknown',
      lastAction: this.statusInfo.lastAction
    });
    this._emitLog('自动化已手动停止；后台进程已退出。');
    this._stopping = false;
    return this.getStatus();
  }

  async probe() {
    return this._call('probe', {}, 8000);
  }

  async inspect(pid, activate = false) {
    return this._call('inspect', { pid: Number(pid), activate: !!activate }, 8000);
  }

  /**
   * 工具页“截图测试”使用：手动探测进程、激活游戏窗口并抓取单帧。
   * 不改变正在运行的自动任务的连接与状态机。
   */
  async captureOnce() {
    fs.mkdirSync(this.snapshotDir, { recursive: true });
    const probe = await this.probe();
    const processes = Array.isArray(probe.processes) ? probe.processes : [];
    if (!processes.length) {
      throw new Error('NO_PUBG_PROCESS: 未检测到 TslGame.exe，请先启动并登录 PUBG 后再试');
    }
    for (const found of processes) {
      const pid = Number(found.pid);
      const info = await this.inspect(pid, true);
      if (!info.connected) continue;
      const shotPath = path.join(this.snapshotDir, `manual-${Date.now()}.png`);
      const shot = await this._call('snapshot', { pid, path: shotPath }, this.settings.snapshotTimeoutMs);
      const ocr = shot.ocr || { available: false, error: '', lines: [] };
      const frame = stateMachine.normalizeOcr({
        width: shot.width,
        height: shot.height,
        lines: Array.isArray(ocr.lines) ? ocr.lines : []
      });
      const detected = stateMachine.detectState(frame);
      this._pruneSnapshots();
      return {
        pid,
        exePath: info.exePath || found.exePath || '',
        windowTitle: info.windowTitle || found.windowTitle || '',
        path: shot.path,
        width: shot.width,
        height: shot.height,
        brightness: shot.brightness,
        foreground: shot.foreground,
        ocrAvailable: Boolean(ocr.available),
        ocrError: ocr.error || '',
        ocrLineCount: frame.lines.length,
        state: detected,
        stateLabel: stateMachine.describeState(detected),
        text: frame.lines.map((line) => line.text).filter(Boolean).join(' | ').slice(0, 600)
      };
    }
    throw new Error('NO_PUBG_WINDOW: 已发现 TslGame.exe，但游戏主窗口尚未就绪，请登录到大厅后重试');
  }

  // ------------------------------------------------------------------ automation loop

  async _runLoop(token) {
    while (this.running && token === this._runToken) {
      let delay = this.settings.loopDelayMs;
      try {
        if (!this.attachedPid) {
          await this._discover(token);
          delay = this.settings.discoveryDelayMs;
        } else {
          await this._tick(token);
        }
      } catch (error) {
        if (token !== this._runToken) return;
        const message = String(error && error.message ? error.message : error);
        if (/GAME_EXITED|GAME_NOT_ATTACHED|GAME_WINDOW_NOT_FOUND/.test(message)) {
          await this._handleConnectionLost(message);
        } else {
          this._logThrottled('loop-error', 3000, `本轮采集/识别未完成（${message}），稍后自动重试。`, 'warn');
          this._setStatus({ status: 'recovering', message: `识别暂时失败，正在自动重试：${message}` });
          delay = 1600;
        }
      }
      if (!this.running || token !== this._runToken) break;
      await sleep(delay);
    }
  }

  async _discover(token) {
    const probe = await this._call('probe', {}, 8000);
    if (!this.running || token !== this._runToken) return;
    const processes = Array.isArray(probe.processes) ? probe.processes : [];
    if (!processes.length) {
      if (this.connection.status !== 'searching' || this.connection.attached) {
        this._setConnection({
          attached: false, status: 'searching', pid: null, exePath: '', windowTitle: '', clientWidth: 0, clientHeight: 0
        });
      }
      this._setStatus({ status: 'searching', message: '未检测到 PUBG 进程，等待游戏启动…' });
      this._logThrottled('wait-game', 20000, '未检测到 PUBG 进程（TslGame.exe），请先启动并登录游戏；引擎会持续自动检测。');
      return;
    }

    for (const found of processes) {
      const pid = Number(found.pid);
      const info = await this._call('inspect', { pid, activate: false }, 8000);
      if (!this.running || token !== this._runToken) return;
      if (this.settings.targetWindowTitle && !String(info.windowTitle || '').includes(this.settings.targetWindowTitle)) {
        continue;
      }
      if (info.connected) {
        this.attachedPid = pid;
        this._pendingPid = null;
        this._rawState = 'unknown';
        this._stableState = 'unknown';
        this._candidateState = 'unknown';
        this._candidateCount = 0;
        this._resultCounted = false;
        this._matchSeen = false;
        this._setConnection({
          attached: true,
          status: 'attached',
          pid,
          exePath: info.exePath || found.exePath || '',
          windowTitle: info.windowTitle || found.windowTitle || '',
          clientWidth: info.clientWidth || 0,
          clientHeight: info.clientHeight || 0
        });
        this._setStatus({
          status: 'running',
          message: '已连接 PUBG，正在读取游戏界面…',
          state: 'unknown',
          lastAction: null
        });
        this._emitLog(`已连接 PUBG 游戏进程：PID ${pid} · ${path.basename(info.exePath || 'TslGame.exe')} · 客户区 ${info.clientWidth}×${info.clientHeight}`);
        await sleep(this.settings.attachDelayMs);
        return;
      }
      if (this._pendingPid !== pid) {
        this._pendingPid = pid;
        this._emitLog(`检测到 TslGame.exe（PID ${pid}），等待游戏主窗口创建…`);
      }
      this._setConnection({
        attached: false, status: 'waiting_window', pid, exePath: info.exePath || found.exePath || '',
        windowTitle: '', clientWidth: 0, clientHeight: 0
      });
      this._setStatus({ status: 'connecting', message: '检测到 TslGame.exe，等待游戏窗口就绪…' });
    }
  }

  async _handleConnectionLost(reason) {
    const pid = this.attachedPid;
    if (pid == null) return;
    this.attachedPid = null;
    this._matchSeen = false;
    this._resultCounted = false;
    this._setConnection({
      attached: false, status: 'searching', pid: null, exePath: '', windowTitle: '', clientWidth: 0, clientHeight: 0
    });
    this._setStatus({ status: 'searching', message: '与 PUBG 的连接已断开，等待游戏重新出现…', state: 'unknown' });
    this._emitLog(`PUBG 连接已断开（PID ${pid}，${reason}），将自动重新检测。`, 'warn');
  }

  _updateStableState(detected) {
    const now = Date.now();
    if (detected === this._candidateState) {
      this._candidateCount += 1;
    } else {
      this._candidateState = detected;
      this._candidateCount = 1;
    }

    let nextStable = this._stableState;
    if (detected !== 'unknown' && this._candidateCount >= 2 && detected !== this._stableState) {
      nextStable = detected;
    } else if (detected === 'unknown' && this._candidateCount >= 4 && this._stableState !== 'unknown') {
      // OCR 偶尔漏帧，不立刻把已知状态清空；连续多帧无文字再降级。
      nextStable = 'unknown';
    }

    if (nextStable !== this._stableState) {
      const previous = this._stableState;
      this._stableState = nextStable;
      this._stateSince = now;
      if (nextStable !== 'unknown') {
        this._emitLog(`界面识别：${stateMachine.describeState(previous)} → ${stateMachine.describeState(nextStable)}`);
      }
      this._rawState = nextStable;
    }
    return this._stableState;
  }

  _applyRewards(frame) {
    const rewards = stateMachine.parseRewards(frame);
    const recognizedKeys = Object.keys(rewards);
    if (this._matchSeen && !this._resultCounted) {
      this._resultCounted = true;
      this._matchSeen = false;
      this.stats.completed += 1;
      if (recognizedKeys.length) {
        this.stats.recognizedRewards += 1;
        if (rewards.bp != null) this.stats.bp += rewards.bp;
        if (rewards.passXp != null) this.stats.passXp += rewards.passXp;
        if (rewards.survivalXp != null) this.stats.survivalXp += rewards.survivalXp;
        if (rewards.level != null) this.stats.level = rewards.level;
        if (rewards.kills != null) this.stats.kills += rewards.kills;
        if (rewards.damage != null) this.stats.damage += rewards.damage;
        this.stats.lastRewards = { ...rewards };
        this.stats.rewardHistory.unshift({
          index: this.stats.completed,
          time: manualClock(),
          rewards: { ...rewards }
        });
        if (this.stats.rewardHistory.length > 30) this.stats.rewardHistory.length = 30;
        const summary = [
          rewards.bp != null ? `BP +${rewards.bp}` : null,
          rewards.passXp != null ? `通行证经验 +${rewards.passXp}` : null,
          rewards.survivalXp != null ? `生存经验 +${rewards.survivalXp}` : null
        ].filter(Boolean).join('，');
        this._emitLog(`完成第 ${this.stats.completed} 局，识别结算奖励：${summary || '部分数值'}（以游戏实际结算为准）`, 'success');
      } else {
        this.stats.lastRewards = null;
        this._emitLog(`完成第 ${this.stats.completed} 局，但本帧未识别到奖励数字（OCR 可能受结算动画或分辨率影响），未编造数值。`, 'warn');
      }
      this._emitStats();
    }
  }

  async _sendKeySequence(pid, state, actions, label, meta = {}) {
    const at = Date.now();
    const estimatedMs = policy.estimateDuration(actions);
    await this._call('input', { pid, actions }, Math.max(12000, estimatedMs + 8000));
    const keyCount = actions.filter((action) => ['key', 'keyDown', 'click'].includes(action.type)).length;
    this.stats.keyActions += keyCount;
    const time = manualClock();
    this.stats.lastAction = { state, type: 'key', label, at, time, ...meta };
    this._emitStats();
    return this.stats.lastAction;
  }

  async _tick(token) {
    const pid = this.attachedPid;
    if (!pid) return;
    // 真正的前台激活在 snapshot 内完成，这里只确认进程和窗口仍然有效。
    const info = await this._call('inspect', { pid, activate: false }, 8000);
    if (!this.running || token !== this._runToken) return;
    if (!info.alive) throw new Error('GAME_EXITED');
    if (!info.connected) throw new Error('GAME_NOT_ATTACHED');

    this._setConnection({
      clientWidth: info.clientWidth || this.connection.clientWidth,
      clientHeight: info.clientHeight || this.connection.clientHeight,
      windowTitle: info.windowTitle || this.connection.windowTitle
    });

    const snapPath = path.join(this.snapshotDir, `live-${Date.now()}.png`);
    const shot = await this._call('snapshot', { pid, path: snapPath }, this.settings.snapshotTimeoutMs);
    if (!this.running || token !== this._runToken) return;

    const now = Date.now();
    this._setConnection({ clientWidth: shot.width, clientHeight: shot.height, attached: true, status: 'attached' });

    if (!Number.isFinite(Number(shot.brightness)) || Number(shot.brightness) < 2.2) {
      this.latestFrame = {
        path: shot.path, width: shot.width, height: shot.height, brightness: shot.brightness,
        state: 'unknown', lines: [], text: '', targets: [], at: now
      };
      this._setStatus({
        status: 'recovering', message: '游戏画面接近全黑（可能最小化或正在加载），等待画面恢复…',
        state: 'unknown', lastFrameAt: now
      });
      this._logThrottled('black-frame', 8000, '游戏画面接近全黑，可能是全屏切换/最小化/加载中；暂不点击，等待画面恢复。', 'warn');
      this.emit('frame', { ...this.latestFrame, stateLabel: stateMachine.describeState('unknown'), detected: 'unknown', snapshotUrl: '' });
      return;
    }

    const ocr = shot.ocr || { available: false, lines: [], text: '' };
    if (!ocr.available) {
      this._logThrottled('ocr-unavailable', 15000, `Windows OCR 当前不可用：${ocr.error || '未安装中文 OCR 语言包'}。已保留游戏截图，但无法识别按钮。`, 'warn');
    }
    const frame = stateMachine.normalizeOcr({
      width: shot.width,
      height: shot.height,
      lines: Array.isArray(ocr.lines) ? ocr.lines : []
    });
    const detected = stateMachine.detectState(frame);
    const stableState = this._updateStableState(detected);
    const linesText = frame.lines.map((line) => line.text).filter(Boolean);

    // ---- 对局生命周期：一次真实对局从 queue/plane/loading/ingame 开始，到 result/lobby 结束。
    if (['queue', 'plane', 'loading', 'ingame'].includes(detected)) {
      if (!this._matchSeen) {
        this._resetRoundState();
        this._matchStartedAt = now;
        this._emitLog(`[对局] 检测到「${stateMachine.describeState(detected)}」，本局自动化状态已初始化。`);
      }
      this._matchSeen = true;
      this._resultCounted = false;
      this._matchActive = true;
    }

    if (detected === 'result' && stableState === 'result') {
      this._applyRewards(frame);
      this._matchActive = false;
    }

    if (detected === 'lobby') {
      if (this._matchActive || this._matchSeen || this._groundMode) {
        this._emitLog('[对局] 已回到大厅，本局动作与计时状态已重置。');
      }
      this._resetRoundState();
      this._matchSeen = false;
      this._resultCounted = false;
      this._matchActive = false;
    }

    if (detected === 'plane' && this._matchActive) {
      if (!this._dropStartedAt) {
        this._dropStartedAt = now;
        this._emitLog('[跳伞] 已识别到航班阶段，准备自动离开飞机并空中前移。');
      }
      this._lastPlaneSeenAt = now;
    }

    if (detected === 'ingame' && this._matchActive && !this._groundMode) {
      this._groundMode = true;
      this._groundStartedAt = now;
      this._lastGroundActionAt = 0;
      this._emitLog('[对局] 已识别到真实对局/训练场 HUD，开始持续执行移动、转向、拾取与射击输入。');
    }

    let target = stateMachine.chooseTarget(frame, detected, { preferLower: true });
    // 结算界面先确认两帧稳定并完成奖励统计，再点击返回，避免只出现一帧就被切走导致漏记。
    if (detected === 'result' && stableState !== 'result') target = null;
    if (detected === 'lobby' && !target) {
      this._logThrottled(
        'lobby-target-missing',
        8000,
        '大厅已识别，但下半屏未定位到可点击的「开始 / 开始游戏」按钮；本帧不发送点击（不会点击顶部导航「开始游戏」）。请确认游戏大厅完整可见、未被最小化或遮挡。',
        'warn'
      );
    }
    const targets = target ? [target] : [];
    const frameInfo = {
      path: shot.path,
      width: shot.width,
      height: shot.height,
      brightness: shot.brightness,
      foreground: shot.foreground,
      state: stableState,
      detected,
      stateLabel: stateMachine.describeState(stableState),
      lines: linesText.slice(0, 24),
      text: linesText.join(' | ').slice(0, 1000),
      target,
      targets,
      at: now
    };
    this.latestFrame = frameInfo;

    let actionTaken = null;

    // 1) 系统菜单会覆盖对局输入。先按 Esc 关闭，避免在菜单上误按 W/F/Space。
    if (['menu', 'spawner'].includes(detected) && now - this._lastMenuCloseAt >= 1400) {
      this._lastMenuCloseAt = now;
      const overlayName = detected === 'spawner' ? '物品刷新器菜单' : '系统菜单';
      try {
        actionTaken = await this._sendKeySequence(
          pid,
          detected,
          [{ type: 'key', key: 'ESC', holdMs: 85 }],
          `按键 Esc · 关闭${overlayName}并返回对局`,
          { phase: 'menu-close' }
        );
        this._menuCloseCount += 1;
        this._lastActionAt = Date.now();
        this._emitLog(`[覆盖菜单] 检测到${overlayName}，已发送 Esc 返回对局（第 ${this._menuCloseCount} 次）。`);
      } catch (error) {
        this._emitLog(`关闭${overlayName}失败：${error.message}`, 'warn');
      }
    }

    // 2) 大厅 / 匹配 / 结算按钮：仍使用真实 OCR 文字定位后点击。
    if (!actionTaken && target && now - this._lastActionAt >= this.settings.actionCooldownMs) {
      // 二次确认目标在合理范围内，避免 OCR 异常坐标造成盲点。
      if (target.nx >= 0.01 && target.nx <= 0.99 && target.ny >= 0.01 && target.ny <= 0.99) {
        try {
          await this._call('input', {
            pid,
            actions: [{ type: 'click', nx: target.nx, ny: target.ny, button: 'left', count: 1, holdMs: 70 }]
          }, 12000);
          this._lastActionAt = Date.now();
          this.stats.clicks += 1;
          this.stats.lastAction = {
            state: detected,
            type: 'click',
            keyword: target.keyword,
            label: `已点击「${target.keyword}」`,
            nx: Number(target.nx.toFixed(3)),
            ny: Number(target.ny.toFixed(3)),
            at: now,
            time: manualClock()
          };
          actionTaken = this.stats.lastAction;
          this._emitStats();
          this._emitLog(`[${stateMachine.describeState(detected)}] 定位「${target.keyword}」→ 已点击 (${Math.round(target.nx * 100)}%, ${Math.round(target.ny * 100)}%)`);
        } catch (error) {
          this._emitLog(`点击「${target.keyword}」失败：${error.message}`, 'warn');
        }
      } else {
        this._logThrottled('target-out-of-bounds', 5000, `「${target.keyword}」坐标超出安全范围，已跳过本次点击。`, 'warn');
      }
    }

    // 3) 航班阶段：只按一次 F 跳伞（现代版本会自动开伞），随后持续 W 前移并小幅修正视角。
    const airGrace = this._matchActive
      && !this._groundMode
      && this._dropStartedAt > 0
      && now - this._lastPlaneSeenAt < 24000
      && detected === 'unknown';
    const inAirNow = detected === 'plane' || airGrace;

    if (!actionTaken && detected === 'plane' && this._matchActive
      && this._dropCommandCount < 1 && now - this._lastDropCommandAt >= 3000) {
      this._dropCommandCount += 1;
      this._lastDropCommandAt = now;
      try {
        actionTaken = await this._sendKeySequence(
          pid,
          'plane',
          [{ type: 'key', key: 'F', holdMs: 95 }],
          `按键 F · 离开飞机（第 ${this._dropCommandCount} 次）`,
          { phase: 'drop' }
        );
        this._lastActionAt = Date.now();
        this._emitLog('[跳伞] 已发送 F 键离开飞机；后续会自动按 W 空中前移并跟随开伞。');
      } catch (error) {
        this._dropCommandCount = Math.max(0, this._dropCommandCount - 1);
        this._emitLog(`发送跳伞按键失败：${error.message}`, 'warn');
      }
    } else if (!actionTaken && inAirNow && this._dropCommandCount > 0 && now - this._lastAirActionAt >= 550) {
      const macro = policy.airMacro(this._airActionCount);
      this._lastAirActionAt = now;
      try {
        actionTaken = await this._sendKeySequence(pid, 'plane', macro.actions, macro.label, {
          phase: 'air',
          tag: macro.tag
        });
        this._lastActionAt = Date.now();
        this._airActionCount += 1;
        if (this._airActionCount <= 2 || this._airActionCount % 5 === 0) {
          this._emitLog(`[空中] 第 ${this._airActionCount} 次输入：${macro.label}。`);
        }
      } catch (error) {
        this._emitLog(`发送空中移动输入失败：${error.message}`, 'warn');
      }
    }

    // 4) 对局 / 训练场：优先响应屏幕中央的拾取等 F 提示，其余时间循环执行真实键鼠宏。
    const groundNow = this._matchActive && this._groundMode && ['ingame', 'unknown'].includes(detected);
    const interaction = groundNow ? stateMachine.findInteractionHint(frame) : null;

    if (!actionTaken && groundNow && interaction && now - this._lastInteractionAt >= 1700) {
      this._lastInteractionAt = now;
      try {
        actionTaken = await this._sendKeySequence(
          pid,
          detected,
          [{ type: 'key', key: 'F', holdMs: 95 }],
          `按键 F · ${interaction.text}`,
          { phase: 'interact', prompt: interaction.text }
        );
        this._lastActionAt = Date.now();
        this._interactionCount += 1;
        this._emitLog(`[拾取/交互] 发现提示「${interaction.text}」→ 已发送 F（第 ${this._interactionCount} 次）。`);
      } catch (error) {
        this._emitLog(`发送拾取按键失败：${error.message}`, 'warn');
      }
    } else if (!actionTaken && groundNow && now - this._lastGroundActionAt >= 550) {
      const macro = policy.groundMacro(this._groundActionIndex);
      this._lastGroundActionAt = now;
      const sequenceNo = this._groundActionCount + 1;
      try {
        actionTaken = await this._sendKeySequence(pid, detected, macro.actions, `对局动作 #${sequenceNo} · ${macro.label}`, {
          phase: 'ground',
          tag: macro.tag,
          sequenceNo
        });
        this._lastActionAt = Date.now();
        this._groundActionIndex += 1;
        this._groundActionCount += 1;
        if (sequenceNo <= 3 || sequenceNo % 8 === 0) {
          this._emitLog(`[对局动作 #${sequenceNo}] ${macro.label}（累计拾取尝试 ${this._interactionCount} 次，空中输入 ${this._airActionCount} 次）。`);
        }
      } catch (error) {
        this._emitLog(`执行对局动作 #${sequenceNo} 失败：${error.message}`, 'warn');
      }
    }

    let status = 'running';
    let message = `已连接 PUBG · PID ${pid}`;
    if (detected === 'menu') {
      message = '检测到系统菜单覆盖，正在按 Esc 返回对局…';
    } else if (detected === 'spawner') {
      message = '检测到训练场物品刷新器菜单，正在按 Esc 关闭并继续对局…';
    } else if (detected === 'loading') {
      message = '正在载入 / 连接对局，等待航班或对局 HUD…';
    } else if (detected === 'plane' || (airGrace && this._dropCommandCount > 0)) {
      message = this._dropCommandCount > 0
        ? `航班/跳伞自动化中：已按 F 跳伞，空中移动输入 ${this._airActionCount} 次…`
        : '已识别航班阶段，准备自动按 F 跳伞…';
    } else if (detected === 'ingame' || (groundNow && this._groundMode)) {
      message = `对局/训练场自动化进行中：动作宏 ${this._groundActionCount} 个，拾取尝试 ${this._interactionCount} 次，开火/转向/移动已由真实键鼠事件驱动。`;
    } else if (detected === 'queue') {
      message = '匹配队列中，自动确认进入对局…';
    } else if (detected === 'lobby') {
      message = target
        ? '大厅已识别，正在点击下方开始按钮进入匹配…'
        : '大厅已识别，等待定位下方「开始」按钮（不点击顶部导航）…';
    } else if (detected === 'result') {
      message = '结算画面已识别，自动返回大厅…';
    } else if (detected === 'unknown' && stableState === 'unknown') {
      message = this._groundMode
        ? '对局 HUD 短暂未识别，沿用上一对局状态继续执行键鼠巡检…'
        : '已连接 PUBG，等待可识别的大厅/匹配/结算画面…';
    }
    this._setStatus({
      status,
      message,
      state: stableState === 'unknown' && detected !== 'unknown' ? detected : stableState,
      lastFrameAt: now,
      lastAction: this.stats.lastAction || this.statusInfo.lastAction
    });

    if (!this._debugCountExpanded && ocr.available) {
      this._debugCountExpanded = true;
      const count = frame.lines.length;
      this._emitLog(`Windows OCR 已就绪：本帧识别到 ${count} 行文字（${shot.width}×${shot.height}）`);
    }

    const snapshotUrl = pathToFileUrlSafe(shot.path);
    frameInfo.interaction = interaction ? interaction.text : null;
    this.emit('frame', { ...frameInfo, snapshotUrl, actionTaken });
    this._pruneSnapshots();
  }

  _pruneSnapshots() {
    try {
      const files = fs.readdirSync(this.snapshotDir)
        .filter((name) => /^(live|manual)-\d+\.png$/i.test(name))
        .sort();
      const keep = this.settings.maxSnapshots;
      while (files.length > keep) {
        const name = files.shift();
        try { fs.unlinkSync(path.join(this.snapshotDir, name)); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }
}

function pathToFileUrlSafe(filePath) {
  if (!filePath) return '';
  const normalized = path.resolve(filePath).replace(/\\/g, '/');
  return `file:///${encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
}

module.exports = { PubgEngine, DEFAULT_SETTINGS, createEmptyStats };
