import { v4 as uuid } from 'uuid';
import { NOTE_COLOR_KEYS, type NoteColorKey, type Notebook, type NotebookInput } from '@workbench/shared';
import { Store } from '../store/store.js';
import { NotFoundError, ValidationError } from '../errors.js';

/** 校验颜色键：省略/`null` → undefined；其它值必须在白名单内 */
export function normalizeNoteColor(
  color: NoteColorKey | null | undefined,
): NoteColorKey | undefined {
  if (color === undefined || color === null) return undefined;
  if (!NOTE_COLOR_KEYS.includes(color)) {
    throw new ValidationError('sys:noteColorInvalid');
  }
  return color;
}

/** 笔记本业务逻辑：重名校验、颜色白名单、排序只由 reorder 改 */
export class NotebookService {
  constructor(private readonly store: Store) {}

  list(): Notebook[] {
    return this.store.listNotebooks();
  }

  create(input: NotebookInput): Notebook {
    const name = (input.name ?? '').trim();
    if (!name) throw new ValidationError('sys:notebookNameRequired');
    if (this.store.findNotebookByName(name)) {
      throw new ValidationError('sys:notebookNameDuplicate');
    }
    const color = normalizeNoteColor(input.color);
    const now = Date.now();
    const maxOrder = this.store.listNotebooks().reduce((max, nb) => Math.max(max, nb.sortOrder ?? 0), 0);
    const notebook: Notebook = {
      id: uuid(),
      name,
      sortOrder: maxOrder + 1,
      createdAt: now,
      updatedAt: now,
    };
    if (color) notebook.color = color;
    this.store.createNotebook(notebook);
    return notebook;
  }

  update(id: string, input: Partial<NotebookInput>): Notebook {
    const existing = this.store.getNotebook(id);
    if (!existing) throw new NotFoundError('sys:notebookNotFound');

    let name = existing.name;
    if (input.name !== undefined) {
      name = (input.name ?? '').trim();
      if (!name) throw new ValidationError('sys:notebookNameRequired');
      const duplicate = this.store.findNotebookByName(name);
      if (duplicate && duplicate.id !== id) {
        throw new ValidationError('sys:notebookNameDuplicate');
      }
    }

    const color = input.color === undefined ? existing.color : normalizeNoteColor(input.color);
    const next: Notebook = { ...existing, name, updatedAt: Date.now() };
    if (color) next.color = color;
    else delete next.color;
    this.store.updateNotebook(next);
    return next;
  }

  /** 只删笔记本行，不碰笔记（归属由外键 ON DELETE SET NULL 解除） */
  remove(id: string): void {
    if (!this.store.getNotebook(id)) throw new NotFoundError('sys:notebookNotFound');
    this.store.deleteNotebook(id);
  }

  reorder(order: Record<string, number>): void {
    this.store.reorderNotebooks(order);
  }
}
