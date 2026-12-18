import { useEffect, useMemo, useState } from 'react';
import {
  EXEC_LANGUAGES,
  type ExecLanguage,
  type NoteExecConfig,
  type NoteExecConfigInput,
  type RuntimeKind,
  type ToolRuntimeOverride,
} from '@workbench/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import { IconLock, IconPlus, IconTrash } from '../Icons';

interface InterpreterCandidate {
  path: string;
  version: string;
  source: string;
  isDefault?: boolean;
}

const KIND_BY_LANGUAGE: Record<ExecLanguage, RuntimeKind> = {
  python: 'python',
  js: 'node',
  java: 'java',
  shell: 'shell',
};

export interface NoteExecSettingsProps {
  noteId: string;
  config?: NoteExecConfig;
  onSave: (input: NoteExecConfigInput) => Promise<NoteExecConfig | void>;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

/** `.../bin/java(.exe)` → JDK Home */
function homeOfJavaPath(p: string): string {
  return p.replace(/[\\/]bin[\\/][^\\/]+$/, '');
}

/** 版本主号：1.8.0_x → 8；17.0.2 → 17 */
function javaMajor(version: string): number {
  const legacy = /^1\.(\d+)/.exec(version);
  if (legacy) return Number(legacy[1]);
  const m = /^(\d+)/.exec(version);
  return m ? Number(m[1]) : 0;
}

/**
 * 执行设置：按语言选择版本（Python / Node / JDK）+ 锁定快照
 * + 环境变量、启动参数、单块超时。
 * 未选择版本时跟随系统默认；锁定后执行使用保存时的快照。
 */
export function NoteExecSettings({ noteId, config, onSave }: NoteExecSettingsProps) {
  const { t } = useI18n();
  const [current, setCurrent] = useState<NoteExecConfig | undefined>(config);
  const [locks, setLocks] = useState<Record<ExecLanguage, boolean>>(() => {
    const init = {} as Record<ExecLanguage, boolean>;
    for (const lang of EXEC_LANGUAGES) init[lang] = Boolean(config?.runtimeOverrides?.[lang]?.locked);
    return init;
  });
  // python/js 的解释器路径；java 单独用 javaHome（决定 JShell / 独立进程）
  const [interpreters, setInterpreters] = useState<Partial<Record<ExecLanguage, string>>>({
    python: config?.interpreters?.python ?? '',
    js: config?.interpreters?.js ?? '',
  });
  const [javaHome, setJavaHome] = useState(config?.javaHome ?? '');
  const [candidates, setCandidates] = useState<Partial<Record<RuntimeKind, InterpreterCandidate[]>>>({});
  const [envRows, setEnvRows] = useState<{ key: string; value: string }[]>(() =>
    Object.entries(config?.env ?? {}).map(([key, value]) => ({ key, value })),
  );
  const [args, setArgs] = useState<string[]>(() => [...(config?.programArgs ?? [])]);
  const [timeoutSec, setTimeoutSec] = useState(() =>
    config?.timeoutMs ? String(Math.round(config.timeoutMs / 1000)) : '',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [savedAt, setSavedAt] = useState<number | undefined>(undefined);

  useEffect(() => {
    setCurrent(config);
  }, [config]);

  // 并行加载本机可用版本（python / node / java）
  useEffect(() => {
    let alive = true;
    void Promise.all(
      (['python', 'node', 'java'] as RuntimeKind[]).map(async (kind) => {
        try {
          const res = await api.post<{ candidates?: InterpreterCandidate[] }>(
            '/api/runtime/candidates',
            { kind },
          );
          return [kind, res.candidates ?? []] as const;
        } catch {
          return [kind, []] as const;
        }
      }),
    ).then((entries) => {
      if (alive) setCandidates(Object.fromEntries(entries));
    });
    return () => {
      alive = false;
    };
  }, []);

  const javaOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: { home: string; label: string; major: number }[] = [];
    for (const c of candidates.java ?? []) {
      const home = homeOfJavaPath(c.path);
      if (!home || seen.has(home)) continue;
      seen.add(home);
      list.push({ home, label: `${c.version} · ${c.source}`, major: javaMajor(c.version) });
    }
    if (javaHome && !seen.has(javaHome)) {
      list.push({ home: javaHome, label: baseName(javaHome), major: 0 });
    }
    return list;
  }, [candidates.java, javaHome]);

