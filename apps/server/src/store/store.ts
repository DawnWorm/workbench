import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Module,
  Tool,
  Settings,
  AgentUsageSummary,
  AgentSessionSummary,
  PipelineDef,
  PipelineRun,
  PipelineStepRun,
  Notebook,
  Note,
  NoteColorKey,
  NoteAssetKind,
  NoteExecConfig,
  NoteExecRunSummary,
  NoteExecRunDetail,
} from '@workbench/shared';
import type { UsageRow } from '../agents/usage/types.js';

/** 笔记元数据（Store 内部类型：元数据 + 正文文件名，不含正文） */
export type NoteMeta = Omit<Note, 'body' | 'bodyMissing'> & {
  file: string;
  /** 执行配置（exec_config JSON 解析结果；损坏时为 undefined） */
  execConfig?: NoteExecConfig;
};

/** 执行会话行（note_exec_runs） */
export interface NoteExecRunRow {
  id: string;
  noteId: string;
  noteName: string;
  mode: 'all' | 'single';
  status: string;
  onFail: 'abort' | 'continue';
  platform: string;
  startedAt: number;
  endedAt?: number;
  error?: string;
}

/** 执行单元日志行（note_exec_unit_runs） */
export interface NoteExecUnitRunRow {
  id: string;
  runId: string;
  unitId: string;
  kind: string;
  label: string;
  language?: string;
  entityId?: string;
  status: string;
  exitCode?: number | null;
  error?: string;
  output: string;
  truncated?: boolean;
  startedAt?: number;
  endedAt?: number;
}

/** exec_config JSON 容错解析：损坏时返回 undefined 并告警，不阻断读取 */
function parseExecConfig(raw: unknown): NoteExecConfig | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return undefined;
    return parsed as NoteExecConfig;
  } catch {
    console.warn('[store] exec_config JSON 解析失败，按未配置处理');
    return undefined;
  }
}

/** 笔记资源登记行（图片 / 附件） */
export interface NoteAsset {
  id: string;
  noteId: string;
  /** 落盘名（恒 ASCII） */
  filename: string;
  /** 原始文件名（可含非 ASCII；空值回退 filename） */
  originalName: string;
  mime: string;
  size: number;
  /** 资源类别（图片 / 通用附件） */
  kind: NoteAssetKind;
  createdAt: number;
}

/**
 * SQLite 持久化层。
 * 表：modules / tools / settings（pipelines 与 steps 以 JSON 内嵌存储，简化初版）。
 */
