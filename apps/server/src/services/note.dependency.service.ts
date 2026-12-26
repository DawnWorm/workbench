import { v4 as uuid } from 'uuid';
import {
  parseNoteExecVariants,
  replaceEmbedSpec,
  scanEmbedFences,
  type DependencyApplyResult,
  type EmbedSnapshot,
  type DependencyConflict,
  type DependencyResolution,
  type EntityMap,
  type EntityMapEntry,
  type Note,
  type NoteDependencyRef,
  type NoteDependencyUnresolved,
  type NoteTransferDependencies,
  type PipelineDef,
  type PipelineSnapshot,
  type PipelineStep,
  type Tool,
  type ToolSnapshot,
} from '@workbench/shared';
import { Store } from '../store/store.js';
import { AppError, ValidationError } from '../errors.js';
import type { ToolInput, ToolService } from './tool.service.js';
import type { PipelineInput, PipelineService } from './pipeline.service.js';

/** 单条引用候选（合并 exec 变体与嵌入围栏两侧扫描结果） */
interface RefCandidate {
  kind: 'tool' | 'pipeline';
  refBy: 'id' | 'name';
  refValue: string;
  source: 'exec' | 'embed';
}

/** 落库计划（事务外准备，事务内只执行写操作） */
interface WritePlan {
  action: 'create' | 'update' | 'reuse' | 'copy';
  prepared?: Tool | PipelineDef;
}

