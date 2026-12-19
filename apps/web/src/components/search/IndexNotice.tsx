import type { IndexStatus } from '@workbench/shared';
import { useI18n } from '../../i18n';

/**
 * 索引门禁提示条（§9.1 / S5）：
 * 内容索引不可用时说明降级原因，并提供「去设置」入口。
 */
export function IndexNotice({
  status,
  contentEnabled,
  onGoSettings,
}: {
  status: IndexStatus | null;
  contentEnabled: boolean;
  onGoSettings: () => void;
}) {
  const { t } = useI18n();
  if (!status) return null;

  let message: string | null = null;
  let tone: 'info' | 'warning' = 'info';
  if (!contentEnabled || status.state === 'disabled') {
    message = t('search.notice.disabled');
  } else if (status.state === 'unconfigured') {
    message = t('search.notice.unconfigured');
    tone = 'warning';
  } else if (status.state === 'not_built') {
    message = t('search.notice.notBuilt');
  } else if (status.state === 'building' || status.state === 'rebuilding') {
    const done = status.progress?.done ?? 0;
    const total = status.progress?.total ?? 0;
    message = total > 0 ? t('search.notice.buildingProgress', { done, total }) : t('search.notice.building');
  } else if (status.state === 'paused') {
    message = t('search.notice.paused');
    tone = 'warning';
  } else if (status.state === 'failed') {
    message = t('search.notice.failed');
    tone = 'warning';
  } else if (status.state === 'stale') {
    message = t('search.notice.stale');
  }
  if (!message) return null;

  return (
    <div className={`callout ${tone} search-notice`} role="status">
      <span className="search-notice-text">{message}</span>
      <button type="button" className="link-btn" onClick={onGoSettings}>
        {t('search.goSettings')}
      </button>
    </div>
  );
}
