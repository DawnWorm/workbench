import { spawn } from 'cross-spawn';
import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { AgentChatEvent, AgentId, AgentUsage } from '@workbench/shared';
import type { AgentProvider, SpawnSpec } from '../types.js';
import { createStreamState } from '../types.js';

/** 去掉 ANSI 颜色/控制序列，避免日志里出现不可见字符 */
const ANSI_PATTERN = /\u001b\[[0-9;?]*[a-zA-Z]|\u001b\][^\u0007]*\u0007|\r/g;

function cleanLine(line: string): string {
  return line.replace(ANSI_PATTERN, '').trim();
}

/** 转圈符 / 进度符号这类「无文字内容」的行不算诊断信息 */
function isNoiseLine(line: string): boolean {
  if (!line) return true;
  return line.replace(/[^\p{L}\p{N}]/gu, '').length === 0;
}

export interface SessionCounters {
  toolCalls: number;
  commandCalls: number;
  commandFailures: number;
  fileChanges: number;
  errors: number;
}

export interface SessionEndPayload {
  status: 'ok' | 'error' | 'cancelled';
  usage?: AgentUsage;
  counters: SessionCounters;
  startedAt: number;
  endedAt: number;
  exitCode?: number | null;
  error?: string;
}

export interface ChatSessionInit {
  agentId: AgentId;
  provider: AgentProvider;
  spec: SpawnSpec;
  model?: string;
  permissionMode?: string;
  cwd?: string;
  /** 单轮最大时长（毫秒），超时强制结束 */
  maxDurationMs?: number;
}

/**
 * 一次无头会话：拉起进程 → 按行切分 stdout → 交给 provider 归一化 → 通过事件总线吐给上层。
 * 这一层不认识任何具体智能体，只依赖 AgentProvider 与统一事件。
 */
export class ChatSession extends EventEmitter {
  readonly id = randomUUID();
  readonly agentId: AgentId;
  readonly model?: string;
  readonly permissionMode?: string;
  readonly cwd?: string;
  readonly startedAt = Date.now();

  /** CLI 自报的会话 id（用于续接） */
  sessionIdFromCli?: string;

  /** CLI 回显的实际模型（env.info） */
  reportedModel?: string;

  /** 环境摘要：用于解释 input tokens 里的系统提示/插件开销 */
  envSummary?: { tools: number; mcpServers: number; cliVersion?: string };

  private readonly provider: AgentProvider;
  private readonly spec: SpawnSpec;
  private readonly maxDurationMs: number;

  private child: ChildProcess | null = null;
  private stdoutBuf = '';
  private stderrBuf = '';
  private parseSeq = 0;
  private emitSeq = 0;
  private readonly streamState = createStreamState();
  private usage: AgentUsage | undefined;
  private counters: SessionCounters = {
    toolCalls: 0,
    commandCalls: 0,
    commandFailures: 0,
    fileChanges: 0,
    errors: 0,
  };
  private ended = false;
  private killTimer: NodeJS.Timeout | undefined;
  private deadline: NodeJS.Timeout | undefined;

  constructor(init: ChatSessionInit) {
    super();
    this.agentId = init.agentId;
    this.provider = init.provider;
    this.spec = init.spec;
    this.model = init.model;
    this.permissionMode = init.permissionMode;
    this.cwd = init.cwd;
    this.maxDurationMs = init.maxDurationMs ?? 20 * 60_000;
  }

  get status(): 'running' | 'ok' | 'error' | 'cancelled' {
    if (!this.ended) return 'running';
    return this.endStatus;
  }

  private endStatus: 'ok' | 'error' | 'cancelled' = 'ok';

