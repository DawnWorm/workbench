import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RuntimeKind } from '@workbench/shared';

const execFileP = promisify(execFile);

export interface DetectedInterpreter {
  /** 绝对路径 */
  path: string;
  version: string;
  checkedAt: number;
}

/** `which` 结果缓存 TTL：同一进程内 PATH 极少变化，60s 足以覆盖一次执行 */
const WHICH_TTL_MS = 60_000;
const whichCache = new Map<string, { value: string | undefined; at: number }>();

/** 清空可执行文件定位缓存（「重新探测」入口调用） */
export function clearWhichCache(): void {
  whichCache.clear();
}

/** 在 PATH（以及 Windows PATHEXT）中定位可执行文件，不经过 shell（带 TTL 缓存，失败也缓存） */
export function which(command: string): string | undefined {
  if (command.includes('/') || command.includes('\\')) {
    return fs.existsSync(command) ? path.resolve(command) : undefined;
  }
  const now = Date.now();
  const hit = whichCache.get(command);
  if (hit && now - hit.at < WHICH_TTL_MS) return hit.value;

  const value = scanPath(command);
  whichCache.set(command, { value, at: now });
  return value;
}

/** 实际的 PATH 扫描（不缓存） */
function scanPath(command: string): string | undefined {
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${command}${ext}`);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && (process.platform === 'win32' || (st.mode & 0o111) !== 0)) {
          return candidate;
        }
      } catch {
        /* 继续找 */
      }
    }
  }
  return undefined;
}

function run(args: string[], timeout = 2500): Promise<string> {
  return execFileP(args[0], args.slice(1), {
    timeout,
    windowsHide: true,
    env: process.env,
  }).then((r) => `${r.stdout}${r.stderr}`.trim());
}

/** 从脚本所在目录向上寻找虚拟环境的解释器 */
function findVenv(scriptPath: string | undefined, kind: RuntimeKind): string | undefined {
  if (!scriptPath || kind !== 'python') return undefined;
  let dir = path.dirname(path.resolve(scriptPath));
  for (let i = 0; i < 6; i++) {
    const candidates = process.platform === 'win32'
      ? ['.venv/Scripts/python.exe', 'venv/Scripts/python.exe']
      : ['.venv/bin/python', 'venv/bin/python'];
    for (const rel of candidates) {
      const p = path.join(dir, rel);
      if (fs.existsSync(p)) return p;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/** 从本机已安装版本目录里找解释器（nvm / uv），不执行版本切换命令 */
function installedVersionCandidates(kind: RuntimeKind, version?: string): string[] {
  if (!version) return [];
  const home = os.homedir();
  const v = version.startsWith('v') ? version : `v${version}`;
  if (kind === 'node') {
    return [path.join(home, '.nvm', 'versions', 'node', v, 'bin', process.platform === 'win32' ? 'node.exe' : 'node')];
  }
  if (kind === 'python') {
    const root = path.join(home, '.local', 'share', 'uv', 'python');
    try {
      return fs.readdirSync(root)
        .filter((d) => d.startsWith(`cpython-${version.replace(/^v/, '')}`))
        .map((d) => path.join(root, d, 'bin', process.platform === 'win32' ? 'python.exe' : 'python3'));
    } catch {
      return [];
    }
  }
  return [];
}

function baseCandidates(kind: RuntimeKind): string[] {
  switch (kind) {
    case 'python':
      return process.platform === 'win32' ? ['py -3', 'python3', 'python'] : ['python3', 'python'];
    case 'node':
      return ['node'];
    case 'java': {
      const fromHome = process.env.JAVA_HOME
        ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
        : undefined;
      return [...(fromHome ? [fromHome] : []), 'java'];
    }
    case 'shell':
      return [process.platform === 'win32' ? 'cmd' : 'bash'];
  }
}

/** 解释器探测结果缓存 TTL */
const DETECT_TTL_MS = 60_000;
const detectCache = new Map<string, { value: DetectedInterpreter | undefined; at: number }>();

/** 清空解释器探测缓存（「重新探测」入口调用） */
export function clearDetectCache(): void {
  detectCache.clear();
}

/**
 * 探测解释器：返回绝对路径与版本（带 TTL 缓存）。
 * 候选顺序：用户显式指定 → 项目虚拟环境 → PATH 上的标准命令。
 * 探测失败返回 undefined，由调用方给出友好提示，不让 spawn 裸报 ENOENT。
 *
 * 缓存键含脚本所在目录：`findVenv` 依赖脚本位置，不同项目 venv 不同，不能共用缓存。
 */
export async function detectInterpreter(
  kind: RuntimeKind,
  opts: { preferred?: string; scriptPath?: string; desiredVersion?: string } = {},
): Promise<DetectedInterpreter | undefined> {
  const key = `${kind}|${opts.preferred ?? ''}|${opts.desiredVersion ?? ''}|${opts.scriptPath ? path.dirname(path.resolve(opts.scriptPath)) : ''}`;
  const now = Date.now();
  const hit = detectCache.get(key);
  if (hit && now - hit.at < DETECT_TTL_MS) {
    return hit.value ? structuredClone(hit.value) : undefined;
  }

  const value = await detectInterpreterUncached(kind, opts);
  detectCache.set(key, { value, at: Date.now() });
  return value ? structuredClone(value) : undefined;
}

async function detectInterpreterUncached(
  kind: RuntimeKind,
  opts: { preferred?: string; scriptPath?: string; desiredVersion?: string } = {},
): Promise<DetectedInterpreter | undefined> {
  const candidates = [
    ...(opts.preferred ? [opts.preferred] : []),
    ...installedVersionCandidates(kind, opts.desiredVersion),
    ...(findVenv(opts.scriptPath, kind) ? [findVenv(opts.scriptPath, kind)!] : []),
    ...baseCandidates(kind),
  ];

  for (const candidate of candidates) {
    // 支持 "py -3" 这类带参数的候选，仅用于版本探测；最终仍解析出绝对路径
    const [name, ...prefixArgs] = candidate.split(' ');
    const resolved = which(name);
    if (!resolved) continue;
    try {
      const version = await probeVersion(kind, [resolved, ...prefixArgs]);
      if (!version) continue;
      // py launcher 解析出的真实解释器路径优先作为最终 path
      let finalPath = resolved;
      if (kind === 'python' && name.toLowerCase() === 'py') {
        try {
          const out = await run([resolved, ...prefixArgs, '-c', 'import sys;print(sys.executable)']);
          const p = out.split('\n').map((l) => l.trim()).find((l) => l && fs.existsSync(l));
          if (p) finalPath = p;
        } catch {
          /* 保持 launcher 路径 */
        }
      }
      return { path: finalPath, version, checkedAt: Date.now() };
    } catch {
      /* 换下一个候选 */
    }
  }
  return undefined;
}

async function probeVersion(kind: RuntimeKind, argv: string[]): Promise<string | undefined> {
  if (kind === 'python') {
    const out = await run([...argv, '-c', 'import platform;print(platform.python_version())']);
    return /^\d+\.\d+/.test(out) ? out.split('\n')[0] : undefined;
  }
  if (kind === 'node') {
    const out = await run([...argv, '-p', 'process.version']);
    return out.startsWith('v') ? out : undefined;
  }
  if (kind === 'java') {
    const out = await run([...argv, '-version']);
    const m = /(?:version|openjdk version)\s+"?([^"\r\n]+)"?/.exec(out);
    return m?.[1]?.trim() || (out ? 'unknown' : undefined);
  }
  return 'system';
}

export interface InterpreterCandidate {
  path: string;
  version: string;
  /** 来源：nvm / uv / pyenv / conda / jvm / PATH 等，用于下拉里区分 */
  source: string;
  /** 是否为当前自动探测的默认环境 */
  isDefault?: boolean;
}

const candidateCache = new Map<string, { at: number; list: InterpreterCandidate[] }>();

function readDirs(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** 扫描本机常见安装目录，返回去重后的解释器候选（含 PATH 上的） */
export async function listInterpreters(kind: RuntimeKind): Promise<InterpreterCandidate[]> {
  const key = `${process.platform}:${kind}`;
  const hit = candidateCache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.list;

  const home = os.homedir();
  const isWin = process.platform === 'win32';
  const bin = (root: string, name: string) => path.join(root, 'bin', isWin ? `${name}.exe` : name);
  const raw: { path: string; source: string }[] = [];
  const add = (p: string | undefined, source: string) => {
    if (p) raw.push({ path: p, source });
  };

  if (kind === 'node') {
    const nvm = path.join(home, '.nvm', 'versions', 'node');
    for (const v of readDirs(nvm)) add(bin(path.join(nvm, v), 'node'), 'nvm');
    const fnmRoots = [
      path.join(home, 'Library', 'Application Support', 'fnm', 'node-versions'),
      path.join(home, '.local', 'share', 'fnm', 'node-versions'),
    ];
    for (const root of fnmRoots) {
      for (const v of readDirs(root)) add(bin(path.join(root, v, 'installation'), 'node'), 'fnm');
    }
    const nvmWin = process.env.APPDATA ? path.join(process.env.APPDATA, 'nvm') : '';
    if (nvmWin) for (const v of readDirs(nvmWin)) add(path.join(nvmWin, v, 'node.exe'), 'nvm');
    add(path.join(home, '.volta', 'bin', isWin ? 'node.exe' : 'node'), 'volta');
    add(which('node'), 'PATH');
  }

  if (kind === 'python') {
    const uv = path.join(home, '.local', 'share', 'uv', 'python');
    for (const d of readDirs(uv)) add(bin(path.join(uv, d), 'python3'), 'uv');
    const pyenv = path.join(home, '.pyenv', 'versions');
    for (const d of readDirs(pyenv)) add(bin(path.join(pyenv, d), 'python3'), 'pyenv');
    for (const c of ['miniconda3', 'anaconda3', 'miniforge3']) {
      add(bin(path.join(home, c), 'python3'), 'conda');
    }
    if (isWin) {
      // Windows 官方安装器默认目录（每个版本一个子目录）
      const localPrograms = process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python')
        : '';
      for (const d of readDirs(localPrograms)) {
        add(path.join(localPrograms, d, 'python.exe'), 'Python');
      }
      // py launcher 列出全部已安装版本（含 Store 安装）
      const py = which('py');
      if (py) {
        try {
          const out = await run([py, '-0p']);
          for (const line of out.split(/\r?\n/)) {
            const m = /([A-Za-z]:\\[^\r\n]*?python(?:\.exe)?)\s*$/i.exec(line);
            if (m) add(m[1].trim(), 'py launcher');
          }
        } catch {
          /* 忽略：没有 py launcher */
        }
      }
    }
    add(which('python3'), 'PATH');
    add(which('python'), 'PATH');
  }

  if (kind === 'java') {
    if (process.env.JAVA_HOME) add(bin(process.env.JAVA_HOME, 'java'), 'JAVA_HOME');
    const jvmRoot = '/Library/Java/JavaVirtualMachines';
    for (const d of readDirs(jvmRoot)) add(bin(path.join(jvmRoot, d, 'Contents', 'Home'), 'java'), 'jvm');
    for (const d of readDirs('/usr/lib/jvm')) add(bin(path.join('/usr/lib/jvm', d), 'java'), 'jvm');
    const sdkman = path.join(home, '.sdkman', 'candidates', 'java');
    for (const d of readDirs(sdkman)) add(bin(path.join(sdkman, d), 'java'), 'sdkman');
    // IntelliJ / Gradle 下载的 JDK
    const jdks = path.join(home, '.jdks');
    for (const d of readDirs(jdks)) add(bin(path.join(jdks, d), 'java'), 'IDE');
    if (isWin) {
      const roots = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)']].filter(Boolean) as string[];
      const vendors = [
        ['Java', 'Program Files'],
        ['Eclipse Adoptium', 'Adoptium'],
        ['Microsoft', 'Microsoft'],
        ['Zulu', 'Zulu'],
        ['Amazon Corretto', 'Corretto'],
        ['BellSoft', 'BellSoft'],
        ['Semeru', 'Semeru'],
        ['Eclipse Foundation', 'Eclipse'],
      ];
      for (const root of roots) {
        for (const [dir, source] of vendors) {
          for (const vendor of readDirs(path.join(root, dir))) {
            add(bin(path.join(root, dir, vendor), 'java'), source);
          }
        }
      }
    }
    add(which('java'), 'PATH');
  }

  // 去重 + 并发探测版本（限制数量，避免一次开太多进程）
  const seen = new Set<string>();
  const unique = raw.filter((c) => {
    const real = (() => {
      try { return fs.realpathSync(c.path); } catch { return path.resolve(c.path); }
    })();
    // Windows 路径大小写不敏感：统一小写后去重
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (!fs.existsSync(real) || seen.has(key)) return false;
    // Java 只保留含 javac 的 JDK（排除 JRE：JRE 无法编译/运行 jshell）
    if (kind === 'java') {
      const home = path.dirname(path.dirname(real));
      const javac = path.join(home, 'bin', isWin ? 'javac.exe' : 'javac');
      if (!fs.existsSync(javac)) return false;
    }
    seen.add(key);
    c.path = real;
    return true;
  }).slice(0, 16);

  const checked = await Promise.all(
    unique.map(async (c) => {
      try {
        const version = await probeVersion(kind, [c.path]);
        return version ? { ...c, version } : undefined;
      } catch {
        return undefined;
      }
    }),
  );
  const list = checked.filter((x): x is InterpreterCandidate => Boolean(x));

  const realpath = (p: string) => {
    try { return fs.realpathSync(p); } catch { return p; }
  };
  const keyOf = (p: string) => {
    const real = realpath(p);
    return process.platform === 'win32' ? real.toLowerCase() : real;
  };
  const fallback = (await detectInterpreter(kind))?.path;
  let defaultPath = fallback;
  if (!defaultPath && list.length) defaultPath = list[0].path;
  const defaultKey = defaultPath ? keyOf(defaultPath) : '';
  const marked = list.map((c) => ({ ...c, isDefault: keyOf(c.path) === defaultKey }));
  if (defaultPath && !marked.some((c) => c.isDefault)) {
    const version = await probeVersion(kind, [defaultPath]).catch(() => '');
    if (version) marked.unshift({ path: defaultPath, version, source: '默认', isDefault: true });
  }

  candidateCache.set(key, { at: Date.now(), list: marked });
  return marked;
}

/** 启动时检查解释器是否仍存在；不存在则给出明确错误 */
export function assertInterpreterExists(p: string): void {
  if (!p || !fs.existsSync(p)) {
    throw new Error(`sys:interpreterMissing:{"p1":${JSON.stringify(p)}}`);
  }
}

/** 供设置页展示：本机常见数据目录，用于路径输入的占位提示 */
export function defaultDataDir(): string {
  return path.join(os.homedir(), '.workbench');
}
