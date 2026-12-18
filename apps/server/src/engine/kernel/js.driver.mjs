/**
 * 可执行笔记 JS 内核驱动。
 *
 * 协议（每行一个 JSON）：
 * - 输入：{"seq": 1, "code": "...", "timeoutMs": 60000} / {"type": "cancel"}
 * - 输出：{"type": "ready"} / {"seq": 1, "type": "stdout|stderr", "data": "..."} /
 *         {"seq": 1, "type": "done", "ok": true, "error": null}
 *
 * 使用 vm.createContext 保持跨片段上下文；不注入 require / import（与 design R14 结论一致）。
 */
import readline from 'node:readline';
import vm from 'node:vm';

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

const format = (args) =>
  args
    .map((value) => {
      if (typeof value === 'string') return value;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    })
    .join(' ');

let currentSeq = 0;

const consoleProxy = {};
for (const [name, kind] of [
  ['log', 'stdout'],
  ['info', 'stdout'],
  ['debug', 'stdout'],
  ['warn', 'stderr'],
  ['error', 'stderr'],
]) {
  consoleProxy[name] = (...args) => {
    emit({ seq: currentSeq, type: kind, data: `${format(args)}\n` });
  };
}

const sandbox = { console: consoleProxy, setTimeout, clearTimeout, setInterval, clearInterval };
sandbox.globalThis = sandbox;
const context = vm.createContext(sandbox);

emit({ type: 'ready' });

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  if (message.type === 'cancel') return;

  const seq = message.seq;
  currentSeq = seq;
  try {
    const script = new vm.Script(String(message.code ?? ''), { filename: '<note>' });
    script.runInContext(context, {
      timeout: message.timeoutMs > 0 ? message.timeoutMs : undefined,
    });
    emit({ seq, type: 'done', ok: true, error: null });
  } catch (err) {
    const messageText = err && err.stack ? String(err.stack) : String(err);
    emit({ seq, type: 'stderr', data: `${messageText}\n` });
    emit({
      seq,
      type: 'done',
      ok: false,
      error: `${err && err.name ? err.name : 'Error'}: ${err && err.message ? err.message : err}`,
    });
  }
});
