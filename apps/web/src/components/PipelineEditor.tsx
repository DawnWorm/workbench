import type { ReactNode } from 'react';
import type { JavaEntryKind, RuntimeKind, Step } from '@workbench/shared';
import { useI18n } from '../i18n';
import { PathPickerInput } from './PathPickerInput';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { IconPlus, IconTrash } from './Icons';
import { shellsForPlatform } from './platform';
import { RuntimeSelect } from './runtime/RuntimeSelect';
import { patchRuntime, RuntimeAdvancedFields } from './runtime/RuntimeAdvancedFields';

const MODES: RuntimeKind[] = ['shell', 'python', 'node', 'java'];
const JAVA_ENTRY_KINDS: JavaEntryKind[] = ['source', 'class', 'jar', 'module'];

/**
 * 启动脚本编辑器。模式与脚本同级，只决定「跑什么程序」；
 * 解释器默认用本机自动探测结果，可在此选择另一个已安装版本。
 */
export function PipelineEditor({
  title,
  hint,
  steps,
  onChange,
  onRemove,
  onAdd,
  actions,
  showLifecycle = false,
}: {
  title: string;
  hint: string;
  steps: Step[];
  onChange: (patch: Partial<Step>, idx: number) => void;
  onRemove: (idx: number) => void;
  onAdd: () => void;
  /** 标题右侧的附加操作（如预执行） */
  actions?: ReactNode;
  /** 是否展示「执行方式」（生命周期）选择；模块启停页不展示 */
  showLifecycle?: boolean;
}) {
  const { t } = useI18n();

  const modeLabel: Record<RuntimeKind, string> = {
    shell: t('pipeline.modeShell'),
    python: 'Python',
    node: 'Node',
    java: 'Java',
  };
  const entryKindLabel: Record<JavaEntryKind, string> = {
    source: t('pipeline.entryKind_source'),
    class: t('pipeline.entryKind_class'),
    jar: t('pipeline.entryKind_jar'),
    module: t('pipeline.entryKind_module'),
  };

  return (
    <div className="form-section">
      <div className="form-section-head">
        <div>
          <span className="form-section-title">{title}</span>
          <span className="form-section-hint">{hint}</span>
        </div>
        <div className="form-section-actions">
          {actions}
          <button className="btn secondary small" type="button" onClick={onAdd}>
            <IconPlus size={14} /> {t('pipeline.addStep')}
          </button>
        </div>
      </div>

      {steps.map((s, i) => {
        const kind: RuntimeKind = s.runtime?.kind ?? 'shell';
        const isLang = kind !== 'shell';
        const isInline = s.type === 'inline';
        const entryKind: JavaEntryKind = s.runtime?.entryKind ?? 'source';
        const entry = s.runtime?.entry ?? '';
        const interpreter = s.runtime?.interpreter;

        const switchKind = (next: RuntimeKind) => {
          if (next === 'shell') {
            onChange({ runtime: undefined }, i);
            return;
          }
          if (s.type === 'inline') {
            onChange(
              {
                type: 'inline',
                runtime: patchRuntime(s.runtime, {
                  kind: next,
                  ...(interpreter ? { interpreter } : {}),
                }),
              },
              i,
            );
            return;
          }
          const nextEntry = isLang ? (s.runtime?.entry ?? '') : '';
          onChange(
            {
              type: 'script-file',
              command: nextEntry,
              runtime: patchRuntime(s.runtime, {
                kind: next,
                entry: nextEntry,
                ...(next === 'java' ? { entryKind } : {}),
                ...(interpreter ? { interpreter } : {}),
              }),
            },
            i,
          );
        };

        const switchSource = (next: Step['type']) => {
          if (next === s.type) return;
          if (next === 'inline') {
            // 切到内联代码：清空 command，避免把路径当成代码执行
            onChange(
              {
                type: 'inline',
                command: '',
                runtime: isLang
                  ? patchRuntime(s.runtime, { kind, ...(interpreter ? { interpreter } : {}) })
                  : undefined,
              },
              i,
            );
            return;
          }
          const nextEntry = isLang ? (s.runtime?.entry ?? '') : '';
          onChange(
            {
              type: 'script-file',
              command: nextEntry,
              runtime: isLang
                ? patchRuntime(s.runtime, {
                    kind,
                    entry: nextEntry,
                    ...(kind === 'java' ? { entryKind } : {}),
                    ...(interpreter ? { interpreter } : {}),
                  })
                : undefined,
            },
            i,
          );
        };

        const setEntry = (value: string) =>
          onChange(
            {
              command: value,
              runtime: patchRuntime(s.runtime, {
                kind,
                entry: value,
                ...(kind === 'java' ? { entryKind } : {}),
                ...(interpreter ? { interpreter } : {}),
              }),
            },
            i,
          );

        const codePlaceholder =
          kind === 'python'
            ? t('pipeline.codePlaceholderPython')
            : kind === 'node'
              ? t('pipeline.codePlaceholderNode')
              : t('pipeline.codePlaceholderJava');

        return (
          <div className="step-card" key={i}>
            <div className="step-card-head step-card-head-tool">
              <div className="step-head-left">
                <span className="step-index">{t('pipeline.step', { index: i + 1 })}</span>
                <div className="mode-switch" role="group" aria-label={t('pipeline.mode')}>
                  {MODES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`mode-btn ${kind === m ? 'active' : ''}`}
                      aria-pressed={kind === m}
                      onClick={() => switchKind(m)}
                    >
                      {modeLabel[m]}
                    </button>
                  ))}
                </div>
              </div>
              <button className="step-remove" type="button" onClick={() => onRemove(i)} title={t('pipeline.removeStep')}>
                <IconTrash size={15} />
              </button>
            </div>

            {/* 基础行：名称 / 来源 / 运行时 */}
            <div className="step-grid">
              <label className="step-field step-field-name">
                <span className="step-label">{t('pipeline.labelName')}</span>
                <input
                  placeholder={t('pipeline.stepName')}
                  value={s.name}
                  onChange={(e) => onChange({ name: e.target.value }, i)}
                />
              </label>

              <label className="step-field step-field-type">
                <span className="step-label">{t('pipeline.sourceLabel')}</span>
                <select
                  value={s.type}
                  onChange={(e) => switchSource(e.target.value as Step['type'])}
                >
                  <option value="script-file">{t('pipeline.sourceFile')}</option>
                  <option value="inline">
                    {isLang ? t('pipeline.sourceInline') : t('pipeline.typeInline')}
                  </option>
                </select>
              </label>

              {isLang ? (
                <label className="step-field step-field-env">
                  <span className="step-label">{t('pipeline.labelEnv')}</span>
                  <RuntimeSelect
                    kind={kind}
                    value={interpreter}
                    onChange={(p) =>
                      onChange(
                        {
                          runtime: patchRuntime(s.runtime, {
                            kind,
                            ...(isInline
                              ? {}
                              : {
                                  entry,
                                  ...(kind === 'java' ? { entryKind } : {}),
                                }),
                            ...(p ? { interpreter: p } : {}),
                          }),
                        },
                        i,
                      )
                    }
                  />
                </label>
              ) : (
                <label className="step-field step-field-env">
                  <span className="step-label">Shell</span>
                  <select
                    value={s.shell}
                    onChange={(e) => onChange({ shell: e.target.value as Step['shell'] }, i)}
                  >
                    {shellsForPlatform(['bash', 'zsh', 'sh', 'cmd', 'powershell']).map((sh) => (
                      <option key={sh} value={sh}>{sh}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {/* 内容行：代码 / 命令 / 脚本路径 */}
            <div className="step-grid">
              {isLang && isInline && (
                <div className="step-field step-field-grow">
                  <span className="step-label">{t('pipeline.labelCode')}</span>
                  <AutoGrowTextarea
                    className="code-input"
                    placeholder={codePlaceholder}
                    value={s.command}
                    minRows={6}
                    maxHeight={320}
                    onChange={(e) => onChange({ command: e.target.value }, i)}
                  />
                </div>
              )}

              {isLang && !isInline && (
                <>
                  {kind === 'java' && (
                    <label className="step-field step-field-type">
                      <span className="step-label">{t('pipeline.labelType')}</span>
                      <select
                        value={entryKind}
                        onChange={(e) =>
                          onChange(
                            {
                              runtime: patchRuntime(s.runtime, {
                                kind,
                                entry,
                                entryKind: e.target.value as JavaEntryKind,
                                ...(interpreter ? { interpreter } : {}),
                              }),
                            },
                            i,
                          )
                        }
                      >
                        {JAVA_ENTRY_KINDS.map((k) => (
                          <option key={k} value={k}>{entryKindLabel[k]}</option>
                        ))}
                      </select>
                    </label>
                  )}

                  <label className={`step-field ${kind === 'java' ? 'step-field-program-8' : 'step-field-grow'}`}>
                    <span className="step-label">{t('pipeline.labelProgram')}</span>
                    {kind === 'java' && (entryKind === 'class' || entryKind === 'module') ? (
                      <input
                        value={entry}
                        placeholder={t('pipeline.entryTextPlaceholder')}
                        onChange={(e) => setEntry(e.target.value)}
                      />
                    ) : (
                      <PathPickerInput
                        value={entry}
                        onChange={setEntry}
                        kinds={['file']}
                        placeholder={t('pipeline.pickProgram')}
                      />
                    )}
                  </label>
                </>
              )}

              {!isLang && s.type === 'script-file' && (
                <label className="step-field step-field-grow">
                  <span className="step-label">{t('pipeline.labelScript')}</span>
                  <PathPickerInput
                    value={s.command}
                    onChange={(p) => onChange({ command: p }, i)}
                    kinds={['file']}
                    placeholder={t('pipeline.pickScript')}
                  />
                </label>
              )}

              {!isLang && s.type !== 'script-file' && (
                <div className="step-field step-field-grow">
                  <span className="step-label">{t('pipeline.labelCommand')}</span>
                  <AutoGrowTextarea
                    className="cmd-input"
                    placeholder={t('pipeline.commandPlaceholder')}
                    value={s.command}
                    minRows={2}
                    maxHeight={200}
                    onChange={(e) => onChange({ command: e.target.value }, i)}
                  />
                </div>
              )}
            </div>

            <div className="step-hints">
              {isLang && kind === 'java' && entryKind === 'source' && !isInline && (
                <div className="step-hint">{t('pipeline.javaSourceHint')}</div>
              )}
              {isLang && isInline && kind === 'java' && (
                <div className="step-hint">{t('pipeline.javaInlineHint')}</div>
              )}
            </div>

            <div className="step-grid step-grid-secondary">
              <label className="step-field step-field-cwd">
                <span className="step-label">{t('pipeline.labelCwd')}</span>
                <PathPickerInput
                  value={s.cwd ?? ''}
                  onChange={(cwd) => onChange({ cwd: cwd.trim() || undefined }, i)}
                  kinds={['folder']}
                  homeVariable
                  placeholder={t('pipeline.cwdPlaceholder')}
                />
              </label>
              <label className="step-field step-field-compact">
                <span className="step-label">{t('pipeline.labelDisplay')}</span>
                <select value={s.display} onChange={(e) => onChange({ display: e.target.value as Step['display'] }, i)}>
                  <option value="background">{t('pipeline.background')}</option>
                  <option value="foreground">{t('pipeline.foreground')}</option>
                </select>
              </label>
              {showLifecycle && (
                <label className="step-field step-field-compact">
                  <span className="step-label">{t('pipeline.lifecycle')}</span>
                  <select
                    value={s.lifecycle ?? 'daemon'}
                    onChange={(e) => onChange({ lifecycle: e.target.value as Step['lifecycle'] }, i)}
                  >
                    <option value="daemon">{t('pipeline.lifecycleDaemon')}</option>
                    <option value="once">{t('pipeline.lifecycleOnce')}</option>
                  </select>
                </label>
              )}
              <label className="step-field step-field-compact">
                <span className="step-label">{t('pipeline.labelTimeout')}</span>
                <input
                  type="number"
                  min={0}
                  value={s.timeout}
                  onChange={(e) => {
                    // 显式 0 = 不超时；仅清空输入时回退默认 60
                    const raw = e.target.value;
                    const n = Number(raw);
                    onChange({ timeout: raw === '' ? 60 : Number.isFinite(n) ? Math.max(0, n) : 0 }, i);
                  }}
                />
              </label>
              <label className="step-field step-field-compact">
                <span className="step-label">{t('pipeline.labelOnFail')}</span>
                <select value={s.onFail} onChange={(e) => onChange({ onFail: e.target.value as Step['onFail'] }, i)}>
                  <option value="abort">{t('pipeline.abort')}</option>
                  <option value="continue">{t('pipeline.continue')}</option>
                </select>
              </label>
            </div>

            <div className="step-hints">
              <div className="step-hint">{t('pipeline.cwdHint')}</div>
              <div className="step-hint">{t('pipeline.timeoutUnlimitedHint')}</div>
              {showLifecycle && <div className="step-hint">{t('pipeline.lifecycleHint')}</div>}
              {showLifecycle && s.display === 'foreground' && (
                <div className="step-hint">{t('pipeline.lifecycleForegroundHint')}</div>
              )}
            </div>

            {isLang && (
              <RuntimeAdvancedFields
                runtime={s.runtime}
                kind={kind}
                onChange={(runtime) => onChange({ runtime }, i)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
