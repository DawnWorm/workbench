import assert from 'node:assert/strict';
import type { ResolvedRuntime, Settings, Step, Tool } from '@workbench/shared';
import { resolveForTool, resolveRuntime } from '../src/services/runtime.resolver.js';
import { validateParamValues } from '../src/services/param.validator.js';
import { buildLanguageArgs } from '../src/platform/adapter.js';
import { parseHelpOutput } from '../src/services/param.help.js';
import { applyStepVariant } from '../src/engine/step.variant.js';
import { preflightSteps } from '../src/services/shell.preflight.js';
import { normalizeStep } from '../src/engine/step.normalize.js';

const step: Step = {
  name: 'run',
  type: 'script-file',
  command: 'app.py',
  shell: 'bash',
  runtime: { kind: 'node' },
  timeout: 60,
  display: 'background',
  onFail: 'abort',
};

const snapshot: ResolvedRuntime = {
  kind: 'node',
  interpreter: '/tools/local/bin/node',
  vmArgs: ['-X utf8'],
  classpath: [],
  modulePath: [],
  entry: 'app.py',
  env: { FOO: 'local', PYTHONIOENCODING: 'utf-8' },
};

function makeSettings(foo: string): Settings {
  return {
    theme: 'system',
    navPosition: 'left',
    settingsVersion: 1,
    runtime: {
      interpreters: { node: process.execPath },
      env: { node: { FOO: foo, BAR: 'global-only' } },
      vmArgs: { node: ['--max-old-space-size=1024'] },
    },
  };
}

const baseTool = {
  id: 't1',
  name: 'test',
  description: '',
  aliases: [],
  type: 'command',
  command: { start: { steps: [step] }, stop: { steps: [] }, healthChecks: [] },
  createdAt: 0,
  updatedAt: 0,
} as Tool;

