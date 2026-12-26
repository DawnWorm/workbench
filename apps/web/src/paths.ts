/**
 * 把选中的绝对路径里的本机 Home 前缀替换为 `${WB_HOME}` 变量。
 *
 * 后端执行时会按「设置 → 运行环境 → 本机 Home」展开 `${WB_HOME}`（见 home.variable.ts），
 * 因此工具/脚本里指向用户目录的路径应保存为变量，避免硬编码 `/Users/xxx`、`C:\Users\xxx`。
 * 未命中 Home（或 Home 未配置）时原样返回，交由用户自行输入。
 */
export function toHomeVariable(picked: string, home: string): string {
  const p = picked.trim();
  const h = home.trim().replace(/[\\/]+$/, '');
  if (!p || !h) return p;

  const pNorm = p.replace(/\\/g, '/');
  const hNorm = h.replace(/\\/g, '/');
  const lowerP = pNorm.toLowerCase();
  const lowerH = hNorm.toLowerCase();

  if (lowerP === lowerH) return '${WB_HOME}';
  if (!lowerP.startsWith(`${lowerH}/`)) return p;

  const restNorm = pNorm.slice(hNorm.length);
  const rest = p.includes('\\') && !p.includes('/') ? restNorm.replace(/\//g, '\\') : restNorm;
  return `\${WB_HOME}${rest}`;
}
