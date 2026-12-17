import assert from 'node:assert/strict';
import type { PipelineDef, Tool } from '@workbench/shared';
import type { EmbedApi } from './embedLoader';

// embedLoader 默认实例会经 api client 加载 i18n，而 i18n 模块级读取 localStorage；
// Node 环境先补最小桩，再动态导入，保证模块可加载。
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, v);
  },
  removeItem: (k: string) => {
    store.delete(k);
  },
  clear: () => store.clear(),
  key: () => null,
  length: 0,
};
if (!(globalThis as unknown as { navigator?: unknown }).navigator) {
  (globalThis as unknown as { navigator: unknown }).navigator = { language: 'zh-CN' };
}

const { createEmbedLoader, isNotFoundError } = await import('./embedLoader');

function makeTool(id: string, name: string, sortOrder?: number): Tool {
  return {
    id,
    name,
    description: '',
    aliases: [],
    type: 'command',
    sortOrder,
    createdAt: 0,
    updatedAt: 0,
  } as Tool;
}

function makePipeline(id: string, name: string, sortOrder?: number): PipelineDef {
  return {
    id,
    name,
    description: '',
    steps: [],
    sortOrder,
    createdAt: 0,
    updatedAt: 0,
  } as PipelineDef;
}

function fakeApi(tools: Tool[], pipelines: PipelineDef[]) {
  const calls = { getTool: 0, getPipeline: 0, listTools: 0, listPipelines: 0 };
  const api: EmbedApi = {
    getTool: async (id) => {
      calls.getTool++;
      const hit = tools.find((t) => t.id === id);
      if (!hit) throw notFound();
      return hit;
    },
    getPipeline: async (id) => {
      calls.getPipeline++;
      const hit = pipelines.find((p) => p.id === id);
      if (!hit) throw notFound();
      return hit;
    },
    listTools: async () => {
      calls.listTools++;
      return tools;
    },
    listPipelines: async () => {
      calls.listPipelines++;
      return pipelines;
    },
  };
  return { api, calls };
}

function notFound(): Error {
  const err = new Error('not found') as Error & { status?: number };
  err.status = 404;
  return err;
}

async function main() {
  // 详情缓存：同 id 并发只请求一次
  {
    const { api, calls } = fakeApi([makeTool('t1', 'A')], []);
    const loader = createEmbedLoader(api);
    const [a, b] = await Promise.all([
      loader.loadEntityById('tool', 't1'),
      loader.loadEntityById('tool', 't1'),
    ]);
    assert.equal(calls.getTool, 1, '并发同 id 应复用同一 Promise');
    assert.equal(a.kind, 'tool');
    assert.equal(b.kind, 'tool');
    await loader.loadEntityById('tool', 't1');
    assert.equal(calls.getTool, 1, '重复加载应命中缓存');
  }

  // 名称匹配：列表只请求一次，精确匹配
  {
    const { api, calls } = fakeApi([makeTool('t1', 'A'), makeTool('t2', 'B')], []);
    const loader = createEmbedLoader(api);
    const first = await loader.loadEntityByName('tool', 'B');
    const second = await loader.loadEntityByName('tool', 'B');
    assert.equal(calls.listTools, 1, '列表结果应缓存');
    assert.equal(first?.kind === 'tool' ? first.tool.id : '', 't2');
    assert.equal(second?.ambiguous, false);
  }

  // 无命中 → null
  {
    const { api } = fakeApi([makeTool('t1', 'A')], []);
    const loader = createEmbedLoader(api);
    assert.equal(await loader.loadEntityByName('tool', '不存在'), null);
    assert.equal(await loader.loadEntityByName('pipeline', '不存在'), null);
  }

  // 重名：取 sortOrder 最小者并标记 ambiguous
  {
    const { api } = fakeApi(
      [makeTool('t1', '同名', 5), makeTool('t2', '同名', 2), makeTool('t3', '同名', 9)],
      [],
    );
    const loader = createEmbedLoader(api);
    const result = await loader.loadEntityByName('tool', '同名');
    assert.equal(result?.kind === 'tool' ? result.tool.id : '', 't2');
    assert.equal(result?.ambiguous, true);
  }

  // 失败后清缓存，再次调用重新请求
  {
    let fail = true;
    let getToolCalls = 0;
    const api: EmbedApi = {
      getTool: async () => {
        getToolCalls++;
        if (fail) {
          const err = new Error('boom') as Error & { status?: number };
          err.status = 500;
          throw err;
        }
        return makeTool('t1', 'A');
      },
      getPipeline: async () => {
        throw notFound();
      },
      listTools: async () => [],
      listPipelines: async () => [],
    };
    const loader = createEmbedLoader(api);
    await assert.rejects(() => loader.loadEntityById('tool', 't1'));
    fail = false;
    const retried = await loader.loadEntityById('tool', 't1');
    assert.equal(retried.kind, 'tool');
    assert.equal(getToolCalls, 2, '失败应清缓存以允许重试');
  }

  // 404 识别
  {
    assert.equal(isNotFoundError(notFound()), true);
    assert.equal(isNotFoundError(new Error('x')), false);
    assert.equal(isNotFoundError(null), false);
  }

  console.log('embedLoader.test: OK');
}

await main();
