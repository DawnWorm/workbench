import type { ToolParam } from '@workbench/shared';
import { ValidationError } from '../errors.js';

/**
 * 系统保留变量名：脚本执行时由服务端注入，用户参数不得占用，否则会互相覆盖。
 * WB_HOME = 本机主目录（执行期例外，锁定工具同样读取当前设置）。
 * 其余为执行链既有注入：工具名 / 工作目录 / 模块名 / 参数环境变量前缀。
 */
export const RESERVED_PARAM_NAMES = new Set([
  'WB_HOME',
  'WB_TOOL_NAME',
  'WB_TOOL_CWD',
  'WB_MODULE_NAME',
]);
const isReservedParam = (name: string) =>
  RESERVED_PARAM_NAMES.has(name) || name.startsWith('WB_ARG_');

/** 保存工具时对参数定义做校验，避免非法变量名/枚举污染执行链 */
export function validateParamSchema(params: ToolParam[] | undefined): void {
  if (!params) return;
  if (!Array.isArray(params)) throw new ValidationError('sys:paramsInvalid');
  const seen = new Set<string>();
  for (const p of params) {
    if (!p || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.name ?? '')) {
      throw new ValidationError(`sys:paramNameInvalid:{"p1":${JSON.stringify(p?.name ?? '')}}`);
    }
    if (seen.has(p.name)) throw new ValidationError(`sys:paramDuplicate:{"p1":${JSON.stringify(p.name)}}`);
    if (isReservedParam(p.name)) {
      throw new ValidationError(`sys:paramReserved:{"p1":${JSON.stringify(p.name)}}`);
    }
    seen.add(p.name);
    if (p.type === 'enum' && (!p.options || p.options.length === 0)) {
      throw new ValidationError(`sys:paramEnumEmpty:{"p1":${JSON.stringify(p.name)}}`);
    }
    if (p.pattern) {
      try {
        new RegExp(p.pattern);
      } catch {
        throw new ValidationError(`sys:paramPatternInvalid:{"p1":${JSON.stringify(p.name)}}`);
      }
    }
    if (p.mode === 'fixed' && p.value === undefined) {
      throw new ValidationError(`sys:paramFixedMissing:{"p1":${JSON.stringify(p.name)}}`);
    }
  }
}

/**
 * 服务端二次校验：绝不信任前端传来的值。
 * 返回所有参数的最终字符串值（含 fixed），供注入使用。
 */
export function validateParamValues(
  params: ToolParam[] | undefined,
  input: Record<string, unknown> | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!params) return result;
  const raw = input ?? {};

  for (const p of params) {
    if (isReservedParam(p.name)) {
      throw new ValidationError(`sys:paramReserved:{"p1":${JSON.stringify(p.name)}}`);
    }
    if (p.mode === 'fixed') {
      result[p.name] = p.value ?? '';
      continue;
    }

    let value: unknown = raw[p.name];
    if (value === undefined || value === null || value === '') {
      if (p.type === 'boolean') {
        result[p.name] = 'false';
        continue;
      }
      if (p.required) {
        throw new ValidationError(`sys:paramRequired:{"p1":${JSON.stringify(p.name)}}`);
      }
      result[p.name] = p.default ?? '';
      continue;
    }

    if (p.type === 'boolean') {
      result[p.name] = value === true || value === 'true' || value === '1' ? 'true' : 'false';
      continue;
    }

    const str = String(value);
    if (p.type === 'enum' && p.options && !p.options.includes(str)) {
      throw new ValidationError(
        `sys:paramEnumInvalid:{"p1":${JSON.stringify(p.name)},"p2":${JSON.stringify(str)}}`,
      );
    }
    if (p.type === 'number') {
      const num = Number(str);
      if (!Number.isFinite(num)) {
        throw new ValidationError(`sys:paramNumberInvalid:{"p1":${JSON.stringify(p.name)}}`);
      }
      if (p.min !== undefined && num < p.min) {
        throw new ValidationError(`sys:paramTooSmall:{"p1":${JSON.stringify(p.name)}}`);
      }
      if (p.max !== undefined && num > p.max) {
        throw new ValidationError(`sys:paramTooLarge:{"p1":${JSON.stringify(p.name)}}`);
      }
    }
    if (p.pattern && !new RegExp(p.pattern).test(str)) {
      throw new ValidationError(`sys:paramPatternMismatch:{"p1":${JSON.stringify(p.name)}}`);
    }
    result[p.name] = str;
  }
  return result;
}
