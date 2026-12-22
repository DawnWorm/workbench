import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NoteAssetKind } from '@workbench/shared';
import { ConflictError, ValidationError } from '../errors.js';

/** 允许内联渲染的图片 mime */
const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** 图片体积上限（解码后字节数） */
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** 通用附件体积上限（解码后字节数） */
const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;
/** 原始文件名最大长度 */
const MAX_ORIGINAL_NAME = 200;

/** 图片 mime → 扩展名 */
const IMAGE_MIME_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
};

/** 图片扩展名 → mime */
const IMAGE_EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/** 附件扩展名 → mime（未知回退 application/octet-stream） */
const ATTACHMENT_MIME: Record<string, string> = {
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  log: 'text/plain',
  json: 'application/json',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  bz2: 'application/x-bzip2',
  xz: 'application/x-xz',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  wma: 'audio/x-ms-wma',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
};

/** 可上传的附件扩展名白名单 */
const ATTACHMENT_EXT = new Set(Object.keys(ATTACHMENT_MIME));
/** 危险扩展名：一律拒绝上传 */
const DANGEROUS_EXT = new Set([
  'exe', 'bat', 'cmd', 'com', 'scr', 'msi', 'dll', 'ps1', 'sh', 'vbs', 'js', 'jse', 'wsf', 'jar', 'reg', 'lnk',
]);
/** 仅下载（可上传，读取强制 attachment）扩展名 */
const DOWNLOAD_ONLY_EXT = new Set(['html', 'htm', 'svg', 'xml', 'xhtml']);
/** 仅下载 mime（可上传，读取强制 attachment） */
const DOWNLOAD_ONLY_MIME = new Set([
  'text/html',
  'image/svg+xml',
  'application/xhtml+xml',
  'text/xml',
  'application/xml',
  'application/javascript',
  'text/javascript',
]);
/** 内联渲染白名单前缀（图片 / 音视频） */
const INLINE_MIME_PREFIX = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'audio/', 'video/'];
/** 内联渲染白名单精确值 */
const INLINE_MIME = new Set(['application/pdf']);

/** 落盘文件名允许的字符（不含路径分隔符） */
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;
/** 控制字符（含 DEL） */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface NoteAssetInput {
  /** 原始文件名（可含非 ASCII）；禁止路径分隔符与上跳段 */
  filename: string;
  /** 可空；空时按扩展名兜底 */
  mime: string;
  dataBase64: string;
  /** 导入链路：按原文件名落盘，保证正文 `assets/<filename>` 引用无需重写 */
  preserveName?: boolean;
  /** 导入链路透传原名；缺省 = filename */
  originalName?: string;
}

export interface NoteAssetSaved {
  /** 落盘名（恒 ASCII） */
  filename: string;
  /** 原始文件名 */
  originalName: string;
  size: number;
  /** 判定后的 mime（兜底后） */
  mime: string;
  kind: NoteAssetKind;
}

/** 资源分类结果 */
export interface NoteAssetPolicy {
  kind: NoteAssetKind;
  /** 体积上限（字节） */
  limit: number;
  /** 是否拒绝上传 */
  rejected: boolean;
  /** 是否仅允许下载（读取强制 attachment） */
  downloadOnly: boolean;
}

/** 扩展名（小写，不含点） */
function extOf(filename: string): string {
  const ext = path.extname(filename).slice(1).toLowerCase();
  return ext;
}

/**
 * 笔记资源服务：图片与通用附件统一落在 `<notesRoot>/assets`，与正文同级，不依赖 Home。
 * 落盘名恒 ASCII（内容哈希生成名或导入时的安全原名），原始名只登记用于展示与下载。
 */
export class NoteAssetService {
  constructor(private readonly notesRoot: string) {}

