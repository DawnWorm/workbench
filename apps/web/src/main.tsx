import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { ThemeProvider } from './theme/ThemeContext';
import { I18nProvider } from './i18n';
import { prefetchHostPlatform } from './hooks/useHostPlatform';
import './styles/global.css';

// 预热宿主平台：可执行笔记预览按平台选变体，避免首帧落到 linux
prefetchHostPlatform();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <I18nProvider>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </I18nProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
