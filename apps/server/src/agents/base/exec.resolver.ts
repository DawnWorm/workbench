import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlatformName } from '../types.js';

const execFileP = promisify(execFile);

/** 探测与短命令统一超时（探测绝不能长时间挂住） */
const PROBE_TIMEOUT_MS = 3000;

export function toPlatformName(p: NodeJS.Platform): PlatformName {
  if (p === 'darwin') return 'mac';
  if (p === 'win32') return 'win';
  return 'linux';
}

function expandHome(dir: string): string {
  if (dir === '~') return os.homedir();
  if (dir.startsWith('~/') || dir.startsWith('~\\')) return path.join(os.homedir(), dir.slice(2));
  return dir;
}

/** 可执行文件扩展名（Windows 走 PATHEXT） */
function extensionsFor(platform: PlatformName, env: NodeJS.ProcessEnv): string[] {
  if (platform !== 'win') return [''];
  const raw = env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD';
  const list = raw
    .split(';')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  // 先试无后缀，再按 PATHEXT 顺序
  return ['', ...list];
}

function isExecutableFile(file: string, platform: PlatformName): boolean {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    // POSIX 校验可执行位；Windows 由扩展名判定
    return platform === 'win' ? true : (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** 搜索目录：PATH + 平台兜底目录（GUI 启动时常缺 PATH） */
export function buildSearchDirs(
  platform: PlatformName,
  env: NodeJS.ProcessEnv,
  extraDirs: string[],
): string[] {
  const sep = platform === 'win' ? ';' : ':';
  const fromPath = (env.PATH ?? env.Path ?? '')
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);

  const out = new Set<string>();
  for (const dir of [...fromPath, ...extraDirs]) {
    const expanded = expandHome(dir);
    if (expanded) out.add(expanded);
  }
  return [...out];
}

/**
 * 解析可执行文件绝对路径。
 * 只做文件系统查找 + 固定白名单命令（which/where/login shell），不接受动态参数。
 */
export async function resolveBinary(
  candidates: string[],
  extraDirs: string[],
  platform: PlatformName,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  // 1. 绝对路径直接校验
  for (const cand of candidates) {
    if (path.isAbsolute(cand) && isExecutableFile(cand, platform)) return cand;
  }

  // 2. PATH + 兜底目录逐层扫描
  const dirs = buildSearchDirs(platform, env, extraDirs);
  const exts = extensionsFor(platform, env);
  for (const dir of dirs) {
    for (const cand of candidates) {
      for (const ext of exts) {
        const full = path.join(dir, cand + ext);
        if (isExecutableFile(full, platform)) return full;
      }
    }
  }

  // 3. 兜底：系统自带查找命令（which / where），仅用于固定候选名
  for (const cand of candidates) {
    try {
      const { stdout } = await execFileP(platform === 'win' ? 'where' : 'which', [cand], {
        timeout: PROBE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 256 * 1024,
      });
      const first = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      if (first && isExecutableFile(first, platform)) return first;
    } catch {
      /* 继续下一个候选 */
    }
  }

  // 4. POSIX 再兜底：登录 shell 里查（继承用户的 nvm / homebrew 环境）
  if (platform !== 'win') {
    const shell = platform === 'mac' ? 'zsh' : 'bash';
    for (const cand of candidates) {
      try {
        const { stdout } = await execFileP(shell, ['-lc', `command -v ${cand}`], {
          timeout: PROBE_TIMEOUT_MS,
          maxBuffer: 64 * 1024,
        });
        const first = stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find(Boolean);
        if (first && isExecutableFile(first, platform)) return first;
      } catch {
        /* 继续 */
      }
    }
  }

  return undefined;
}

export interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  error?: string;
}

/**
 * 执行一条**白名单内的短命令**（只用于 --version / --help / 明确的 list 命令）。
 * 关键约束：调用方传固定参数数组；本函数不做 shell 拼接（Windows 下因 .cmd 需要 shell 才开启）。
 */
export async function runProbeCommand(
  bin: string,
  args: string[],
  opts: { platform: PlatformName; timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {
    platform: 'linux',
  },
): Promise<CommandResult> {
  const timeout = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  try {
    const { stdout, stderr } = await execFileP(bin, args, {
      timeout,
      cwd: opts.cwd,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: (opts.env ?? process.env) as NodeJS.ProcessEnv,
      // Windows 上 .cmd/.bat 必须经 shell 才能执行；参数仍由 Node 转义
      shell: opts.platform === 'win',
    });
    return {
      ok: true,
      stdout: String(stdout ?? ''),
      stderr: String(stderr ?? ''),
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string; killed?: boolean };
    return {
      ok: false,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
      error: e.killed ? `探测超时（>${timeout}ms）` : (e.message ?? '执行失败'),
    };
  }
}
