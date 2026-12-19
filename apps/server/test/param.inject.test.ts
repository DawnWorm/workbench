import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Step, ToolParam } from '@workbench/shared';
import { injectParams } from '../src/services/param.inject.js';

const baseStep: Step = {
  name: 's',
  type: 'inline',
  command: 'echo hi',
  shell: 'bash',
  timeout: 60,
  display: 'background',
  onFail: 'abort',
};

const userParam = (name: string, inject: ToolParam['inject'], required = true): ToolParam => ({
  name,
  type: 'string',
  required,
  mode: 'user',
  inject,
});

function main(): void {
  // 1) env 分支
  const env = injectParams({
    steps: [baseStep],
    params: [userParam('A', 'env')],
    values: { A: 'x' },
    firstStepType: 'inline',
  });
  assert.equal(env.env.WB_ARG_A, 'x');
  assert.deepEqual(env.programArgs, []);

  // 2) positional 默认（script-file 未指定 inject → positional）
  const pos = injectParams({
    steps: [{ ...baseStep, type: 'script-file', command: 'a.py' }],
    params: [userParam('A', undefined)],
    values: { A: 'v' },
    firstStepType: 'script-file',
  });
  assert.deepEqual(pos.programArgs, ['v']);

  // 3) flag 分支
  const flag = injectParams({
    steps: [baseStep],
    params: [userParam('A', 'flag')],
    values: { A: 'v' },
    firstStepType: 'inline',
  });
  assert.deepEqual(flag.programArgs, ['--A=v']);

  // 4) template 裸值替换（不加引号）
  const tmpl = injectParams({
    steps: [{ ...baseStep, command: "echo 'BR_{{A}}'" }],
    params: [userParam('A', 'template')],
    values: { A: 'my val' },
    firstStepType: 'inline',
  });
  assert.equal(tmpl.pipeline.steps[0].command, "echo 'BR_my val'");
  assert.ok(!tmpl.pipeline.steps[0].command.includes('"my val"'), '不应自动加引号');

  // 5) 值为空且非必填 → 跳过
  const skip = injectParams({
    steps: [baseStep],
    params: [userParam('A', 'env', false)],
    values: { A: '' },
    firstStepType: 'inline',
  });
  assert.equal(skip.env.WB_ARG_A, undefined);

  // 6) Java @argfile 触发（含空格）
  const java = injectParams({
    steps: [{ ...baseStep, type: 'script-file', command: 'a.java' }],
    params: [userParam('A', 'positional')],
    values: { A: 'has space' },
    firstStepType: 'script-file',
    runtimeKind: 'java',
  });
  assert.ok(java.argDir, 'java 含空格参数应触发 @argfile');
  assert.ok(java.programArgs[0].startsWith('@'), 'programArgs 应替换为 @argfile');
  fs.rmSync(java.argDir!, { recursive: true, force: true });

  // 7) 纯函数：不修改入参对象
  const steps = [{ ...baseStep, command: 'x {{A}}' }];
  const snapshot = JSON.stringify(steps);
  injectParams({
    steps,
    params: [userParam('A', 'template')],
    values: { A: 'y' },
    firstStepType: 'inline',
  });
  assert.equal(JSON.stringify(steps), snapshot, 'injectParams 不应修改入参 steps');

  // 8) mustache 模式：只替换 {{A}}，保留 ${A}（避免破坏 JS 模板字符串）
  const mustache = injectParams({
    steps: [{ ...baseStep, command: 'const s = `{{A}} ${A}`;' }],
    params: [userParam('A', 'template')],
    values: { A: 'v' },
    firstStepType: 'inline',
    templateStyle: 'mustache',
  });
  assert.equal(mustache.pipeline.steps[0].command, 'const s = `v ${A}`;');

  // 9) both 模式：{{A}} 与 ${A} 都替换
  const both = injectParams({
    steps: [{ ...baseStep, command: '{{A}}-${A}' }],
    params: [userParam('A', 'template')],
    values: { A: 'v' },
    firstStepType: 'inline',
  });
  assert.equal(both.pipeline.steps[0].command, 'v-v');

  console.log('param.inject.test OK');
}

main();