function dedupeBy<T>(items: T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** name 引用改写：优先同名项（未改名 → 不改写），否则按 copy 命名规则匹配副本 */
function findEntryByOldName(
  map: Record<string, EntityMapEntry>,
  oldName: string,
): EntityMapEntry | undefined {
  const entries = Object.values(map ?? {});
  const exact = entries.find((e) => e.name === oldName);
  if (exact) return exact;
  return entries.find((e) => e.name.startsWith(`${oldName} (`) && e.name.endsWith(')'));
}

/**
 * 笔记转移包的依赖实体收集 / 冲突探测 / 落地 / 正文引用改写。
 *
 * 设计要点（design §5.2）：
 * - id 引用只按 id 查，悬空不回退 name；name 引用按 name 查（本地多命中取首个）；
 * - 流水线展开 `steps[].scripts[].toolId` 传递依赖工具；
 * - 落地分两阶段：事务外异步归一化（复用 ToolService/PipelineService），同步事务内只落库。
 */
export class NoteDependencyService {
  constructor(
    private readonly store: Store,
    private readonly tools: ToolService,
    private readonly pipelines: PipelineService,
  ) {}

  /** 收集笔记引用的工具/流水线快照与未解析引用 */
  collect(notes: Note[]): NoteTransferDependencies {
    const localTools = this.tools.list();
    const localPipelines = this.pipelines.list();
    const toolById = new Map(localTools.map((t) => [t.id, t]));
    const toolByName = new Map<string, Tool>();
    for (const t of localTools) if (!toolByName.has(t.name)) toolByName.set(t.name, t);
    const pipelineById = new Map(localPipelines.map((p) => [p.id, p]));
    const pipelineByName = new Map<string, PipelineDef>();
    for (const p of localPipelines) if (!pipelineByName.has(p.name)) pipelineByName.set(p.name, p);

    const refs: NoteDependencyRef[] = [];
    const refKeys = new Set<string>();
    const toolHits = new Map<string, Tool>();
    const pipelineHits = new Map<string, PipelineDef>();
    const unresolved: NoteDependencyUnresolved[] = [];
    const unresolvedKeys = new Set<string>();

    const addUnresolved = (item: NoteDependencyUnresolved): void => {
      const key = `${item.noteId}\u0000${item.kind}\u0000${item.refBy}\u0000${item.refValue}`;
      if (unresolvedKeys.has(key)) return;
      unresolvedKeys.add(key);
      unresolved.push(item);
    };

    /** 派生快照内 `source='tool'` 脚本的 toolId 仍按引用收集（origin 本身不算依赖） */
    const addSnapshotToolRefs = (
      noteId: string,
      snapshot: EmbedSnapshot,
      source: 'exec' | 'embed',
    ): void => {
      if (snapshot.kind !== 'pipeline' || !snapshot.pipeline) return;
      for (const step of snapshot.pipeline.steps ?? []) {
        for (const script of step.scripts ?? []) {
          if (script.source !== 'tool' || !script.toolId) continue;
          const toolId = script.toolId;
          const refKey = `${noteId}\u0000tool\u0000id\u0000${toolId}`;
          if (!refKeys.has(refKey)) {
            refKeys.add(refKey);
            refs.push({ noteId, kind: 'tool', refBy: 'id', refValue: toolId, source });
          }
          const hit = toolById.get(toolId);
          if (hit) toolHits.set(hit.id, hit);
          else addUnresolved({ noteId, kind: 'tool', refBy: 'id', refValue: toolId, reason: 'not-found' });
        }
      }
    };

    for (const note of notes) {
      const body = typeof note.body === 'string' ? note.body : '';
      const candidates: RefCandidate[] = [];

      for (const variant of parseNoteExecVariants(body).variants) {
        if (variant.kind !== 'tool' && variant.kind !== 'pipeline') continue;
        // 派生（fork）单元：不依赖 origin；快照内 toolId 仍收集
        if (variant.local) {
          addSnapshotToolRefs(note.id, variant.local, 'exec');
          continue;
        }
        const refBy = variant.refBy ?? (variant.entityId ? 'id' : 'name');
        const refValue = refBy === 'id' ? variant.entityId : variant.entityName ?? variant.entityId;
        if (!refValue) continue;
        candidates.push({ kind: variant.kind, refBy, refValue, source: 'exec' });
      }
      for (const block of scanEmbedFences(body)) {
        // 派生（fork）围栏：不依赖 origin；快照内 toolId 仍收集
        if (block.spec.mode === 'fork') {
          if (block.spec.snapshot) addSnapshotToolRefs(note.id, block.spec.snapshot, 'embed');
          continue;
        }
        if (block.spec.id) {
          candidates.push({ kind: block.spec.kind, refBy: 'id', refValue: block.spec.id, source: 'embed' });
        } else if (block.spec.name) {
          candidates.push({ kind: block.spec.kind, refBy: 'name', refValue: block.spec.name, source: 'embed' });
        }
      }

      for (const candidate of candidates) {
        const refKey = `${note.id}\u0000${candidate.kind}\u0000${candidate.refBy}\u0000${candidate.refValue}`;
        if (refKeys.has(refKey)) continue;
        refKeys.add(refKey);
        refs.push({
          noteId: note.id,
          kind: candidate.kind,
          refBy: candidate.refBy,
          refValue: candidate.refValue,
          source: candidate.source,
        });

        if (candidate.kind === 'tool') {
          const hit =
            candidate.refBy === 'id'
              ? toolById.get(candidate.refValue)
              : toolByName.get(candidate.refValue);
          if (hit) {
            toolHits.set(hit.id, hit);
          } else {
            addUnresolved({
              noteId: note.id,
              kind: 'tool',
              refBy: candidate.refBy,
              refValue: candidate.refValue,
              reason: 'not-found',
            });
          }
          continue;
        }

        const hit =
          candidate.refBy === 'id'
            ? pipelineById.get(candidate.refValue)
            : pipelineByName.get(candidate.refValue);
        if (!hit) {
          addUnresolved({
            noteId: note.id,
            kind: 'pipeline',
            refBy: candidate.refBy,
            refValue: candidate.refValue,
            reason: 'not-found',
          });
          continue;
        }
        pipelineHits.set(hit.id, hit);
        // 传递依赖：流水线内引用的工具
        for (const step of hit.steps ?? []) {
          for (const script of step.scripts ?? []) {
            if (script.source !== 'tool' || !script.toolId) continue;
            const toolHit = toolById.get(script.toolId);
            if (toolHit) {
              toolHits.set(toolHit.id, toolHit);
            } else {
              addUnresolved({
                noteId: note.id,
                kind: 'tool',
                refBy: 'id',
                refValue: script.toolId,
                reason: 'not-found',
              });
            }
          }
        }
      }
    }

    return {
      tools: [...toolHits.values()].map((t) => this.toToolSnapshot(t)),
      pipelines: [...pipelineHits.values()].map((p) => this.toPipelineSnapshot(p)),
      refs,
      ...(unresolved.length ? { unresolved } : {}),
    };
  }

  /** 工具快照：剔除 id/时间戳/排序/运行时状态与覆盖，command 仅保留 start/stop/healthChecks/params */
  toToolSnapshot(tool: Tool): ToolSnapshot {
    const snapshot: ToolSnapshot = {
      sourceId: tool.id,
      name: tool.name,
      description: tool.description,
      aliases: tool.aliases,
      type: tool.type,
    };
    if (tool.command) {
      snapshot.command = {
        start: tool.command.start,
        stop: tool.command.stop,
        healthChecks: tool.command.healthChecks,
        params: tool.command.params,
      };
    }
    if (tool.file) snapshot.file = tool.file;
    if (tool.app) snapshot.app = tool.app;
    if (tool.bookmark) snapshot.bookmark = tool.bookmark;
    if (tool.risk) snapshot.risk = tool.risk;
    if (tool.pinned !== undefined) snapshot.pinned = tool.pinned;
    if (tool.favorite !== undefined) snapshot.favorite = tool.favorite;
    if (tool.category) snapshot.category = tool.category;
    return snapshot;
  }

  /** 流水线快照：剔除顶层 id/时间戳/排序，保留 step.id/script.id，仅剔除只读 available */
  toPipelineSnapshot(pipeline: PipelineDef): PipelineSnapshot {
    const snapshot: PipelineSnapshot = {
      sourceId: pipeline.id,
      name: pipeline.name,
      description: pipeline.description,
      steps: (pipeline.steps ?? []).map((step) => ({
        ...step,
        scripts: (step.scripts ?? []).map((script) => {
          const { available: _available, ...rest } = script;
          return rest;
        }),
      })),
    };
    if (pipeline.risk) snapshot.risk = pipeline.risk;
    if (pipeline.pinned !== undefined) snapshot.pinned = pipeline.pinned;
    if (pipeline.favorite !== undefined) snapshot.favorite = pipeline.favorite;
    if (pipeline.category) snapshot.category = pipeline.category;
    return snapshot;
  }

  /** 探测依赖与本地实体的冲突（同 id / 同名 / 两者） */
  detectConflicts(deps: NoteTransferDependencies): DependencyConflict[] {
    const input = this.assertDependencies(deps);
    const localTools = this.tools.list();
    const localPipelines = this.pipelines.list();
    const conflicts: DependencyConflict[] = [];

    for (const snapshot of dedupeBy(input.tools, (s) => s.sourceId)) {
      const byId = localTools.find((t) => t.id === snapshot.sourceId);
      const byName = localTools.find((t) => t.name === snapshot.name);
      if (!byId && !byName) continue;
      const local = byId ?? byName!;
      conflicts.push({
        kind: 'tool',
        sourceId: snapshot.sourceId,
        name: snapshot.name,
        matchedBy: byId && byName ? 'both' : byId ? 'id' : 'name',
        localId: local.id,
        localName: local.name,
      });
    }

    for (const snapshot of dedupeBy(input.pipelines, (s) => s.sourceId)) {
      const byId = localPipelines.find((p) => p.id === snapshot.sourceId);
      const byName = localPipelines.find((p) => p.name === snapshot.name);
      if (!byId && !byName) continue;
      const local = byId ?? byName!;
      conflicts.push({
        kind: 'pipeline',
        sourceId: snapshot.sourceId,
        name: snapshot.name,
        matchedBy: byId && byName ? 'both' : byId ? 'id' : 'name',
        localId: local.id,
        localName: local.name,
      });
    }

    return conflicts;
  }

  /**
   * 落地依赖：事务外异步归一化，同步事务内只写库；任一步失败整体回滚。
   * 无 resolution 的冲突默认 skip（复用本地）；无冲突默认新建。
   */
  async apply(
    deps: NoteTransferDependencies,
    resolutions: DependencyResolution[],
  ): Promise<DependencyApplyResult> {
    const input = this.assertDependencies(deps);
    const resolutionMap = new Map<string, DependencyResolution['strategy']>();
    for (const r of Array.isArray(resolutions) ? resolutions : []) {
      if (!r || (r.kind !== 'tool' && r.kind !== 'pipeline')) continue;
      if (r.strategy !== 'skip' && r.strategy !== 'overwrite' && r.strategy !== 'copy') continue;
      resolutionMap.set(`${r.kind}:${r.sourceId}`, r.strategy);
    }

    try {
      const localTools = this.tools.list();
      const localPipelines = this.pipelines.list();
      const toolTaken = new Set(localTools.map((t) => t.name));
      const pipelineTaken = new Set(localPipelines.map((p) => p.name));

      const entityMap: EntityMap = { tools: {}, pipelines: {} };
      const toolPlans: WritePlan[] = [];
      const pipelinePlans: WritePlan[] = [];

      // ---- 阶段一：事务外异步归一化（先工具，后流水线以便替换 toolId） ----
      for (const snapshot of dedupeBy(input.tools, (s) => s.sourceId)) {
        const byId = localTools.find((t) => t.id === snapshot.sourceId);
        const byName = localTools.find((t) => t.name === snapshot.name);
        const local = byId ?? byName;
        const strategy = resolutionMap.get(`tool:${snapshot.sourceId}`);

        if (local && (!strategy || strategy === 'skip')) {
          entityMap.tools[snapshot.sourceId] = { id: local.id, name: local.name };
          toolPlans.push({ action: 'reuse' });
          continue;
        }
        if (local && strategy === 'overwrite') {
          const prepared = await this.tools.prepareTool(this.toolInputOf(snapshot, snapshot.name), {
            existing: local,
          });
          toolTaken.add(prepared.name);
          entityMap.tools[snapshot.sourceId] = { id: local.id, name: prepared.name };
          toolPlans.push({ action: 'update', prepared });
          continue;
        }
        const isCopy = strategy === 'copy';
        const name = isCopy ? this.uniqueCopyName(snapshot.name, toolTaken) : snapshot.name;
        toolTaken.add(name);
        const prepared = await this.tools.prepareTool(this.toolInputOf(snapshot, name));
        entityMap.tools[snapshot.sourceId] = { id: prepared.id, name: prepared.name };
        toolPlans.push({ action: isCopy ? 'copy' : 'create', prepared });
      }

      for (const snapshot of dedupeBy(input.pipelines, (s) => s.sourceId)) {
        const byId = localPipelines.find((p) => p.id === snapshot.sourceId);
        const byName = localPipelines.find((p) => p.name === snapshot.name);
        const local = byId ?? byName;
        const strategy = resolutionMap.get(`pipeline:${snapshot.sourceId}`);

        if (local && (!strategy || strategy === 'skip')) {
          entityMap.pipelines[snapshot.sourceId] = { id: local.id, name: local.name };
          pipelinePlans.push({ action: 'reuse' });
          continue;
        }
        const isOverwrite = Boolean(local) && strategy === 'overwrite';
        const isCopy = strategy === 'copy';
        const name = isCopy ? this.uniqueCopyName(snapshot.name, pipelineTaken) : snapshot.name;
        pipelineTaken.add(name);
        const steps = this.pipelineStepsOf(snapshot, entityMap, isCopy);
        const prepared = await this.pipelines.preparePipeline(
          {
            name,
            description: snapshot.description ?? '',
            risk: snapshot.risk ?? null,
            pinned: snapshot.pinned,
            favorite: snapshot.favorite,
            category: snapshot.category,
            steps,
          },
          isOverwrite ? { existing: local! } : {},
        );
        entityMap.pipelines[snapshot.sourceId] = { id: prepared.id, name: prepared.name };
        pipelinePlans.push({ action: isOverwrite ? 'update' : isCopy ? 'copy' : 'create', prepared });
      }

      // ---- 阶段二：同步事务落库（先工具后流水线） ----
      const result: DependencyApplyResult = {
        entityMap,
        created: 0,
        updated: 0,
        reused: 0,
        copied: 0,
      };
      this.store.runInTransaction(() => {
        for (const plan of toolPlans) {
          if (plan.action === 'create') {
            this.store.createTool(plan.prepared as Tool);
            result.created += 1;
          } else if (plan.action === 'update') {
            this.store.updateTool(plan.prepared as Tool);
            result.updated += 1;
          } else if (plan.action === 'copy') {
            this.store.createTool(plan.prepared as Tool);
            result.copied += 1;
          } else {
            result.reused += 1;
          }
        }
        for (const plan of pipelinePlans) {
          if (plan.action === 'create') {
            this.store.createPipeline(plan.prepared as PipelineDef);
            result.created += 1;
          } else if (plan.action === 'update') {
            this.store.updatePipeline(plan.prepared as PipelineDef);
            result.updated += 1;
          } else if (plan.action === 'copy') {
            this.store.createPipeline(plan.prepared as PipelineDef);
            result.copied += 1;
          } else {
            result.reused += 1;
          }
        }
      });
      return result;
    } catch (err) {
      throw new AppError(
        'NOTE_IMPORT_DEPENDENCY_FAILED',
        'sys:noteImportDependencyFailed',
        500,
        { reason: (err as Error).message },
      );
    }
  }

  /**
   * 改写笔记正文中的实体引用（仅命中且映射发生变化的片段）：
   * - id 引用：映射项 id 变化时替换为 entry.id；
   * - name 引用：映射项名称变化（copy）时替换为 entry.name；
   * - 无法映射或名称未变 → 原样保留。
   */
  rewriteNoteRefs(body: string, entityMap?: EntityMap | null): string {
    if (!entityMap) return body;
    // 先映射派生快照内引用的工具（JSON 快照里的 script.toolId）；origin 本身不改写
    body = this.rewriteForkSnapshotToolIds(body, entityMap);
    const lines = body.split('\n');
    const edits = new Map<number, string>();

    const replaceMetaValue = (
      rawStart: number,
      rawEnd: number,
      key: 'id' | 'name',
      value: string,
    ): void => {
      for (let idx = rawStart; idx < rawEnd; idx += 1) {
        const line = lines[idx];
        if (line.trim() === '---') break;
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        if (line.slice(0, eq).trim().toLowerCase() !== key) continue;
        edits.set(idx, `${line.slice(0, eq + 1)}${value}`);
        return;
      }
    };

    // 1) 嵌入围栏（含裸 wb-tool / wb-pipeline 围栏的 id / name 引用）
    for (const block of scanEmbedFences(body)) {
      if (block.spec.mode === 'fork') continue; // 派生围栏的 origin 不参与改写
      const map = block.spec.kind === 'tool' ? entityMap.tools : entityMap.pipelines;
      const closed = /^\s{0,3}(`{3,}|~{3,})\s*$/.test(lines[block.endLine] ?? '');
      const rawStart = block.startLine + 1;
      const rawEnd = closed ? block.endLine : block.endLine + 1;
      if (block.spec.id) {
        const entry = map?.[block.spec.id];
        if (entry && entry.id !== block.spec.id) {
          replaceMetaValue(rawStart, rawEnd, 'id', entry.id);
        }
      } else if (block.spec.name) {
        const entry = findEntryByOldName(map ?? {}, block.spec.name);
        if (entry && entry.name !== block.spec.name) {
          replaceMetaValue(rawStart, rawEnd, 'name', entry.name);
        }
      }
    }

    // 2) 注释实体执行单元：`<!-- wb-exec ... entity=<kind>:<id> ... -->`
    for (const variant of parseNoteExecVariants(body).variants) {
      if (variant.kind !== 'tool' && variant.kind !== 'pipeline') continue;
      if (variant.local) continue; // 派生单元不参与引用改写
      if (variant.refBy !== 'id' || !variant.entityId) continue;
      const line = lines[variant.startLine] ?? '';
      if (!/^\s*<!--\s*wb-exec\b/.test(line)) continue; // 裸围栏已由嵌入扫描处理
      const map = variant.kind === 'tool' ? entityMap.tools : entityMap.pipelines;
      const entry = map?.[variant.entityId];
      if (!entry || entry.id === variant.entityId) continue;
      const pattern = new RegExp(`(entity\\s*=\\s*"?${variant.kind}:)${escapeRegExp(variant.entityId)}`);
      if (pattern.test(line)) {
        edits.set(variant.startLine, line.replace(pattern, `$1${entry.id}`));
      }
    }

    if (edits.size === 0) return body;
    const out = [...lines];
    for (const [idx, text] of edits) out[idx] = text;
    return out.join('\n');
  }

  /** 改写派生快照内 `source='tool'` 脚本的 toolId（按 entityMap.tools 映射；无变化原样返回） */
  private rewriteForkSnapshotToolIds(body: string, entityMap: EntityMap): string {
    if (!entityMap.tools) return body;
    let current = body;
    for (let guard = 0; guard < 50; guard += 1) {
      const blocks = scanEmbedFences(current).filter(
        (block) =>
          block.spec.mode === 'fork' &&
          block.spec.snapshot?.kind === 'pipeline' &&
          Boolean(block.spec.snapshot.pipeline),
      );
      let changed = false;
      for (const block of blocks) {
        const snap = block.spec.snapshot!;
        const pipeline = snap.pipeline!;
        let dirty = false;
        const steps = (pipeline.steps ?? []).map((step) => ({
          ...step,
          scripts: (step.scripts ?? []).map((script) => {
            if (script.source !== 'tool' || !script.toolId) return script;
            const mapped = entityMap.tools?.[script.toolId];
            if (mapped && mapped.id && mapped.id !== script.toolId) {
              dirty = true;
              return { ...script, toolId: mapped.id };
            }
            return script;
          }),
        }));
        if (!dirty) continue;
        const nextSpec = {
          ...block.spec,
          snapshot: { ...snap, pipeline: { ...pipeline, steps } },
        };
        current = replaceEmbedSpec(current, block.language, block.raw, nextSpec);
        changed = true;
        break; // 围栏正文已变化，重新扫描
      }
      if (!changed) return current;
    }
    return current;
  }

  // ---------- 内部 ----------

  private assertDependencies(raw: unknown): NoteTransferDependencies {
    const deps = raw as Partial<NoteTransferDependencies> | null | undefined;
    const validTool = (item: unknown): boolean => {
      const snap = item as Partial<ToolSnapshot> | null | undefined;
      return Boolean(snap && typeof snap.sourceId === 'string' && typeof snap.name === 'string');
    };
    const validPipeline = (item: unknown): boolean => {
      const snap = item as Partial<PipelineSnapshot> | null | undefined;
      return Boolean(
        snap &&
          typeof snap.sourceId === 'string' &&
          typeof snap.name === 'string' &&
          Array.isArray(snap.steps),
      );
    };
    if (
      !deps ||
      typeof deps !== 'object' ||
      !Array.isArray(deps.tools) ||
      !Array.isArray(deps.pipelines) ||
      !Array.isArray(deps.refs) ||
      !deps.tools.every(validTool) ||
      !deps.pipelines.every(validPipeline)
    ) {
      throw new ValidationError('sys:noteImportInvalid');
    }
    return deps as NoteTransferDependencies;
  }

  private toolInputOf(snapshot: ToolSnapshot, name: string): ToolInput {
    return {
      name,
      description: snapshot.description ?? '',
      aliases: snapshot.aliases ?? [],
      type: snapshot.type ?? 'command',
      command: snapshot.command,
      file: snapshot.file,
      app: snapshot.app,
      bookmark: snapshot.bookmark,
      risk: snapshot.risk ?? null,
      pinned: snapshot.pinned,
      favorite: snapshot.favorite,
      category: snapshot.category,
      params: snapshot.command?.params,
    };
  }

  /** 流水线步骤：toolId 按 entityMap.tools 替换（未映射保留原值）；copy 时重生成 step/script id */
  private pipelineStepsOf(
    snapshot: PipelineSnapshot,
    entityMap: EntityMap,
    regenerateIds: boolean,
  ): PipelineStep[] {
    return (snapshot.steps ?? []).map((step) => ({
      ...step,
      id: regenerateIds ? uuid() : step.id,
      scripts: (step.scripts ?? []).map((script) => {
        const { available: _available, ...rest } = script;
        const mapped = rest.toolId ? entityMap.tools?.[rest.toolId] : undefined;
        return {
          ...rest,
          id: regenerateIds ? uuid() : rest.id,
          toolId: mapped ? mapped.id : rest.toolId,
        };
      }),
    }));
  }

  private uniqueCopyName(name: string, taken: Set<string>): string {
    let i = 2;
    while (taken.has(`${name} (${i})`)) i += 1;
    const candidate = `${name} (${i})`;
    taken.add(candidate);
    return candidate;
  }
}
