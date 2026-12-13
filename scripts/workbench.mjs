#!/usr/bin/env node
/**
 * 跨平台统一入口（Windows / macOS / Linux 通用）
 *
 *   node scripts/workbench.mjs start          后台启动
 *   node scripts/workbench.mjs start --fg     前台启动
 *   node scripts/workbench.mjs stop           停止
 *   node scripts/workbench.mjs restart        重启（停→等端口释放→启动）
 *   node scripts/workbench.mjs status         查看状态
 *
 * 该入口只是按当前平台转发到对应的原生脚本，便于统一调用。
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';

const action = process.argv[2] ?? '';
const extra = process.argv.slice(3);

function run(cmd, args, opts = {}) {
  const child = spawn(cmd, args, { cwd: root, stdio: 'inherit', ...opts });
  child.on('exit', (code) => process.exit(code ?? 0));
}

function scriptPath(name) {
  const p = path.join(__dirname, name);
  if (!existsSync(p)) {
    console.error(`[workbench] 未找到脚本：${p}`);
    process.exit(1);
  }
  return p;
}

switch (action) {
  case 'start': {
    if (isWin) {
      run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath('start.ps1'), ...extra]);
    } else {
      run('bash', [scriptPath('start.sh'), ...extra]);
    }
    break;
  }
  case 'stop': {
    if (isWin) {
      run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath('stop.ps1')]);
    } else {
      run('bash', [scriptPath('stop.sh')]);
    }
    break;
  }
  case 'restart': {
    if (isWin) {
      run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath('restart.ps1'), ...extra]);
    } else {
      run('bash', [scriptPath('restart.sh'), ...extra]);
    }
    break;
  }
  case 'status': {
    statusCheck();
    break;
  }
  default:
    console.log('用法：node scripts/workbench.mjs <start|stop|restart|status> [--fg]');
    process.exit(1);
}

async function statusCheck() {
  const targets = [
    { name: '后端', url: 'http://127.0.0.1:8787/health' },
    { name: '前端', url: 'http://127.0.0.1:5173/' },
  ];
  for (const t of targets) {
    try {
      const res = await fetch(t.url, { signal: AbortSignal.timeout(3000) });
      console.log(`  ${t.name}  ${res.ok ? '运行中' : '异常'}  ${t.url}`);
    } catch {
      console.log(`  ${t.name}  未运行  ${t.url}`);
    }
  }
}
