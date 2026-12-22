import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {
  IndexProgress,
  IndexState,
  IndexStatus,
  SearchSettings,
} from '@workbench/shared';
import { indexServing, servingVersionOf, tokenizeForIndex } from '@workbench/shared';
import type { SettingsService } from '../../services/settings.service.js';
import { withSearchDefaults } from '../../services/search.settings.js';
import { ValidationError } from '../../errors.js';
import { isSearchConfigured, searchManifestFingerprint } from '../index-status.js';
import { extractByKind } from '../extract/index.js';
import { prescan, type PrescanResult } from './manifest.js';
import { buildIndex, isAbortError } from './builder.js';
import { OcrQueue } from '../ocr/queue.js';
import type { OcrEngine } from '../ocr/types.js';
import {
  BUILD_DB_NAME,
  INDEX_DB_NAME,
  META_KEYS,
  PREV_DB_NAME,
  ensureSchema,
  getAllMeta,
  openIndexDatabase,
  setMeta,
} from './queries.js';

interface CurrentIndex {
  meta: Record<string, string>;
  filesIndexed: number;
}

interface BuildTask {
  kind: 'build' | 'rebuild';
  controller: AbortController;
  progress: IndexProgress;
}

/** 增量更新结果（§9.3） */
export interface RefreshResult {
  /** 是否跳过（未建立 / 配置已变更 / 任务进行中） */
  skipped: boolean;
  reason?: string;
  scanned: number;
  added: number;
  updated: number;
  removed: number;
  /** 触发数量或时间预算，剩余待下一轮 */
  truncated: boolean;
}

/** 单轮增量预算（§9.3 防抖与限速） */
const REFRESH_MAX_OPS = 2000;
const REFRESH_TIME_BUDGET_MS = 30_000;
/** 自动增量：启动后 30s 一次，此后每 10 分钟 */
const AUTO_REFRESH_INITIAL_MS = 30_000;
const AUTO_REFRESH_INTERVAL_MS = 10 * 60_000;

const PROGRESS_THROTTLE_MS = 200;
/** 服务启动后遗留 OCR 待处理的自动续跑延迟（D15） */
const OCR_RESUME_DELAY_MS = 10_000;

/** OCR 排空触发结果（D16） */
export interface OcrStartResult {
  started: boolean;
  running: boolean;
  pending: number;
}

/** OCR 排空取消结果（D19）：当前批次结束后停止，已处理结果保留 */
export interface OcrCancelResult {
  running: boolean;
  pending: number;
}

/**
 * 索引生命周期（§9.1 / §9.2）：状态派生、建立/重建、暂停/继续/取消、清理。
 * 原子替换前不触碰旧库；禁止对 FTS 表执行 optimize。
 */
export class IndexManager extends EventEmitter {
  private current: CurrentIndex | null = null;
  private task: BuildTask | null = null;
  private taskPromise: Promise<void> | null = null;
  private paused = false;
  private failure: string | null = null;
  private lastEmit = 0;
  private refreshing = false;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshInterval: ReturnType<typeof setInterval> | null = null;
  private ocrRunning = false;
  /** 用户取消时置 true，通知排空循环在当前批次结束后退出（D14） */
  private ocrCancelled = false;
  private ocrPending = 0;
  private ocrDone = 0;

  constructor(
    private readonly deps: {
      dataDir: string;
      settings: SettingsService;
      ocr?: OcrEngine;
      /** OCR 并发识别度（默认 4，范围 1–8；D20） */
      ocrConcurrency?: number;
      /** 测试注入：启动续跑延迟，缺省 10s */
      ocrResumeDelayMs?: number;
    },
  ) {
    super();
  }

  get dbPath(): string {
    return path.join(this.deps.dataDir, INDEX_DB_NAME);
  }

  get buildPath(): string {
    return path.join(this.deps.dataDir, BUILD_DB_NAME);
  }

  get prevPath(): string {
    return path.join(this.deps.dataDir, PREV_DB_NAME);
  }

  /** 启动时读一次 meta；运行期不主动 stat 索引（异常由查询层惰性降级） */
  init(): void {
    this.reloadMeta();
    this.scheduleOcrResume();
  }

  /** 服务启动后遗留 ocr_pending 的自动续跑（D15）：OCR 开启且引擎可用时延迟启动 */
  private scheduleOcrResume(): void {
    const engine = this.deps.ocr;
    const search = withSearchDefaults(this.deps.settings.get());
    if (this.ocrPending <= 0 || !engine?.available || !search.index.ocr || !this.current) return;
    const timer = setTimeout(() => this.startOcrDrain(), this.deps.ocrResumeDelayMs ?? OCR_RESUME_DELAY_MS);
    timer.unref?.();
  }

