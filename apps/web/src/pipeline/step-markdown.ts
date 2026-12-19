import type { PipelineStep } from '@workbench/shared';
import { gt } from '../i18n';

/**
 * 流水线步骤描述同步（D12）。
 * 描述中以 `<!-- wb:steps:start -->` / `<!-- wb:steps:end -->` 包裹自动生成的步骤说明块，
 * 每次步骤增删改排后**仅重写标记之间的内容**，标记之外的用户自写内容原样保留。
 * 标记不存在时在末尾追加标记块。
 */
const START = '<!-- wb:steps:start -->';
const END = '<!-- wb:steps:end -->';

/** 渲染前移除自动步骤块的 HTML 注释标记（保留块内 Markdown 内容） */
export function stripStepMarkers(description: string): string {
  return description.replace(/<!--\s*wb:steps:(start|end)\s*-->/g, '');
}

export function syncStepMarkdown(description: string, steps: PipelineStep[]): string {
  const block = renderBlock(steps);
  const startIdx = description.indexOf(START);
  const endIdx = description.indexOf(END);

  if (startIdx >= 0 && endIdx > startIdx) {
    const before = description.slice(0, startIdx + START.length);
    const after = description.slice(endIdx);
    return `${before}\n${block}\n${after}`;
  }

  // 标记不存在：在末尾追加标记块（保留已有内容）
  const trimmed = description.trimEnd();
  const sep = trimmed ? `${trimmed}\n\n` : '';
  return `${sep}${START}\n${block}\n${END}\n`;
}

function stepKindLabel(step: PipelineStep): string {
  const target = (step.config as { target?: string } | undefined)?.target;
  if (step.kind === 'open') {
    return gt(target === 'file' ? 'pipeline.kindOpenFile' : 'pipeline.kindOpenFolder');
  }
  if (step.kind === 'app') return gt('pipeline.kindApp');
  if (step.kind === 'bookmark') return gt('pipeline.kindBookmark');
  return gt('pipeline.kindScript');
}

function renderBlock(steps: PipelineStep[]): string {
  if (!steps || steps.length === 0) return '';
  const lines: string[] = [];
  steps.forEach((step, i) => {
    lines.push(`### ${i + 1}. ${step.name || '—'}`);
    if (step.kind !== 'script') {
      lines.push(`- ${gt('pipelines.stepType')}：${stepKindLabel(step)}`);
      const cfg = (step.config ?? {}) as Record<string, unknown>;
      const detail =
        step.kind === 'open'
          ? cfg.path
          : step.kind === 'app'
            ? cfg.displayName || cfg.appId
            : cfg.url;
      if (typeof detail === 'string' && detail.trim()) {
        lines.push(`- ${gt('pipelines.openPath')}：${detail}`);
      }
      lines.push('');
      return;
    }
    const mode = step.mode === 'parallel' ? gt('pipeline.modeParallel') : gt('pipeline.modeSerial');
    lines.push(`- ${gt('pipeline.modeLabel')}：${mode}`);
    for (const script of step.scripts) {
      const source =
        script.source === 'tool' ? gt('pipeline.scriptFromTool') : gt('pipeline.scriptInline');
      lines.push(`  - ${source}：${script.label || script.id}`);
    }
    lines.push('');
  });
  return lines.join('\n').trimEnd();
}
