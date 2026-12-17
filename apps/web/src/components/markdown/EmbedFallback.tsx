import { useI18n } from '../../i18n';

export type EmbedFallbackKind = 'loading' | 'missing-id' | 'notfound' | 'error';

const KEY_BY_KIND: Record<EmbedFallbackKind, string> = {
  loading: 'embed.loading',
  'missing-id': 'embed.missingId',
  notfound: 'embed.notFound',
  error: 'embed.loadFailed',
};

/** 嵌入卡片兜底提示：加载中 / 缺标识 / 不存在 / 加载失败（可重试） */
export function EmbedFallback({ kind, onRetry }: { kind: EmbedFallbackKind; onRetry?: () => void }) {
  const { t } = useI18n();
  return (
    <div className={`embed-fallback ${kind}`}>
      <span>{t(KEY_BY_KIND[kind])}</span>
      {onRetry && (
        <button className="btn small secondary" onClick={onRetry}>
          {t('embed.retry')}
        </button>
      )}
    </div>
  );
}