async function main(): Promise<void> {
  // 不变量：locked 工具在全局设置变更后解析结果必须完全不变
  const locked: Tool = {
    ...baseTool,
    runtimeOverride: { locked: true, lockedAt: 1, resolved: snapshot },
  };
  const before = await resolveForTool(locked, step, makeSettings('global-before'));
  const after = await resolveForTool(locked, step, makeSettings('global-after'));
  assert.deepEqual(after, before, 'locked 工具的解析结果不应随全局设置变化');
  assert.equal(after.env.FOO, 'local');
  assert.equal(after.env.BAR, undefined, '全局新增的变量不应渗入已锁定工具');
  assert.equal(after.interpreter, '/tools/local/bin/node');

  // 对照组：未锁定工具确实跟随全局
  const unlocked = await resolveForTool(baseTool, step, makeSettings('global-after'));
  assert.equal(unlocked.env.FOO, 'global-after');
  assert.equal(unlocked.env.BAR, 'global-only');
  assert.equal(unlocked.interpreter, process.execPath);

  // 参数校验：必填、枚举、固定值
  const params = [
    { name: 'env', type: 'enum' as const, required: true, mode: 'user' as const, options: ['dev', 'prod'] },
    { name: 'port', type: 'number' as const, required: false, mode: 'user' as const, default: '8080' },
    { name: 'level', type: 'string' as const, required: false, mode: 'fixed' as const, value: 'info' },
  ];
  assert.deepEqual(
    validateParamValues(params, { env: 'prod' }),
    { env: 'prod', port: '8080', level: 'info' },
  );
  assert.throws(() => validateParamValues(params, {}), /paramRequired/);
  assert.throws(() => validateParamValues(params, { env: 'staging' }), /paramEnumInvalid/);

  // Java 四段式顺序：VM 参数在入口前，程序参数在入口后
  const java: ResolvedRuntime = {
    kind: 'java',
    interpreter: '/usr/bin/java',
    vmArgs: ['-Xmx2g', '-Dfoo=bar'],
    classpath: [],
    modulePath: [],
    entry: 'app.jar',
    entryKind: 'jar',
    env: {},
  };
  assert.deepEqual(
    buildLanguageArgs(java, ['--env', 'prod'])?.args,
    ['-Xmx2g', '-Dfoo=bar', '-jar', 'app.jar', '--env', 'prod'],
  );

  // 变量插值：${WB_TOOL_NAME} 展开为工具名
  const withVars = await resolveRuntime({
    settings: {
      ...makeSettings('x'),
      runtime: { ...makeSettings('x').runtime!, commonEnv: { LABEL: 'tool-${WB_TOOL_NAME}' } },
    },
    step,
    vars: { WB_TOOL_NAME: 'Demo' },
  });
  assert.equal(withVars.env.LABEL, 'tool-Demo');

  // TypeScript 入口：Node 内置类型剥离
  const ts: ResolvedRuntime = {
    ...java,
    kind: 'node',
    interpreter: process.execPath,
    vmArgs: [],
    entry: 'app.ts',
  };
  assert.equal(buildLanguageArgs(ts, [])?.args[0], '--experimental-strip-types');

  // --help 输出解析（保守：只在明确写 required 时置真）
  const parsed = parseHelpOutput([
    'Usage: app [options]',
    '  --env <env>       target environment (default: dev) {dev,prod}',
    '  --dry-run         skip writes (flag)',
    '  --token <token>   auth token (required)',
  ].join('\n'));
  assert.equal(parsed[0].type, 'enum');
  assert.equal(parsed[0].default, 'dev');
  assert.deepEqual(parsed[0].options, ['dev', 'prod']);
  assert.equal(parsed[1].type, 'boolean');
  assert.equal(parsed[2].required, true);

  // 平台变体：Windows 用 .ps1，POSIX 保持 .sh；只覆盖显式字段
  const variantStep: Step = {
    ...step,
    command: 'deploy.sh',
    shell: 'bash',
    runtime: { kind: 'shell' },
    variants: {
      win: { command: 'deploy.ps1', shell: 'powershell' },
      posix: { cwd: '/tmp/project' },
    },
  };
  const onWin = applyStepVariant(variantStep, 'win32');
  assert.equal(onWin.command, 'deploy.ps1');
  assert.equal(onWin.shell, 'powershell');
  assert.equal(onWin.variants, undefined);
  const onMac = applyStepVariant(variantStep, 'darwin');
  assert.equal(onMac.command, 'deploy.sh');
  assert.equal(onMac.shell, 'bash');
  assert.equal(onMac.cwd, '/tmp/project');

  // 预检：缺 bash / 缺 PowerShell / POSIX 跑 .bat 都要给出明确错误，而不是 spawn ENOENT
  const none = () => undefined;
  const bashStep: Step = { ...step, type: 'script-file', command: 'run.sh', shell: 'bash', runtime: { kind: 'shell' } };
  assert.equal(preflightSteps([bashStep], 'win32', none), 'sys:needBash');
  assert.equal(preflightSteps([bashStep], 'win32', () => '/bin/bash'), undefined);
  assert.equal(preflightSteps([bashStep], 'darwin', none), undefined);
  const psStep: Step = { ...step, type: 'script-file', command: 'run.ps1', shell: 'powershell', runtime: undefined };
  assert.equal(preflightSteps([psStep], 'darwin', none), 'sys:needPowershell');
  const batStep: Step = { ...step, type: 'script-file', command: 'run.bat', shell: 'cmd', runtime: undefined };
  assert.equal(preflightSteps([batStep], 'darwin', none), 'sys:needWindowsForBatch');

  // 语言内联代码：command 即源码，runtime 不带 entry
  const javaInline: Step = {
    ...step,
    type: 'inline',
    command: 'System.out.print(1);',
    runtime: { kind: 'java' },
  };
  const normalizedInline = normalizeStep(javaInline);
  assert.equal(normalizedInline.command, 'System.out.print(1);');
  assert.equal(normalizedInline.type, 'inline');
  assert.deepEqual(normalizedInline.runtime, { kind: 'java' });

  // 语言本地脚本：入口唯一来源是 runtime.entry，command 同步成它
  const javaFile: Step = {
    ...step,
    type: 'script-file',
    command: 'ignored.sh --old',
    runtime: { kind: 'java', entry: 'app.jar', entryKind: 'jar' },
  };
  const normalizedFile = normalizeStep(javaFile);
  assert.equal(normalizedFile.command, 'app.jar');
  assert.equal(normalizedFile.type, 'script-file');
  assert.deepEqual(normalizedFile.runtime, { kind: 'java', entry: 'app.jar', entryKind: 'jar' });
  assert.throws(
    () => normalizeStep({ ...step, runtime: { kind: 'python' } }),
    /stepEntryRequired/,
  );
  // shell 步骤不动，工具侧环境配置与平台变体一律剔除
  const dirty: Step = {
    ...step,
    command: 'app.py',
    variants: { win: { command: 'app.py' } },
    runtime: {
      kind: 'python',
      entry: 'app.py',
      interpreter: '/nope/python3',
      vmArgs: ['-O'],
      env: { FOO: 'bar' },
    },
  };
  const cleaned = normalizeStep(dirty);
  assert.deepEqual(cleaned.runtime, { kind: 'python', entry: 'app.py', interpreter: '/nope/python3' });
  assert.equal(cleaned.variants, undefined);
  assert.equal(normalizeStep(bashStep).command, 'run.sh');

  console.log('runtime isolation tests passed');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
