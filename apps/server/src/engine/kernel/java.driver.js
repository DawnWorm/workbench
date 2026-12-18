/**
 * 可执行笔记 Java 内核驱动（JShell 形态）。
 *
 * 协议（每行一个 JSON）：
 * - 输入：{"seq": 1, "code": "...", "timeoutMs": 60000} / {"type": "cancel"}
 * - 输出：{"type": "ready"} / {"seq": 1, "type": "stdout|stderr", "data": "..."} /
 *         {"seq": 1, "type": "done", "ok": true, "error": null}
 *
 * 实现：拉起 `jshell --execution local --feedback silent -q`，片段执行后追加唯一哨兵，
 * 读到哨兵即判定片段结束；JShell 天然保留跨片段变量。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

const javaHome = process.env.WB_JAVA_HOME;
const jshell = javaHome
  ? path.join(javaHome, 'bin', process.platform === 'win32' ? 'jshell.exe' : 'jshell')
  : 'jshell';

const childEnv = { ...process.env };
delete childEnv.WB_JAVA_HOME;

const child = spawn(jshell, ['--execution', 'local', '--feedback', 'silent', '-q'], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: childEnv,
});

let currentSeq = 0;
let waiting = false;
let sawError = false;

const finish = (ok, error) => {
  if (!waiting) return;
  waiting = false;
  emit({ seq: currentSeq, type: 'done', ok, error });
};

const handleLine = (line, kind) => {
  if (line === '') return;
  if (waiting && line.includes(`__WB_DONE_${currentSeq}__`)) {
    finish(!sawError, sawError ? 'jshell: execution failed' : null);
    return;
  }
  if (kind === 'stderr' || /\|\s*Error:/.test(line)) sawError = true;
  emit({ seq: currentSeq, type: kind, data: `${line}\n` });
};

readline.createInterface({ input: child.stdout }).on('line', (line) => handleLine(line, 'stdout'));
readline.createInterface({ input: child.stderr }).on('line', (line) => handleLine(line, 'stderr'));

child.on('spawn', () => emit({ type: 'ready' }));
child.on('error', (err) => {
  emit({ seq: currentSeq, type: 'done', ok: false, error: `spawnFailed: ${err.message}` });
  process.exit(1);
});
child.on('exit', () => process.exit(0));

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  if (message.type === 'cancel') {
    child.kill();
    process.exit(0);
  }

  currentSeq = message.seq;
  waiting = true;
  sawError = false;
  const code = String(message.code ?? '').replace(/\r/g, '');
  child.stdin.write(`${code}\n`);
  child.stdin.write(`System.out.println("__WB_DONE_${message.seq}__");\n`);
});