export class Store {
  private db: Database.Database;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'workbench.db');
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
  }

  /** 同步事务：fn 内只允许同步写库调用；抛错整体回滚 */
  runInTransaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS modules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        aliases TEXT NOT NULL DEFAULT '[]',
        start_pipeline TEXT NOT NULL DEFAULT '{"steps":[]}',
        stop_pipeline TEXT NOT NULL DEFAULT '{"steps":[]}',
        health_checks TEXT NOT NULL DEFAULT '[]',
        open_url TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tools (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        aliases TEXT NOT NULL DEFAULT '[]',
        type TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      -- 用量明细（每轮一行；token/费用缺失写 NULL，不写 0）
      CREATE TABLE IF NOT EXISTS agent_usage (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        turn INTEGER NOT NULL DEFAULT 1,
        agent_id TEXT NOT NULL,
        model TEXT,
        model_reported TEXT,
        permission_mode TEXT,
        cli_version TEXT,
        project TEXT,
        mode TEXT NOT NULL DEFAULT 'chat',
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        duration_ms INTEGER,
        api_duration_ms INTEGER,
        ttft_ms INTEGER,
        num_turns INTEGER,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cache_read_tokens INTEGER,
        cache_creation_tokens INTEGER,
        reasoning_tokens INTEGER,
        cost_usd REAL,
        credits REAL,
        cost_basis TEXT,
        usage_source TEXT NOT NULL,
        tool_calls INTEGER NOT NULL DEFAULT 0,
        command_calls INTEGER NOT NULL DEFAULT 0,
        command_failures INTEGER NOT NULL DEFAULT 0,
        file_changes INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0,
        env_summary TEXT,
        raw_usage TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_usage_time ON agent_usage(started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_usage_agent ON agent_usage(agent_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_usage_session ON agent_usage(session_id, turn);

      -- 日聚合（仪表盘主查询；增量 upsert，不做大表 GROUP BY）
      CREATE TABLE IF NOT EXISTS agent_usage_daily (
        date TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        project TEXT NOT NULL DEFAULT '',
        turns INTEGER NOT NULL DEFAULT 0,
        ok_turns INTEGER NOT NULL DEFAULT 0,
        error_turns INTEGER NOT NULL DEFAULT 0,
        cancelled_turns INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cache_read_tokens INTEGER,
        cache_creation_tokens INTEGER,
        reasoning_tokens INTEGER,
        cost_usd REAL,
        credits REAL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        tool_calls INTEGER NOT NULL DEFAULT 0,
        command_calls INTEGER NOT NULL DEFAULT 0,
        command_failures INTEGER NOT NULL DEFAULT 0,
        file_changes INTEGER NOT NULL DEFAULT 0,
        usage_reported_turns INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (date, agent_id, model, project)
      );

      -- 会话索引（只放小字段；消息内容在每会话独立库文件里，列表页永不 JOIN 大字段）
      CREATE TABLE IF NOT EXISTS agent_sessions (
        id              TEXT PRIMARY KEY,
        agent_id        TEXT NOT NULL,
        title           TEXT NOT NULL,
        preview         TEXT NOT NULL DEFAULT '',
        cwd             TEXT,
        model           TEXT,
        permission_mode TEXT,
        cli_session_id  TEXT,
        message_count   INTEGER NOT NULL DEFAULT 0,
        bytes           INTEGER NOT NULL DEFAULT 0,
        status          TEXT NOT NULL DEFAULT 'active',
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_sessions_updated ON agent_sessions(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_sessions_agent ON agent_sessions(agent_id, updated_at DESC);

      -- 流水线定义（steps 以 JSON 内嵌存储，与 tools.payload 同构）
      CREATE TABLE IF NOT EXISTS pipelines (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        risk TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        favorite INTEGER NOT NULL DEFAULT 0,
        category TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        steps TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      -- 流水线执行记录汇总（只放小字段；脚本日志落独立文件，DB 只存路径）
      CREATE TABLE IF NOT EXISTS pipeline_runs (
        id TEXT PRIMARY KEY,
        pipeline_id TEXT NOT NULL,
        pipeline_name TEXT,
        status TEXT NOT NULL,
        current_step_index INTEGER NOT NULL DEFAULT 0,
        total_steps INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pipeline_runs_pipeline ON pipeline_runs(pipeline_id, started_at DESC);

      -- 步骤/脚本执行明细（scripts 以 JSON 内嵌脚本级状态）
      CREATE TABLE IF NOT EXISTS pipeline_run_steps (
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        step_name TEXT,
        kind TEXT,
        status TEXT NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        exit_code INTEGER,
        error TEXT,
        log_path TEXT,
        scripts TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (run_id, step_id)
      );
      CREATE INDEX IF NOT EXISTS idx_pipeline_run_steps_run ON pipeline_run_steps(run_id, step_index);

      -- 笔记本（笔记分类；删除时笔记转未归属，不级联删除）
      CREATE TABLE IF NOT EXISTS notebooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        builtin_key TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_notebooks_name ON notebooks(name);
      CREATE INDEX IF NOT EXISTS idx_notebooks_sort ON notebooks(sort_order);

      -- 笔记元数据（正文落 <DATA_DIR>/notes/*.md，表内只存文件名）
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        file TEXT NOT NULL,
        color TEXT,
        favorite INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        notebook_id TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        executable INTEGER NOT NULL DEFAULT 0,
        exec_config TEXT,
        builtin_key TEXT,
        FOREIGN KEY (notebook_id) REFERENCES notebooks(id) ON DELETE SET NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_file ON notes(file);
      CREATE INDEX IF NOT EXISTS idx_notes_notebook ON notes(notebook_id, sort_order);
      CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at DESC);

      -- 笔记图片登记（引用计数来源；物理文件在 <DATA_DIR>/notes/assets）
      CREATE TABLE IF NOT EXISTS note_assets (
        id TEXT PRIMARY KEY,
        note_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_note_assets_note ON note_assets(note_id);
      CREATE INDEX IF NOT EXISTS idx_note_assets_file ON note_assets(filename);

      -- 执行会话（一次执行一条；运行中以内存为准，结束后写入）
      CREATE TABLE IF NOT EXISTS note_exec_runs (
        id TEXT PRIMARY KEY,
        note_id TEXT NOT NULL,
        note_name TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        on_fail TEXT NOT NULL,
        platform TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        error TEXT,
        FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_note_exec_runs_note ON note_exec_runs(note_id, started_at DESC);

      -- 执行单元日志（一次会话内每个单元一条）
      CREATE TABLE IF NOT EXISTS note_exec_unit_runs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        unit_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        language TEXT,
        entity_id TEXT,
        status TEXT NOT NULL,
        exit_code INTEGER,
        error TEXT,
        output TEXT NOT NULL DEFAULT '',
        truncated INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER,
        ended_at INTEGER,
        FOREIGN KEY (run_id) REFERENCES note_exec_runs(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_note_exec_unit_runs_run ON note_exec_unit_runs(run_id);
    `);

    // 增量迁移：为已有库补充新列（已存在则忽略）
    this.addColumnIfMissing('modules', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('modules', 'category', 'TEXT');
    this.addColumnIfMissing('modules', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('modules', 'favorite', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('tools', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('tools', 'favorite', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('tools', 'category', 'TEXT');
    this.addColumnIfMissing('tools', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('notes', 'executable', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('notes', 'exec_config', 'TEXT');
    // 内置攻略笔记：notebooks / notes 增加 builtin_key（幂等种子与用户改动保护）
    this.addColumnIfMissing('notebooks', 'builtin_key', 'TEXT');
    this.addColumnIfMissing('notes', 'builtin_key', 'TEXT');
    // 资源通用化：原始文件名与类别（旧库回退 filename / image）
    this.addColumnIfMissing('note_assets', 'original_name', 'TEXT');
    this.addColumnIfMissing('note_assets', 'kind', "TEXT NOT NULL DEFAULT 'image'");
  }

  /** 幂等地补列：SQLite 无 ADD COLUMN IF NOT EXISTS，先查 pragma */
  private addColumnIfMissing(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  // ---------- Module ----------

  listModules(): Module[] {
    const rows = this.db
      .prepare('SELECT * FROM modules ORDER BY sort_order ASC, created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToModule(r));
  }

  getModule(id: string): Module | undefined {
    const row = this.db.prepare('SELECT * FROM modules WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToModule(row) : undefined;
  }

  createModule(m: Module): void {
    this.db
      .prepare(
        `INSERT INTO modules (id, name, description, aliases, start_pipeline, stop_pipeline, health_checks, open_url, pinned, favorite, category, sort_order, created_at, updated_at)
         VALUES (@id, @name, @description, @aliases, @start_pipeline, @stop_pipeline, @health_checks, @open_url, @pinned, @favorite, @category, @sort_order, @created_at, @updated_at)`,
      )
      .run({
        id: m.id,
        name: m.name,
        description: m.description,
        aliases: JSON.stringify(m.aliases),
        start_pipeline: JSON.stringify(m.start),
        stop_pipeline: JSON.stringify(m.stop),
        health_checks: JSON.stringify(m.healthChecks),
        open_url: m.openUrl ?? null,
        pinned: m.pinned ? 1 : 0,
        favorite: m.favorite ? 1 : 0,
        category: m.category ?? null,
        sort_order: m.sortOrder ?? 0,
        created_at: m.createdAt,
        updated_at: m.updatedAt,
      });
  }

  updateModule(m: Module): void {
    this.db
      .prepare(
        `UPDATE modules SET name=@name, description=@description, aliases=@aliases,
         start_pipeline=@start_pipeline, stop_pipeline=@stop_pipeline, health_checks=@health_checks,
         open_url=@open_url, pinned=@pinned, favorite=@favorite, category=@category,
         sort_order=@sort_order, updated_at=@updated_at WHERE id=@id`,
      )
      .run({
        id: m.id,
        name: m.name,
        description: m.description,
        aliases: JSON.stringify(m.aliases),
        start_pipeline: JSON.stringify(m.start),
        stop_pipeline: JSON.stringify(m.stop),
        health_checks: JSON.stringify(m.healthChecks),
        open_url: m.openUrl ?? null,
        pinned: m.pinned ? 1 : 0,
        favorite: m.favorite ? 1 : 0,
        category: m.category ?? null,
        sort_order: m.sortOrder ?? 0,
        updated_at: m.updatedAt,
      });
  }

  deleteModule(id: string): void {
    this.db.prepare('DELETE FROM modules WHERE id = ?').run(id);
  }

  /** 批量更新模块排序（事务） */
  reorderModules(order: Record<string, number>): void {
    const stmt = this.db.prepare('UPDATE modules SET sort_order = ? WHERE id = ?');
    const tx = this.db.transaction((entries: [string, number][]) => {
      for (const [id, idx] of entries) stmt.run(idx, id);
    });
    tx(Object.entries(order));
  }

  private rowToModule(r: Record<string, unknown>): Module {
    return {
      id: r.id as string,
      name: r.name as string,
      description: r.description as string,
      aliases: JSON.parse(r.aliases as string) as string[],
      start: JSON.parse(r.start_pipeline as string),
      stop: JSON.parse(r.stop_pipeline as string),
      healthChecks: JSON.parse(r.health_checks as string),
      openUrl: (r.open_url as string | null) ?? undefined,
      pinned: Boolean(r.pinned),
      favorite: Boolean(r.favorite),
      category: (r.category as string | null) ?? undefined,
      sortOrder: (r.sort_order as number) ?? 0,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
    };
  }

  // ---------- Tool ----------

  listTools(): Tool[] {
    const rows = this.db
      .prepare('SELECT * FROM tools ORDER BY sort_order ASC, created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToTool(r));
  }

  getTool(id: string): Tool | undefined {
    const row = this.db.prepare('SELECT * FROM tools WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToTool(row) : undefined;
  }

  createTool(t: Tool): void {
    this.db
      .prepare(
        `INSERT INTO tools (id, name, description, aliases, type, payload, pinned, favorite, category, sort_order, created_at, updated_at)
         VALUES (@id, @name, @description, @aliases, @type, @payload, @pinned, @favorite, @category, @sort_order, @created_at, @updated_at)`,
      )
      .run({
        id: t.id,
        name: t.name,
        description: t.description,
        aliases: JSON.stringify(t.aliases),
        type: t.type,
        payload: JSON.stringify(this.toolToPayload(t)),
        pinned: t.pinned ? 1 : 0,
        favorite: t.favorite ? 1 : 0,
        category: t.category ?? null,
        sort_order: t.sortOrder ?? 0,
        created_at: t.createdAt,
        updated_at: t.updatedAt,
      });
  }

  updateTool(t: Tool): void {
    this.db
      .prepare(
        `UPDATE tools SET name=@name, description=@description, aliases=@aliases,
         type=@type, payload=@payload, pinned=@pinned, favorite=@favorite, category=@category,
         sort_order=@sort_order, updated_at=@updated_at WHERE id=@id`,
      )
      .run({
        id: t.id,
        name: t.name,
        description: t.description,
        aliases: JSON.stringify(t.aliases),
        type: t.type,
        payload: JSON.stringify(this.toolToPayload(t)),
        pinned: t.pinned ? 1 : 0,
        favorite: t.favorite ? 1 : 0,
        category: t.category ?? null,
        sort_order: t.sortOrder ?? 0,
        updated_at: t.updatedAt,
      });
  }

  deleteTool(id: string): void {
    this.db.prepare('DELETE FROM tools WHERE id = ?').run(id);
  }

  /** 批量更新工具排序（事务） */
  reorderTools(order: Record<string, number>): void {
    const stmt = this.db.prepare('UPDATE tools SET sort_order = ? WHERE id = ?');
    const tx = this.db.transaction((entries: [string, number][]) => {
      for (const [id, idx] of entries) stmt.run(idx, id);
    });
    tx(Object.entries(order));
  }

  private toolToPayload(t: Tool): Record<string, unknown> {
    const payload: Record<string, unknown> = {};
    if (t.command) payload.command = t.command;
    if (t.file) payload.file = t.file;
    if (t.app) payload.app = t.app;
    if (t.bookmark) payload.bookmark = t.bookmark;
    if (t.risk) payload.risk = t.risk;
    if (t.runtimeOverride) payload.runtimeOverride = t.runtimeOverride;
    return payload;
  }

  private rowToTool(r: Record<string, unknown>): Tool {
    const payload = JSON.parse(r.payload as string) as Record<string, unknown>;
    const base = {
      id: r.id as string,
      name: r.name as string,
      description: r.description as string,
      aliases: JSON.parse(r.aliases as string) as string[],
      type: r.type as Tool['type'],
      pinned: Boolean(r.pinned),
      favorite: Boolean(r.favorite),
      category: (r.category as string | null) ?? undefined,
      sortOrder: (r.sort_order as number) ?? 0,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
    };
    const out: Tool = { ...base } as Tool;
    if (payload.command) out.command = payload.command as Tool['command'];
    if (payload.file) out.file = payload.file as Tool['file'];
    if (payload.app) out.app = payload.app as Tool['app'];
    if (payload.bookmark) out.bookmark = payload.bookmark as Tool['bookmark'];
    // 兼容修复前导入的旧数据：bookmark 未持久化，URL 落在了 description 里（读取时迁移，写回后持久化）
    else if (base.type === 'bookmark' && /^https?:\/\//i.test(base.description)) {
      out.bookmark = { url: base.description };
      out.description = '';
    }
    if (payload.risk) out.risk = payload.risk as Tool['risk'];
    if (payload.runtimeOverride) out.runtimeOverride = payload.runtimeOverride as Tool['runtimeOverride'];
    return out;
  }

  // ---------- Pipeline ----------

  listPipelines(): PipelineDef[] {
    const rows = this.db
      .prepare('SELECT * FROM pipelines ORDER BY sort_order ASC, created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToPipeline(r));
  }

  getPipeline(id: string): PipelineDef | undefined {
    const row = this.db.prepare('SELECT * FROM pipelines WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToPipeline(row) : undefined;
  }

  createPipeline(p: PipelineDef): void {
    this.db
      .prepare(
        `INSERT INTO pipelines (id, name, description, risk, pinned, favorite, category, sort_order, steps, created_at, updated_at)
         VALUES (@id, @name, @description, @risk, @pinned, @favorite, @category, @sort_order, @steps, @created_at, @updated_at)`,
      )
      .run({
        id: p.id,
        name: p.name,
        description: p.description,
        risk: p.risk ?? null,
        pinned: p.pinned ? 1 : 0,
        favorite: p.favorite ? 1 : 0,
        category: p.category ?? null,
        sort_order: p.sortOrder ?? 0,
        steps: JSON.stringify(p.steps ?? []),
        created_at: p.createdAt,
        updated_at: p.updatedAt,
      });
  }

  updatePipeline(p: PipelineDef): void {
    this.db
      .prepare(
        `UPDATE pipelines SET name=@name, description=@description, risk=@risk, pinned=@pinned,
         favorite=@favorite, category=@category, sort_order=@sort_order, steps=@steps, updated_at=@updated_at WHERE id=@id`,
      )
      .run({
        id: p.id,
        name: p.name,
        description: p.description,
        risk: p.risk ?? null,
        pinned: p.pinned ? 1 : 0,
        favorite: p.favorite ? 1 : 0,
        category: p.category ?? null,
        sort_order: p.sortOrder ?? 0,
        steps: JSON.stringify(p.steps ?? []),
        updated_at: p.updatedAt,
      });
  }

  /** 删除流水线，并在同一事务内级联删除其运行记录与步骤明细 */
  deletePipeline(id: string): void {
    const tx = this.db.transaction((pid: string) => {
      this.db
        .prepare('DELETE FROM pipeline_run_steps WHERE run_id IN (SELECT id FROM pipeline_runs WHERE pipeline_id = ?)')
        .run(pid);
      this.db.prepare('DELETE FROM pipeline_runs WHERE pipeline_id = ?').run(pid);
      this.db.prepare('DELETE FROM pipelines WHERE id = ?').run(pid);
    });
    tx(id);
  }

  /** 批量更新流水线排序（事务） */
  reorderPipelines(order: Record<string, number>): void {
    const stmt = this.db.prepare('UPDATE pipelines SET sort_order = ? WHERE id = ?');
    const tx = this.db.transaction((entries: [string, number][]) => {
      for (const [id, idx] of entries) stmt.run(idx, id);
    });
    tx(Object.entries(order));
  }

  private rowToPipeline(r: Record<string, unknown>): PipelineDef {
    let steps: PipelineDef['steps'] = [];
    try {
      const parsed = JSON.parse(r.steps as string) as PipelineDef['steps'];
      if (Array.isArray(parsed)) steps = parsed;
    } catch {
      steps = [];
    }
    return {
      id: r.id as string,
      name: r.name as string,
      description: (r.description as string) ?? '',
      risk: (r.risk as PipelineDef['risk']) ?? undefined,
      pinned: Boolean(r.pinned),
      favorite: Boolean(r.favorite),
      category: (r.category as string | null) ?? undefined,
      sortOrder: (r.sort_order as number) ?? 0,
      steps,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
    };
  }

  // ---------- Pipeline Runs ----------

  createRun(run: PipelineRun): void {
    const insertRun = this.db.prepare(
      `INSERT INTO pipeline_runs (id, pipeline_id, pipeline_name, status, current_step_index, total_steps, started_at, ended_at, error)
       VALUES (@id, @pipeline_id, @pipeline_name, @status, @current_step_index, @total_steps, @started_at, @ended_at, @error)`,
    );
    const insertStep = this.db.prepare(
      `INSERT INTO pipeline_run_steps (run_id, step_id, step_index, step_name, kind, status, started_at, ended_at, exit_code, error, log_path, scripts)
       VALUES (@run_id, @step_id, @step_index, @step_name, @kind, @status, @started_at, @ended_at, @exit_code, @error, @log_path, @scripts)`,
    );
    const tx = this.db.transaction((r: PipelineRun) => {
      insertRun.run({
        id: r.id,
        pipeline_id: r.pipelineId,
        pipeline_name: r.pipelineName,
        status: r.status,
        current_step_index: r.currentStepIndex,
        total_steps: r.totalSteps,
        started_at: r.startedAt,
        ended_at: r.endedAt ?? null,
        error: r.error ?? null,
      });
      for (const s of r.steps ?? []) {
        insertStep.run(this.stepToRow(r.id, s));
      }
    });
    tx(run);
  }

  updateRun(run: PipelineRun): void {
    this.db
      .prepare(
        `UPDATE pipeline_runs SET status=@status, current_step_index=@current_step_index, total_steps=@total_steps,
         ended_at=@ended_at, error=@error WHERE id=@id`,
      )
      .run({
        id: run.id,
        status: run.status,
        current_step_index: run.currentStepIndex,
        total_steps: run.totalSteps,
        ended_at: run.endedAt ?? null,
        error: run.error ?? null,
      });
  }

  /** 按 (run_id, step_id) upsert 单个步骤行及其脚本明细 */
  updateRunStep(runId: string, step: PipelineStepRun): void {
    this.db
      .prepare(
        `INSERT INTO pipeline_run_steps (run_id, step_id, step_index, step_name, kind, status, started_at, ended_at, exit_code, error, log_path, scripts)
         VALUES (@run_id, @step_id, @step_index, @step_name, @kind, @status, @started_at, @ended_at, @exit_code, @error, @log_path, @scripts)
         ON CONFLICT(run_id, step_id) DO UPDATE SET
           step_index=excluded.step_index, step_name=excluded.step_name, kind=excluded.kind,
           status=excluded.status, started_at=excluded.started_at, ended_at=excluded.ended_at,
           exit_code=excluded.exit_code, error=excluded.error, log_path=excluded.log_path, scripts=excluded.scripts`,
      )
      .run(this.stepToRow(runId, step));
  }

  getRun(runId: string): PipelineRun | undefined {
    const row = this.db.prepare('SELECT * FROM pipeline_runs WHERE id = ?').get(runId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToRun(row) : undefined;
  }

  listRuns(pipelineId: string, limit = 50): PipelineRun[] {
    const rows = this.db
      .prepare('SELECT * FROM pipeline_runs WHERE pipeline_id = ? ORDER BY started_at DESC LIMIT ?')
      .all(pipelineId, limit) as Record<string, unknown>[];
    return rows.map((r) => this.rowToRun(r));
  }

  private stepToRow(runId: string, s: PipelineStepRun): Record<string, unknown> {
    return {
      run_id: runId,
      step_id: s.stepId,
      step_index: s.index,
      step_name: s.name,
      kind: s.kind,
      status: s.status,
      started_at: s.startedAt ?? null,
      ended_at: s.endedAt ?? null,
      exit_code: null,
      error: s.error ?? null,
      log_path: null,
      scripts: JSON.stringify(s.scripts ?? []),
    };
  }

  private rowToRun(r: Record<string, unknown>): PipelineRun {
    const stepRows = this.db
      .prepare('SELECT * FROM pipeline_run_steps WHERE run_id = ? ORDER BY step_index ASC')
      .all(r.id as string) as Record<string, unknown>[];
    return {
      id: r.id as string,
      pipelineId: r.pipeline_id as string,
      pipelineName: (r.pipeline_name as string) ?? '',
      status: r.status as PipelineRun['status'],
      currentStepIndex: (r.current_step_index as number) ?? 0,
      totalSteps: (r.total_steps as number) ?? 0,
      startedAt: r.started_at as number,
      endedAt: (r.ended_at as number | null) ?? undefined,
      error: (r.error as string | null) ?? undefined,
      steps: stepRows.map((s) => this.rowToStepRun(s)),
    };
  }

  private rowToStepRun(s: Record<string, unknown>): PipelineStepRun {
    let scripts: PipelineStepRun['scripts'] = [];
    try {
      const parsed = JSON.parse(s.scripts as string) as PipelineStepRun['scripts'];
      if (Array.isArray(parsed)) scripts = parsed;
    } catch {
      scripts = [];
    }
    return {
      stepId: s.step_id as string,
      index: (s.step_index as number) ?? 0,
      name: (s.step_name as string) ?? '',
      kind: (s.kind as string) ?? 'script',
      status: s.status as PipelineStepRun['status'],
      startedAt: (s.started_at as number | null) ?? undefined,
      endedAt: (s.ended_at as number | null) ?? undefined,
      error: (s.error as string | null) ?? undefined,
      scripts,
    };
  }

  // ---------- Settings ----------

  getSettings(): Settings {
    const defaultSettings: Settings = {
      theme: 'system',
      navPosition: 'left',
      agent: { activeId: null, mode: 'chat' },
      skillSync: { scope: 'project', autoOnActivate: true },
    };
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('app') as
      | { value: string }
      | undefined;
    if (!row) return defaultSettings;
    try {
      return { ...defaultSettings, ...(JSON.parse(row.value) as Partial<Settings>) };
    } catch {
      return defaultSettings;
    }
  }

  saveSettings(s: Settings): void {
    this.db
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run('app', JSON.stringify(s));
  }

  // ---------- 会话索引 ----------

  /** 新建会话索引行（title 用首条用户消息截断 80 字） */
  createAgentSession(row: {
    id: string;
    agentId: string;
    title: string;
    cwd?: string;
    model?: string;
    permissionMode?: string;
    createdAt: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO agent_sessions (id, agent_id, title, preview, cwd, model, permission_mode, message_count, bytes, status, created_at, updated_at)
         VALUES (@id, @agentId, @title, '', @cwd, @model, @permissionMode, 0, 0, 'active', @createdAt, @createdAt)`,
      )
      .run({
        id: row.id,
        agentId: row.agentId,
        title: row.title.slice(0, 80),
        cwd: row.cwd ?? null,
        model: row.model ?? null,
        permissionMode: row.permissionMode ?? null,
        createdAt: row.createdAt,
      });
  }

  /** 一轮结束后刷新索引：末条摘要、条数、CLI 会话 id、模型/目录 */
  touchAgentSession(
    id: string,
    patch: {
      preview?: string;
      messageCount?: number;
      cliSessionId?: string;
      model?: string;
      permissionMode?: string;
      cwd?: string;
      bytes?: number;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE agent_sessions SET
           preview = COALESCE(@preview, preview),
           message_count = COALESCE(@messageCount, message_count),
           cli_session_id = COALESCE(@cliSessionId, cli_session_id),
           model = COALESCE(@model, model),
           permission_mode = COALESCE(@permissionMode, permission_mode),
           cwd = COALESCE(@cwd, cwd),
           bytes = COALESCE(@bytes, bytes),
           updated_at = @updatedAt
         WHERE id = @id`,
      )
      .run({
        id,
        preview: patch.preview ?? null,
        messageCount: patch.messageCount ?? null,
        cliSessionId: patch.cliSessionId ?? null,
        model: patch.model ?? null,
        permissionMode: patch.permissionMode ?? null,
        cwd: patch.cwd ?? null,
        bytes: patch.bytes ?? null,
        updatedAt: Date.now(),
      });
  }

  getAgentSession(id: string): AgentSessionSummary | undefined {
    const r = this.db.prepare('SELECT * FROM agent_sessions WHERE id = ? AND status != ?').get(id, 'deleted') as
      | Record<string, unknown>
      | undefined;
    return r ? this.rowToSession(r) : undefined;
  }

  /** 列表（keyset 分页：before = 上一页最后一条的 updated_at，禁止 OFFSET） */
  listAgentSessions(limit: number, before?: number, agentId?: string): AgentSessionSummary[] {
    const params: (string | number)[] = ['active'];
    let sql = 'SELECT * FROM agent_sessions WHERE status = ?';
    if (agentId) {
      sql += ' AND agent_id = ?';
      params.push(agentId);
    }
    if (before) {
      sql += ' AND updated_at < ?';
      params.push(before);
    }
    sql += ' ORDER BY updated_at DESC LIMIT ?';
    params.push(limit);
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.rowToSession(r));
  }

  renameAgentSession(id: string, title: string): boolean {
    const res = this.db
      .prepare('UPDATE agent_sessions SET title = ?, updated_at = ? WHERE id = ? AND status != ?')
      .run(title.slice(0, 120), Date.now(), id, 'deleted');
    return res.changes > 0;
  }

  deleteAgentSession(id: string): boolean {
    const res = this.db
      .prepare("DELETE FROM agent_sessions WHERE id = ?")
      .run(id);
    return res.changes > 0;
  }

  private rowToSession(r: Record<string, unknown>): AgentSessionSummary {
    return {
      id: r.id as string,
      agentId: r.agent_id as string,
      title: r.title as string,
      preview: (r.preview as string) ?? '',
      cliSessionId: (r.cli_session_id as string | null) ?? undefined,
      model: (r.model as string | null) ?? undefined,
      permissionMode: (r.permission_mode as string | null) ?? undefined,
      cwd: (r.cwd as string | null) ?? undefined,
      messageCount: (r.message_count as number) ?? 0,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
    };
  }

  // ---------- 用量统计 ----------

  /** 本地时区的 YYYY-MM-DD（聚合按天，用户视角是本地时间） */
  private localDate(ts: number): string {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = `${d.getMonth() + 1}`.padStart(2, '0');
    const day = `${d.getDate()}`.padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  /** 写一条用量明细，并同步增量更新日聚合（同一事务） */
  recordUsage(row: UsageRow): void {
    const insert = this.db.prepare(
      `INSERT INTO agent_usage (
         id, session_id, turn, agent_id, model, model_reported, permission_mode, cli_version, project,
         mode, status, started_at, ended_at, duration_ms, api_duration_ms, ttft_ms, num_turns,
         input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, reasoning_tokens,
         cost_usd, credits, cost_basis, usage_source, tool_calls, command_calls, command_failures,
         file_changes, errors, env_summary, raw_usage
       ) VALUES (
         @id, @session_id, @turn, @agent_id, @model, @model_reported, @permission_mode, @cli_version, @project,
         @mode, @status, @started_at, @ended_at, @duration_ms, @api_duration_ms, @ttft_ms, @num_turns,
         @input_tokens, @output_tokens, @cache_read_tokens, @cache_creation_tokens, @reasoning_tokens,
         @cost_usd, @credits, @cost_basis, @usage_source, @tool_calls, @command_calls, @command_failures,
         @file_changes, @errors, @env_summary, @raw_usage
       )`,
    );

    // 计数列恒有值，直接累加；token/费用列可能是 NULL，保持「无数据」语义
    const sumOrKeep = (col: string): string =>
      `${col} = CASE WHEN ${col} IS NULL THEN excluded.${col} WHEN excluded.${col} IS NULL THEN ${col} ELSE ${col} + excluded.${col} END`;

    const upsertDaily = this.db.prepare(
      `INSERT INTO agent_usage_daily (
         date, agent_id, model, project, turns, ok_turns, error_turns, cancelled_turns,
         input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, reasoning_tokens,
         cost_usd, credits, duration_ms, tool_calls, command_calls, command_failures, file_changes,
         usage_reported_turns
       ) VALUES (
         @date, @agent_id, @model, @project, 1, @ok, @error, @cancelled,
         @input_tokens, @output_tokens, @cache_read_tokens, @cache_creation_tokens, @reasoning_tokens,
         @cost_usd, @credits, @duration_ms, @tool_calls, @command_calls, @command_failures, @file_changes,
         @usage_reported
       )
       ON CONFLICT(date, agent_id, model, project) DO UPDATE SET
         turns = turns + 1,
         ok_turns = ok_turns + @ok,
         error_turns = error_turns + @error,
         cancelled_turns = cancelled_turns + @cancelled,
         ${sumOrKeep('input_tokens')},
         ${sumOrKeep('output_tokens')},
         ${sumOrKeep('cache_read_tokens')},
         ${sumOrKeep('cache_creation_tokens')},
         ${sumOrKeep('reasoning_tokens')},
         ${sumOrKeep('cost_usd')},
         ${sumOrKeep('credits')},
         duration_ms = duration_ms + @duration_ms,
         tool_calls = tool_calls + @tool_calls,
         command_calls = command_calls + @command_calls,
         command_failures = command_failures + @command_failures,
         file_changes = file_changes + @file_changes,
         usage_reported_turns = usage_reported_turns + @usage_reported`,
    );

    const tx = this.db.transaction((r: UsageRow) => {
      insert.run({
        id: r.id,
        session_id: r.sessionId,
        turn: r.turn,
        agent_id: r.agentId,
        model: r.model ?? null,
        model_reported: r.modelReported ?? null,
        permission_mode: r.permissionMode ?? null,
        cli_version: r.cliVersion ?? null,
        project: r.project ?? null,
        mode: r.mode,
        status: r.status,
        started_at: r.startedAt,
        ended_at: r.endedAt,
        duration_ms: r.durationMs ?? null,
        api_duration_ms: r.apiDurationMs ?? null,
        ttft_ms: r.ttftMs ?? null,
        num_turns: r.numTurns ?? null,
        input_tokens: r.inputTokens ?? null,
        output_tokens: r.outputTokens ?? null,
        cache_read_tokens: r.cacheReadTokens ?? null,
        cache_creation_tokens: r.cacheCreationTokens ?? null,
        reasoning_tokens: r.reasoningTokens ?? null,
        cost_usd: r.costUsd ?? null,
        credits: r.credits ?? null,
        cost_basis: r.costBasis ?? null,
        usage_source: r.usageSource,
        tool_calls: r.toolCalls,
        command_calls: r.commandCalls,
        command_failures: r.commandFailures,
        file_changes: r.fileChanges,
        errors: r.errors,
        env_summary: r.envSummary ?? null,
        raw_usage: r.rawUsage ?? null,
      });

      upsertDaily.run({
        date: this.localDate(r.startedAt),
        agent_id: r.agentId,
        model: r.model ?? '',
        project: r.project ?? '',
        ok: r.status === 'ok' ? 1 : 0,
        error: r.status === 'error' ? 1 : 0,
        cancelled: r.status === 'cancelled' ? 1 : 0,
        input_tokens: r.inputTokens ?? null,
        output_tokens: r.outputTokens ?? null,
        cache_read_tokens: r.cacheReadTokens ?? null,
        cache_creation_tokens: r.cacheCreationTokens ?? null,
        reasoning_tokens: r.reasoningTokens ?? null,
        cost_usd: r.costUsd ?? null,
        credits: r.credits ?? null,
        duration_ms: r.durationMs ?? 0,
        tool_calls: r.toolCalls,
        command_calls: r.commandCalls,
        command_failures: r.commandFailures,
        file_changes: r.fileChanges,
        usage_reported: r.inputTokens !== undefined || r.outputTokens !== undefined ? 1 : 0,
      });
    });

    tx(row);
  }

  /** 用量总览（只读日聚合表，仪表盘卡片用） */
  usageSummary(from: number, to: number): AgentUsageSummary {
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(turns), 0) AS turns,
           COALESCE(SUM(ok_turns), 0) AS ok_turns,
           COALESCE(SUM(error_turns), 0) AS error_turns,
           COALESCE(SUM(cancelled_turns), 0) AS cancelled_turns,
           SUM(input_tokens) AS input_tokens,
           SUM(output_tokens) AS output_tokens,
           SUM(cache_read_tokens) AS cache_read_tokens,
           SUM(cache_creation_tokens) AS cache_creation_tokens,
           SUM(cost_usd) AS cost_usd,
           SUM(credits) AS credits,
           COALESCE(SUM(duration_ms), 0) AS duration_ms,
           COALESCE(SUM(tool_calls), 0) AS tool_calls,
           COALESCE(SUM(command_calls), 0) AS command_calls,
           COALESCE(SUM(command_failures), 0) AS command_failures,
           COALESCE(SUM(file_changes), 0) AS file_changes,
           COALESCE(SUM(usage_reported_turns), 0) AS usage_reported_turns
         FROM agent_usage_daily
         WHERE date >= ? AND date <= ?`,
      )
      .get(this.localDate(from), this.localDate(to)) as Record<string, number | null> | undefined;

    const turns = row?.turns ?? 0;
    const reported = row?.usage_reported_turns ?? 0;

    return {
      from,
      to,
      turns,
      okTurns: row?.ok_turns ?? 0,
      errorTurns: row?.error_turns ?? 0,
      cancelledTurns: row?.cancelled_turns ?? 0,
      inputTokens: row?.input_tokens ?? undefined,
      outputTokens: row?.output_tokens ?? undefined,
      cacheReadTokens: row?.cache_read_tokens ?? undefined,
      cacheCreationTokens: row?.cache_creation_tokens ?? undefined,
      costUsd: row?.cost_usd ?? undefined,
      credits: row?.credits ?? undefined,
      usageCoverage: turns > 0 ? reported / turns : null,
      avgDurationMs: turns > 0 ? Math.round((row?.duration_ms ?? 0) / turns) : null,
      toolCalls: row?.tool_calls ?? 0,
      commandCalls: row?.command_calls ?? 0,
      commandFailures: row?.command_failures ?? 0,
      fileChanges: row?.file_changes ?? 0,
    };
  }

  // ---------- Notebook ----------

  listNotebooks(): Notebook[] {
    const rows = this.db
      .prepare('SELECT * FROM notebooks ORDER BY sort_order ASC, created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToNotebook(r));
  }

  getNotebook(id: string): Notebook | undefined {
    const row = this.db.prepare('SELECT * FROM notebooks WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToNotebook(row) : undefined;
  }

  findNotebookByName(name: string): Notebook | undefined {
    const row = this.db.prepare('SELECT * FROM notebooks WHERE name = ?').get(name) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToNotebook(row) : undefined;
  }

  findNotebookByBuiltinKey(key: string): Notebook | undefined {
    const row = this.db.prepare('SELECT * FROM notebooks WHERE builtin_key = ?').get(key) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToNotebook(row) : undefined;
  }

  createBuiltinNotebook(nb: Notebook, builtinKey: string): void {
    this.db
      .prepare(
        `INSERT INTO notebooks (id, name, color, sort_order, created_at, updated_at, builtin_key)
         VALUES (@id, @name, @color, @sort_order, @created_at, @updated_at, @builtin_key)`,
      )
      .run({
        id: nb.id,
        name: nb.name,
        color: nb.color ?? null,
        sort_order: nb.sortOrder ?? 0,
        created_at: nb.createdAt,
        updated_at: nb.updatedAt,
        builtin_key: builtinKey,
      });
  }

  createNotebook(nb: Notebook): void {
    this.db
      .prepare(
        `INSERT INTO notebooks (id, name, color, sort_order, created_at, updated_at)
         VALUES (@id, @name, @color, @sort_order, @created_at, @updated_at)`,
      )
      .run({
        id: nb.id,
        name: nb.name,
        color: nb.color ?? null,
        sort_order: nb.sortOrder ?? 0,
        created_at: nb.createdAt,
        updated_at: nb.updatedAt,
      });
  }

  updateNotebook(nb: Notebook): void {
    this.db
      .prepare(
        `UPDATE notebooks SET name=@name, color=@color, sort_order=@sort_order, updated_at=@updated_at
         WHERE id=@id`,
      )
      .run({
        id: nb.id,
        name: nb.name,
        color: nb.color ?? null,
        sort_order: nb.sortOrder ?? 0,
        updated_at: nb.updatedAt,
      });
  }

  deleteNotebook(id: string): void {
    this.db.prepare('DELETE FROM notebooks WHERE id = ?').run(id);
  }

  /** 批量更新笔记本排序（事务；同步刷新 updated_at） */
  reorderNotebooks(order: Record<string, number>): void {
    const now = Date.now();
    const stmt = this.db.prepare('UPDATE notebooks SET sort_order = ?, updated_at = ? WHERE id = ?');
    const tx = this.db.transaction((entries: [string, number][]) => {
      for (const [id, idx] of entries) stmt.run(idx, now, id);
    });
    tx(Object.entries(order));
  }

  private rowToNotebook(r: Record<string, unknown>): Notebook {
    return {
      id: r.id as string,
      name: r.name as string,
      color: ((r.color as string | null) || undefined) as NoteColorKey | undefined,
      sortOrder: (r.sort_order as number) ?? 0,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
    };
  }

  // ---------- Note（元数据；正文在文件） ----------

  listNotes(): NoteMeta[] {
    const rows = this.db
      .prepare('SELECT * FROM notes ORDER BY sort_order ASC, created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToNote(r));
  }

  /** 按 (created_at, id) 游标分批读取元数据（检索用，不读正文文件） */
  iterateNotesMeta(cursor: { createdAt: number; id: string } | null, limit: number): NoteMeta[] {
    const rows = cursor
      ? (this.db
          .prepare(
            `SELECT * FROM notes
             WHERE created_at > ? OR (created_at = ? AND id > ?)
             ORDER BY created_at ASC, id ASC LIMIT ?`,
          )
          .all(cursor.createdAt, cursor.createdAt, cursor.id, limit) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM notes ORDER BY created_at ASC, id ASC LIMIT ?')
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => this.rowToNote(r));
  }

  getNote(id: string): NoteMeta | undefined {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToNote(row) : undefined;
  }

  findNoteByBuiltinKey(key: string): NoteMeta | undefined {
    const row = this.db.prepare('SELECT * FROM notes WHERE builtin_key = ?').get(key) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToNote(row) : undefined;
  }

  /** 列出某个内置键下的全部笔记（可能因历史重复而多于一条） */
  listNotesByBuiltinKey(key: string): NoteMeta[] {
    const rows = this.db.prepare('SELECT * FROM notes WHERE builtin_key = ?').all(key) as Record<
      string,
      unknown
    >[];
    return rows.map((r) => this.rowToNote(r));
  }

  createBuiltinNote(n: NoteMeta, builtinKey: string): void {
    this.db
      .prepare(
        `INSERT INTO notes (id, name, description, file, color, favorite, pinned, notebook_id, sort_order, created_at, updated_at, executable, exec_config, builtin_key)
         VALUES (@id, @name, @description, @file, @color, @favorite, @pinned, @notebook_id, @sort_order, @created_at, @updated_at, @executable, @exec_config, @builtin_key)`,
      )
      .run({
        id: n.id,
        name: n.name,
        description: n.description,
        file: n.file,
        color: n.color ?? null,
        favorite: n.favorite ? 1 : 0,
        pinned: n.pinned ? 1 : 0,
        notebook_id: n.notebookId ?? null,
        sort_order: n.sortOrder ?? 0,
        created_at: n.createdAt,
        updated_at: n.updatedAt,
        executable: n.executable ? 1 : 0,
        exec_config: n.execConfig ? JSON.stringify(n.execConfig) : null,
        builtin_key: builtinKey,
      });
  }

  createNote(n: NoteMeta): void {
    this.db
      .prepare(
        `INSERT INTO notes (id, name, description, file, color, favorite, pinned, notebook_id, sort_order, created_at, updated_at, executable, exec_config)
         VALUES (@id, @name, @description, @file, @color, @favorite, @pinned, @notebook_id, @sort_order, @created_at, @updated_at, @executable, @exec_config)`,
      )
      .run({
        id: n.id,
        name: n.name,
        description: n.description,
        file: n.file,
        color: n.color ?? null,
        favorite: n.favorite ? 1 : 0,
        pinned: n.pinned ? 1 : 0,
        notebook_id: n.notebookId ?? null,
        sort_order: n.sortOrder ?? 0,
        created_at: n.createdAt,
        updated_at: n.updatedAt,
        executable: n.executable ? 1 : 0,
        exec_config: n.execConfig ? JSON.stringify(n.execConfig) : null,
      });
  }

  updateNote(n: NoteMeta): void {
    this.db
      .prepare(
        `UPDATE notes SET name=@name, description=@description, file=@file, color=@color,
         favorite=@favorite, pinned=@pinned, notebook_id=@notebook_id, sort_order=@sort_order,
         updated_at=@updated_at, executable=@executable, exec_config=@exec_config WHERE id=@id`,
      )
      .run({
        id: n.id,
        name: n.name,
        description: n.description,
        file: n.file,
        color: n.color ?? null,
        favorite: n.favorite ? 1 : 0,
        pinned: n.pinned ? 1 : 0,
        notebook_id: n.notebookId ?? null,
        sort_order: n.sortOrder ?? 0,
        updated_at: n.updatedAt,
        executable: n.executable ? 1 : 0,
        exec_config: n.execConfig ? JSON.stringify(n.execConfig) : null,
      });
  }

  /** 批量插入笔记元数据（单事务；导入阶段一用） */
  createNotesBatch(notes: NoteMeta[]): void {
    if (notes.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO notes (id, name, description, file, color, favorite, pinned, notebook_id, sort_order, created_at, updated_at, executable, exec_config)
       VALUES (@id, @name, @description, @file, @color, @favorite, @pinned, @notebook_id, @sort_order, @created_at, @updated_at, @executable, @exec_config)`,
    );
    const tx = this.db.transaction((items: NoteMeta[]) => {
      for (const n of items) {
        stmt.run({
          id: n.id,
          name: n.name,
          description: n.description,
          file: n.file,
          color: n.color ?? null,
          favorite: n.favorite ? 1 : 0,
          pinned: n.pinned ? 1 : 0,
          notebook_id: n.notebookId ?? null,
          sort_order: n.sortOrder ?? 0,
          created_at: n.createdAt,
          updated_at: n.updatedAt,
          executable: n.executable ? 1 : 0,
          exec_config: n.execConfig ? JSON.stringify(n.execConfig) : null,
        });
      }
    });
    tx(notes);
  }

  /** 删除笔记：事务内先删资源登记行，再删笔记行 */
  deleteNote(id: string): void {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM note_assets WHERE note_id = ?').run(id);
      this.db.prepare('DELETE FROM notes WHERE id = ?').run(id);
    });
    tx();
  }

  /** 批量更新笔记排序（事务） */
  reorderNotes(order: Record<string, number>): void {
    const stmt = this.db.prepare('UPDATE notes SET sort_order = ? WHERE id = ?');
    const tx = this.db.transaction((entries: [string, number][]) => {
      for (const [id, idx] of entries) stmt.run(idx, id);
    });
    tx(Object.entries(order));
  }

  /** 批量设置归属笔记本；返回受影响行数 */
  batchSetNotebook(ids: string[], notebookId: string | null): number {
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => '?').join(', ');
    const stmt = this.db.prepare(
      `UPDATE notes SET notebook_id = ?, updated_at = ? WHERE id IN (${placeholders})`,
    );
    const tx = this.db.transaction(() => stmt.run(notebookId, Date.now(), ...ids).changes);
    return tx();
  }

  /** 批量删除笔记（事务；返回删除行数） */
  batchDeleteNotes(ids: string[]): number {
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => '?').join(', ');
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM note_assets WHERE note_id IN (${placeholders})`).run(...ids);
      return this.db.prepare(`DELETE FROM notes WHERE id IN (${placeholders})`).run(...ids).changes;
    });
    return tx();
  }

  /** 全部正文文件名（孤儿巡检用） */
  listNoteFiles(): string[] {
    const rows = this.db.prepare('SELECT file FROM notes').all() as { file: string }[];
    return rows.map((r) => r.file);
  }

  private rowToNote(r: Record<string, unknown>): NoteMeta {
    return {
      id: r.id as string,
      name: r.name as string,
      description: r.description as string,
      file: r.file as string,
      color: ((r.color as string | null) || undefined) as NoteColorKey | undefined,
      favorite: Boolean(r.favorite),
      pinned: Boolean(r.pinned),
      notebookId: (r.notebook_id as string | null) ?? undefined,
      sortOrder: (r.sort_order as number) ?? 0,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
      executable: Boolean(r.executable),
      execConfig: parseExecConfig(r.exec_config),
    };
  }

  // ---------- Note Exec Log ----------

  createExecRun(run: NoteExecRunRow): void {
    this.db
      .prepare(
        `INSERT INTO note_exec_runs (id, note_id, note_name, mode, status, on_fail, platform, started_at, ended_at, error)
         VALUES (@id, @note_id, @note_name, @mode, @status, @on_fail, @platform, @started_at, @ended_at, @error)`,
      )
      .run({
        id: run.id,
        note_id: run.noteId,
        note_name: run.noteName,
        mode: run.mode,
        status: run.status,
        on_fail: run.onFail,
        platform: run.platform,
        started_at: run.startedAt,
        ended_at: run.endedAt ?? null,
        error: run.error ?? null,
      });
  }

  /** 更新执行会话（会话开始时先落库，结束时补终态；单元行外键依赖该行先存在） */
  updateExecRun(
    id: string,
    patch: { status?: string; endedAt?: number; error?: string },
  ): void {
    this.db
      .prepare(
        `UPDATE note_exec_runs
         SET status = COALESCE(@status, status),
             ended_at = COALESCE(@ended_at, ended_at),
             error = COALESCE(@error, error)
         WHERE id = @id`,
      )
      .run({
        id,
        status: patch.status ?? null,
        ended_at: patch.endedAt ?? null,
        error: patch.error ?? null,
      });
  }

  createExecUnitRun(unit: NoteExecUnitRunRow): void {
    this.db
      .prepare(
        `INSERT INTO note_exec_unit_runs
         (id, run_id, unit_id, kind, label, language, entity_id, status, exit_code, error, output, truncated, started_at, ended_at)
         VALUES (@id, @run_id, @unit_id, @kind, @label, @language, @entity_id, @status, @exit_code, @error, @output, @truncated, @started_at, @ended_at)`,
      )
      .run({
        id: unit.id,
        run_id: unit.runId,
        unit_id: unit.unitId,
        kind: unit.kind,
        label: unit.label,
        language: unit.language ?? null,
        entity_id: unit.entityId ?? null,
        status: unit.status,
        exit_code: unit.exitCode ?? null,
        error: unit.error ?? null,
        output: unit.output,
        truncated: unit.truncated ? 1 : 0,
        started_at: unit.startedAt ?? null,
        ended_at: unit.endedAt ?? null,
      });
  }

  /** 按笔记列出执行会话（时间倒序；含单元数与失败数聚合，不含输出正文） */
  listExecRuns(noteId: string, limit: number): NoteExecRunSummary[] {
    const rows = this.db
      .prepare(
        `SELECT r.*,
           (SELECT COUNT(*) FROM note_exec_unit_runs u WHERE u.run_id = r.id) AS unit_count,
           (SELECT COUNT(*) FROM note_exec_unit_runs u WHERE u.run_id = r.id AND u.status = 'failed') AS failed_count
         FROM note_exec_runs r
         WHERE r.note_id = ?
         ORDER BY r.started_at DESC
         LIMIT ?`,
      )
      .all(noteId, limit) as Record<string, unknown>[];
    return rows.map((r) => this.rowToExecRunSummary(r));
  }

  /** 执行会话详情（校验笔记归属；含单元日志） */
  getExecRun(noteId: string, runId: string): NoteExecRunDetail | undefined {
    const row = this.db
      .prepare(
        `SELECT r.*,
           (SELECT COUNT(*) FROM note_exec_unit_runs u WHERE u.run_id = r.id) AS unit_count,
           (SELECT COUNT(*) FROM note_exec_unit_runs u WHERE u.run_id = r.id AND u.status = 'failed') AS failed_count
         FROM note_exec_runs r
         WHERE r.id = ? AND r.note_id = ?`,
      )
      .get(runId, noteId) as Record<string, unknown> | undefined;
    if (!row) return undefined;

    const unitRows = this.db
      .prepare('SELECT * FROM note_exec_unit_runs WHERE run_id = ? ORDER BY rowid ASC')
      .all(runId) as Record<string, unknown>[];

    const summary = this.rowToExecRunSummary(row);
    return {
      ...summary,
      units: unitRows.map((u) => ({
        unitId: u.unit_id as string,
        kind: u.kind as NoteExecRunDetail['units'][number]['kind'],
        label: u.label as string,
        language: (u.language as NoteExecRunDetail['units'][number]['language']) ?? undefined,
        entityId: (u.entity_id as string | null) ?? undefined,
        status: u.status as NoteExecRunDetail['units'][number]['status'],
        exitCode: (u.exit_code as number | null) ?? null,
        error: (u.error as string | null) ?? undefined,
        output: (u.output as string) ?? '',
        truncated: Boolean(u.truncated),
        startedAt: (u.started_at as number | null) ?? undefined,
        endedAt: (u.ended_at as number | null) ?? undefined,
      })),
    };
  }

  /** 删除早于阈值的执行会话（级联删单元行），返回删除条数 */
  deleteExpiredExecRuns(before: number): number {
    return this.db.prepare('DELETE FROM note_exec_runs WHERE started_at < ?').run(before).changes;
  }

  private rowToExecRunSummary(r: Record<string, unknown>): NoteExecRunSummary {
    return {
      id: r.id as string,
      noteId: r.note_id as string,
      noteName: r.note_name as string,
      mode: r.mode as NoteExecRunSummary['mode'],
      status: r.status as NoteExecRunSummary['status'],
      onFail: r.on_fail as NoteExecRunSummary['onFail'],
      platform: r.platform as NoteExecRunSummary['platform'],
      startedAt: r.started_at as number,
      endedAt: (r.ended_at as number | null) ?? undefined,
      unitCount: (r.unit_count as number) ?? 0,
      failedCount: (r.failed_count as number) ?? 0,
      error: (r.error as string | null) ?? undefined,
    };
  }

  // ---------- Note Asset ----------

  listAssetsByNote(noteId: string): NoteAsset[] {
    const rows = this.db
      .prepare('SELECT * FROM note_assets WHERE note_id = ?')
      .all(noteId) as Record<string, unknown>[];
    return rows.map((r) => this.rowToAsset(r));
  }

  createAsset(a: NoteAsset): void {
    this.db
      .prepare(
        `INSERT INTO note_assets (id, note_id, filename, original_name, mime, size, kind, created_at)
         VALUES (@id, @note_id, @filename, @original_name, @mime, @size, @kind, @created_at)`,
      )
      .run({
        id: a.id,
        note_id: a.noteId,
        filename: a.filename,
        original_name: a.originalName,
        mime: a.mime,
        size: a.size,
        kind: a.kind,
        created_at: a.createdAt,
      });
  }

  /** 删除某笔记全部资源登记行，返回去重后的 filename 清单 */
  deleteAssetsByNote(noteId: string): string[] {
    const rows = this.db
      .prepare('SELECT DISTINCT filename FROM note_assets WHERE note_id = ?')
      .all(noteId) as { filename: string }[];
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM note_assets WHERE note_id = ?').run(noteId);
      this.db.prepare('DELETE FROM notes WHERE id = ?').run(noteId);
    });
    tx();
    return rows.map((r) => r.filename);
  }

  countAssetRefs(filename: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM note_assets WHERE filename = ?')
      .get(filename) as { n: number };
    return row.n;
  }

  findAssetByFilename(filename: string): NoteAsset | undefined {
    const row = this.db
      .prepare('SELECT * FROM note_assets WHERE filename = ? LIMIT 1')
      .get(filename) as Record<string, unknown> | undefined;
    return row ? this.rowToAsset(row) : undefined;
  }

  private rowToAsset(r: Record<string, unknown>): NoteAsset {
    const filename = r.filename as string;
    const rawKind = r.kind as string | null | undefined;
    return {
      id: r.id as string,
      noteId: r.note_id as string,
      filename,
      originalName: (r.original_name as string | null | undefined) || filename,
      mime: r.mime as string,
      size: r.size as number,
      kind: rawKind === 'attachment' ? 'attachment' : 'image',
      createdAt: r.created_at as number,
    };
  }

  close(): void {
    this.db.close();
  }
}
