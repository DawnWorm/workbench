import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { Settings, UILanguage } from '@workbeach/shared';
import { zh, type Messages } from './zh';
import { en } from './en';

const DICTS: Record<UILanguage, Messages> = { zh, en };
const STORAGE_KEY = 'wb:locale';

export type Translate = (
  key: string,
  params?: Record<string, string | number>,
  fallback?: string,
) => string;

function lookup(dict: unknown, path: string): string | undefined {
  const value = path.split('.').reduce<unknown>((acc, part) => {
    if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[part];
    return undefined;
  }, dict);
  return typeof value === 'string' ? value : undefined;
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    params[key] !== undefined ? String(params[key]) : `{${key}}`,
  );
}

function translateWith(
  locale: UILanguage,
  key: string,
  params?: Record<string, string | number>,
  fallback?: string,
): string {
  const raw = lookup(DICTS[locale], key) ?? (locale === 'zh' ? undefined : lookup(zh, key)) ?? fallback ?? key;
  return interpolate(raw, params);
}

/** 模块级当前语言：供 React 之外的代码（api client、通知等）翻译 */
let activeLocale: UILanguage = detectLocale();

/** 非 React 环境的全局翻译（client.ts 等模块级代码使用） */
export function gt(key: string, params?: Record<string, string | number>, fallback?: string): string {
  return translateWith(activeLocale, key, params, fallback);
}

/**
 * 翻译后端下发的 `sys:` 协议串（后端禁止硬编码前台文案，统一发 key）：
 *   `sys:key` 或 `sys:key:{json参数}`（如 `sys:scriptExited:{"p1":"2","p2":"..."}`）
 * 非 sys: 前缀的值（用户数据/原始错误）原样返回。
 */
export function translateSys(value: string | undefined | null): string {
  if (!value) return '';
  const m = /^sys:([\w.]+)(?::([\s\S]+))?$/.exec(value);
  if (!m) return value;
  let params: Record<string, string | number> | undefined;
  if (m[2]) {
    try {
      params = JSON.parse(m[2]) as Record<string, string | number>;
    } catch {
      return value;
    }
  }
  return translateWith(activeLocale, `sys.${m[1]}`, params, m[1]);
}

/** 首次进入：本地缓存 > 系统语言 */
export function detectLocale(): UILanguage {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === 'zh' || stored === 'en') return stored;
  return navigator.language.toLowerCase().startsWith('en') ? 'en' : 'zh';
}

interface I18nContextValue {
  locale: UILanguage;
  setLocale: (locale: UILanguage) => void;
  t: Translate;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<UILanguage>(() => {
    activeLocale = detectLocale();
    return activeLocale;
  });

  // 服务端设置优先（换设备后语言也能带过来）
  useEffect(() => {
    let alive = true;
    fetch('/api/settings')
      .then((res) => (res.ok ? (res.json() as Promise<Settings>) : null))
      .then((settings) => {
        const remote = settings?.language;
        if (alive && (remote === 'zh' || remote === 'en') && remote !== locale) {
          setLocaleState(remote);
          localStorage.setItem(STORAGE_KEY, remote);
        }
      })
      .catch(() => {
        /* 用本地缓存 */
      });
    return () => {
      alive = false;
    };
    // 只在挂载时同步一次，避免用户切换后又被覆盖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setLocale = useCallback((next: UILanguage) => {
    activeLocale = next;
    setLocaleState(next);
    localStorage.setItem(STORAGE_KEY, next);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('lang', locale === 'zh' ? 'zh-CN' : 'en');
  }, [locale]);

  const t = useCallback<Translate>(
    (key, params, fallback) => translateWith(locale, key, params, fallback),
    [locale],
  );

  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n 必须在 I18nProvider 内使用');
  return ctx;
}
