import assert from 'node:assert/strict';
import { parseMarkdownBlocks } from './noteExportBlocks';

// 普通正文仍然解析为标题 / 段落 / 代码 / 列表
const plain = parseMarkdownBlocks('# 标题\n正文一段\n- 列表项\n```sh\necho hi\n```');
assert.deepEqual(plain, [
  { type: 'heading', level: 1, text: '标题' },
  { type: 'paragraph', text: '正文一段' },
  { type: 'list', ordered: false, text: '列表项' },
  { type: 'code', text: 'echo hi' },
]);

// wb-exec 实体注释：注释本身不导出，正文可读描述保留，并在块后追加 exec-entity（导出时补脚本代码）
assert.deepEqual(parseMarkdownBlocks('<!-- wb-exec id=u1 entity=tool:t1 name="发布" -->\n可见正文'), [
  { type: 'paragraph', text: '可见正文' },
  {
    type: 'exec-entity',
    spec: { kind: 'tool', id: 't1', name: '发布', executable: false, collapsed: false },
  },
]);

// wb-exec 纯代码单元（lang）不产生 exec-entity；围栏仍导出为代码块
assert.deepEqual(
  parseMarkdownBlocks('<!-- wb-exec id=u2 condition=platform:any lang=shell -->\n```sh\necho hi\n```'),
  [{ type: 'code', text: 'echo hi' }],
);

// 回归：工具嵌入围栏不再导出为裸 id 代码块，而是标记成 embed 块供异步解析
assert.deepEqual(parseMarkdownBlocks('```wb-tool\nid=t-123\nname=发布前端\n```'), [
  { type: 'embed', spec: { kind: 'tool', id: 't-123', name: '发布前端', executable: false, collapsed: false } },
]);

// 回归：流水线嵌入围栏同样标记成 embed 块
assert.deepEqual(parseMarkdownBlocks('```wb-pipeline\nid=p-9\n```'), [
  { type: 'embed', spec: { kind: 'pipeline', id: 'p-9', name: undefined, executable: false, collapsed: false } },
]);

// 无效嵌入（缺 id/name）退化为代码块，避免吞掉用户内容
assert.deepEqual(parseMarkdownBlocks('```wb-tool\n# 空配置\n```'), [
  { type: 'code', text: '# 空配置' },
]);

// 嵌入本地二次编辑内容：--- 之后作为 content 进入 spec（导出时优先本地内容）
{
  const blocks = parseMarkdownBlocks('```wb-tool\nid=t-123\nname=发布前端\n---\n## 我的本地说明\n\n- 改了一条\n```');
  assert.equal(blocks.length, 1);
  const spec = (blocks[0] as { spec: { id?: string; content?: string } }).spec;
  assert.equal(spec.id, 't-123');
  assert.equal(spec.content, '## 我的本地说明\n\n- 改了一条');
}

console.log('noteExport parse tests passed');

// fork（本地副本）导出物化：按快照导出、不请求来源实体；损坏态输出提示不抛错
void (async () => {
  const g = globalThis as unknown as { localStorage?: unknown };
  if (!g.localStorage) {
    g.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  }
  const { embedBlocks } = await import('./noteExport');
  const snap = {
    v: 1,
    kind: 'tool' as const,
    tool: {
      sourceId: 't-origin',
      name: '部署脚本',
      description: '本地副本说明',
      type: 'command' as const,
      command: {
        start: {
          steps: [
            {
              name: 's1',
              type: 'inline' as const,
              command: 'echo FORK-EXPORT-MARK',
              shell: 'bash' as const,
              timeout: 0,
              display: 'background' as const,
              onFail: 'abort' as const,
            },
          ],
        },
        stop: { steps: [] },
        healthChecks: [],
      },
    },
  };
  const blocks = await embedBlocks({
    kind: 'tool',
    id: 't-origin',
    name: '部署脚本',
    executable: true,
    collapsed: false,
    mode: 'fork',
    unit: 'u1',
    origin: 't-origin',
    originName: '原部署',
    forkedAt: 1,
    snapshot: snap,
  });
  const text = JSON.stringify(blocks);
  assert.ok(text.includes('部署脚本'));
  assert.ok(text.includes('原部署'));
  assert.ok(text.includes('echo FORK-EXPORT-MARK'));
  // 损坏态：输出本地副本损坏提示（标题 + 副本标注 + 损坏说明），不抛错
  const broken = await embedBlocks({
    kind: 'tool',
    id: 't-origin',
    name: '坏副本',
    executable: false,
    collapsed: false,
    mode: 'fork',
    unit: 'u2',
    origin: 't-origin',
    originName: '原部署',
    broken: true,
  });
  assert.equal(broken.length, 3);
  console.log('noteExport fork tests passed');
})();

