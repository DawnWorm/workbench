import { useState } from 'react';
import type { Runtime, RuntimeKind } from '@workbench/shared';
import { useI18n } from '../../i18n';

const splitLines = (value: string): string[] =>
  value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

/** 合并 Runtime 变更，避免切换解释器/入口/来源时抹掉已填写的依赖参数 */
export function patchRuntime(
  base: Runtime | undefined,
  patch: Partial<Runtime> & { kind: RuntimeKind },
): Runtime {
  const next: Runtime = { ...(base ?? {}), ...patch };
  if (next.kind !== 'java') {
    delete next.classpath;
    delete next.modulePath;
  }
  if (!next.vmArgs?.length) delete next.vmArgs;
  if (!next.classpath?.length) delete next.classpath;
  if (!next.modulePath?.length) delete next.modulePath;
  return next;
}

/** 步骤级运行时高级项：VM 参数与 Java 依赖路径（每行一条） */
export function RuntimeAdvancedFields({
  runtime,
  kind,
  onChange,
}: {
  runtime?: Runtime;
  kind: RuntimeKind;
  onChange: (next: Runtime) => void;
}) {
  const { t } = useI18n();
  const hasValues = Boolean(
    runtime?.vmArgs?.length || runtime?.classpath?.length || runtime?.modulePath?.length,
  );
  const [open, setOpen] = useState(hasValues);
  const count = (runtime?.vmArgs?.length ?? 0) +
    (runtime?.classpath?.length ?? 0) +
    (runtime?.modulePath?.length ?? 0);

  const setList = (key: 'vmArgs' | 'classpath' | 'modulePath', value: string) =>
    onChange(patchRuntime(runtime, { kind, [key]: splitLines(value) }));

  return (
    <details className="runtime-advanced-fields" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="runtime-advanced-summary">
        <span className="form-section-title">{t('pipeline.stepRuntime')}</span>
        {count > 0 && <span className="flag">{count}</span>}
      </summary>
      {open && (
        <div className="runtime-advanced-body">
          <div className="step-grid">
            <label className="step-field step-field-grow">
              <span className="step-label">{t('pipeline.vmArgsLabel')}</span>
              <textarea
                rows={2}
                value={(runtime?.vmArgs ?? []).join('\n')}
                placeholder={t('pipeline.vmArgsPlaceholder')}
                onChange={(e) => setList('vmArgs', e.target.value)}
              />
            </label>
            {kind === 'java' && (
              <>
                <label className="step-field step-field-grow">
                  <span className="step-label">{t('pipeline.classpathLabel')}</span>
                  <textarea
                    rows={2}
                    value={(runtime?.classpath ?? []).join('\n')}
                    placeholder={t('pipeline.classpathPlaceholder')}
                    onChange={(e) => setList('classpath', e.target.value)}
                  />
                </label>
                <label className="step-field step-field-grow">
                  <span className="step-label">{t('pipeline.modulePathLabel')}</span>
                  <textarea
                    rows={2}
                    value={(runtime?.modulePath ?? []).join('\n')}
                    placeholder={t('pipeline.modulePathPlaceholder')}
                    onChange={(e) => setList('modulePath', e.target.value)}
                  />
                </label>
              </>
            )}
          </div>
          <div className="step-hints">
            <div className="step-hint">{t('pipeline.runtimeAdvancedHint')}</div>
          </div>
        </div>
      )}
    </details>
  );
}
