import assert from 'node:assert/strict';
import type { InstalledApp, PlatformAdapter } from '../src/platform/adapter.js';
import { OpenService, type OpenTimingEvent } from '../src/services/open.service.js';

function fakeAdapter(name: 'mac' | 'win' | 'linux', apps: InstalledApp[]): PlatformAdapter {
  return {
    name,
    listInstalledApps: async () => apps,
  } as unknown as PlatformAdapter;
}

/** 计数适配器：用于断言缓存命中不重复枚举 */
function countingAdapter(apps: InstalledApp[]) {
  const calls = { options: 0, apps: 0, opened: [] as string[] };
  const adapter = {
    name: 'win' as const,
    listInstalledApps: async () => {
      calls.apps += 1;
      return apps;
    },
    listOpenWithOptions: async () => {
      calls.options += 1;
      return [{ label: 'Notepad', command: 'notepad.exe' }];
    },
    openPath: async (target: string) => {
      calls.opened.push(target);
    },
    openApp: async (appId: string) => {
      calls.opened.push(appId);
    },
  } as unknown as PlatformAdapter;
  return { adapter, calls };
}

async function main(): Promise<void> {
  const apps: InstalledApp[] = [
    { appId: '/Applications/TextEdit.app', name: 'TextEdit', detail: '/Applications/TextEdit.app' },
    { appId: 'C:\\Apps\\demo.exe', name: 'Demo', detail: 'C:\\Apps\\demo.exe' },
  ];

  // mac：open -a "<.app 路径>"
  const mac = new OpenService(fakeAdapter('mac', apps));
  assert.deepEqual(await mac.listAppOpenWithOptions(), [
    { label: 'TextEdit', command: 'open -a "/Applications/TextEdit.app"' },
    { label: 'Demo', command: 'open -a "C:\\Apps\\demo.exe"' },
  ]);

  // win：直接以 exe 路径为命令（打开时追加文件路径）
  const win = new OpenService(fakeAdapter('win', apps));
  assert.deepEqual(await win.listAppOpenWithOptions(), [
    { label: 'TextEdit', command: '"/Applications/TextEdit.app"' },
    { label: 'Demo', command: '"C:\\Apps\\demo.exe"' },
  ]);

  // linux：桌面条目无法表达「指定应用打开文件」，返回空由关联程序候选兜底
  const linux = new OpenService(fakeAdapter('linux', apps));
  assert.deepEqual(await linux.listAppOpenWithOptions(), []);

  // 候选缓存：同扩展名二次查询不重复枚举；peek 不触发枚举
  {
    const { adapter, calls } = countingAdapter(apps);
    const events: OpenTimingEvent[] = [];
    const service = new OpenService(adapter, { timing: (e) => events.push(e) });
    assert.equal(service.peekOpenWithOptions('C:\\a.txt'), undefined);
    assert.equal(calls.options, 0, 'peek 不应触发枚举');
    const first = await service.listOpenWithOptions('C:\\a.txt');
    assert.equal(first.length, 1);
    assert.equal(calls.options, 1);
    await service.listOpenWithOptions('C:\\b.txt');
    assert.equal(calls.options, 1, '同扩展名应命中缓存');
    assert.ok(events.some((e) => e.phase === 'openWith' && e.result === 'cached'));
    assert.equal(service.peekOpenWithOptions('C:\\a.txt')?.length, 1);
  }

  // 已下发集合：未登记不可打开，登记后可打开
  {
    const { adapter, calls } = countingAdapter(apps);
    const service = new OpenService(adapter);
    assert.equal(service.isKnownApp('C:\\Apps\\demo.exe'), false);
    const { apps: listed, cached } = await service.listInstalledAppsWithMeta();
    assert.equal(cached, false);
    assert.equal(listed.length, apps.length);
    assert.equal(service.isKnownApp('C:\\Apps\\demo.exe'), true);
    const second = await service.listInstalledAppsWithMeta();
    assert.equal(second.cached, true);
    assert.equal(calls.apps, 1, '应用列表应命中缓存');
  }

  // openPath：适配器成功即返回 ok；openApp 记录耗时
  {
    const { adapter, calls } = countingAdapter(apps);
    const events: OpenTimingEvent[] = [];
    const service = new OpenService(adapter, { timing: (e) => events.push(e) });
    const res = await service.openPath('C:\\docs\\a.md');
    assert.deepEqual(res, { ok: true, message: 'sys:opened' });
    assert.deepEqual(calls.opened, ['C:\\docs\\a.md']);
    const appRes = await service.openApp('C:\\Apps\\demo.exe');
    assert.equal(appRes.ok, true);
    assert.ok(events.some((e) => e.phase === 'open' && e.result === 'ok'));
    assert.ok(events.some((e) => e.phase === 'app' && e.result === 'ok'));
  }

  console.log('open.service.test OK');
}

void main();
