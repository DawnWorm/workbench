import type { AgentImage, ToolKind } from '@workbeach/shared';

/** 把各家工具名归一化为展示大类（只影响图标与模板，不影响语义） */
export function toolKindFor(name: string): ToolKind {
  const n = name.toLowerCase();
  if (n.startsWith('mcp__') || n.startsWith('mcp.') || n.includes(':mcp')) return 'mcp';
  if (n === 'bash' || n === 'shell' || n === 'powershell' || n === 'run_command' || n === 'exec') return 'bash';
  if (n === 'read' || n === 'read_file' || n === 'notebookread' || n === 'cat') return 'read';
  if (n === 'write' || n === 'write_file' || n === 'create_file') return 'write';
  if (n === 'edit' || n === 'multiedit' || n === 'apply_patch' || n === 'str_replace_editor') return 'edit';
  if (n === 'glob' || n === 'grep' || n === 'search' || n === 'codebase_search' || n === 'file_search') return 'search';
  if (n === 'task' || n === 'agent' || n === 'subagent' || n === 'collab_tool_call') return 'task';
  if (n.startsWith('web') || n === 'fetch' || n === 'browser') return 'web';
  return 'other';
}

/** 把 tool_result 的 content 归一化为纯文本 */
export function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content);
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.text === 'string') parts.push(rec.text);
    else if (typeof rec.content === 'string') parts.push(rec.content);
    else if (rec.type === 'image') parts.push('[图片]');
    else parts.push(JSON.stringify(rec));
  }
  return parts.join('\n');
}

/** 单张图片 base64 上限（约 2MB），避免单条事件过大拖垮 WS */
const MAX_IMAGE_BASE64 = 2_000_000;
/** 单条结果最多带回的图片数量 */
const MAX_IMAGES = 6;

/**
 * 从 tool_result 的 content 里提取图片块（base64），供前端直接展示。
 * 形如 { type: 'image', source: { type: 'base64', media_type, data } }。
 */
export function extractImages(content: unknown): AgentImage[] {
  if (!Array.isArray(content)) return [];
  const out: AgentImage[] = [];
  for (const item of content) {
    if (out.length >= MAX_IMAGES) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (rec.type !== 'image') continue;
    const source = rec.source as Record<string, unknown> | undefined;
    const data = typeof source?.data === 'string' ? source.data : undefined;
    if (!data || data.length > MAX_IMAGE_BASE64) continue;
    const mediaType =
      typeof source?.media_type === 'string' ? source.media_type : 'image/png';
    out.push({ mediaType, data });
  }
  return out;
}
