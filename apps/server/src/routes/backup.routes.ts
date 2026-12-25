import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { BackupKind, BackupRecord } from '@workbench/shared';
import type { BackupService } from '../services/backup.service.js';
import type { ToolService, ToolInput } from '../services/tool.service.js';
import type { PipelineService } from '../services/pipeline.service.js';
import type { NoteService } from '../services/note.service.js';
import type { NotebookService } from '../services/notebook.service.js';
import type { ModuleService } from '../services/module.service.js';
import type { SettingsService } from '../services/settings.service.js';
import { ValidationError } from '../errors.js';

export interface BackupRestoreDeps {
  toolService: ToolService;
  pipelineService: PipelineService;
  noteService: NoteService;
  notebookService: NotebookService;
  moduleService: ModuleService;
  settingsService: SettingsService;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * 最近删除 / 删除备份路由。
 * 删除接口统一在删除前调用 BackupService.save()；本路由提供列表与恢复。
 */
/** 按设置中的本机 Home 目录动态缩写展示路径：仅在目录位于 Home 内时缩写为 ~/... */
export function displayDirWithHome(dir: string, home?: string): string {
  if (!home) return dir;
  const homeAbs = path.resolve(home);
  const dirAbs = path.resolve(dir);
  const rel = path.relative(homeAbs, dirAbs);
  if (rel === '') return '~';
  if (rel.startsWith('..') || path.isAbsolute(rel)) return dir;
  return path.join('~', rel);
}

export function registerBackupRoutes(
  app: FastifyInstance,
  backups: BackupService,
  deps: BackupRestoreDeps,
): void {
  app.get('/api/backups', async () => {
    const result = backups.list();
    const home = deps.settingsService.get().runtime?.home?.path?.trim();
    return {
      ...result,
      home: home || undefined,
      displayDir: displayDirWithHome(result.dir, home),
    };
  });

  // 静态段先于 /:file/restore
  app.post<{ Body: BackupRecord }>('/api/backups/restore', async (req) => {
    const record = req.body;
    if (!record || record.version !== 1 || !record.kind || !record.entity) {
      throw new ValidationError('sys:backupInvalid');
    }
    return restoreRecord(record, deps);
  });

  // 批量永久删除：仅允许删除备份目录内的 .json 备份文件
  app.post<{ Body: { files?: string[] } }>('/api/backups/batch-delete', async (req) => {
    const files = req.body?.files;
    if (!Array.isArray(files)) throw new ValidationError('sys:backupInvalid');
    return backups.removeMany(files);
  });

  app.post<{ Params: { file: string } }>('/api/backups/:file/restore', async (req) => {
    const { file, record } = backups.read(req.params.file);
    const restored = await restoreRecord(record, deps);
    // 恢复成功后移除备份，已恢复条目不再出现在「最近删除」列表
    backups.remove(file);
    return restored;
  });
}

/** 按备份快照重新创建实体（新 id；关联若已不存在会自动降级） */
async function restoreRecord(record: BackupRecord, deps: BackupRestoreDeps): Promise<unknown> {
  const e = (record.entity ?? {}) as Record<string, any>;
  const kind: BackupKind = record.kind;

  if (kind === 'tool') {
    const command = e.command as Record<string, any> | undefined;
    return deps.toolService.create({
      name: text(e.name, record.name),
      description: text(e.description),
      aliases: Array.isArray(e.aliases) ? e.aliases : [],
      type: e.type,
      command: command as ToolInput['command'],
      file: e.file,
      app: e.app,
      bookmark: e.bookmark,
      risk: e.risk ?? null,
      pinned: Boolean(e.pinned),
      favorite: Boolean(e.favorite),
      category: e.category,
      params: Array.isArray(command?.params) ? command!.params : [],
      runtimeOverride: e.runtimeOverride
        ? { locked: Boolean(e.runtimeOverride.locked) }
        : undefined,
    });
  }

  if (kind === 'pipeline') {
    return deps.pipelineService.create({
      name: text(e.name, record.name),
      description: text(e.description),
      risk: e.risk ?? null,
      pinned: Boolean(e.pinned),
      favorite: Boolean(e.favorite),
      category: e.category,
      steps: Array.isArray(e.steps) ? e.steps : [],
    });
  }

  if (kind === 'note') {
    const notebookId =
      typeof e.notebookId === 'string' &&
      deps.notebookService.list().some((n) => n.id === e.notebookId)
        ? e.notebookId
        : null;
    return deps.noteService.create({
      name: text(e.name, record.name),
      description: text(e.description),
      body: text(e.body),
      color: e.color ?? null,
      favorite: Boolean(e.favorite),
      pinned: Boolean(e.pinned),
      notebookId,
      executable: Boolean(e.executable),
    });
  }

  if (kind === 'notebook') {
    return deps.notebookService.create({
      name: text(e.name, record.name),
      color: e.color ?? null,
    });
  }

  if (kind === 'module') {
    return deps.moduleService.create({
      name: text(e.name, record.name),
      description: text(e.description),
      aliases: Array.isArray(e.aliases) ? e.aliases : [],
      start: e.start,
      stop: e.stop,
      healthChecks: Array.isArray(e.healthChecks) ? e.healthChecks : [],
      openUrl: e.openUrl,
      pinned: Boolean(e.pinned),
      favorite: Boolean(e.favorite),
      category: e.category,
    });
  }

  throw new ValidationError('sys:backupInvalid');
}
