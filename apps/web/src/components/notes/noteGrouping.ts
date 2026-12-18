import type { NoteSummary, Notebook } from '@workbench/shared';
import { sortByPinned, type Group } from '../grouping';

/** 未归属分组的固定 key */
export const NO_NOTEBOOK_KEY = '__none__';

/**
 * 按笔记本分组：
 * - 全部笔记本都产出分组（含 0 篇的空组）
 * - 「未归属」组仅在存在未归属笔记时产出，固定排最后
 * - 组内复用置顶优先排序；组间按 notebookOrder 排序，未列出的按首次出现顺序追加
 */
export function groupNotesByNotebook(
  notes: NoteSummary[],
  notebooks: Notebook[],
  notebookOrder: string[] = [],
): Group<NoteSummary>[] {
  const buckets = new Map<string, NoteSummary[]>();
  for (const nb of notebooks) buckets.set(nb.id, []);
  const unassigned: NoteSummary[] = [];
  for (const note of notes) {
    const key = note.notebookId && buckets.has(note.notebookId) ? note.notebookId : '';
    if (key === '') unassigned.push(note);
    else buckets.get(key)!.push(note);
  }

  const ordered = [
    ...notebookOrder.filter((id) => buckets.has(id)),
    ...notebooks.map((nb) => nb.id).filter((id) => !notebookOrder.includes(id)),
  ];

  const groups: Group<NoteSummary>[] = ordered.map((id) => {
    const nb = notebooks.find((n) => n.id === id)!;
    return { key: `nb:${id}`, label: nb.name, items: sortByPinned(buckets.get(id) ?? []) };
  });
  if (unassigned.length > 0) {
    groups.push({
      key: NO_NOTEBOOK_KEY,
      label: '',
      uncategorized: true,
      items: sortByPinned(unassigned),
    });
  }
  return groups;
}

/** 从分组结果提取笔记本顺序（未归属用 '' 表示） */
export function notebookOrderOf(groups: Group<NoteSummary>[]): string[] {
  return groups.map((g) => (g.uncategorized ? '' : g.key.replace(/^nb:/, '')));
}
