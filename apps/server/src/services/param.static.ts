import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ToolParam } from '@workbench/shared';
import { detectInterpreter } from './runtime.detector.js';

const execFileP = promisify(execFile);

/** 用 Python AST 静态解析 argparse / click / typer，不导入用户模块、不执行业务代码 */
const PY_AST = String.raw`
import ast, json, sys
src = open(sys.argv[1], encoding='utf-8').read()
tree = ast.parse(src)
out = []
def lit(node):
    try:
        return ast.literal_eval(node)
    except Exception:
        return ast.unparse(node)
for node in ast.walk(tree):
    if not isinstance(node, ast.Call):
        continue
    f = node.func
    name = f.attr if isinstance(f, ast.Attribute) else (f.id if isinstance(f, ast.Name) else '')
    if name not in ('add_argument', 'option', 'argument'):
        continue
    args = [lit(a) for a in node.args]
    kw = {}
    for k in node.keywords:
        if k.arg is None:
            continue
        v = k.value
        if isinstance(v, ast.Call) and getattr(v.func, 'attr', '') == 'Choice' and v.args:
            kw['choices'] = lit(v.args[0])
        else:
            kw[k.arg] = lit(v)
    flags = [a for a in args if isinstance(a, str) and a.startswith('-')]
    raw_name = flags[0].lstrip('-').replace('-', '_') if flags else (args[0] if args else None)
    if not raw_name or not isinstance(raw_name, str):
        continue
    typ = 'boolean' if kw.get('action') == 'store_true' else ('enum' if kw.get('choices') else ('number' if str(kw.get('type', '')) in ('int', 'float', "<class 'int'>", "<class 'float'>") else 'string'))
    item = {
        'name': raw_name.replace('-', '_'),
        'label': kw.get('help', ''),
        'type': typ,
        'required': bool(kw.get('required', False)),
        'mode': 'user',
        'inject': 'flag' if flags else 'positional',
        'origin': 'auto',
    }
    if kw.get('choices'):
        item['options'] = [str(x) for x in kw['choices']]
    d = kw.get('default')
    if d is not None and not isinstance(d, bool):
        item['default'] = str(d)
    out.append(item)
print(json.dumps(out, ensure_ascii=False))
`;

function cleanName(s: string): string {
  return s.replace(/^[-]+/, '').replace(/[^A-Za-z0-9_]/g, '_');
}

/** 从 "-e, --env <env>" 里取长选项名，退回到短选项 */
function nameFromFlags(raw: string): string {
  return cleanName(/--([A-Za-z][\w-]*)/.exec(raw)?.[1] ?? /-(-?[A-Za-z])/.exec(raw)?.[1] ?? raw);
}

function parseList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
}

/** commander / yargs / util.parseArgs 的轻量静态扫描，不执行脚本 */
export function inspectNodeConfig(filePath: string): ToolParam[] {
  const text = fs.readFileSync(filePath, 'utf8');
  const out: ToolParam[] = [];
  const seen = new Set<string>();

  for (const line of text.split(/\r?\n/)) {
    const cmd = /\.((?:required)?[Oo]ption)\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*(?:,\s*['"]([^'"]+)['"])?/.exec(line);
    if (cmd) {
      const name = nameFromFlags(cmd[2]);
      if (name && !seen.has(name)) {
        seen.add(name);
        const choices = /\.choices\(\s*\[([^\]]+)\]/.exec(line)?.[1];
        out.push({
          name,
          label: cmd[3] || undefined,
          type: choices ? 'enum' : 'string',
          required: cmd[1].startsWith('required') || cmd[1] === 'requiredOption',
          mode: 'user',
          inject: 'flag',
          origin: 'auto',
          ...(cmd[4] ? { default: cmd[4] } : {}),
          ...(choices ? { options: parseList(choices) } : {}),
        });
      }
      continue;
    }
    const yargs = /\.option\(\s*['"]([^'"]+)['"]\s*,\s*\{([^}]*)\}/.exec(line);
    if (yargs) {
      const name = cleanName(yargs[1]);
      if (name && !seen.has(name)) {
        seen.add(name);
        const body = yargs[2];
        const def = /default:\s*['"]([^'"]+)['"]/.exec(body)?.[1];
        const choices = /choices:\s*\[([^\]]+)\]/.exec(body)?.[1];
        const required = /demandOption:\s*true/.test(body);
        const desc = /describe:\s*['"]([^'"]+)['"]/.exec(body)?.[1];
        out.push({
          name,
          label: desc,
          type: choices ? 'enum' : 'string',
          required,
          mode: 'user',
          inject: 'flag',
          origin: 'auto',
          ...(def ? { default: def } : {}),
          ...(choices ? { options: parseList(choices) } : {}),
        });
      }
    }
  }
  return out;
}

/** picocli @Option / commons-cli Option.builder 的轻量静态扫描 */
export function inspectJavaConfig(filePath: string): ToolParam[] {
  const text = fs.readFileSync(filePath, 'utf8');
  const out: ToolParam[] = [];
  const seen = new Set<string>();
  const anno = /@Option\s*\(([\s\S]{0,400}?)\)/g;
  let m: RegExpExecArray | null;
  while ((m = anno.exec(text)) !== null) {
    const body = m[1];
    const names = /names\s*=\s*\{([^}]+)\}/.exec(body)?.[1];
    const long = names ? parseList(names).find((x) => x.startsWith('--')) : undefined;
    const name = cleanName(long ?? parseList(names ?? '')[0] ?? '');
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const def = /defaultValue\s*=\s*"([^"]*)"/.exec(body)?.[1];
    const desc = /description\s*=\s*"([^"]*)"/.exec(body)?.[1];
    out.push({
      name,
      label: desc,
      type: 'string',
      required: /required\s*=\s*true/.test(body),
      mode: 'user',
      inject: 'flag',
      origin: 'auto',
      ...(def ? { default: def } : {}),
    });
  }
  const builder = /Option\.builder\(\s*"([^"]+)"\s*\)([\s\S]{0,200}?);/g;
  while ((m = builder.exec(text)) !== null) {
    const name = cleanName(m[1]);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      type: 'string',
      required: /\.required\(\)/.test(m[2]),
      mode: 'user',
      inject: 'flag',
      origin: 'auto',
    });
  }
  return out;
}

/** Python AST：通过本机 python 解释器静态解析，失败返回空数组 */
export async function inspectPythonAst(filePath: string): Promise<ToolParam[]> {
  const detected = await detectInterpreter('python', { scriptPath: filePath });
  if (!detected) return [];
  try {
    const { stdout } = await execFileP(detected.path, ['-c', PY_AST, filePath], {
      timeout: 5000,
      windowsHide: true,
    });
    const parsed = JSON.parse(stdout.trim()) as ToolParam[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
