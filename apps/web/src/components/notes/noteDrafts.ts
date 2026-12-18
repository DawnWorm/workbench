import type { NoteColorKey } from '@workbench/shared';

/**
 * 笔记临时草稿（本地 localStorage）：编辑器未保存内容在意外退出后可恢复。
 *
 * 设计要点：
 * - 现有笔记用 noteId 作键，新建笔记统一用 'new'（同一时刻只有一篇新建草稿）；
 * - 仅保存基础信息 + 正文，不含执行配置（执行配置走接口保存）；
 * - 保存成功 / 主动放弃时清除对应草稿。
 */
export interface NoteDraftRecord {
  key: string;
  noteId?: string;
  name: string;
  description: string;
  body: string;
  color?: NoteColorKey;
  favorite: boolean;
  pinned: boolean;
  notebookId: string;
  executable: boolean;
  updatedAt: number;
}

const STORAGE_KEY = 'wb:note-drafts';
export const NEW_DRAFT_KEY = 'new';

function isRecord(value: unknown): value is NoteDraftRecord {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.key === 'string' && typeof v.body === 'string' && typeof v.name === 'string';
}

function readAll(): NoteDraftRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
  } catch {
    return [];
  }
}

function writeAll(list: NoteDraftRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* 存储不可用（隐私模式/超限）时静默忽略，不影响编辑 */
  }
}

/** 全部草稿（按更新时间倒序） */
export function listDrafts(): NoteDraftRecord[] {
  return readAll().sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 读取指定草稿 */
export function getDraft(key: string): NoteDraftRecord | undefined {
  return readAll().find((d) => d.key === key);
}

/** 写入 / 覆盖草稿 */
export function saveDraft(record: NoteDraftRecord): void {
  const list = readAll().filter((d) => d.key !== record.key);
  list.push(record);
  writeAll(list);
}

/** 删除草稿 */
export function removeDraft(key: string): void {
  const list = readAll();
  const next = list.filter((d) => d.key !== key);
  if (next.length !== list.length) writeAll(next);
}
