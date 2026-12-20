import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  ExternalFileRead,
  ExternalFileWriteInput,
  ExternalNoteRef,
  ExternalRecentFolder,
  ExternalWorkspaceFiles,
} from '@workbench/shared';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';

/** 单文件体积上限：超限在扫描时跳过、读取时拒绝（2MB） */
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
/** 会话空闲回收（默认 30 分钟） */
const DEFAULT_SESSION_IDLE_MS = 30 * 60 * 1000;
/** 最近文件夹保留条数 */
const DEFAULT_RECENT_LIMIT = 20;
/** 扫描时跳过的目录名（`.` 开头目录另行统一跳过） */
const SKIP_DIR_NAMES = new Set(['node_modules']);

/** 资源扩展名 → mime（图片按 mime，其余附件按 octet-stream 流式返回） */
const RESOURCE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};

/** 打开会话返回（sessionId + 根目录 + 文件清单） */
export interface ExternalWorkspaceOpen extends ExternalWorkspaceFiles {
  sessionId: string;
}

/** 资源解析结果（供路由流式返回） */
export interface ExternalResourceResult {
  abs: string;
  mime: string;
  size: number;
}

/** 会话内存态 */
interface ExternalWorkspace {
  sessionId: string;
  /** realpath 归一化后的根目录 */
  root: string;
  files: ExternalNoteRef[];
  lastAccessAt: number;
}

export interface ExternalMdServiceOptions {
  /** 最近文件夹持久化文件（仅存 path / openedAt） */
  recentFile: string;
  maxFileBytes?: number;
  sessionIdleMs?: number;
  recentLimit?: number;
}

/** 判断 target 是否位于 root 内（含 root 自身） */
function isInsideOrEqual(root: string, target: string): boolean {
  const r = path.resolve(root);
  const t = path.resolve(target);
  return t === r || t.startsWith(r + path.sep);
}

/** 按首个换行判定换行风格 */
function detectEol(raw: string): 'lf' | 'crlf' {
  const idx = raw.indexOf('\n');
  return idx > 0 && raw[idx - 1] === '\r' ? 'crlf' : 'lf';
}