  /** 资源目录（不存在则创建） */
  root(): string {
    const dir = path.join(this.notesRoot, 'assets');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** 原始文件名净化：拒绝路径分隔符、上跳段、控制字符与超长 */
  static sanitizeOriginalName(name: string): string {
    const value = (name ?? '').trim();
    if (!value || value.length > MAX_ORIGINAL_NAME) {
      throw new ValidationError('sys:noteAssetNameInvalid');
    }
    if (value.includes('/') || value.includes('\\') || value.includes('..') || CONTROL_CHARS.test(value)) {
      throw new ValidationError('sys:noteAssetNameInvalid');
    }
    return value;
  }

  /** mime 判定：合法 mime 优先，否则按扩展名映射，未知回退 octet-stream */
  static resolveMime(filename: string, mime: string): string {
    const raw = (mime ?? '').trim().toLowerCase();
    if (raw && raw.includes('/')) return raw;
    const ext = extOf(filename);
    return IMAGE_EXT_MIME[ext] ?? ATTACHMENT_MIME[ext] ?? 'application/octet-stream';
  }

  /** 资源分类与体积策略（不抛异常，供路由与测试复用） */
  static classify(filename: string, mime: string): NoteAssetPolicy {
    const ext = extOf(filename);
    const resolved = NoteAssetService.resolveMime(filename, mime);
    if (DANGEROUS_EXT.has(ext)) {
      return { kind: 'attachment', limit: ATTACHMENT_MAX_BYTES, rejected: true, downloadOnly: true };
    }
    if (IMAGE_MIME.has(resolved)) {
      return { kind: 'image', limit: IMAGE_MAX_BYTES, rejected: false, downloadOnly: false };
    }
    if (ATTACHMENT_EXT.has(ext) || DOWNLOAD_ONLY_EXT.has(ext)) {
      return {
        kind: 'attachment',
        limit: ATTACHMENT_MAX_BYTES,
        rejected: false,
        downloadOnly: DOWNLOAD_ONLY_EXT.has(ext) || DOWNLOAD_ONLY_MIME.has(resolved),
      };
    }
    return { kind: 'attachment', limit: ATTACHMENT_MAX_BYTES, rejected: true, downloadOnly: false };
  }

  /** 读取时是否内联渲染（其余一律 attachment） */
  static isInlineMime(mime: string): boolean {
    if (DOWNLOAD_ONLY_MIME.has(mime)) return false;
    if (INLINE_MIME.has(mime)) return true;
    return INLINE_MIME_PREFIX.some((prefix) => (prefix.endsWith('/') ? mime.startsWith(prefix) : mime === prefix));
  }

  /** 写入资源，返回落盘名与元数据；内容相同则复用已有文件 */
  save(input: NoteAssetInput): NoteAssetSaved {
    const originalName = NoteAssetService.sanitizeOriginalName(
      input.originalName?.trim() || input.filename,
    );
    const mime = NoteAssetService.resolveMime(input.filename, input.mime);
    const policy = NoteAssetService.classify(input.filename, mime);
    if (policy.rejected) {
      throw new ValidationError('sys:noteAssetTypeInvalid');
    }

    const buffer = Buffer.from(input.dataBase64 ?? '', 'base64');
    if (buffer.length === 0) {
      throw new ValidationError('sys:noteAssetNameInvalid');
    }
    if (buffer.length > policy.limit) {
      throw new ValidationError(
        policy.kind === 'image' ? 'sys:noteAssetTooLarge' : 'sys:noteAttachmentTooLarge',
      );
    }

    const dir = this.root();
    if (input.preserveName) {
      // 导入链路：正文引用按原文件名，要求落盘名 ASCII 安全
      const diskName = input.filename;
      if (!SAFE_NAME.test(diskName) || diskName.includes('..')) {
        throw new ValidationError('sys:noteAssetNameInvalid');
      }
      const abs = path.join(dir, diskName);
      if (fs.existsSync(abs)) {
        const existing = fs.readFileSync(abs);
        if (existing.length === buffer.length && existing.equals(buffer)) {
          return { filename: diskName, originalName, size: buffer.length, mime, kind: policy.kind };
        }
        throw new ConflictError('sys:noteAssetConflict');
      }
      this.writeAtomic(abs, buffer);
      return { filename: diskName, originalName, size: buffer.length, mime, kind: policy.kind };
    }

    const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 12);
    // 内容哈希去重：已有同哈希同大小的文件时直接复用（文件名可能带不同原文件名）
    const existing = this.findByHash(dir, hash, buffer.length);
    if (existing) {
      return { filename: existing, originalName, size: buffer.length, mime, kind: policy.kind };
    }
    const base = input.filename.replace(/\.[^.]+$/, '');
    const fallbackSlug = policy.kind === 'image' ? 'image' : 'file';
    const slug = base.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40) || fallbackSlug;
    const ext = IMAGE_MIME_EXT[mime] ?? (extOf(input.filename) ? `.${extOf(input.filename)}` : '');
    const filename = `${hash}-${slug}-${buffer.length}${ext}`;
    const abs = path.join(dir, filename);
    const exists = fs.existsSync(abs) && fs.statSync(abs).size === buffer.length;
    if (!exists) this.writeAtomic(abs, buffer);
    return { filename, originalName, size: buffer.length, mime, kind: policy.kind };
  }

  /** 按内容哈希前缀 + 大小查找已落盘文件（内容哈希去重） */
  private findByHash(dir: string, hash: string, size: number): string | undefined {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!name.startsWith(`${hash}-`) || name.endsWith('.tmp')) continue;
        const abs = path.join(dir, name);
        if (fs.statSync(abs).isFile() && fs.statSync(abs).size === size) return name;
      }
    } catch {
      /* 忽略目录读取失败 */
    }
    return undefined;
  }

  /** 读取资源绝对路径；非法文件名或不存在返回 undefined */
  resolve(filename: string): string | undefined {
    if (!SAFE_NAME.test(filename) || filename.includes('..')) return undefined;
    const abs = path.join(this.root(), filename);
    try {
      return fs.statSync(abs).isFile() ? abs : undefined;
    } catch {
      return undefined;
    }
  }

  /** 删除物理文件（best-effort） */
  removeFile(filename: string): void {
    const abs = this.resolve(filename);
    if (!abs) return;
    try {
      fs.unlinkSync(abs);
    } catch {
      /* 忽略 */
    }
  }

  /** 导出：读为 base64；缺失返回 undefined */
  readBase64(filename: string): string | undefined {
    const abs = this.resolve(filename);
    if (!abs) return undefined;
    try {
      return fs.readFileSync(abs).toString('base64');
    } catch {
      return undefined;
    }
  }

  /** 先写 .tmp 再 rename，避免半写文件被读到 */
  private writeAtomic(abs: string, buffer: Buffer): void {
    const tmp = `${abs}.tmp`;
    try {
      fs.writeFileSync(tmp, buffer);
      fs.renameSync(tmp, abs);
    } catch {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 忽略 */
      }
      throw new ValidationError('sys:noteAssetWriteFailed');
    }
  }
}
