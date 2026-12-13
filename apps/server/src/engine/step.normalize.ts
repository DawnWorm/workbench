import type { Pipeline, Runtime, Step } from '@workbeach/shared';
import { ValidationError } from '../errors.js';

/**
 * 步骤归一化：模式与脚本同级。
 * - shell：脚本字段就是唯一命令来源
 * - python / node / java：只保留「跑什么程序」——kind + entry（+ Java 的 entryKind）
 * 解释器、VM 参数、环境变量一律不在工具里配置，运行时用本机自动探测 + 系统默认。
 * 平台变体已下线，保存时直接剔除。
 */
export function normalizeStep(step: Step): Step {
  const rest = { ...step };
  delete (rest as Partial<Step>).variants;
  const kind = rest.runtime?.kind ?? 'shell';
  if (kind === 'shell') return { ...rest, runtime: undefined };

  const entry = rest.runtime?.entry?.trim();
  if (!entry) {
    throw new ValidationError(`sys:stepEntryRequired:{"p1":${JSON.stringify(rest.name || '')}}`);
  }
  // 多环境：允许工具为这一步锁定某个本机已安装解释器；env / vmArgs 仍走系统默认
  const runtime: Runtime = { kind, entry };
  if (kind === 'java' && rest.runtime?.entryKind) runtime.entryKind = rest.runtime.entryKind;
  if (rest.runtime?.interpreter) runtime.interpreter = rest.runtime.interpreter;
  if (rest.runtime?.version) runtime.version = rest.runtime.version;
  return { ...rest, type: 'script-file', command: entry, runtime };
}

export function normalizePipeline(pipeline: Pipeline | undefined): Pipeline | undefined {
  if (!pipeline) return pipeline;
  return { ...pipeline, steps: (pipeline.steps ?? []).map(normalizeStep) };
}
