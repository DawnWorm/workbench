import type { RuntimeStatus } from '@workbench/shared';
import { useI18n } from '../i18n';

/** 状态 → 文案 key（渲染时解析，避免模块级硬编码） */
export const STATUS_KEY: Record<RuntimeStatus, string> = {
  stopped: 'status.stopped',
  starting: 'status.starting',
  running: 'status.running',
  stopping: 'status.stopping',
  error: 'status.error',
};

export function useStatusLabel(): (status: RuntimeStatus) => string {
  const { t } = useI18n();
  return (status) => t(STATUS_KEY[status]);
}

export function StatusDot({ status }: { status: RuntimeStatus }) {
  const label = useStatusLabel()(status);
  return (
    <span className={`status-pill ${status}`} title={label}>
      <span className={`dot ${status}`} />
      {label}
    </span>
  );
}
