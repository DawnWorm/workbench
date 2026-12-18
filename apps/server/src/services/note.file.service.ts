import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../errors.js';

/** 正文文件名允许的字符（保留中文；不含路径分隔符与 ..） */
const SAFE_FILE = /^[A-Za-z0-9._\u4e00-\u9fa5-]+$/;
/** 非法文件名字符（Windows 保留字符 + 控制字符） */
const UNSAFE_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

/**
 * 笔记正文文件服务：`<DATA_DIR>/notes/*.md` 的全部 IO 收敛在此。
 * 原子写（.tmp → rename）、路径安全校验、缺失读取返回 undefined。
 */
export class NoteFileService {
  constructor(private readonly notesRoot: string) {}

  /** 根目录（不存在则创建） */
  root(): string {
    fs.mkdirSync(this.notesRoot, { recursive: true });
    return this.notesRoot;
  }

  /** 由名称与 id 推导相对文件名：`<slug>-<id8>.md` */
  fileOf(name: string, id: string): string {
    const slug = name
      .trim()
      .replace(UNSAFE_CHARS, '')
      .replace(/\s+/g, '-')
      // 只保留文件名安全字符（中文、字母数字、. _ -），其余（括号/符号/表情）丢弃
      .replace(/[^A-Za-z0-9._\u4e00-\u9fa5-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40)
      .replace(/^-|-$/g, '');
    return `${slug || 'note'}-${id.slice(0, 8)}.md`;
  }

  /** 读正文；文件不存在返回 undefined（非法文件名仍抛错） */
  read(file: string): string | undefined {
    const abs = this.resolve(file);
    try {
      return fs.readFileSync(abs, 'utf8');
    } catch {
      return undefined;
    }
  }

  /** 原子写：先写 `.tmp` 再 rename 覆盖 */
  write(file: string, body: string): void {
    const abs = this.resolve(file);
    const tmp = `${abs}.tmp`;
    try {
      fs.writeFileSync(tmp, body, 'utf8');
      fs.renameSync(tmp, abs);
    } catch {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 忽略清理失败 */
      }
      throw new ValidationError('sys:noteFileWriteFailed');
    }
  }

  /** 重命名（同名直接返回）；失败抛错，由调用方降级 */
  rename(oldFile: string, newFile: string): void {
    if (oldFile === newFile) return;
    const from = this.resolve(oldFile);
    const to = this.resolve(newFile);
    fs.renameSync(from, to);
  }

  /** 删除（best-effort） */
  remove(file: string): void {
    try {
      fs.unlinkSync(this.resolve(file));
    } catch {
      /* 忽略 */
    }
  }

  /** 目录下全部 `.md` 文件名（跳过 assets 子目录） */
  list(): string[] {
    try {
      return fs
        .readdirSync(this.root())
        .filter((name) => name.endsWith('.md') && fs.statSync(path.join(this.notesRoot, name)).isFile());
    } catch {
      return [];
    }
  }

  /** 校验并解析为绝对路径；非法文件名抛 `sys:noteFileInvalid` */
  private resolve(file: string): string {
    if (!SAFE_FILE.test(file) || file.includes('..')) {
      throw new ValidationError('sys:noteFileInvalid');
    }
    // 确保根目录存在（首次写入时可能尚未创建）
    const root = path.resolve(this.root());
    const abs = path.resolve(path.join(root, file));
    if (!abs.startsWith(root + path.sep)) {
      throw new ValidationError('sys:noteFileInvalid');
    }
    return abs;
  }
}
