import assert from 'node:assert/strict';
import type { NoteColorKey } from '@workbench/shared';
import type { NoteMeta } from '../src/store/store.js';
import { searchNotes, type NoteSearchDoc } from '../src/services/note.search.service.js';

function meta(id: string, patch: Partial<NoteMeta> = {}): NoteMeta {
  return {
    id,
    name: `note-${id}`,
    description: '',
    file: `${id}.md`,
    favorite: false,
    pinned: false,
    sortOrder: 0,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function doc(id: string, patch: Partial<NoteMeta>, body = ''): NoteSearchDoc {
  return { meta: meta(id, patch), body };
}

function main(): void {
  // 仅名称命中（完全相等 100）
  {
    const hits = searchNotes([doc('a', { name: 'Alpha' })], 'alpha');
    assert.equal(hits.length, 1);
    assert.deepEqual(hits[0].matchedFields, ['name']);
    assert.equal(hits[0].score, 100);
  }

  // 名称包含（90）
  {
    const hits = searchNotes([doc('a', { name: 'My Alpha Note' })], 'alpha');
    assert.equal(hits[0].score, 90);
  }

  // 仅描述命中（70）
  {
    const hits = searchNotes([doc('a', { description: 'contains alpha inside' })], 'alpha');
    assert.equal(hits[0].score, 70);
    assert.deepEqual(hits[0].matchedFields, ['description']);
    assert.equal(hits[0].snippet, undefined);
  }

  // 仅正文命中（50）：片段与区间合法
  {
    const body = `${'x'.repeat(60)}alpha${'y'.repeat(60)}`;
    const hits = searchNotes([doc('a', {}, body)], 'alpha');
    assert.equal(hits[0].score, 50);
    assert.deepEqual(hits[0].matchedFields, ['body']);
    const snippet = hits[0].snippet!;
    assert.ok(snippet.text.length <= 160);
    assert.ok(snippet.text.includes('alpha'));
    for (const [start, end] of snippet.ranges) {
      assert.ok(start >= 0 && end <= snippet.text.length && start < end);
    }
  }

  // 三字段同时命中：字段全部列出，得分取最高
  {
    const hits = searchNotes([doc('a', { name: 'alpha', description: 'alpha', }, 'alpha')], 'alpha');
    assert.deepEqual(hits[0].matchedFields, ['name', 'description', 'body']);
    assert.equal(hits[0].score, 100);
  }

  // 大小写不敏感 + 多个命中区间
  {
    const hits = searchNotes([doc('a', {}, 'Alpha alpha ALPHA')], 'alpha');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].snippet!.ranges.length, 3);
  }

  // 颜色筛选：未标识笔记永不被命中
  {
    const docs = [
      doc('a', { color: 'red' as NoteColorKey }),
      doc('b', {}),
      doc('c', { color: 'blue' as NoteColorKey }),
    ];
    const hits = searchNotes(docs, 'note', 'red');
    assert.deepEqual(hits.map((h) => h.note.id), ['a']);
  }

  // 空关键词短路
  {
    assert.deepEqual(searchNotes([doc('a', {}, 'alpha')], '   '), []);
  }

  // 命中上限
  {
    const docs = Array.from({ length: 5 }, (_, i) => doc(String(i), { name: 'alpha' }));
    assert.equal(searchNotes(docs, 'alpha', undefined, 3).length, 3);
  }

  // 派生（fork）围栏内容不参与检索匹配（快照里的命令不污染结果）；引用围栏与正文照常命中
  {
    const snap = {
      v: 1,
      kind: 'tool',
      tool: {
        sourceId: 't-x',
        name: '本地副本',
        type: 'command',
        command: {
          start: {
            steps: [
              { name: 's', type: 'inline', command: 'echo FORKSEARCHMARK', shell: 'bash', timeout: 0, display: 'background', onFail: 'abort' },
            ],
          },
          stop: { steps: [] },
          healthChecks: [],
        },
      },
    };
    const forkBody = [
      '# 笔记',
      '',
      '```wb-tool',
      'id=t-x',
      'name=本地副本',
      'mode=fork',
      'unit=u-s',
      'origin=t-x',
      'originName=本地副本',
      '---',
      JSON.stringify(snap, null, 2),
      '```',
      '',
      '普通正文',
    ].join('\n');
    const docs = [doc('f', { name: 'fork note' }, forkBody)];
    assert.equal(searchNotes(docs, 'FORKSEARCHMARK').length, 0);
    // 普通正文仍可命中
    assert.equal(searchNotes(docs, '普通正文').length, 1);
    assert.equal(searchNotes(docs, '普通正文')[0].matchedFields.includes('body'), true);
  }

  console.log('note.search.test: OK');
}

main();
