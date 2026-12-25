import fs from 'node:fs';
import path from 'node:path';
import type {
  BackupBatchDeleteResult,
  BackupKind,
  BackupListResult,
  BackupRecord,
  BackupSummary,
} from '@workbench/shared';
import { NotFoundError, ValidationError } from '../errors.js';

const BACKUP_KINDS: readonly BackupKind[] = ['tool', 'pipeline', 'note', 'notebook', 'module'];

function isBackupKind(value: unknown): value is BackupKind {
  return typeof value === 'string' && (BACKUP_KINDS as readonly string[]).includes(value);
}

/**
 * 删除备份（最近删除）服务。
 *
 * 所有删除路由在真正删除前调用 `save()`，把完整实体快照持久化到 data/backups，
 * 供设置页“最近删除”列表查看与一键恢复；不依赖数据库 schema，不改变既有实体表。
 */
export class BackupService {
  constructor(private readonly dir: string) {}

  /** 备份目录（持久目录，跟随 dataDir） */
  get backupDir(): string {
    return this.dir;
  }

  private ensureDir(): void {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private safePart(value: string): string {
    return value.replace(/[^\w.-]/g, '_').slice(0, 80) || 'unknown';
  }

  /** 删除前写一份不可变快照；写入失败会抛出，由路由中止删除，避免不可恢复 */
  save(kind: BackupKind, entity: { id?: string; name?: string }): {
    file: string;
    record: BackupRecord;
  } {
    if (!isBackupKind(kind)) throw new ValidationError('sys:backupInvalid');
    this.ensureDir();
    const entityId = typeof entity.id === 'string' && entity.id ? entity.id : 'unknown';
    const name = typeof entity.name === 'string' ? entity.name : entityId;
    const deletedAt = Date.now();
    const record: BackupRecord = {
      version: 1,
      kind,
      entityId,
      name,
      deletedAt,
      entity: JSON.parse(JSON.stringify(entity)) as Record<string, unknown>,
    };
    const filename = `${kind}-${this.safePart(entityId)}-${deletedAt}.json`;
    const target = path.join(this.dir, filename);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    return { file: filename, record };
  }

  /** 读取全部合法备份（损坏 / 非备份文件忽略），按删除时间倒序 */
  list(): BackupListResult {
    this.ensureDir();
    const items: BackupSummary[] = [];
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return { items: [], dir: this.dir };
    }
    for (const file of names) {
      if (!file.endsWith('.json')) continue;
      try {
        const target = path.join(this.dir, file);
        const raw = fs.readFileSync(target, 'utf8');
        const record = this.parseRecord(raw);
        const size = fs.statSync(target).size;
        items.push({
          file,
          kind: record.kind,
          entityId: record.entityId,
          name: record.name,
          deletedAt: record.deletedAt,
          size,
        });
      } catch {
        // 单文件损坏不影响列表其他备份
      }
    }
    items.sort((a, b) => b.deletedAt - a.deletedAt || b.file.localeCompare(a.file));
    return { items, dir: this.dir };
  }

  /** 解析备份文件名；只允许目录内 .json，防路径穿越 */
  private resolveName(file: string): { name: string; target: string } {
    const name = typeof file === 'string' ? file.trim() : '';
    if (!name || name !== path.basename(name) || !name.endsWith('.json')) {
      throw new ValidationError('sys:backupInvalid');
    }
    const target = path.resolve(this.dir, name);
    const root = path.resolve(this.dir) + path.sep;
    if (!target.startsWith(root)) throw new ValidationError('sys:backupInvalid');
    return { name, target };
  }

  /** 按文件名读取备份；只允许目录内 .json，防路径穿越 */
  read(file: string): { file: string; record: BackupRecord } {
    const { name, target } = this.resolveName(file);
    if (!fs.existsSync(target)) throw new NotFoundError('sys:backupNotFound');
    const raw = fs.readFileSync(target, 'utf8');
    return { file: name, record: this.parseRecord(raw) };
  }

  /** 恢复成功后移除备份文件（已恢复条目不再出现在最近删除） */
  remove(file: string): void {
    const { target } = this.resolveName(file);
    if (!fs.existsSync(target)) throw new NotFoundError('sys:backupNotFound');
    fs.unlinkSync(target);
  }

  /**
   * 批量永久删除备份文件。
   * 先对去重后的全部文件名做合法性校验（任一非法即抛 sys:backupInvalid，不删除任何文件），
   * 校验通过后逐个删除；已不存在的条目计入 missing，保证重复提交幂等。
   */
  removeMany(files: string[]): BackupBatchDeleteResult {
    if (!Array.isArray(files)) throw new ValidationError('sys:backupInvalid');
    const unique = [...new Set(files)];
    // 先全量校验，保证非法请求不产生部分删除
    const targets = unique.map((file) => this.resolveName(file));
    const missing: string[] = [];
    let deleted = 0;
    for (const { name, target } of targets) {
      if (!fs.existsSync(target)) {
        missing.push(name);
        continue;
      }
      fs.unlinkSync(target);
      deleted += 1;
    }
    return { deleted, missing };
  }

  private parseRecord(raw: string): BackupRecord {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ValidationError('sys:backupInvalid');
    }
    const obj = parsed as Partial<BackupRecord> | null;
    if (
      !obj ||
      obj.version !== 1 ||
      !isBackupKind(obj.kind) ||
      !obj.entity ||
      typeof obj.entity !== 'object'
    ) {
      throw new ValidationError('sys:backupInvalid');
    }
    const entity = obj.entity as Record<string, unknown>;
    return {
      version: 1,
      kind: obj.kind,
      entityId:
        typeof obj.entityId === 'string' && obj.entityId
          ? obj.entityId
          : typeof entity.id === 'string'
            ? entity.id
            : 'unknown',
      name:
        typeof obj.name === 'string' && obj.name
          ? obj.name
          : typeof entity.name === 'string'
            ? entity.name
            : '',
      deletedAt: typeof obj.deletedAt === 'number' && Number.isFinite(obj.deletedAt) ? obj.deletedAt : 0,
      entity,
    };
  }
}
