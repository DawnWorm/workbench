/**
 * 工具参数记忆：
 * - 按工具保存（wb:tool-params:<toolId>）
 * - 按参数名全局共享（wb:param-values）：同名参数在任意工具记住后，其他工具执行时自动带出
 */
const SHARED_KEY = 'wb:param-values';
const toolKey = (toolId: string) => `wb:tool-params:${toolId}`;

function parse(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'string') result[k] = v;
    }
    return result;
  } catch {
    return {};
  }
}

/** 全局同名参数记忆（最近一次记住的值） */
export function loadSharedParamValues(): Record<string, string> {
  return parse(localStorage.getItem(SHARED_KEY));
}

/**
 * 单个工具的预填值：同名参数以全局记忆为准（最近记住的值优先），
 * 工具独有参数回落到该工具自己的记忆。
 */
export function loadToolParamValues(toolId: string): Record<string, string> {
  return { ...parse(localStorage.getItem(toolKey(toolId))), ...loadSharedParamValues() };
}

/** 勾选「记住本次输入」时保存：同时写入工具记忆与同名参数全局记忆 */
export function saveParamValues(
  toolId: string,
  values: Record<string, string>,
  remember: boolean,
): void {
  if (!remember) return;
  localStorage.setItem(toolKey(toolId), JSON.stringify(values));
  const shared = loadSharedParamValues();
  for (const [name, value] of Object.entries(values)) {
    if (value !== '') shared[name] = value;
  }
  localStorage.setItem(SHARED_KEY, JSON.stringify(shared));
}
