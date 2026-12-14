import { useEffect, useState } from 'react';
import type { RuntimeKind } from '@workbench/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';

export interface InterpreterCandidate {
  path: string;
  version: string;
  source: string;
  isDefault?: boolean;
}

const cache = new Map<RuntimeKind, Promise<InterpreterCandidate[]>>();

function load(kind: RuntimeKind): Promise<InterpreterCandidate[]> {
  const hit = cache.get(kind);
  if (hit) return hit;
  const p = api
    .post<{ candidates?: InterpreterCandidate[] }>('/api/runtime/candidates', { kind })
    .then((r) => r.candidates ?? [])
    .catch(() => []);
  cache.set(kind, p);
  return p;
}

/**
 * 单步的环境选择：默认跟随本机自动探测，也可以选本机另一个已安装版本。
 * 只暴露「用哪个环境」，不暴露路径输入、VM 参数等。
 */
export function RuntimeSelect({
  kind,
  value,
  onChange,
}: {
  kind: RuntimeKind;
  value?: string;
  onChange: (path: string | undefined) => void;
}) {
  const { t } = useI18n();
  const [list, setList] = useState<InterpreterCandidate[] | null>(null);

  useEffect(() => {
    let alive = true;
    void load(kind).then((l) => {
      if (alive) setList(l);
    });
    return () => {
      alive = false;
    };
  }, [kind]);

  const def = list?.find((c) => c.isDefault);
  const others = (list ?? []).filter((c) => !c.isDefault);
  const stale = value && list && !list.some((c) => c.path === value);

  return (
    <select
      className="step-env"
      value={value ?? ''}
      title={t('pipeline.envTitle')}
      onChange={(e) => onChange(e.target.value || undefined)}
    >
      <option value="">
        {def ? t('pipeline.envDefaultWith', { version: def.version }) : t('pipeline.envDefault')}
      </option>
      {others.map((c) => (
        <option key={c.path} value={c.path} title={c.path}>
          {c.version} · {c.source}
        </option>
      ))}
      {stale ? <option value={value}>{value.split(/[\\/]/).pop()}</option> : null}
    </select>
  );
}
