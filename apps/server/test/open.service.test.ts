import assert from 'node:assert/strict';
import type { InstalledApp, PlatformAdapter } from '../src/platform/adapter.js';
import { OpenService } from '../src/services/open.service.js';

function fakeAdapter(name: 'mac' | 'win' | 'linux', apps: InstalledApp[]): PlatformAdapter {
  return {
    name,
    listInstalledApps: async () => apps,
  } as unknown as PlatformAdapter;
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

  console.log('open.service.test OK');
}

void main();
