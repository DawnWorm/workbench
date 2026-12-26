/**
 * 笔记执行风险聚合（§10.4 结论）：
 * - 派生（fork）单元取快照 `risk`；引用态工具 / 流水线读取实体 `risk`（失败按低风险）；代码单元低风险；
 * - 未设置风险按 low 处理，仍须确认（确认由调用方 `RiskConfirmHost` 完成）；
 * - 整篇 / 多选按所选单元聚合最高风险确认一次。
 */
import {
  parseNoteExecUnits,
  type ExecPlatform,
  type NoteExecUnit,
  type RiskLevel,
} from '@workbench/shared';
import { embedLoader } from '../markdown/embedLoader';

const rank = (risk: RiskLevel): number => (risk === 'high' ? 2 : risk === 'medium' ? 1 : 0);

/** 单单元风险：派生取快照；引用实体 `risk`；取不到按 low */
export async function resolveNoteUnitRisk(unit: NoteExecUnit): Promise<RiskLevel> {
  if (unit.local) {
    return (unit.local.kind === 'tool' ? unit.local.tool?.risk : unit.local.pipeline?.risk) ?? 'low';
  }
  if ((unit.kind === 'tool' || unit.kind === 'pipeline') && unit.entityId) {
    try {
      const entity = await embedLoader.loadEntityById(unit.kind, unit.entityId);
      return (entity.kind === 'tool' ? entity.tool.risk : entity.pipeline.risk) ?? 'low';
    } catch {
      return 'low';
    }
  }
  return 'low';
}

/** 聚合正文内可执行单元的最高风险（可按 unitId / unitIds 过滤；无匹配时回退整篇首单元） */
export async function resolveNoteExecRisk(
  body: string,
  platform: ExecPlatform,
  filter?: { unitId?: string; unitIds?: string[] } | null,
): Promise<RiskLevel> {
  const selected = parseNoteExecUnits(body ?? '', platform).selected;
  const wanted = filter?.unitId
    ? [filter.unitId]
    : filter?.unitIds && filter.unitIds.length > 0
      ? filter.unitIds
      : null;
  const targets = wanted ? selected.filter((unit) => wanted.includes(unit.id)) : selected;
  const list = targets.length > 0 ? targets : selected.slice(0, 1);
  const risks = await Promise.all(list.map(resolveNoteUnitRisk));
  return risks.reduce<RiskLevel>((max, risk) => (rank(risk) > rank(max) ? risk : max), 'low');
}
