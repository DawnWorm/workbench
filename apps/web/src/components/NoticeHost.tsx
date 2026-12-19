import { useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import { IconCheckCircle, IconClose, IconInfo, IconWarning } from './Icons';

export type NoticeKind = 'info' | 'success' | 'warning' | 'error';

export interface NoticeItem {
  id: number;
  message: string;
  kind: NoticeKind;
}

const KEEP = 4;
const DURATION: Record<NoticeKind, number> = {
  info: 5000,
  success: 4500,
  warning: 8000,
  error: 8000,
};

let items: NoticeItem[] = [];
let sequence = 0;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function emit(): void {
  for (const listener of listeners) listener();
}

function snapshot(): NoticeItem[] {
  return items;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function dismissNotice(id: number): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
  items = items.filter((item) => item.id !== id);
  emit();
}

/**
 * 全局执行提示：固定显示在窗口最上方，按类型着色。列表再长也不会看不到。
 * 可在 React 组件外调用；sticky=true 时常驻（用于「启动中」过渡态），
 * 后续同类提示或手动关闭会替换/移除。
 */
export function notify(message: string, kind: NoticeKind = 'info', sticky = false): void {
  if (!message) return;
  const duplicate = items.find((item) => item.message === message && item.kind === kind);
  if (duplicate) dismissNotice(duplicate.id);
  const id = ++sequence;
  items = [...items, { id, message, kind }].slice(-KEEP);
  emit();
  if (!sticky) timers.set(id, setTimeout(() => dismissNotice(id), DURATION[kind]));
}

/** 兼容旧页面 `notify(msg, sticky)` 的调用形式 */
export function notifyLegacy(message: string, sticky = false): void {
  notify(message, 'info', sticky);
}

export function useNotices(): NoticeItem[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

function KindIcon({ kind }: { kind: NoticeKind }) {
  if (kind === 'success') return <IconCheckCircle size={17} />;
  if (kind === 'warning') return <IconWarning size={17} />;
  if (kind === 'error') return <IconClose size={17} />;
  return <IconInfo size={17} />;
}

/** 提示宿主：挂在 App 根节点，z-index 高于弹窗（100）与批量操作栏 */
export function NoticeHost() {
  const notices = useNotices();
  const { t } = useI18n();

  if (notices.length === 0) return null;

  return (
    <div className="notice-stack" role="status" aria-live="polite" aria-relevant="additions">
      {notices.map((item) => (
        <div key={item.id} className={`notice-toast notice-${item.kind}`}>
          <span className="notice-toast-icon"><KindIcon kind={item.kind} /></span>
          <span className="notice-toast-text">{item.message}</span>
          <button
            type="button"
            className="notice-toast-close"
            onClick={() => dismissNotice(item.id)}
            title={t('common.close')}
            aria-label={t('common.close')}
          >
            <IconClose size={14} />
          </button>
        </div>
      ))}
      {notices.length > 1 && (
        <button
          type="button"
          className="notice-stack-clear"
          onClick={() => { for (const item of notices) dismissNotice(item.id); }}
        >
          {t('common.close')}
        </button>
      )}
    </div>
  );
}
