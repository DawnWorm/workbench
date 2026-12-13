import type { Pipeline, PlatformKey, Step } from '@workbeach/shared';

export function platformKey(platform: NodeJS.Platform = process.platform): PlatformKey {
  return platform === 'win32' ? 'win' : 'posix';
}

/**
 * 应用当前平台的步骤变体。
 * 变体只覆盖显式给出的字段，其余沿用主配置；返回值不再带 variants，避免重复套用。
 */
export function applyStepVariant(step: Step, platform: NodeJS.Platform = process.platform): Step {
  const variant = step.variants?.[platformKey(platform)];
  const { variants: _drop, ...base } = step;
  if (!variant) return base;
  const out: Step = { ...base };
  if (variant.command !== undefined) out.command = variant.command;
  if (variant.shell !== undefined) out.shell = variant.shell;
  if (variant.type !== undefined) out.type = variant.type;
  if (variant.cwd !== undefined) out.cwd = variant.cwd;
  if (variant.timeout !== undefined) out.timeout = variant.timeout;
  if (variant.display !== undefined) out.display = variant.display;
  if (variant.onFail !== undefined) out.onFail = variant.onFail;
  if (variant.runtime !== undefined) out.runtime = variant.runtime;
  if (variant.entry !== undefined || variant.entryKind !== undefined) {
    out.runtime = {
      ...(out.runtime ?? { kind: 'shell' }),
      ...(variant.entry !== undefined ? { entry: variant.entry } : {}),
      ...(variant.entryKind !== undefined ? { entryKind: variant.entryKind } : {}),
    };
    if (variant.entry !== undefined) out.command = variant.entry;
  }
  return out;
}

export function applyPipelineVariants(
  pipeline: Pipeline,
  platform: NodeJS.Platform = process.platform,
): Pipeline {
  return {
    steps: (pipeline.steps ?? []).map((s) => applyStepVariant(s, platform)),
  };
}