  const selectedJava = javaOptions.find((x) => x.home === javaHome);

  const toggleLock = (language: ExecLanguage) => {
    setLocks((prev) => ({ ...prev, [language]: !prev[language] }));
    setSavedAt(undefined);
  };

  const setInterpreter = (language: ExecLanguage, value: string) => {
    setInterpreters((prev) => ({ ...prev, [language]: value }));
    setSavedAt(undefined);
  };

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const input: NoteExecConfigInput = {};
      const overrides: Partial<Record<ExecLanguage, ToolRuntimeOverride>> = {};
      for (const language of EXEC_LANGUAGES) {
        if (!locks[language]) continue;
        const existing = current?.runtimeOverrides?.[language];
        overrides[language] =
          existing?.resolved ? existing : ({ locked: true } as ToolRuntimeOverride);
      }
      if (Object.keys(overrides).length > 0) input.runtimeOverrides = overrides;

      const pickedInterpreters: Partial<Record<ExecLanguage, string>> = {};
      for (const language of ['python', 'js'] as const) {
        const value = (interpreters[language] ?? '').trim();
        if (value) pickedInterpreters[language] = value;
      }
      if (Object.keys(pickedInterpreters).length > 0) input.interpreters = pickedInterpreters;
      if (javaHome.trim()) input.javaHome = javaHome.trim();

      const env: Record<string, string> = {};
      for (const row of envRows) {
        const key = row.key.trim();
        if (key) env[key] = row.value;
      }
      if (Object.keys(env).length > 0) input.env = env;

      const programArgs = args.map((x) => x.trim()).filter(Boolean);
      if (programArgs.length > 0) input.programArgs = programArgs;

      const seconds = Number(timeoutSec);
      if (Number.isFinite(seconds) && seconds > 0) input.timeoutMs = Math.round(seconds * 1000);

      const saved = await onSave(input);
      if (saved) {
        setCurrent(saved);
        setLocks(() => {
          const next = {} as Record<ExecLanguage, boolean>;
          for (const lang of EXEC_LANGUAGES) next[lang] = Boolean(saved.runtimeOverrides?.[lang]?.locked);
          return next;
        });
        setInterpreters({
          python: saved.interpreters?.python ?? '',
          js: saved.interpreters?.js ?? '',
        });
        setJavaHome(saved.javaHome ?? '');
      }
      setSavedAt(Date.now());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const lockSummary = (language: ExecLanguage): string => {
    if (language === 'java' && javaHome) {
      return `${baseName(javaHome)} · JDK`;
    }
    const override = current?.runtimeOverrides?.[language];
    if (!locks[language]) {
      if (language === 'shell') return t('notes.exec.settings.systemShell');
      const selected = interpreters[language];
      return selected
        ? `${baseName(selected)} · ${t('notes.exec.settings.selected')}`
        : t('notes.exec.settings.systemDefault');
    }
    if (!override?.resolved) return t('notes.exec.settings.pendingLock');
    const version = override.resolved.version ? ` ${override.resolved.version}` : '';
    return `${baseName(override.resolved.interpreter)}${version}`;
  };

