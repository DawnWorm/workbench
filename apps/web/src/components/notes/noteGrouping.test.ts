import assert from 'node:assert/strict';
import type { NoteSummary, Notebook } from '@workbench/shared';
import { groupNotesByNotebook, notebookOrderOf } from './noteGrouping';

function note(id: string, patch: Partial<NoteSummary> = {}): NoteSummary {
  return {
    id,
    name: id,
    description: '',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function notebook(id: string, name: string): Notebook {
  return { id, name, createdAt: 1, updatedAt: 1 };
}

// 空笔记本也产出空分组；未归属组仅在存在未归属笔记时出现且排最后
{
  const nbs = [notebook('b1', '工作'), notebook('b2', '生活')];
  const groups = groupNotesByNotebook([note('n1', { notebookId: 'b1' })], nbs);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.items.length), [1, 0]);
  assert.equal(groups[1].label, '生活');

  const withUnassigned = groupNotesByNotebook([note('n2')], nbs);
  assert.equal(withUnassigned.length, 3);
  assert.equal(withUnassigned[2].uncategorized, true);
  assert.equal(withUnassigned[2].key, '__none__');
}

// 组间按 notebookOrder 排序；未列出的按原顺序追加
{
  const nbs = [notebook('b1', 'A'), notebook('b2', 'B')];
  const groups = groupNotesByNotebook([], nbs, ['b2']);
  assert.deepEqual(groups.map((g) => g.key), ['nb:b2', 'nb:b1']);
  assert.deepEqual(notebookOrderOf(groups), ['b2', 'b1']);
}

// 组内置顶优先
{
  const nbs = [notebook('b1', 'A')];
  const groups = groupNotesByNotebook(
    [note('n1', { notebookId: 'b1', sortOrder: 0 }), note('n2', { notebookId: 'b1', pinned: true, sortOrder: 9 })],
    nbs,
  );
  assert.deepEqual(groups[0].items.map((n) => n.id), ['n2', 'n1']);
}

console.log('noteGrouping.test: OK');