  private reloadMeta(): void {
    this.current = null;
    this.ocrPending = 0;
    this.ocrDone = 0;
    if (!fs.existsSync(this.dbPath)) return;
    try {
      const db = openIndexDatabase(this.dbPath, true);
      try {
        const meta = getAllMeta(db);
        const filesIndexed = Number(meta[META_KEYS.filesIndexed] ?? 0) || 0;
        const counts = db
          .prepare("SELECT state, COUNT(*) AS n FROM files WHERE state IN ('ocr_pending', 'ocr_done') GROUP BY state")
          .all() as Array<{ state: string; n: number }>;
        for (const row of counts) {
          if (row.state === 'ocr_pending') this.ocrPending = row.n;
          if (row.state === 'ocr_done') this.ocrDone = row.n;
        }
        this.current = { meta, filesIndexed };
      } finally {
        db.close();
      }
    } catch {
      this.current = null;
    }
  }

  private measureSize(): number {
    let total = 0;
    for (const file of [this.dbPath, `${this.dbPath}-wal`]) {
      try {
        total += fs.statSync(file).size;
      } catch {
        /* 文件不存在 */
      }
    }
    return total;
  }

  private emitStatus(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastEmit < PROGRESS_THROTTLE_MS) return;
    this.lastEmit = now;
    this.emit('status', this.getStatus());
  }

  getStatus(): IndexStatus {
    const search = withSearchDefaults(this.deps.settings.get());
    const configured = isSearchConfigured(search);
    const fingerprint = configured ? searchManifestFingerprint(search) : null;
    const hasIndex = this.current !== null;
    const indexFingerprint = this.current?.meta[META_KEYS.manifestFingerprint];

    let state: IndexState;
    if (!search.contentEnabled) state = 'disabled';
    else if (!configured) state = 'unconfigured';
    else if (this.task) state = this.task.kind === 'rebuild' ? 'rebuilding' : 'building';
    else if (this.paused) state = 'paused';
    else if (this.failure) state = 'failed';
    else if (!hasIndex) state = 'not_built';
    else if (indexFingerprint !== fingerprint) state = 'stale';
    else state = 'ready';

    const usable = hasIndex && Boolean(indexFingerprint);
    const serving = indexServing(state, usable);
    const baseline = Number(this.current?.meta[META_KEYS.sizeBaseline] ?? 0) || undefined;
    const builtAt = Number(this.current?.meta[META_KEYS.builtAt] ?? 0) || undefined;
    const lastScanAt = Number(this.current?.meta[META_KEYS.lastScanAt] ?? 0) || undefined;

    return {
      state,
      serving,
      servingVersion: servingVersionOf(state, usable),
      progress: this.task?.progress,
      filesTotal: this.task?.progress.total || undefined,
      filesIndexed: this.current?.filesIndexed ?? 0,
      sizeBytes: this.measureSize(),
      baselineSizeBytes: baseline,
      manifestFingerprint: indexFingerprint ?? null,
      builtAt,
      lastScanAt,
      error: this.failure ?? undefined,
      ocr: {
        available: Boolean(this.deps.ocr?.available),
        reason: this.deps.ocr?.reason,
        pending: this.ocrPending,
        done: this.ocrDone,
        running: this.ocrRunning,
      },
    };
  }

  private requireConfigured(): SearchSettings {
    const search = withSearchDefaults(this.deps.settings.get());
    if (!search.contentEnabled) throw new ValidationError('请先开启本机内容检索');
    if (!isSearchConfigured(search)) throw new ValidationError('请先配置默认检索目录与文件类型');
    return search;
  }

  prescan(): Promise<PrescanResult> {
    const search = withSearchDefaults(this.deps.settings.get());
    return prescan(search, { signal: this.task?.controller.signal });
  }

  /** 查询异常惰性降级（§9.1）：本次按仅文件名兜底，状态转 failed 提示重建 */
  reportQueryFailure(err: Error): void {
    this.failure = `索引异常：${err.message}`;
    this.current = null;
    this.paused = false;
    this.emitStatus(true);
  }

  /** 等待当前建立/重建任务结束（测试与优雅停机用） */
  async waitForIdle(): Promise<void> {
    await this.taskPromise;
  }

  /** 建立 / 重建（§9.2）；重建期间旧库继续服务 */
  async startBuild(): Promise<IndexStatus> {
    if (this.task) throw new ValidationError('索引任务已在进行中');
    const search = this.requireConfigured();
    const fingerprint = searchManifestFingerprint(search);
    const controller = new AbortController();
    this.task = {
      kind: this.current ? 'rebuild' : 'build',
      controller,
      progress: { phase: 'scan', done: 0, total: 0 },
    };
    this.paused = false;
    this.failure = null;
    this.ocrCancelled = false;
    this.emitStatus(true);

    let completed = false;
    this.taskPromise = (async () => {
      try {
        const scan = await prescan(search, { signal: controller.signal });
        if (this.task) this.task.progress = { phase: 'extract', done: 0, total: scan.totalFiles };
        this.emitStatus(true);
        await buildIndex({
          settings: search,
          fingerprint,
          buildPath: this.buildPath,
          candidates: scan.candidates,
          signal: controller.signal,
          onProgress: (progress) => {
            if (this.task) this.task.progress = progress;
            this.emitStatus();
          },
        });
        if (controller.signal.aborted) {
          const err = new Error('索引建立已中止');
          err.name = 'AbortError';
          throw err;
        }
        await this.swap();
        this.paused = false;
        this.failure = null;
        this.reloadMeta();
        completed = true;
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) {
          if (controller.signal.reason === 'cancel') {
            await this.removeBuildFiles();
            this.paused = false;
          } else {
            this.paused = true;
          }
        } else {
          this.failure = (err as Error).message || '索引建立失败';
          this.paused = false;
        }
      } finally {
        this.task = null;
        this.taskPromise = null;
        this.emitStatus(true);
        // 建库成功后必须在任务清理之后启动 OCR（D13）：runOcrQueue 旧实现在 task 非空时直接 no-op
        if (completed) queueMicrotask(() => this.startOcrDrain());
      }
    })();

    return this.getStatus();
  }

  /** 原子替换：新库落位、旧库删除；写入体积基线（§9.2 步骤 7） */
  private async swap(): Promise<void> {
    const buildDb = this.buildPath;
    const currentDb = this.dbPath;
    // 临时库已 checkpoint；残留 WAL/SHM 必须先清掉再重命名
    await fsp.unlink(`${buildDb}-wal`).catch(() => {});
    await fsp.unlink(`${buildDb}-shm`).catch(() => {});
    if (process.platform === 'win32') {
      await fsp.unlink(this.prevPath).catch(() => {});
      if (fs.existsSync(currentDb)) await fsp.rename(currentDb, this.prevPath);
      await fsp.rename(buildDb, currentDb);
      await fsp.unlink(this.prevPath).catch(() => {});
      await fsp.unlink(`${this.prevPath}-wal`).catch(() => {});
      await fsp.unlink(`${this.prevPath}-shm`).catch(() => {});
    } else {
      // POSIX：先清旧 WAL，再原子覆盖；旧文件句柄若存在仍可读完旧 inode
      await fsp.unlink(`${currentDb}-wal`).catch(() => {});
      await fsp.unlink(`${currentDb}-shm`).catch(() => {});
      await fsp.rename(buildDb, currentDb);
    }

    // 收尾：写入体积基线（checkpoint 后按统一口径统计）
    const db = openIndexDatabase(currentDb);
    try {
      ensureSchema(db);
      const size = fs.statSync(currentDb).size;
      setMeta(db, META_KEYS.sizeBaseline, size);
      setMeta(db, META_KEYS.lastScanAt, Date.now());
      db.pragma('wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }
    await fsp.unlink(`${currentDb}-wal`).catch(() => {});
  }

  private async removeBuildFiles(): Promise<void> {
    for (const file of [this.buildPath, `${this.buildPath}-wal`, `${this.buildPath}-shm`]) {
      await fsp.unlink(file).catch(() => {});
    }
  }

  pause(): IndexStatus {
    if (this.task) {
      this.task.controller.abort('pause');
    } else if (fs.existsSync(this.buildPath)) {
      // 只有存在可续建的临时库时才允许暂停
      this.paused = true;
    }
    this.emitStatus(true);
    return this.getStatus();
  }

  async resume(): Promise<IndexStatus> {
    if (this.task) return this.getStatus();
    if (!this.paused) throw new ValidationError('索引未处于暂停状态');
    this.paused = false;
    return this.startBuild();
  }

  async cancel(): Promise<IndexStatus> {
    // 通知后台 OCR 排空在当前批次结束后退出（D14）
    this.ocrCancelled = true;
    if (this.task) {
      this.task.controller.abort('cancel');
      await this.taskPromise;
    } else {
      await this.removeBuildFiles();
      this.paused = false;
    }
    this.emitStatus(true);
    return this.getStatus();
  }

  /**
   * 增量更新（§9.3）：仅 stat 比对 mtime/size，不读未变化文件；
   * 删除 → 删 files + files_fts + ocr_texts；新增/修改 → 重抽取并覆盖 FTS 行。
   * 配置变更（stale）时不自动重建，直接跳过。
   */
  async refresh(): Promise<RefreshResult> {
    const skipped = (reason: string): RefreshResult => ({
      skipped: true,
      reason,
      scanned: 0,
      added: 0,
      updated: 0,
      removed: 0,
      truncated: false,
    });
    if (this.task || this.refreshing) return skipped('索引任务进行中');
    const search = withSearchDefaults(this.deps.settings.get());
    if (!search.contentEnabled) return skipped('本机内容检索已关闭');
    if (!isSearchConfigured(search)) return skipped('未配置默认检索目录与文件类型');
    if (!this.current || !fs.existsSync(this.dbPath)) return skipped('索引尚未建立');
    if (this.current.meta[META_KEYS.manifestFingerprint] !== searchManifestFingerprint(search)) {
      return skipped('配置已变更，需重建索引');
    }

    this.refreshing = true;
    const started = Date.now();
    try {
      const scan = await prescan(search);
      const db = openIndexDatabase(this.dbPath);
      try {
        const rows = db
          .prepare('SELECT id, path, size, mtime FROM files')
          .all() as Array<{ id: number; path: string; size: number; mtime: number }>;
        const existing = new Map(rows.map((r) => [r.path, r]));
        const candidates = new Map(scan.candidates.map((c) => [c.path, c]));

        const removeFile = db.prepare('DELETE FROM files WHERE id = ?');
        const removeFts = db.prepare('DELETE FROM files_fts WHERE rowid = ?');
        const removeOcr = db.prepare('DELETE FROM ocr_texts WHERE file_id = ?');
        const insertFile = db.prepare(
          `INSERT INTO files(path, name, ext, kind, size, mtime, state)
           VALUES(@path, @name, @ext, @kind, @size, @mtime, 'pending')`,
        );
        const selectId = db.prepare('SELECT id FROM files WHERE path = ?');
        const updateState = db.prepare('UPDATE files SET state = ?, error = ?, indexed_at = ? WHERE id = ?');
        const insertFts = db.prepare('INSERT INTO files_fts(rowid, body) VALUES(?, ?)');

        // 1) 删除：库中存在、磁盘已不存在（不做 optimize，仅逻辑删除）
        const missing = rows.filter((r) => !candidates.has(r.path));
        const removeTx = db.transaction((ids: number[]) => {
          for (const id of ids) {
            removeOcr.run(id);
            removeFts.run(id);
            removeFile.run(id);
          }
        });
        for (let i = 0; i < missing.length; i += 200) {
          removeTx(missing.slice(i, i + 200).map((r) => r.id));
        }

        // 2) 新增 / 修改：mtime + size 未变则跳过，不读内容
        let added = 0;
        let updated = 0;
        let ops = 0;
        let truncated = false;
        for (const candidate of scan.candidates) {
          if (ops >= REFRESH_MAX_OPS || Date.now() - started > REFRESH_TIME_BUDGET_MS) {
            truncated = true;
            break;
          }
          const row = existing.get(candidate.path);
          if (row && row.size === candidate.size && row.mtime === candidate.mtime) continue;

          let id: number;
          if (row) {
            id = row.id;
          } else {
            insertFile.run(candidate);
            const found = selectId.get(candidate.path) as { id: number } | undefined;
            if (!found) continue;
            id = found.id;
            added += 1;
          }

          const extracted = await extractByKind(candidate.kind, candidate.path, search.index);
          let state = extracted.state;
          const error = extracted.error ?? null;
          let tokens: string | null = null;
          if (state === 'indexed') {
            const words = tokenizeForIndex(extracted.text);
            if (words.length === 0) state = 'no_text';
            else tokens = words.join(' ');
          }
          removeFts.run(id);
          if (state === 'indexed' && tokens) insertFts.run(id, tokens);
          updateState.run(state, error, state === 'indexed' ? Date.now() : null, id);
          if (row) updated += 1;
          ops += 1;
        }

        // 3) 收尾：重算已索引数、刷新扫描时间
        const indexed = (db.prepare("SELECT COUNT(*) AS n FROM files WHERE state = 'indexed'").get() as { n: number }).n;
        setMeta(db, META_KEYS.filesIndexed, indexed);
        setMeta(db, META_KEYS.lastScanAt, Date.now());
        db.pragma('wal_checkpoint(TRUNCATE)');

        this.reloadMeta();
        this.emitStatus(true);
        return { skipped: false, scanned: scan.totalFiles, added, updated, removed: missing.length, truncated };
      } finally {
        db.close();
      }
    } finally {
      this.refreshing = false;
    }
  }

  /**
   * 启动后台 OCR 排空（D14/D16）：防重入，立即返回；引擎不可用 / 未开启 OCR / 无索引时不启动。
   * 每轮 `queue.drain` 用 60s 预算让出事件循环并刷新状态，结束后立即进入下一轮，
   * 直到 `pending=0`、用户取消或建库开始；`ocrRunning` 全程保持 true。
   */
  startOcrDrain(): OcrStartResult {
    const engine = this.deps.ocr;
    const search = withSearchDefaults(this.deps.settings.get());
    // 建库进行中不启动排空（与建库互斥）；建库成功后会由 finally 自动触发
    if (this.ocrRunning || this.task || !engine?.available || !search.index.ocr || !this.current) {
      return { started: false, running: this.ocrRunning, pending: this.ocrPending };
    }
    this.ocrRunning = true;
    this.ocrCancelled = false;
    this.emitStatus(true);
    void (async () => {
      try {
        const queue = new OcrQueue({
          dbPath: this.dbPath,
          engine,
          maxPages: () => withSearchDefaults(this.deps.settings.get()).index.ocrMaxPages,
          concurrency: this.deps.ocrConcurrency,
        });
        // 一次触发连续排空：单轮预算用尽后立即续排，直到清空 / 取消 / 建库开始（D14）
        while (!this.task && !this.ocrCancelled) {
          const result = await queue.drain({
            shouldStop: () => Boolean(this.task) || this.ocrCancelled,
            onBatch: () => {
              this.reloadMeta();
              this.emitStatus();
            },
          });
          this.reloadMeta();
          this.emitStatus();
          if (result.pending === 0 || !result.stopped) break;
        }
      } catch {
        /* 排空异常不阻断服务：状态在 finally 重新读取 */
      } finally {
        this.ocrRunning = false;
        this.ocrCancelled = false;
        this.reloadMeta();
        this.emitStatus(true);
      }
    })();
    return { started: true, running: true, pending: this.ocrPending };
  }

  /** 取消 OCR 排空（D19）：置取消标志，当前批次结束后停止，已处理结果保留 */
  cancelOcr(): OcrCancelResult {
    if (this.ocrRunning) this.ocrCancelled = true;
    return { running: this.ocrRunning, pending: this.ocrPending };
  }

  /** 启动自动增量（§9.3）：首轮 30s，此后每 10 分钟；仅在 ready 时执行 */
  startAutoRefresh(): void {
    if (this.refreshTimer || this.refreshInterval) return;
    this.refreshTimer = setTimeout(() => void this.autoRefreshTick(), AUTO_REFRESH_INITIAL_MS);
    this.refreshTimer.unref?.();
    this.refreshInterval = setInterval(() => void this.autoRefreshTick(), AUTO_REFRESH_INTERVAL_MS);
    this.refreshInterval.unref?.();
  }

  stopAutoRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    if (this.refreshInterval) clearInterval(this.refreshInterval);
    this.refreshTimer = null;
    this.refreshInterval = null;
  }

  private async autoRefreshTick(): Promise<void> {
    // 周期性扫描开关（默认关闭）：关闭时仅保留手动「立即更新」
    if (!withSearchDefaults(this.deps.settings.get()).autoRefresh) return;
    if (this.getStatus().state !== 'ready') return;
    try {
      await this.refresh();
      this.startOcrDrain();
    } catch {
      /* 下一轮再试 */
    }
  }

  async clear(): Promise<IndexStatus> {
    if (this.task) throw new ValidationError('索引任务进行中，无法清理');
    for (const file of [
      this.dbPath,
      `${this.dbPath}-wal`,
      `${this.dbPath}-shm`,
      this.buildPath,
      `${this.buildPath}-wal`,
      `${this.buildPath}-shm`,
      this.prevPath,
      `${this.prevPath}-wal`,
      `${this.prevPath}-shm`,
    ]) {
      await fsp.unlink(file).catch(() => {});
    }
    this.current = null;
    this.paused = false;
    this.failure = null;
    this.emitStatus(true);
    return this.getStatus();
  }
}