  const renderVersionSelect = (language: ExecLanguage) => {
    if (language === 'shell') {
      return <span className="field-hint">{t('notes.exec.settings.systemShell')}</span>;
    }
    if (language === 'java') {
      return (
        <select value={javaHome} onChange={(e) => setJavaHome(e.target.value)}>
          <option value="">{t('notes.exec.settings.javaDefault')}</option>
          {javaOptions.map((option) => (
            <option key={option.home} value={option.home} title={option.home}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
    const list = candidates[KIND_BY_LANGUAGE[language]] ?? [];
    return (
      <select
        value={interpreters[language] ?? ''}
        onChange={(e) => setInterpreter(language, e.target.value)}
      >
        <option value="">{t('notes.exec.settings.followSystem')}</option>
        {list.map((c) => (
          <option key={c.path} value={c.path} title={c.path}>
            {c.version} · {c.source}
          </option>
        ))}
      </select>
    );
  };

  return (
    <div className="exec-settings" data-note-id={noteId}>
      <div className="form-section">
        <div className="form-section-head">
          <div>
            <span className="form-section-title">{t('notes.exec.settings.title')}</span>
            <span className="form-section-hint">{t('notes.exec.settings.hint')}</span>
          </div>
          <button type="button" className="btn primary small" onClick={() => void save()} disabled={saving}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>

        <div className="form-section-hint">{t('notes.exec.settings.versionTitle')} · {t('notes.exec.settings.lockHint')}</div>
        {EXEC_LANGUAGES.map((language) => (
          <div key={language} className="exec-version-row">
            <label className="step-field exec-version-field">
              <span className="step-label">{t(`notes.exec.lang.${language}`)}</span>
              {renderVersionSelect(language)}
            </label>
            <span className="exec-version-summary" title={lockSummary(language)}>{lockSummary(language)}</span>
            <button
              type="button"
              className={`btn secondary small exec-lock-btn ${locks[language] ? 'active' : ''}`}
              onClick={() => toggleLock(language)}
            >
              <IconLock size={14} />
              {locks[language] ? t('notes.exec.settings.unlock') : t('notes.exec.settings.lock')}
            </button>
          </div>
        ))}
        {javaHome && (
          <div className="field-hint">
            {selectedJava && selectedJava.major >= 9
              ? t('notes.exec.settings.javaShared')
              : t('notes.exec.settings.javaProcess')}
          </div>
        )}
      </div>

      <div className="form-section">
        <div className="form-section-head">
          <div>
            <span className="form-section-title">{t('notes.exec.settings.envTitle')}</span>
          </div>
          <button
            type="button"
            className="btn secondary small"
            onClick={() => setEnvRows([...envRows, { key: '', value: '' }])}
          >
            <IconPlus size={14} /> {t('notes.exec.settings.addEnv')}
          </button>
        </div>
        {envRows.map((row, index) => (
          <div key={index} className="exec-field-row">
            <label className="step-field">
              <span className="step-label">{t('notes.exec.settings.envKey')}</span>
              <input
                placeholder="KEY"
                value={row.key}
                onChange={(e) => {
                  const next = [...envRows];
                  next[index] = { ...row, key: e.target.value };
                  setEnvRows(next);
                }}
              />
            </label>
            <label className="step-field">
              <span className="step-label">{t('notes.exec.settings.envValue')}</span>
              <input
                type="password"
                placeholder="value"
                value={row.value}
                onChange={(e) => {
                  const next = [...envRows];
                  next[index] = { ...row, value: e.target.value };
                  setEnvRows(next);
                }}
              />
            </label>
            <button
              type="button"
              className="icon-btn exec-row-remove"
              title={t('common.delete')}
              onClick={() => setEnvRows(envRows.filter((_, i) => i !== index))}
            >
              <IconTrash size={15} />
            </button>
          </div>
        ))}
      </div>

      <div className="form-section">
        <div className="form-section-head">
          <div>
            <span className="form-section-title">{t('notes.exec.settings.argsTitle')}</span>
          </div>
          <button type="button" className="btn secondary small" onClick={() => setArgs([...args, ''])}>
            <IconPlus size={14} /> {t('notes.exec.settings.addArg')}
          </button>
        </div>
        {args.map((arg, index) => (
          <div key={index} className="exec-field-row">
            <label className="step-field">
              <span className="step-label">{t('notes.exec.settings.argPlaceholder')}</span>
              <input
                value={arg}
                onChange={(e) => {
                  const next = [...args];
                  next[index] = e.target.value;
                  setArgs(next);
                }}
              />
            </label>
            <button
              type="button"
              className="icon-btn exec-row-remove"
              title={t('common.delete')}
              onClick={() => setArgs(args.filter((_, i) => i !== index))}
            >
              <IconTrash size={15} />
            </button>
          </div>
        ))}
      </div>

      <div className="form-section">
        <div className="form-section-head">
          <div>
            <span className="form-section-title">{t('notes.exec.settings.timeoutTitle')}</span>
          </div>
        </div>
        <div className="exec-field-row">
          <label className="step-field exec-timeout-field">
            <span className="step-label">{t('notes.exec.settings.timeoutUnit')}</span>
            <input
              type="number"
              min={0}
              step={1}
              placeholder={t('notes.exec.settings.timeoutPlaceholder')}
              value={timeoutSec}
              onChange={(e) => setTimeoutSec(e.target.value)}
            />
          </label>
        </div>
      </div>

      {error && <div className="form-error">{error}</div>}
      {savedAt && !error && <div className="field-hint">{t('notes.exec.settings.saved')}</div>}
    </div>
  );
}
