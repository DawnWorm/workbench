import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { LocalFileHit, SearchTypeGroup } from '@workbench/shared';
import { which } from '../services/runtime.detector.js';
import { findEverythingCli } from './everything.js';
import { groupOfFile } from './file-types.js';
import { isWithin } from './paths.js';

type EngineKind = 'mdfind' | 'plocate' | 'tracker3' | 'recollq' | 'es';

/**
 * 解码命令行输出：优先 UTF-8；若出现替换字符（子进程控制台代码页为 GBK 时会输出 GBK），
 * 按 GBK 重新解码，避免中文路径变乱码后被 statSync 全部丢弃。
 */
export function decodeOutput(buf: Buffer): string {
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8;
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return utf8;
  }
}

function runCommand(
  cmd: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ stdout: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let done = false;
    const finish = (timedOut: boolean) => {
      if (done) return;
      done = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      resolve({ stdout: decodeOutput(Buffer.concat(chunks)), timedOut });
    };
    const timer = setTimeout(() => finish(true), Math.max(50, timeoutMs));
    child.stdout?.on('data', (d: Buffer) => {
      chunks.push(d);
    });
    child.on('error', () => {
      clearTimeout(timer);
      finish(false);
    });
    child.on('close', () => {
      clearTimeout(timer);
      finish(false);
    });
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        finish(false);
      },
      { once: true },
    );
  });
}

/** 借力系统原生文件名索引（macOS mdfind / Linux plocate·tracker3·recollq / Windows Everything es.exe）；缺失时走遍历兜底 */
export class NativeNameProvider {
  private engine: { kind: EngineKind; cmd: string } | null | undefined;
  private readonly esPath?: () => string | undefined;

  constructor(
    private readonly platformName: 'mac' | 'win' | 'linux',
    opts: { esPath?: () => string | undefined } = {},
  ) {
    this.esPath = opts.esPath;
  }

  async available(): Promise<{ ok: boolean; reason?: string }> {
    const engine = await this.resolveEngine();
    if (engine) return { ok: true };
    return {
      ok: false,
      reason:
        this.platformName === 'win'
          ? '未检测到 Everything CLI（es.exe），使用遍历兜底'
          : '未检测到 mdfind / plocate / tracker3 / recollq',
    };
  }

  private async resolveEngine(): Promise<{ kind: EngineKind; cmd: string } | null> {
    if (this.engine !== undefined) return this.engine;
    if (this.platformName === 'mac') {
      const cmd = await which('mdfind');
      this.engine = cmd ? { kind: 'mdfind', cmd } : null;
      return this.engine;
    }
    if (this.platformName === 'win') {
      // 手动关联优先，其次 PATH 与常见安装目录；动态解析以支持运行期修改
      const cli = findEverythingCli(this.esPath?.());
      return cli ? { kind: 'es', cmd: cli.path } : null;
    }
    if (this.platformName === 'linux') {
      for (const [kind, bin] of [
        ['plocate', 'plocate'],
        ['tracker3', 'tracker3'],
        ['recollq', 'recollq'],
      ] as Array<[EngineKind, string]>) {
        const cmd = await which(bin);
        if (cmd) {
          this.engine = { kind, cmd };
          return this.engine;
        }
      }
    }
    this.engine = null;
    return null;
  }

  async search(
    dirs: string[],
    terms: string[],
    opts: { types?: SearchTypeGroup[]; limit: number; timeoutMs: number; signal?: AbortSignal },
  ): Promise<{ hits: LocalFileHit[]; timedOut: boolean }> {
    const engine = await this.resolveEngine();
    if (!engine || dirs.length === 0 || terms.length === 0) return { hits: [], timedOut: false };

    const deadline = Date.now() + opts.timeoutMs;
    const paths = new Set<string>();
    let timedOut = false;

    if (engine.kind === 'mdfind') {
      const escaped = terms.map((t) => t.replace(/[\\"]/g, '\\$&'));
      const query = escaped.map((t) => `kMDItemFSName == "*${t}*"cd`).join(' && ');
      const results = await Promise.all(
        dirs.map((dir) =>
          runCommand(engine.cmd, ['-onlyin', dir, query], deadline - Date.now(), opts.signal),
        ),
      );
      for (const r of results) {
        if (r.timedOut) timedOut = true;
        for (const line of r.stdout.split('\n')) {
          const p = line.trim();
          if (p) paths.add(p);
        }
      }
    } else if (engine.kind === 'es') {
      // Everything CLI：按目录分别查询，-path 限定范围，显著减少结果集与耗时。
      // 注意：es.exe 1.1.x 不支持 -utf8（会打印用法并退出），中文系统下其输出跟随
      // 控制台代码页（GBK），由 runCommand 的解码兜底按 GBK 还原。
      const results = await Promise.all(
        dirs.map((dir) =>
          runCommand(
            engine.cmd,
            ['-n', String(opts.limit * 8), '-i', '-p', '-path', dir, terms.join(' ')],
            opts.timeoutMs,
            opts.signal,
          ),
        ),
      );
      for (const r of results) {
        if (r.timedOut) timedOut = true;
        for (const line of r.stdout.split('\n')) {
          const p = line.trim().replace(/^\uFEFF/, '');
          if (p) paths.add(p);
        }
      }
    } else {
      const first = terms[0];
      const args =
        engine.kind === 'plocate'
          ? ['-i', '-l', String(opts.limit * 8), first]
          : engine.kind === 'tracker3'
            ? ['search', `--limit=${opts.limit * 8}`, first]
            : ['-n', String(opts.limit * 8), first];
      const r = await runCommand(engine.cmd, args, opts.timeoutMs, opts.signal);
      timedOut = r.timedOut;
      for (const line of r.stdout.split('\n')) {
        const p = line.trim();
        if (!p) continue;
        // tracker3 输出形如 `file:///path` 或 `path`
        paths.add(p.startsWith('file://') ? decodeURI(p.slice(7)) : p);
      }
    }

    const hits: LocalFileHit[] = [];
    const lowered = terms.map((t) => t.toLowerCase());
    for (const p of paths) {
      if (hits.length >= opts.limit) break;
      if (!path.isAbsolute(p)) continue;
      if (!dirs.some((d) => isWithin(p, d))) continue;
      const name = path.basename(p);
      const target = `${name} ${p}`.toLowerCase();
      if (!lowered.every((t) => target.includes(t))) continue;
      let st: fs.Stats;
      try {
        st = fs.statSync(p);
      } catch {
        continue;
      }
      const kind = st.isDirectory() ? 'dir' : 'file';
      const group = kind === 'file' ? groupOfFile(name) : undefined;
      if (kind === 'file' && opts.types && opts.types.length > 0) {
        if (!group || !opts.types.includes(group)) continue;
      }
      hits.push({
        source: 'file',
        path: p,
        name,
        kind,
        group,
        size: st.size,
        mtime: st.mtimeMs,
        matchedBy: 'name',
        score: 0,
        actions: kind === 'dir' ? ['open', 'reveal'] : ['open', 'reveal', 'openWith'],
      });
    }
    return { hits, timedOut };
  }
}
