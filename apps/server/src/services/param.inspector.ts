import fs from 'node:fs';
import path from 'node:path';
import type { ToolParam } from '@workbench/shared';
import { ValidationError } from '../errors.js';
import { inspectJavaConfig, inspectNodeConfig, inspectPythonAst } from './param.static.js';

export interface InspectResult {
  params: ToolParam[];
  source: 'header' | 'sidecar' | 'python-ast' | 'node-static' | 'java-static' | 'help' | 'none';
}

const COMMENT_PREFIX = /^\s*(?:#|\/\/|;|--)\s*/;
const PARAM_RE = /@param\s+([A-Za-z_][\w-]*)\s*(.*)$/;
const FIXED_RE = /@fixed\s+([A-Za-z_][\w-]*)\s*=\s*(.*)$/;
const MAX_HEADER_LINES = 200;

/** 解析 key=value 片段，支持双引号包住带空格的值 */
function parseTokens(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /(\w+)\s*=\s*("[^"]*"|'[^']*'|[^\s]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

function flagSet(text: string, name: string): boolean {
  return new RegExp(`(?:^|\\s)${name}(?:\\s|$)`, 'i').test(text);
}

/**
 * 只读探测脚本参数声明，绝不执行脚本。
 *
 * 语法（写在脚本头部注释里，bash / python / js / java 通用）：
 *   @param env    required  enum=dev,prod  default=dev  label="运行环境"  desc="部署环境"
 *   @param port   type=number  default=8080
 *   @param token  type=secret  optional
 *   @fixed  log-level=info
 */
export function inspectParamHeader(filePath: string): InspectResult {
  let content: string;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('not a file');
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(stat.size, 64 * 1024));
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    content = buf.subarray(0, read).toString('utf8');
  } catch {
    throw new ValidationError(`sys:scriptReadFailed:{"p1":${JSON.stringify(filePath)}}`);
  }

  const found: ToolParam[] = [];
  const lines = content.split(/\r?\n/).slice(0, MAX_HEADER_LINES);
  for (const line of lines) {
    const stripped = line.replace(COMMENT_PREFIX, '');
    const p = PARAM_RE.exec(stripped);
    if (p) {
      const tok = parseTokens(p[2]);
      const typeRaw = (tok.type ?? (tok.enum ? 'enum' : 'string')).toLowerCase();
      const allowed = ['string', 'number', 'boolean', 'enum', 'path', 'secret'];
      const type = allowed.includes(typeRaw) ? (typeRaw as ToolParam['type']) : 'string';
      const options = (tok.enum ?? tok.options ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      found.push({
        name: p[1],
        label: tok.label ?? tok.desc,
        description: tok.desc,
        type,
        required: flagSet(p[2], 'required') || flagSet(p[2], 'mandatory'),
        mode: 'user',
        ...(tok.default !== undefined ? { default: tok.default } : {}),
        ...(options.length ? { options } : {}),
        ...(type === 'enum' && options.length ? {} : type === 'enum' ? { type: 'string' as const } : {}),
        origin: 'auto',
      });
      continue;
    }
    const f = FIXED_RE.exec(stripped);
    if (f) {
      found.push({
        name: f[1],
        type: 'string',
        required: false,
        mode: 'fixed',
        value: f[2].replace(/^["']|["']$/g, ''),
        inject: 'flag',
        origin: 'auto',
      });
    }
  }
  return { params: found, source: found.length ? 'header' : 'none' };
}

/** 伴生 json → 注释头 → 语言专用静态内省（只读，不执行业务代码） */
export async function inspectParams(filePath: string): Promise<InspectResult> {
  const sidecar = `${filePath}.params.json`;
  if (fs.existsSync(sidecar)) {
    try {
      const data = JSON.parse(fs.readFileSync(sidecar, 'utf8')) as { params?: ToolParam[] };
      if (Array.isArray(data.params)) {
        return {
          params: data.params.map((p) => ({ ...p, origin: p.origin ?? 'auto' })),
          source: 'sidecar',
        };
      }
    } catch {
      /* 伴生文件坏了，回落到注释头 */
    }
  }

  const header = inspectParamHeader(filePath);
  if (header.params.length) return header;

  const lower = filePath.toLowerCase();
  if (lower.endsWith('.py')) {
    const params = await inspectPythonAst(filePath);
    if (params.length) return { params, source: 'python-ast' };
  } else if (/\.(m?js|cjs|ts)$/.test(lower)) {
    const params = inspectNodeConfig(filePath);
    if (params.length) return { params, source: 'node-static' };
  } else if (lower.endsWith('.java')) {
    const params = inspectJavaConfig(filePath);
    if (params.length) return { params, source: 'java-static' };
  }
  return { params: [], source: 'none' };
}

/** 从步骤命令里找到可读取的脚本路径（仅 script-file） */
export function scriptPathOf(command: string, cwd?: string): string {
  const p = path.isAbsolute(command) ? command : path.resolve(cwd ?? process.cwd(), command);
  return p;
}
