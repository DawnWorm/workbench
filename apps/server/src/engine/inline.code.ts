import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInlineCodeStep, type ResolvedRuntime, type Step } from '@workbench/shared';
import { ValidationError } from '../errors.js';

/** 内联代码落盘结果 */
export interface MaterializedInlineCode {
  /** type='script-file', command=临时文件路径 */
  step: Step;
  /** entry=临时文件路径；java entryKind='source' */
  runtime: ResolvedRuntime;
  /** 删除临时目录（best-effort） */
  cleanup(): void;
}

interface ManifestEntry {
  dir: string;
  createdAt: number;
  runId?: string;
}

const JAVA_CLASS_RE = /^[A-Za-z_$][\w$]*$/;
const INLINE_DIR_PREFIX = '.wb-inline-';

/** 去掉 Java 注释与字符串字面量，避免误判 class / 提取错类名 */
function stripJava(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

/** 判定 Java 代码是完整源码（含类型声明）还是语句片段 */
export function classifyJavaCode(code: string): 'source' | 'snippet' {
  return /\b(class|interface|enum|record)\b/.test(stripJava(code)) ? 'source' : 'snippet';
}

/** 提取 Java 类名（优先 public class，其次首个类型声明）；无声明返回 null */
export function inferJavaClassName(code: string): string | null {
  const clean = stripJava(code);
  const patterns = [
    /\bpublic\s+(?:final\s+|abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    /\bclass\s+([A-Za-z_$][\w$]*)/,
    /\b(?:interface|enum|record)\s+([A-Za-z_$][\w$]*)/,
  ];
  for (const re of patterns) {
    const m = re.exec(clean);
    if (m) return m[1];
  }
  return null;
}

/** 把语句片段包进 public class Main 的 main 方法（throws Exception 免去受检异常样板） */
export function wrapJavaSnippet(code: string): string {
  const body = code
    .replace(/\s+$/, '')
    .split('\n')
    .map((line) => (line.trim() ? `    ${line}` : ''))
    .join('\n');
  return `public class Main {\n  public static void main(String[] args) throws Exception {\n${body}\n  }\n}\n`;
}

/** 读取最近的 package.json 的 type（module / commonjs） */
function nearestPackageType(cwd: string): 'module' | 'commonjs' | undefined {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 20; i++) {
    const pkg = path.join(dir, 'package.json');
    try {
      if (fs.existsSync(pkg)) {
        const raw = JSON.parse(fs.readFileSync(pkg, 'utf8')) as { type?: string };
        return raw.type === 'module' ? 'module' : raw.type === 'commonjs' ? 'commonjs' : undefined;
      }
    } catch {
      return undefined;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/** 按源码语法推断 Node 模块格式后缀 */
export function guessNodeFilename(code: string, cwd: string): '.mjs' | '.cjs' | '.js' {
  if (/^\s*(import|export)\b/m.test(code)) return '.mjs';
  if (/\brequire\s*\(|\bmodule\.exports\b/.test(code)) return '.cjs';
  return nearestPackageType(cwd) === 'module' ? '.mjs' : '.js';
}

function readManifest(manifestPath: string): ManifestEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (e): e is ManifestEntry =>
        Boolean(e) &&
        typeof e === 'object' &&
        typeof (e as ManifestEntry).dir === 'string' &&
        typeof (e as ManifestEntry).createdAt === 'number',
    );
  } catch {
    return [];
  }
}

function writeManifest(manifestPath: string, entries: ManifestEntry[]): void {
  try {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(entries, null, 2), 'utf8');
  } catch {
    /* best-effort */
  }
}

function appendManifest(manifestPath: string, entry: ManifestEntry): void {
  const entries = readManifest(manifestPath).filter((e) => e.dir !== entry.dir);
  entries.push(entry);
  writeManifest(manifestPath, entries);
}

function removeManifest(manifestPath: string, dir: string): void {
  const entries = readManifest(manifestPath).filter((e) => e.dir !== dir);
  writeManifest(manifestPath, entries);
}

/**
 * 内联代码落盘：写入临时文件并改写为 `type='script-file'` 的标准入口。
 * 非内联代码返回 null。
 */
export function materializeInlineCode(
  step: Step,
  runtime: ResolvedRuntime,
  opts: { manifestPath?: string; runId?: string } = {},
): MaterializedInlineCode | null {
  if (!isInlineCodeStep(step)) return null;

  const cwd = step.cwd?.trim() || process.cwd();
  let dir: string;
  let fallback = false;
  try {
    dir = fs.mkdtempSync(path.join(cwd, INLINE_DIR_PREFIX));
  } catch {
    fallback = true;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-inline-'));
  }

  if (opts.manifestPath) {
    appendManifest(opts.manifestPath, {
      dir,
      createdAt: Date.now(),
      ...(opts.runId ? { runId: opts.runId } : {}),
    });
  }

  const code = step.command ?? '';
  let filename: string;
  let content: string;
  let javaSource = false;

  if (runtime.kind === 'java') {
    if (classifyJavaCode(code) === 'snippet') {
      filename = 'Main.java';
      content = wrapJavaSnippet(code);
    } else {
      const className = inferJavaClassName(code);
      if (!className || !JAVA_CLASS_RE.test(className)) {
        if (opts.manifestPath) removeManifest(opts.manifestPath, dir);
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
        throw new ValidationError('sys:javaClassInvalid');
      }
      filename = `${className}.java`;
      content = code;
    }
    javaSource = true;
  } else if (runtime.kind === 'node') {
    filename = `main${guessNodeFilename(code, cwd)}`;
    content = code;
  } else {
    filename = 'main.py';
    content = code.endsWith('\n') ? code : `${code}\n`;
  }

  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, content, 'utf8');

  const nextRuntime: ResolvedRuntime = {
    ...runtime,
    entry: filePath,
    ...(javaSource ? { entryKind: 'source' as const } : {}),
    env: { ...(runtime.env ?? {}) },
  };
  // 回退系统临时目录时，Python 仍需能导入项目内模块
  if (fallback && runtime.kind === 'python' && cwd) {
    const prev = nextRuntime.env.PYTHONPATH;
    nextRuntime.env.PYTHONPATH = prev ? `${cwd}${path.delimiter}${prev}` : cwd;
  }

  return {
    step: { ...step, type: 'script-file', command: filePath },
    runtime: nextRuntime,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      if (opts.manifestPath) removeManifest(opts.manifestPath, dir);
    },
  };
}

/** 服务启动时清理残留临时目录（超过 24h 或已不存在） */
export function sweepStaleInlineDirs(manifestPath: string, maxAgeMs = 24 * 60 * 60 * 1000): void {
  const entries = readManifest(manifestPath);
  if (entries.length === 0) return;
  const now = Date.now();
  const remain: ManifestEntry[] = [];
  for (const entry of entries) {
    const stale = now - entry.createdAt > maxAgeMs || !fs.existsSync(entry.dir);
    if (!stale) {
      remain.push(entry);
      continue;
    }
    try {
      fs.rmSync(entry.dir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
  writeManifest(manifestPath, remain);
}
