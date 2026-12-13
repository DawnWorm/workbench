import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { ThemeMode, NavPosition } from '@workbeach/shared';

interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (t: ThemeMode) => void;
  navPosition: NavPosition;
  setNavPosition: (p: NavPosition) => void;
  resolvedTheme: 'light' | 'dark';
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    return (localStorage.getItem('wb:theme') as ThemeMode) || 'system';
  });
  const [navPosition, setNavPositionState] = useState<NavPosition>(() => {
    return (localStorage.getItem('wb:nav') as NavPosition) || 'left';
  });
  const [sidebarCollapsed, setSidebarCollapsedState] = useState<boolean>(() => {
    return localStorage.getItem('wb:sidebar-collapsed') === '1';
  });
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const resolvedTheme: 'light' | 'dark' =
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
  }, [resolvedTheme]);

  const setTheme = (t: ThemeMode) => {
    setThemeState(t);
    localStorage.setItem('wb:theme', t);
  };
  const setNavPosition = (p: NavPosition) => {
    setNavPositionState(p);
    localStorage.setItem('wb:nav', p);
  };
  const setSidebarCollapsed = (v: boolean) => {
    setSidebarCollapsedState(v);
    localStorage.setItem('wb:sidebar-collapsed', v ? '1' : '0');
  };

  return (
    <ThemeContext.Provider
      value={{
        theme,
        setTheme,
        navPosition,
        setNavPosition,
        resolvedTheme,
        sidebarCollapsed,
        setSidebarCollapsed,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme 必须在 ThemeProvider 内使用');
  return ctx;
}
