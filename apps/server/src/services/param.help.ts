import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { RuntimeKind, ToolParam } from '@workbench/shared';

export interface HelpProbeInput {
  kind: RuntimeKind;
  interpreter: string;
  entry: string;
  entryKind?: string;
}

/**
 * 显式触发的 --help 沙箱探测：
 * 空临时目录 + 最小环境 + 3s 超时 + stdin ignore，尽量降低脚本副作用。
 * 仍不能保证脚本一定没有副作用，因此只由用户点按钮调用，绝不自动执行。
 */
export async function probeHelp(input: HelpProbeInput): Promise<{ output: string; params: ToolParam[] }> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-help-'));
  const extra: string[] = [];
  if (input.kind === 'java') {
    if (input.entryKind === 'jar') extra.push('-jar', input.entry);
    else if (input.entryKind === 'module') extra.push('-m', input.entry);
    else extra.push(input.entry);
  } else {
    extra.push(input.entry);
  }
  const flag = input.kind === 'java' ? '--help' : '--help';

  const output = await new Promise<string>((resolve) => {
    let text = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(text.slice(0, 20000));
    };
    const child = spawn(input.interpreter, [...extra, flag], {
      cwd: tmp,
      env: { PATH: process.env.PATH ?? '', LANG: 'C', HOME: tmp },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout?.on('data', (d) => { text += d.toString(); });
    child.stderr?.on('data', (d) => { text += d.toString(); });
    child.on('error', finish);
    child.on('close', finish);
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
      finish();
    }, 3000);
  });

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 忽略 */ }
  return { output, params: parseHelpOutput(output) };
}

/** 保守解析：只认 --long 选项；required 仅在明确出现 required 关键字时置真 */
export function parseHelpOutput(text: string): ToolParam[] {
  const out: ToolParam[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(--[A-Za-z][\w-]*)(?:\s*[= ]\s*(<?[\w-]+>?|\{[^}]+\}))?(?:,?\s*(-[A-Za-z]))?\s{2,}(.+)$/.exec(line);
    if (!m) continue;
    const name = m[1].slice(2).replace(/-/g, '_');
    if (seen.has(name)) continue;
    seen.add(name);
    const desc = m[4];
    const argToken = m[2];
    const choices = (argToken && /^\{([^{}]+)\}$/.exec(argToken)?.[1])
      ?? /\{([^{}]+)\}/i.exec(desc)?.[1]
      ?? /(?:choices|one of|可选值)[:= ]\s*([^\s,，)]+(?:\s*,\s*[^\s,，)]+)*)/i.exec(desc)?.[1];
    const def = /(?:default(?:\s+is)?|默认值)[:= ]\s*([^\s,，)]+)/i.exec(desc)?.[1];
    const isBool = !argToken && /\b(flag|boolean|开关)\b/i.test(desc);
    out.push({
      name,
      label: desc.split(/\s{2,}/)[0].trim() || undefined,
      type: choices ? 'enum' : isBool ? 'boolean' : 'string',
      required: /\brequired\b|\b必填\b/i.test(desc),
      mode: 'user',
      inject: 'flag',
      origin: 'auto',
      ...(def ? { default: def.replace(/['"]/g, '') } : {}),
      ...(choices ? { options: choices.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
    });
  }
  return out;
}