function mimeFor(abs: string): string {
  return RESOURCE_MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * 外部 md 工作区服务：就地读写用户磁盘上的 md 文件夹，**永不写入工作台数据库**。
 *
 * - 会话为服务端内存态（重启失效），前端只持有 sessionId；
 * - 递归扫描跳过 `.git` / `node_modules` / `.` 开头目录与逃逸 root 的符号链接；
 * - 所有按 relPath 的读写经 `path.resolve + realpath` 校验，拒绝越界与符号链接逃逸；
 * - 写回 `.tmp → rename` 原子写，保留原 EOL 与末尾换行，写前做 mtime 冲突检测。
 */
export class ExternalMdService {
  private readonly sessions = new Map<string, ExternalWorkspace>();
  private readonly maxFileBytes: number;
  private readonly sessionIdleMs: number;
  private readonly recentLimit: number;

  constructor(private readonly options: ExternalMdServiceOptions) {
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.sessionIdleMs = options.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS;
    this.recentLimit = options.recentLimit ?? DEFAULT_RECENT_LIMIT;
  }

  /** 打开外部文件夹：校验为目录 → 建立会话 → 递归扫描 → 记录最近文件夹 */
  open(inputPath: unknown): ExternalWorkspaceOpen {
    if (typeof inputPath !== 'string' || !inputPath.trim() || inputPath.includes('\0')) {
      throw new ValidationError('sys:externalPathInvalid');
    }
    let real: string;
    try {
      real = fs.realpathSync(inputPath.trim());
    } catch {
      throw new ValidationError('sys:externalPathInvalid');
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(real);
    } catch {
      throw new ValidationError('sys:externalPathInvalid');
    }
    if (!stat.isDirectory()) {
      throw new ValidationError('sys:externalPathInvalid');
    }
    const sessionId = randomUUID();
    const files = this.scan(real);
    this.sessions.set(sessionId, { sessionId, root: real, files, lastAccessAt: Date.now() });
    this.recordRecent(real);
    return { sessionId, root: real, files };
  }

  /** 刷新清单：重新扫描 root，不读正文 */
  listFiles(sessionId: string): ExternalWorkspaceFiles {
    const ws = this.session(sessionId);
    ws.files = this.scan(ws.root);
    return { root: ws.root, files: ws.files };
  }

  /** 读取正文：返回 LF 归一化正文、当前 mtimeMs 与原始 EOL */
  readFile(sessionId: string, relPath: unknown): ExternalFileRead {
    const ws = this.session(sessionId);
    const abs = this.resolveMd(ws.root, relPath);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      throw new NotFoundError('sys:externalFileNotFound');
    }
    if (!stat.isFile()) throw new ValidationError('sys:externalPathInvalid');
    if (stat.size > this.maxFileBytes) throw new ValidationError('sys:externalFileTooLarge');
    const raw = fs.readFileSync(abs, 'utf8');
    return { body: raw.replace(/\r\n/g, '\n'), mtimeMs: stat.mtimeMs, eol: detectEol(raw) };
  }

  /** 就地写回：mtime 冲突检测 → 原子写（保留 EOL / 末尾换行）→ 返回最新 mtimeMs */
  writeFile(sessionId: string, input: ExternalFileWriteInput): { mtimeMs: number } {
    const ws = this.session(sessionId);
    const abs = this.resolveMd(ws.root, input?.path);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      throw new NotFoundError('sys:externalFileNotFound');
    }
    if (!stat.isFile()) throw new ValidationError('sys:externalPathInvalid');
    if (typeof input?.expectedMtimeMs !== 'number') {
      throw new ValidationError('sys:externalPathInvalid');
    }
    if (Math.round(stat.mtimeMs) !== Math.round(input.expectedMtimeMs)) {
      throw new ConflictError('sys:externalFileConflict', { mtimeMs: stat.mtimeMs });
    }
    const originalRaw = fs.readFileSync(abs, 'utf8');
    const eol = detectEol(originalRaw);
    const hadTrailing = /\n$/.test(originalRaw);
    const normalized = String(input.body ?? '')
      .replace(/\r\n/g, '\n')
      .replace(/\n+$/, '');
    let out = hadTrailing ? `${normalized}\n` : normalized;
    if (eol === 'crlf') out = out.replace(/\n/g, '\r\n');

    const tmp = `${abs}.wb-tmp-${process.pid}-${Date.now()}`;
    try {
      fs.writeFileSync(tmp, out, 'utf8');
      fs.renameSync(tmp, abs);
    } catch {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 忽略清理失败 */
      }
      throw new ValidationError('sys:externalFileWriteFailed');
    }
    return { mtimeMs: fs.statSync(abs).mtimeMs };
  }

  /** 只读资源解析：限定 root 内、拒绝隐藏文件与目录，返回绝对路径 / mime / 体积 */
  readResource(sessionId: string, relPath: unknown): ExternalResourceResult {
    const ws = this.session(sessionId);
    const rel = this.normalizeRel(relPath);
    const abs = path.resolve(ws.root, rel);
    if (!isInsideOrEqual(ws.root, abs)) throw new NotFoundError('sys:externalResourceNotFound');
    let real: string;
    try {
      real = fs.realpathSync(abs);
    } catch {
      throw new NotFoundError('sys:externalResourceNotFound');
    }
    if (!isInsideOrEqual(ws.root, real)) throw new NotFoundError('sys:externalResourceNotFound');
    if (path.basename(real).startsWith('.')) throw new NotFoundError('sys:externalResourceNotFound');
    let stat: fs.Stats;
    try {
      stat = fs.statSync(real);
    } catch {
      throw new NotFoundError('sys:externalResourceNotFound');
    }
    if (!stat.isFile()) throw new NotFoundError('sys:externalResourceNotFound');
    return { abs: real, mime: mimeFor(real), size: stat.size };
  }

  /** 关闭会话（幂等）：释放内存态，后续请求返回 404 */
  close(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** 最近文件夹（仅 path / openedAt） */
  recentFolders(): ExternalRecentFolder[] {
    return this.readRecent();
  }

  /** 取会话并刷新活跃时间（顺带回收空闲会话） */
  private session(sessionId: string): ExternalWorkspace {
    this.sweep();
    const ws = this.sessions.get(sessionId);
    if (!ws) throw new NotFoundError('sys:externalSessionNotFound');
    ws.lastAccessAt = Date.now();
    return ws;
  }

  /** 回收空闲会话 */
  private sweep(): void {
    const now = Date.now();
    for (const [sid, ws] of this.sessions) {
      if (now - ws.lastAccessAt > this.sessionIdleMs) this.sessions.delete(sid);
    }
  }

  /** 递归扫描 root 下的 `.md`（跳过规则见类注释），返回按「顶层优先 + 路径排序」的清单 */
  private scan(root: string): ExternalNoteRef[] {
    const out: ExternalNoteRef[] = [];
    const visitedDirs = new Set<string>([root]);
    const walk = (dir: string, relDir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const abs = path.join(dir, entry.name);
        let real: string;
        try {
          real = fs.realpathSync(abs);
        } catch {
          continue;
        }
        // 拒绝逃逸 root 的符号链接 / 越界路径
        if (!isInsideOrEqual(root, real)) continue;
        let stat: fs.Stats;
        try {
          stat = fs.statSync(real);
        } catch {
          continue;
        }
        if (stat.isDirectory()) {
          if (entry.name.startsWith('.') || SKIP_DIR_NAMES.has(entry.name)) continue;
          if (visitedDirs.has(real)) continue;
          visitedDirs.add(real);
          walk(real, relDir ? `${relDir}/${entry.name}` : entry.name);
        } else if (stat.isFile()) {
          if (entry.name.startsWith('.') || !entry.name.toLowerCase().endsWith('.md')) continue;
          if (stat.size > this.maxFileBytes) continue;
          out.push({
            relPath: relDir ? `${relDir}/${entry.name}` : entry.name,
            name: entry.name,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
          });
        }
      }
    };
    walk(root, '');
    out.sort((a, b) => {
      const aTop = a.relPath.includes('/') ? 1 : 0;
      const bTop = b.relPath.includes('/') ? 1 : 0;
      if (aTop !== bTop) return aTop - bTop;
      return a.relPath.localeCompare(b.relPath, 'zh');
    });
    return out;
  }

  /** 解析并校验正文路径：必须在 root 内、`realpath` 不逃逸、且为 `.md` */
  private resolveMd(root: string, relPath: unknown): string {
    const rel = this.normalizeRel(relPath);
    if (!rel.toLowerCase().endsWith('.md')) throw new ValidationError('sys:externalPathInvalid');
    const abs = path.resolve(root, rel);
    if (!isInsideOrEqual(root, abs)) throw new ValidationError('sys:externalPathInvalid');
    let real: string;
    try {
      real = fs.realpathSync(abs);
    } catch {
      throw new NotFoundError('sys:externalFileNotFound');
    }
    if (!isInsideOrEqual(root, real)) throw new ValidationError('sys:externalPathInvalid');
    return real;
  }

  /** 相对路径基础校验：非空、无 NUL、非绝对路径 */
  private normalizeRel(relPath: unknown): string {
    if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
      throw new ValidationError('sys:externalPathInvalid');
    }
    if (path.isAbsolute(relPath)) throw new ValidationError('sys:externalPathInvalid');
    return relPath;
  }

  private readRecent(): ExternalRecentFolder[] {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.options.recentFile, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (r): r is ExternalRecentFolder =>
          typeof r === 'object' &&
          r !== null &&
          typeof (r as ExternalRecentFolder).path === 'string' &&
          typeof (r as ExternalRecentFolder).openedAt === 'number',
      );
    } catch {
      return [];
    }
  }

  /** 记录最近文件夹（best-effort，去重后置顶，超限截断） */
  private recordRecent(root: string): void {
    const next = [
      { path: root, openedAt: Date.now() },
      ...this.readRecent().filter((r) => r.path !== root),
    ].slice(0, this.recentLimit);
    try {
      fs.mkdirSync(path.dirname(this.options.recentFile), { recursive: true });
      const tmp = `${this.options.recentFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, this.options.recentFile);
    } catch {
      /* 最近文件夹为辅助能力，失败不影响主流程 */
    }
  }
}
