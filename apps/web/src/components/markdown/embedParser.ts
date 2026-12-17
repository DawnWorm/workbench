/**
 * 增强 Markdown 围栏解析：把 `wb-tool` / `wb-pipeline` 围栏正文解析为嵌入声明。
 * 纯函数，无副作用。
 */

export interface EmbedSpec {
  kind: 'tool' | 'pipeline';
  /** 实体 id（与 name 至少一个；两者都有时以 id 为准） */
  id?: string;
  /** 实体名称（按名称精确匹配） */
  name?: string;
  /** 是否在卡片上提供执行入口 */
  executable: boolean;
  /** 是否默认折叠 */
  collapsed: boolean;
}

const KIND_BY_LANGUAGE: Record<string, EmbedSpec['kind']> = {
  'wb-tool': 'tool',
  'wb-pipeline': 'pipeline',
};

/**
 * 解析嵌入围栏。
 *
 * @param language 围栏语言标识（不含 `language-` 前缀），如 `wb-tool`
 * @param raw 围栏原始正文（键值行，忽略空行与 `#` 注释行）
 * @returns 解析结果；非嵌入语言或 `id` / `name` 均为空时返回 null
 */
export function parseEmbedFence(language: string, raw: string): EmbedSpec | null {
  const kind = KIND_BY_LANGUAGE[language.trim()];
  if (!kind) return null;

  let id = '';
  let name = '';
  let executable = false;
  let collapsed = false;

  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const eq = text.indexOf('=');
    if (eq < 0) continue;
    const key = text.slice(0, eq).trim().toLowerCase();
    const value = text.slice(eq + 1).trim();
    if (key === 'id') id = value;
    else if (key === 'name') name = value;
    else if (key === 'executable') executable = value === 'true';
    else if (key === 'collapsed') collapsed = value === 'true';
  }

  if (!id && !name) return null;
  return { kind, id: id || undefined, name: name || undefined, executable, collapsed };
}
