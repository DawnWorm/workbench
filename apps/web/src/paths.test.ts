import assert from 'node:assert/strict';
import { toHomeVariable } from './paths';

// POSIX：Home 子目录
assert.equal(toHomeVariable('/Users/raoxb/project/sub', '/Users/raoxb'), '${WB_HOME}/project/sub');
// POSIX：正好选中 Home 本身
assert.equal(toHomeVariable('/Users/raoxb', '/Users/raoxb'), '${WB_HOME}');
// Home 末尾带分隔符
assert.equal(toHomeVariable('/Users/raoxb/work', '/Users/raoxb/'), '${WB_HOME}/work');
// 相似前缀不能误匹配
assert.equal(toHomeVariable('/Users/raoxb2/project', '/Users/raoxb'), '/Users/raoxb2/project');
// Windows：反斜杠
assert.equal(toHomeVariable('C:\\Users\\raoxb\\project', 'C:\\Users\\raoxb'), '${WB_HOME}\\project');
// Windows：大小写不敏感
assert.equal(toHomeVariable('c:\\users\\raoxb\\project', 'C:\\Users\\raoxb'), '${WB_HOME}\\project');
// 混合分隔符
assert.equal(toHomeVariable('C:/Users/raoxb/project', 'C:\\Users\\raoxb'), '${WB_HOME}/project');
assert.equal(toHomeVariable('C:\\Users\\raoxb\\project', 'C:/Users/raoxb'), '${WB_HOME}\\project');
// Home 之外的路径保持原样
assert.equal(toHomeVariable('/opt/app', '/Users/raoxb'), '/opt/app');
// 未配置 Home 或空路径时保持原样
assert.equal(toHomeVariable('/Users/raoxb/project', ''), '/Users/raoxb/project');
assert.equal(toHomeVariable('', '/Users/raoxb'), '');

console.log('paths.test: OK');
