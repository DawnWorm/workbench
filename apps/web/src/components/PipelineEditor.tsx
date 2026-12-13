import type { Step } from '@workbeach/shared';
import { useI18n } from '../i18n';
import { PathPickerInput } from './PathPickerInput';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { IconPlus, IconTrash } from './Icons';
import { shellsForPlatform } from './platform';

/** 脚本流水线编辑器：多个步骤，每步带右上角移除按钮 */
export function PipelineEditor({
  title,
  hint,
  steps,
  onChange,
  onRemove,
  onAdd,
}: {
  title: string;
  hint: string;
  steps: Step[];
  onChange: (patch: Partial<Step>, idx: number) => void;
  onRemove: (idx: number) => void;
  onAdd: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="form-section">
      <div className="form-section-head">
        <div>
          <span className="form-section-title">{title}</span>
          <span className="form-section-hint">{hint}</span>
        </div>
        <button className="btn secondary small" type="button" onClick={onAdd}>
          <IconPlus size={14} /> {t('pipeline.addStep')}
        </button>
      </div>
      {steps.map((s, i) => (
        <div className="step-card" key={i}>
          <div className="step-card-head">
            <span className="step-index">{t('pipeline.step', { index: i + 1 })}</span>
            <button className="row-remove" type="button" onClick={() => onRemove(i)} title={t('pipeline.removeStep')}>
              <IconTrash size={15} />
            </button>
          </div>
          <div className="step-fields">
            <input
              className="step-name"
              placeholder={t('pipeline.stepName')}
              value={s.name}
              onChange={(e) => onChange({ name: e.target.value }, i)}
            />
            <select value={s.type} onChange={(e) => onChange({ type: e.target.value as Step['type'] }, i)}>
              <option value="script-file">{t('pipeline.typeFile')}</option>
              <option value="inline">{t('pipeline.typeInline')}</option>
            </select>
            <select value={s.shell} onChange={(e) => onChange({ shell: e.target.value as Step['shell'] }, i)}>
              {shellsForPlatform(['bash', 'zsh', 'sh', 'cmd', 'powershell']).map((sh) => (
                <option key={sh} value={sh}>{sh}</option>
              ))}
            </select>
            <select value={s.display} onChange={(e) => onChange({ display: e.target.value as Step['display'] }, i)}>
              <option value="background">{t('pipeline.background')}</option>
              <option value="foreground">{t('pipeline.foreground')}</option>
            </select>
          </div>
          {s.type === 'script-file' ? (
            <PathPickerInput
              value={s.command}
              onChange={(p) => onChange({ command: p }, i)}
              kinds={['file']}
              placeholder={t('pipeline.pickScript')}
            />
          ) : (
            <AutoGrowTextarea
              className="cmd-input"
              placeholder={t('pipeline.commandPlaceholder')}
              value={s.command}
              minRows={3}
              maxHeight={240}
              onChange={(e) => onChange({ command: e.target.value }, i)}
            />
          )}
          <div className="step-foot">
            <label>
              {t('pipeline.timeout')}{' '}
              <input type="number" style={{ width: 72 }} value={s.timeout} onChange={(e) => onChange({ timeout: Number(e.target.value) || 60 }, i)} />{' '}
              {t('pipeline.seconds')}
            </label>
            <label>
              {t('pipeline.onFail')}{' '}
              <select value={s.onFail} onChange={(e) => onChange({ onFail: e.target.value as Step['onFail'] }, i)}>
                <option value="abort">{t('pipeline.abort')}</option>
                <option value="continue">{t('pipeline.continue')}</option>
              </select>
            </label>
          </div>
        </div>
      ))}
    </div>
  );
}
