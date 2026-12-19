import { useEffect, useRef, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { translateSys, useI18n } from '../i18n';
import { IconClose, IconLog } from './Icons';

export interface LogPopoverAnchor {
  top: number;
  bottom: number;
  right: number;
}

export interface LogPopoverScript {
  scriptId: string;
  label: string;
  log: string;
  truncated?: boolean;
}

/** 悬浮日志窗定位：优先显示在图标下方，空间不足时翻到上方 */
function popoverStyle(anchor: LogPopoverAnchor): CSSProperties {
  const width = Math.min(520, window.innerWidth - 24);
  const right = Math.max(12, window.innerWidth - anchor.right);
  const spaceBelow = window.innerHeight - anchor.bottom - 12;
  const spaceAbove = anchor.top - 12;
  const below = spaceBelow >= 180 || spaceBelow >= spaceAbove;
  const maxHeight = Math.max(120, Math.min(360, below ? spaceBelow : spaceAbove));
  return below
    ? { position: 'fixed', top: anchor.bottom + 8, right, width, maxHeight }
    : { position: 'fixed', bottom: window.innerHeight - anchor.top + 8, right, width, maxHeight };
}

/**
 * 日志悬浮窗：按需查看日志（执行详情、执行记录、预执行结果共用）。
 * 通过 portal 挂到 body，避免被弹窗/卡片的 overflow 裁切；Esc / 点击外部关闭。
 */
export function LogPopover({
  anchor,
  title,
  scripts,
  loading = false,
  error,
  onClose,
}: {
  anchor: LogPopoverAnchor;
  title: string;
  scripts?: LogPopoverScript[];
  loading?: boolean;
  /** 失败原因（可能含 stderr 尾部）：只在悬浮窗中展示，不在页面内联显示 */
  error?: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (ref.current?.contains(e.target as Node)) return;
      // 图标按钮由调用方处理切换，不在此处关闭，避免同一点击先关后开
      if (target?.closest('.run-log-btn')) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className="log-popover"
      role="dialog"
      aria-label={`${t('pipelineRun.logs')} · ${title}`}
      style={popoverStyle(anchor)}
    >
      <div className="log-popover-head">
        <span className="log-popover-title">
          <IconLog size={14} /> {t('pipelineRun.logs')} · {title}
        </span>
        <button
          type="button"
          className="icon-btn log-popover-close"
          onClick={onClose}
          title={t('common.close')}
          aria-label={t('common.close')}
        >
          <IconClose size={14} />
        </button>
      </div>
      <div className="log-popover-body">
        {error && <div className="form-error">{translateSys(error)}</div>}
        {loading && !scripts ? (
          <div className="field-hint">{t('common.loading')}</div>
        ) : !scripts || scripts.length === 0 ? (
          <div className="field-hint">{t('pipelineRun.noLogs')}</div>
        ) : (
          scripts.map((script) => (
            <div className="log-popover-script" key={script.scriptId}>
              <div className="run-history-script-label">{script.label || t('pipelineRun.script')}</div>
              <pre className="log-view">{script.log || t('pipelineRun.noLogs')}</pre>
              {script.truncated && <div className="field-hint">{t('pipelineRun.logTruncated')}</div>}
            </div>
          ))
        )}
      </div>
    </div>,
    document.body,
  );
}
