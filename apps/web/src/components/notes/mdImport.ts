import type { ExecLanguage } from '@workbench/shared';

/** 外部 Markdown 导入草稿（仅前端内存，不落库） */
export interface NoteDraft {
  /** 草稿临时标识（前端生成，不落库） */
  draftId: string;
  /** 推导出的名称（用户可改） */
  name: string;
  /** 原始正文（引用尚未重写） */
  body: string;
  /** 所选文件/文件夹中可用的资源：相对路径 → File */
  sourceFiles: Map<string, File>;
  /** 无法收编的引用（缺失/远程） */
  unresolvedRefs: string[];
  /** 导入时是否标记为可执行笔记（含执行块时由用户选择，默认否） */
  executable?: boolean;
}

/** 图片引用正则：![alt](url) / ![alt](url "title") */
const IMAGE_REF = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/** 统一相对引用：去掉 ./ 前缀 */
function normalizeRef(url: string): string {
  let ref = url.trim();
  while (ref.startsWith('./')) ref = ref.slice(2);
  return ref;
}

/** 远程 / data / 绝对路径不参与本地资源收编 */
function isRemoteOrAbsolute(url: string): boolean {
  return (
    /^https?:\/\//i.test(url) ||
    /^data:/i.test(url) ||
    url.startsWith('//') ||
    url.startsWith('/') ||
    /^[A-Za-z]:[\\/]/.test(url)
  );
}

/** 名称推导：首个 H1 → 文件名去扩展名 → 兜底键 */
export function deriveNoteName(body: string, fileName: string, fallback: string): string {
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  if (heading) return heading;
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.md$/i, '').trim();
  return base || fallback;
}

/** 扫描正文中的本地图片引用（去重；跳过远程与绝对路径） */
export function scanLocalImageRefs(body: string): string[] {
  const refs = new Set<string>();
  for (const match of body.matchAll(IMAGE_REF)) {
    const url = match[1];
    if (isRemoteOrAbsolute(url)) continue;
    refs.add(normalizeRef(url));
  }
  return [...refs];
}

/** 把原始引用替换为 assets/<filename>；未提供映射的引用原样保留 */
export function rewriteAssetRefs(body: string, mapping: Map<string, string>): string {
  return body.replace(IMAGE_REF, (whole, url: string) => {
    if (isRemoteOrAbsolute(url)) return whole;
    const filename = mapping.get(normalizeRef(url));
    if (!filename) return whole;
    return whole.replace(url, `assets/${filename}`);
  });
}

/** 围栏语言 → 可执行语言（未命中的语言保持原样，不转换） */
const FENCE_LANG_MAP: Record<string, ExecLanguage> = {
  python: 'python',
  py: 'python',
  python3: 'python',
  js: 'js',
  javascript: 'js',
  node: 'js',
  mjs: 'js',
  cjs: 'js',
  java: 'java',
  shell: 'shell',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  powershell: 'shell',
  ps1: 'shell',
  cmd: 'shell',
};

let execSeq = 0;
function nextExecId(): string {
  execSeq += 1;
  return `unit-${Date.now().toString(36)}-${execSeq.toString(36)}`;
}

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const FENCE_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/;

/**
 * 把带可识别语言的代码围栏自动转换为可执行块：
 * 在围栏前插入 `<!-- wb-exec ... lang=... -->`，围栏原样保留（作为可读正文）。
 * 无对应语言、已是指令围栏（wb-tool / wb-pipeline）或已带 wb-exec 注释的围栏不转换。
 */
export function convertCodeFencesToExec(body: string): { body: string; converted: number } {
  const lines = body.split('\n');
  const out: string[] = [];
  let converted = 0;
  let i = 0;
  while (i < lines.length) {
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open) {
      out.push(lines[i]);
      i += 1;
      continue;
    }
    const marker = open[1];
    const rawLang = (open[2] ?? '').toLowerCase();
    const bodyLines: string[] = [];
    let j = i + 1;
    while (j < lines.length) {
      const close = FENCE_CLOSE.exec(lines[j]);
      if (close && close[1][0] === marker[0] && close[1].length >= marker.length) break;
      bodyLines.push(lines[j]);
      j += 1;
    }
    const lang = FENCE_LANG_MAP[rawLang];
    const isDirective = rawLang === 'wb-tool' || rawLang === 'wb-pipeline';
    const prev = out.length > 0 ? out[out.length - 1] : '';
    const alreadyExec = /^\s*<!--\s*wb-exec\b/.test(prev);
    if (lang && !isDirective && !alreadyExec) {
      out.push(`<!-- wb-exec id=${nextExecId()} condition=platform:any lang=${lang} -->`);
      converted += 1;
    }
    out.push(lines[i]);
    for (const line of bodyLines) out.push(line);
    if (j < lines.length) {
      out.push(lines[j]);
      j += 1;
    }
    i = j;
  }
  return { body: out.join('\n'), converted };
}

/** 统计正文中的执行块数量（wb-exec 注释 + 无注释的 wb-tool / wb-pipeline 围栏） */
export function countExecBlocks(body: string): number {
  const comments = body.match(/<!--\s*wb-exec\b/g)?.length ?? 0;
  const fences =
    body.match(/^\s{0,3}(`{3,}|~{3,})\s*(wb-tool|wb-pipeline)\b/gm)?.length ?? 0;
  return comments + fences;
}
