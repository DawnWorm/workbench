import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ConflictError, ValidationError } from '../errors.js';

/** 允许的图片 mime */
const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** 单图体积上限（解码后字节数） */
const MAX_BYTES = 5 * 1024 * 1024;
/** mime → 扩展名 */
const MIME_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
};
/** 落盘文件名允许的字符（不含路径分隔符） */
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

export interface NoteAssetInput {
  filename: string;
  mime: string;
  dataBase64: string;
  /** 导入链路：按原文件名落盘，保证正文 `assets/<filename>` 引用无需重写 */
  preserveName?: boolean;
}

export interface NoteAssetSaved {
  filename: string;
  size: number;
  mime: string;
}

/**
 * 笔记图片资源服务：文件落在 `<notesRoot>/assets`，与正文同级，不依赖 Home。
 * 内容哈希命名 + 去重；路径安全校验；原子写。
 */
export class NoteAssetService {
  constructor(private readonly notesRoot: string) {}

  /** 资源目录（不存在则创建） */
  root(): string {
    const dir = path.join(this.notesRoot, 'assets');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** 写入图片，返回落盘文件名；内容相同则复用已有文件 */
  save(input: NoteAssetInput): NoteAssetSaved {
    if (!ALLOWED_MIME.has(input.mime)) {
      throw new ValidationError('sys:noteAssetTypeInvalid');
    }
    if (!SAFE_NAME.test(input.filename) || input.filename.includes('..')) {
      throw new ValidationError('sys:noteAssetNameInvalid');
    }
    const buffer = Buffer.from(input.dataBase64 ?? '', 'base64');
    if (buffer.length === 0) {
      throw new ValidationError('sys:noteAssetNameInvalid');
    }
    if (buffer.length > MAX_BYTES) {
      throw new ValidationError('sys:noteAssetTooLarge');
    }

    const dir = this.root();
    if (input.preserveName) {
      const abs = path.join(dir, input.filename);
      if (fs.existsSync(abs)) {
        const existing = fs.readFileSync(abs);
        if (existing.length === buffer.length && existing.equals(buffer)) {
          return { filename: input.filename, size: buffer.length, mime: input.mime };
        }
        throw new ConflictError('sys:noteAssetConflict');
      }
      this.writeAtomic(abs, buffer);
      return { filename: input.filename, size: buffer.length, mime: input.mime };
    }

    const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 12);
    // 内容哈希去重：已有同哈希同大小的文件时直接复用（文件名可能带不同原文件名）
    const existing = this.findByHash(dir, hash, buffer.length);
    if (existing) {
      return { filename: existing, size: buffer.length, mime: input.mime };
    }
    const base = input.filename.replace(/\.[^.]+$/, '');
    const slug = base.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40) || 'image';
    const filename = `${hash}-${slug}-${buffer.length}${MIME_EXT[input.mime] ?? ''}`;
    const abs = path.join(dir, filename);
    const exists = fs.existsSync(abs) && fs.statSync(abs).size === buffer.length;
    if (!exists) this.writeAtomic(abs, buffer);
    return { filename, size: buffer.length, mime: input.mime };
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

  /** 读取图片绝对路径；非法文件名或不存在返回 undefined */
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
