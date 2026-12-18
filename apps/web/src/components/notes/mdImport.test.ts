import assert from 'node:assert/strict';
import { convertCodeFencesToExec, countExecBlocks } from './mdImport';

// 支持的语言：自动插入 wb-exec 注释，围栏原样保留
{
  const body = ['# Demo', '', '```python', "print('hi')", '```'].join('\n');
  const { body: out, converted } = convertCodeFencesToExec(body);
  assert.equal(converted, 1);
  assert.match(out, /<!-- wb-exec id=unit-[^\s]+ condition=platform:any lang=python -->/);
  assert.match(out, /```python\nprint\('hi'\)\n```/);
  assert.equal(countExecBlocks(out), 1);
}

// 不支持的语言：不转换
{
  const body = ['```rust', 'fn main() {}', '```'].join('\n');
  const { body: out, converted } = convertCodeFencesToExec(body);
  assert.equal(converted, 0);
  assert.equal(out, body);
}

// 已带 wb-exec 注释 / 指令围栏：不重复转换
{
  const withComment = [
    '<!-- wb-exec id=u1 condition=platform:any lang=js -->',
    '```js',
    'console.log(1)',
    '```',
  ].join('\n');
  assert.equal(convertCodeFencesToExec(withComment).converted, 0);

  const directive = ['```wb-tool', 'id=t1', 'name=Tool', '```'].join('\n');
  assert.equal(convertCodeFencesToExec(directive).converted, 0);
}

// 多语言混合：仅转换可识别的
{
  const body = [
    '```bash',
    'echo hi',
    '```',
    '```go',
    'fmt.Println(1)',
    '```',
    '```java',
    'System.out.println(1);',
    '```',
  ].join('\n');
  const { converted } = convertCodeFencesToExec(body);
  assert.equal(converted, 2);
}

console.log('mdImport.test: OK');
