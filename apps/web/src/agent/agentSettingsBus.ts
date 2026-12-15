/**
 * 设置页 → 智能体页 的「立即生效」信号（同页组件通信，仅内存，不持久化）。
 * 设置页在用户确认后发出信号，智能体页据此重载设置并开启新会话。
 */
type ApplyListener = () => void;

const listeners = new Set<ApplyListener>();

/** 请求智能体页立即应用最新设置：重载设置并开启新会话 */
export function requestApplyAgentSettings(): void {
  for (const listener of listeners) listener();
}

/** 订阅「立即生效」信号，返回取消订阅函数 */
export function onApplyAgentSettings(listener: ApplyListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
