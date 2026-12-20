const { spawn } = require('node:child_process');
const electronPath = require('electron');

// 某些宿主进程会设置 ELECTRON_RUN_AS_NODE，直接透传会让桌面窗口退化成普通 Node 进程。
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, ['.'], {
  cwd: process.cwd(),
  env,
  stdio: 'inherit',
  windowsHide: false
});

child.on('error', (error) => {
  console.error(error);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
