import assert from 'node:assert/strict';
import type { Step } from '@workbench/shared';
import { normalizeRuntimeStep } from '../src/engine/step.normalize.js';

function step(patch: Partial<Step>): Step {
  return {
    name: 's',
    type: 'inline',
    command: '',
    shell: 'bash',
    timeout: 60,
    display: 'background',
    onFail: 'abort',
    ...patch,
  };
}

function main(): void {
  // 1) Python 内联代码：保留 inline，runtime 不带 entry
  const py = normalizeRuntimeStep(
    step({ command: 'print("hi")', runtime: { kind: 'python', interpreter: '/py', version: '3.12' } }),
  );
  assert.equal(py.type, 'inline');
  assert.deepEqual(py.runtime, { kind: 'python', interpreter: '/py', version: '3.12' });

  // 2) 空代码报错
  assert.throws(
    () => normalizeRuntimeStep(step({ command: '  ', runtime: { kind: 'node' } })),
    /stepCommandRequired/,
  );

  // 3) Java 片段：无 class 声明可通过
  const snippet = normalizeRuntimeStep(
    step({ command: 'System.out.print("hello world");', runtime: { kind: 'java' } }),
  );
  assert.equal(snippet.type, 'inline');
  assert.equal(snippet.runtime?.entry, undefined);
  assert.equal(snippet.runtime?.entryKind, undefined);

  // 4) Java 完整源码：类名合法可通过
  const full = normalizeRuntimeStep(
    step({ command: 'public class Hello { public static void main(String[] a) {} }', runtime: { kind: 'java' } }),
  );
  assert.equal(full.type, 'inline');

  // 5) Java 类名非法：报 javaClassInvalid
  assert.throws(
    () =>
      normalizeRuntimeStep(
        step({ command: 'public class 中文 { }', runtime: { kind: 'java' } }),
      ),
    /javaClassInvalid/,
  );

  // 6) 语言本地脚本：仍要求 entry，并强制 script-file
  const file = normalizeRuntimeStep(
    step({
      type: 'script-file',
      command: '',
      runtime: { kind: 'python', entry: ' /tmp/a.py ' },
    }),
  );
  assert.equal(file.type, 'script-file');
  assert.equal(file.command, '/tmp/a.py');
  assert.equal(file.runtime?.entry, '/tmp/a.py');

  // 7) preserveVariants：流水线内联脚本保留平台变体
  const withVariants = normalizeRuntimeStep(
    step({
      command: 'print(1)',
      runtime: { kind: 'python' },
      variants: { posix: { command: 'print(2)' } },
    }),
    { preserveVariants: true },
  );
  assert.ok(withVariants.variants?.posix);
  const toolStep = normalizeRuntimeStep(
    step({
      command: 'print(1)',
      runtime: { kind: 'python' },
      variants: { posix: { command: 'print(2)' } },
    }),
  );
  assert.equal(toolStep.variants, undefined);

  console.log('step.normalize.test OK');
}

main();