  start(): void {
    const isWin = process.platform === 'win32';
    try {
      this.child = spawn(this.spec.cmd, this.spec.args, {
        cwd: this.spec.cwd,
        env: { ...process.env, ...(this.spec.env ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        // POSIX：自成进程组，便于整组终止；Windows 用 taskkill /T
        detached: !isWin,
      });
    } catch (err) {
      this.emitEvent({
        type: 'error',
        message: `sys:agentSpawnFailed:${JSON.stringify({ p1: (err as Error).message })}`,
      });
      this.finish('error', (err as Error).message);
      return;
    }

    const child = this.child;
    child.stdin?.on('error', () => {
      /* 进程提前退出时写 stdin 会报 EPIPE，忽略 */
    });
    child.stdin?.end(this.spec.stdin ?? '');

    child.stdout?.on('data', (chunk: Buffer) => this.feedStdout(chunk.toString('utf8')));
    child.stderr?.on('data', (chunk: Buffer) => this.feedStderr(chunk.toString('utf8')));

    child.on('error', (err) => {
      this.emitEvent({ type: 'error', message: err.message });
      this.finish('error', err.message);
    });

    child.on('close', (code) => {
      this.flushStdout();
      this.flushStderr();
      const status = this.endStatus === 'cancelled' ? 'cancelled' : code === 0 ? 'ok' : 'error';
      this.finish(status, code === 0 ? undefined : `sys:exitCode:${JSON.stringify({ p1: String(code) })}`);
    });

    this.deadline = setTimeout(() => {
      this.emitEvent({
        type: 'error',
        message: `sys:turnTimeout:${JSON.stringify({ p1: Math.round(this.maxDurationMs / 60000) })}`,
      });
      this.cancel('timeout');
    }, this.maxDurationMs);
  }

  cancel(reason: 'user' | 'timeout' = 'user'): void {
    if (this.ended) return;
    this.endStatus = 'cancelled';
    const child = this.child;
    if (!child?.pid) {
      this.finish('cancelled', reason === 'timeout' ? '超时终止' : '用户取消');
      return;
    }

    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
        this.finish('cancelled', reason === 'timeout' ? '超时终止' : '用户取消');
      });
      return;
    }

    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        /* 已退出 */
      }
    }
    // 3 秒后仍未退出则强杀
    this.killTimer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* 已退出 */
      }
    }, 3000);
  }

  private feedStdout(chunk: string): void {
    this.stdoutBuf += chunk;
    let idx = this.stdoutBuf.indexOf('\n');
    while (idx >= 0) {
      const line = cleanLine(this.stdoutBuf.slice(0, idx));
      this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
      this.handleLine(line);
      idx = this.stdoutBuf.indexOf('\n');
    }
  }

  private flushStdout(): void {
    const rest = cleanLine(this.stdoutBuf);
    this.stdoutBuf = '';
    if (rest) this.handleLine(rest);
  }

  private feedStderr(chunk: string): void {
    this.stderrBuf += chunk;
    let idx = this.stderrBuf.indexOf('\n');
    while (idx >= 0) {
      const line = cleanLine(this.stderrBuf.slice(0, idx));
      this.stderrBuf = this.stderrBuf.slice(idx + 1);
      if (!isNoiseLine(line)) this.emitEvent({ type: 'log', level: 'info', text: line });
      idx = this.stderrBuf.indexOf('\n');
    }
  }

  private flushStderr(): void {
    const rest = cleanLine(this.stderrBuf);
    this.stderrBuf = '';
    if (!isNoiseLine(rest)) this.emitEvent({ type: 'log', level: 'info', text: rest });
  }

  private handleLine(line: string): void {
    if (isNoiseLine(line)) return;
    this.parseSeq += 1;

    let events: AgentChatEvent[];
    try {
      // stream 状态每会话一份，provider 解析 delta 时累积、assistant 消息到达时收口
      events = this.provider.parseLine(line, {
        agentId: this.agentId,
        seq: this.parseSeq,
        stream: this.streamState,
      });
    } catch (err) {
      events = [
        { type: 'log', level: 'warn', text: `解析输出失败：${(err as Error).message}` },
        { type: 'raw', line },
      ];
    }

    for (const event of events) {
      this.trackEvent(event);
      this.emitEvent(event);
    }
  }

  /** 归因统计：不依赖 CLI 上报，任何智能体都能算出工具/命令/文件计数 */
  private trackEvent(event: AgentChatEvent): void {
    switch (event.type) {
      case 'session.started':
        if (event.sessionId) this.sessionIdFromCli = event.sessionId;
        break;
      case 'env.info':
        if (event.model) this.reportedModel = event.model;
        this.envSummary = {
          tools: event.tools?.length ?? this.envSummary?.tools ?? 0,
          mcpServers: event.mcpServers?.length ?? this.envSummary?.mcpServers ?? 0,
          cliVersion: event.cliVersion ?? this.envSummary?.cliVersion,
        };
        break;
      case 'usage':
        this.usage = mergeUsage(this.usage, event.usage);
        break;
      case 'tool.call':
        this.counters.toolCalls += 1;
        break;
      case 'command.started':
        this.counters.commandCalls += 1;
        break;
      case 'command.finished':
        if (typeof event.exitCode === 'number' && event.exitCode !== 0) {
          this.counters.commandFailures += 1;
        }
        break;
      case 'file.change':
        this.counters.fileChanges += 1;
        break;
      case 'error':
      case 'turn.failed':
        this.counters.errors += 1;
        break;
      default:
        break;
    }
  }

  private emitEvent(event: AgentChatEvent): void {
    this.emitSeq += 1;
    this.emit('event', { seq: this.emitSeq, event });
  }

  private finish(status: 'ok' | 'error' | 'cancelled', error?: string): void {
    if (this.ended) return;
    this.ended = true;
    this.endStatus = status;
    if (this.deadline) clearTimeout(this.deadline);
    if (this.killTimer) clearTimeout(this.killTimer);

    const endedAt = Date.now();
    // 本轮执行总时长：CLI 未上报（如 trae / codex）时用墙钟兜底，保证每轮都有「总时长」
    const durationMs =
      this.usage?.durationMs && this.usage.durationMs > 0
        ? this.usage.durationMs
        : endedAt - this.startedAt;
    const usage: AgentUsage = this.usage
      ? { ...this.usage, durationMs }
      : { durationMs, source: 'partial' };
    this.usage = usage;

    const payload: SessionEndPayload = {
      status,
      usage,
      counters: { ...this.counters },
      startedAt: this.startedAt,
      endedAt,
      exitCode: this.child?.exitCode ?? null,
      error,
    };
    this.emit('end', payload);
  }
}

/** 多段 usage 合并：后到的非空字段覆盖（claude 会逐条给 assistant.usage） */
function mergeUsage(prev: AgentUsage | undefined, next: AgentUsage): AgentUsage {
  if (!prev) return next;
  const pick = <K extends keyof AgentUsage>(key: K): AgentUsage[K] =>
    next[key] !== undefined ? next[key] : prev[key];

  return {
    inputTokens: pick('inputTokens'),
    outputTokens: pick('outputTokens'),
    cacheReadTokens: pick('cacheReadTokens'),
    cacheCreationTokens: pick('cacheCreationTokens'),
    reasoningTokens: pick('reasoningTokens'),
    costUsd: pick('costUsd'),
    credits: pick('credits'),
    costBasis: pick('costBasis'),
    durationMs: pick('durationMs'),
    apiDurationMs: pick('apiDurationMs'),
    ttftMs: pick('ttftMs'),
    numTurns: pick('numTurns'),
    modelUsage: next.modelUsage ?? prev.modelUsage,
    source: next.source === 'unavailable' && prev.source !== 'unavailable' ? prev.source : next.source,
  };
}
