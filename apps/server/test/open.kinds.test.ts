import assert from 'node:assert/strict';
import type { PipelineStep } from '@workbench/shared';
import {
  createAppKindHandler,
  createBookmarkKindHandler,
  createOpenKindHandler,
} from '../src/pipeline/kinds/open.kinds.js';
import type { KindDeps } from '../src/pipeline/kinds/registry.js';

function step(kind: string, config: Record<string, unknown>): PipelineStep {
  return { id: 'step-1', name: 'S', kind, mode: 'parallel', scripts: [], config };
}

const opened: string[] = [];
let nextOpenResult: { ok: boolean; message: string; needsOpenWith?: boolean; openWithOptions?: { label: string; command: string }[] } = {
  ok: true,
  message: 'sys:opened',
};

const deps = {
  settings: {
    get: () => ({ runtime: { home: { path: '/home' } } }),
  },
  open: {
    openPath: async (path: string, opts?: { openWith?: string }) => {
      opened.push(`${path}|${opts?.openWith ?? ''}`);
      return nextOpenResult;
    },
    openApp: async (appId: string) => {
      opened.push(`app:${appId}`);
      return { ok: true, message: 'sys:opened' };
    },
    openUrl: async (url: string) => {
      opened.push(`url:${url}`);
      return { ok: true, message: 'sys:opened' };
    },
    listOpenWithOptions: async () => [],
    listInstalledApps: async () => [],
  },
} as unknown as KindDeps;

async function main(): Promise<void> {
  const open = createOpenKindHandler();
  const app = createAppKindHandler();
  const bookmark = createBookmarkKindHandler();

  // 1) open(folder) 归一化：清空 scripts、mode=serial、剔除打开方式字段
  const folder = open.normalize(
    step('open', { target: 'folder', path: ' /tmp/demo ', openWith: 'x', openPolicy: 'fail' }),
  );
  assert.deepEqual(folder.config, { target: 'folder', path: '/tmp/demo' });
  assert.deepEqual(folder.scripts, []);
  assert.equal(folder.mode, 'serial');

  // 2) open(file) 归一化：openWith 去空白、历史 auto 归一 ask
  const file = open.normalize(
    step('open', { target: 'file', path: ' /tmp/a.txt ', openWith: '  open -a X ', openPolicy: 'auto' }),
  );
  assert.deepEqual(file.config, {
    target: 'file',
    path: '/tmp/a.txt',
    openWith: 'open -a X',
    openPolicy: 'ask',
  });

  // 3) 必填校验
  assert.throws(() => open.normalize(step('open', { target: 'folder', path: ' ' })), /stepPathRequired/);
  assert.throws(() => app.normalize(step('app', { appId: '  ' })), /stepAppRequired/);
  assert.throws(() => bookmark.normalize(step('bookmark', { url: 'ftp://x' })), /stepUrlInvalid/);
  assert.throws(() => bookmark.normalize(step('bookmark', { url: '' })), /stepUrlRequired/);

  // 4) describe 生成 virtual 条目
  assert.deepEqual(open.describe!(step('open', { target: 'folder', path: '/x' })), [
    { scriptId: 'step-1', label: 'S', virtual: true },
  ]);

  // 5) open(folder) 执行：Home 变量替换
  opened.length = 0;
  nextOpenResult = { ok: true, message: 'sys:opened' };
  const folderActions = await open.resolve(
    step('open', { target: 'folder', path: '{{WB_HOME}}/proj' }),
    deps,
  );
  assert.equal(folderActions.length, 1);
  assert.equal(folderActions[0].scriptId, 'step-1');
  assert.deepEqual(await folderActions[0].run({} as never), { ok: true, error: undefined });
  assert.deepEqual(opened, ['/home/proj|']);

  // 6) open(file) 无默认打开方式 + ask：挂起，选择后恢复
  opened.length = 0;
  nextOpenResult = {
    ok: false,
    message: 'sys:noOpenWith',
    needsOpenWith: true,
    openWithOptions: [{ label: 'TextEdit', command: 'open -a TextEdit' }],
  };
  const askActions = await open.resolve(
    step('open', { target: 'file', path: '/tmp/a.txt', openPolicy: 'ask' }),
    deps,
  );
  const pending = await askActions[0].run({} as never);
  assert.equal(pending.needsInput?.type, 'openWith');
  assert.equal(pending.needsInput?.options.length, 1);
  nextOpenResult = { ok: true, message: 'sys:opened' };
  const resumed = await askActions[0].onInput!('open -a TextEdit', {} as never);
  assert.equal(resumed.ok, true);
  assert.deepEqual(opened, ['/tmp/a.txt|', '/tmp/a.txt|open -a TextEdit']);

  // 7) open(file) 无默认 + fail：直接失败
  nextOpenResult = { ok: false, message: 'sys:noOpenWith', needsOpenWith: true, openWithOptions: [] };
  const failActions = await open.resolve(
    step('open', { target: 'file', path: '/tmp/a.txt', openPolicy: 'fail' }),
    deps,
  );
  const failed = await failActions[0].run({} as never);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'sys:noOpenWith');

  // 8) app / bookmark 执行
  opened.length = 0;
  const appActions = await app.resolve(step('app', { appId: 'com.apple.Safari' }), deps);
  await appActions[0].run({} as never);
  const bmActions = await bookmark.resolve(step('bookmark', { url: 'https://example.com' }), deps);
  await bmActions[0].run({} as never);
  assert.deepEqual(opened, ['app:com.apple.Safari', 'url:https://example.com']);

  console.log('open.kinds.test OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
