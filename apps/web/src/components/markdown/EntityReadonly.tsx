import { useEffect, useState } from 'react';
import type { PipelineScript, Tool } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { IconChevronDown, IconChevronUp } from '../Icons';
import { CodeBlock } from './CodeBlock';
import { isNotFoundError, loadEntityById, type EmbedEntity } from './embedLoader';

/** 只读展示实体的步骤 / 脚本 / 参数；嵌入卡片与预览弹窗共用 */
export function EntityReadonly({ entity }: { entity: EmbedEntity }) {
  const { t } = useI18n();

  if (entity.kind === 'tool') {
    const tool = entity.tool;
    // 书签：展示 URL 链接，不展示步骤与参数
    if (tool.type === 'bookmark') {
      const url = tool.bookmark?.url;
      return (
        <section className="embed-section">
          <div className="embed-section-title">{t('embed.url')}</div>
          {url ? (
            <a className="embed-link" href={url} target="_blank" rel="noreferrer">
              {url}
            </a>
          ) : (
            <div className="embed-card-empty">{t('embed.noUrl')}</div>
          )}
        </section>
      );
    }
    // 应用：展示引用的应用路径
    if (tool.type === 'app') {
      const appId = tool.app?.appId;
      return (
        <section className="embed-section">
          <div className="embed-section-title">{t('embed.appPath')}</div>
          {appId ? (
            <div className="embed-path">{appId}</div>
          ) : (
            <div className="embed-card-empty">{t('embed.noAppPath')}</div>
          )}
        </section>
      );
    }
    // 文件：展示引用路径
    if (tool.type === 'file') {
      const path = tool.file?.path;
      return (
        <section className="embed-section">
          <div className="embed-section-title">{t('embed.path')}</div>
          {path ? (
            <div className="embed-path">{path}</div>
          ) : (
            <div className="embed-card-empty">{t('embed.noPath')}</div>
          )}
        </section>
      );
    }

    const steps = tool.command?.start.steps ?? [];
    const params = tool.command?.params ?? [];
    return (
      <>
        <section className="embed-section">
          <div className="embed-section-title">{t('embed.steps')}</div>
          {steps.length === 0 ? (
            <div className="embed-card-empty">{t('embed.noSteps')}</div>
          ) : (
            <ol className="embed-steps">
              {steps.map((step, i) => (
                <li className="embed-step" key={i}>
                  <div className="embed-step-head">
                    <span className="embed-step-index">{i + 1}</span>
                    <span className="embed-step-name">{step.name || '—'}</span>
                  </div>
                  {step.cwd && <StepCwd value={step.cwd} />}
                  {step.command && <CodeBlock text={step.command} />}
                </li>
              ))}
            </ol>
          )}
        </section>
        <section className="embed-section">
          <div className="embed-section-title">{t('embed.params')}</div>
          {params.length === 0 ? (
            <div className="embed-card-empty">{t('embed.noParams')}</div>
          ) : (
            <ul className="embed-params">
              {params.map((p) => (
                <li className="embed-param" key={p.name}>
                  <span className="embed-param-name">{p.label || p.name}</span>
                  <span className="embed-param-type">{p.type}</span>
                  {p.required && <span className="required-star">*</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </>
    );
  }

  const steps = entity.pipeline.steps ?? [];
  return (
    <section className="embed-section">
      <div className="embed-section-title">{t('embed.steps')}</div>
      {steps.length === 0 ? (
        <div className="embed-card-empty">{t('embed.noSteps')}</div>
      ) : (
        <ol className="embed-steps">
          {steps.map((step, i) => (
            <li className="embed-step" key={step.id || i}>
              <div className="embed-step-head">
                <span className="embed-step-index">{i + 1}</span>
                <span className="embed-step-name">{step.name || '—'}</span>
                <span className="embed-mode-chip">
                  {step.mode === 'parallel' ? t('embed.modeParallel') : t('embed.modeSerial')}
                </span>
              </div>
              {step.scripts.length === 0 ? (
                <div className="embed-card-empty">{t('embed.noScripts')}</div>
              ) : (
                <div className="embed-scripts">
                  {step.scripts.map((script) =>
                    script.source === 'inline' ? (
                      <InlineScript script={script} key={script.id} />
                    ) : (
                      <ReferencedScript script={script} key={script.id} />
                    ),
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** 自定义（内联）脚本：默认折叠，避免长代码把笔记正文挤走 */
function InlineScript({ script }: { script: PipelineScript }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const command = script.step?.command?.trim() ?? '';
  return (
    <div className={`embed-script-block custom ${open ? 'open' : ''}`}>
      <button className="embed-script-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
        <span className="embed-script-label">{script.label || '—'}</span>
        <span className="embed-script-tag custom">{t('embed.scriptCustom')}</span>
      </button>
      {open && (
        <div className="embed-script-body">
          {script.step?.cwd && <StepCwd value={script.step.cwd} />}
          {command ? (
            <CodeBlock text={command} />
          ) : (
            <div className="embed-card-empty">{t('embed.noScripts')}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** 只读展示步骤的工作目录（未设置时不渲染） */
function StepCwd({ value }: { value: string }) {
  const { t } = useI18n();
  return (
    <div className="embed-step-cwd">
      <span className="embed-step-cwd-label">{t('embed.cwd')}</span>
      <code>{value}</code>
    </div>
  );
}

/** 引用脚本：默认展开；首次挂载即懒加载被引用工具并展示其首步脚本 */
function ReferencedScript({ script }: { script: PipelineScript }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'missing' | 'error'>('idle');
  const [tool, setTool] = useState<Tool | null>(null);

  useEffect(() => {
    if (!script.toolId) {
      setStatus('missing');
      return;
    }
    setStatus('loading');
    loadEntityById('tool', script.toolId)
      .then((entity) => {
        if (entity.kind === 'tool') {
          setTool(entity.tool);
          setStatus('ready');
        } else {
          setStatus('missing');
        }
      })
      .catch((err) => setStatus(isNotFoundError(err) ? 'missing' : 'error'));
  }, [script.toolId]);

  return (
    <div className={`embed-ref-script script-tool ${open ? 'open' : ''}`}>
      <button className="embed-ref-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
        <span className="embed-ref-name">{script.label || '—'}</span>
        <span className="embed-ref-tag script-tool">{t('embed.referencedTool')}</span>
      </button>
      {open && (
        <div className="embed-ref-body">
          {status === 'loading' && <div className="embed-card-empty">{t('embed.loading')}</div>}
          {status === 'missing' && <div className="embed-card-empty">{t('embed.toolMissing')}</div>}
          {status === 'error' && <div className="embed-card-empty">{t('embed.loadFailed')}</div>}
          {status === 'ready' && tool && (
            tool.command?.start.steps?.[0]?.command ? (
              <CodeBlock text={tool.command.start.steps[0].command} />
            ) : (
              <div className="embed-card-empty">{t('embed.noScripts')}</div>
            )
          )}
        </div>
      )}
    </div>
  );
}
