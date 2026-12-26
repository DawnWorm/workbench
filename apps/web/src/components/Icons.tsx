import type { CSSProperties, ReactNode } from 'react';

/** 轻量 SVG 图标集（无外部依赖，统一 currentColor） */
type IconProps = { size?: number; className?: string; style?: CSSProperties };

const wrap = (children: ReactNode, viewBox = '0 0 24 24') =>
  function Icon({ size = 20, className, style }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox={viewBox}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        style={style}
        aria-hidden="true"
      >
        {children}
      </svg>
    );
  };

export const IconModules = wrap(
  <>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </>,
);

export const IconTools = wrap(
  <>
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
  </>,
);

export const IconPipelines = wrap(
  <>
    <circle cx="5" cy="6" r="2.2" />
    <circle cx="19" cy="6" r="2.2" />
    <circle cx="12" cy="18" r="2.2" />
    <path d="M7.2 6h9.6M6.6 8.1l4.1 7.8M17.4 8.1l-4.1 7.8" />
  </>,
);

export const IconNotes = wrap(
  <>
    <path d="M6 3.5h9.5L19 7v13.5H6z" />
    <path d="M15.5 3.5V7H19" />
    <path d="M9 11h7M9 14.5h7M9 18h4.5" />
  </>,
);

export const IconSettings = wrap(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </>,
);

export const IconPalette = wrap(
  <>
    <circle cx="12" cy="12" r="9" />
    <circle cx="8.8" cy="9.2" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="15.2" cy="9.2" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="8.8" cy="15.2" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="15.2" cy="15.2" r="1.1" fill="currentColor" stroke="none" />
  </>,
);

/** 圆圈 + 斜线：表示「全部 / 无筛选」 */
export const IconCircleSlash = wrap(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M5.6 18.4 18.4 5.6" />
  </>,
);

export const IconSearch = wrap(
  <>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.35-4.35" />
  </>,
);

export const IconPlus = wrap(<path d="M12 5v14M5 12h14" />);
export const IconHistory = wrap(
  <>
    <path d="M3 12a9 9 0 1 0 3-6.7" />
    <path d="M3 3v5h5" />
    <path d="M12 7v5l3.5 2" />
  </>,
);
export const IconPlay = wrap(<path d="m5 3 14 9-14 9V3z" />);
/** 启动（应用类工具按钮）：火箭 */
export const IconRocket = wrap(
  <>
    <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
    <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
    <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
    <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
  </>,
);
export const IconStop = wrap(<rect x="6" y="6" width="12" height="12" rx="2" />);
export const IconExternal = wrap(
  <>
    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    <path d="M15 3h6v6M10 14 21 3" />
  </>,
);
export const IconEdit = wrap(
  <>
    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
    <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
  </>,
);
export const IconTrash = wrap(
  <>
    <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
    <path d="M10 11v6M14 11v6" />
  </>,
);
export const IconChevron = wrap(<path d="m15 18-6-6 6-6" />);
export const IconFolder = wrap(
  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />,
);
export const IconFile = wrap(
  <>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <path d="M14 2v6h6" />
  </>,
);
export const IconPaperclip = wrap(
  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />,
);
export const IconCommand = wrap(
  <>
    <rect x="2" y="3" width="20" height="18" rx="2" />
    <path d="m6 9 3 3-3 3M12 15h5" />
  </>,
);
export const IconSun = wrap(
  <>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </>,
);
export const IconMoon = wrap(<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />);
export const IconInbox = wrap(
  <>
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
  </>,
);
export const IconClose = wrap(<path d="M18 6 6 18M6 6l12 12" />);
export const IconListView = wrap(
  <>
    <path d="M8 6h13M8 12h13M8 18h13" />
    <circle cx="3.5" cy="6" r="1" fill="currentColor" stroke="none" />
    <circle cx="3.5" cy="12" r="1" fill="currentColor" stroke="none" />
    <circle cx="3.5" cy="18" r="1" fill="currentColor" stroke="none" />
  </>,
);
export const IconCardView = wrap(
  <>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </>,
);
export const IconPin = wrap(
  <>
    <path d="M12 17v5" />
    <path d="M9 10.76V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v5.76a2 2 0 0 0 .59 1.42L18 14H6l2.41-1.82A2 2 0 0 0 9 10.76z" />
  </>,
);
export const IconStar = wrap(
  <path d="m12 2.5 2.9 6.06 6.6.96-4.75 4.7 1.12 6.6L12 17.7l-5.87 3.12 1.12-6.6L2.5 9.52l6.6-.96z" />,
);
export const IconChevronDown = wrap(<path d="m6 9 6 6 6-6" />);
export const IconChevronUp = wrap(<path d="m18 15-6-6-6 6" />);
/** 全部折叠：上下两个箭头向中间收拢 */
export const IconCollapseAll = wrap(
  <>
    <path d="m7 20 5-5 5 5" />
    <path d="m7 4 5 5 5-5" />
  </>,
);
/** 全部展开：上下两个箭头向外展开 */
export const IconExpandAll = wrap(
  <>
    <path d="m7 15 5 5 5-5" />
    <path d="m7 9 5-5 5 5" />
  </>,
);
export const IconSort = wrap(
  <>
    <path d="M7 4v16" />
    <path d="m3 8 4-4 4 4" />
    <path d="M17 20V4" />
    <path d="m13 16 4 4 4-4" />
  </>,
);
export const IconGrip = wrap(
  <>
    <circle cx="9" cy="6" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="15" cy="6" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="9" cy="18" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="15" cy="18" r="1.4" fill="currentColor" stroke="none" />
  </>,
);
export const IconTag = wrap(
  <>
    <path d="M20.59 13.41 12 22l-9-9V3h10l7.59 7.59a2 2 0 0 1 0 2.82z" />
    <circle cx="7.5" cy="7.5" r="1.2" fill="currentColor" stroke="none" />
  </>,
);

/** 智能体：对话气泡 + 星点 */
export const IconAgent = wrap(
  <>
    <path d="M20 14a3 3 0 0 1-3 3H9l-4 3V6a3 3 0 0 1 3-3h9a3 3 0 0 1 3 3z" />
    <path d="M12 6.5v5M9.5 9h5" />
  </>,
);

/** 语言：地球 */
export const IconLanguage = wrap(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18" />
    <path d="M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18z" />
  </>,
);

/** 刷新 / 重新检测 */
/** 保存（另存为实体） */
export const IconSave = wrap(
  <>
    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
    <path d="M17 21v-8H7v8" />
    <path d="M7 3v5h8" />
  </>,
);

/** 撤销 / 还原（还原为引用） */
export const IconUndo = wrap(
  <>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </>,
);

/** 调节滑块（在笔记中调整命令 / 步骤） */
export const IconSliders = wrap(
  <>
    <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3" />
    <path d="M1 14h6M9 8h6M17 16h6" />
  </>,
);

export const IconRefresh = wrap(
  <>
    <path d="M21 12a9 9 0 1 1-3-6.7" />
    <path d="M21 4v5h-5" />
  </>,
);

/** 同步滚动：上下双向箭头，表示源码与预览联动 */
export const IconSyncScroll = wrap(
  <>
    <path d="M8 20V4" />
    <path d="M4.5 7.5 8 4l3.5 3.5" />
    <path d="M16 4v16" />
    <path d="M12.5 16.5 16 20l3.5-3.5" />
  </>,
);

/** 发送：纸飞机 */
export const IconSend = wrap(
  <>
    <path d="M4.5 5.5 20 12 4.5 18.5l2.2-6.5-2.2-6.5z" />
    <path d="M6.7 12H20" />
  </>,
);

/** 书签：浏览器 URL 工具 */
export const IconBookmark = wrap(
  <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z" />,
);

/** 更多：折叠低频操作 */
export const IconMore = wrap(
  <>
    <circle cx="5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="19" cy="12" r="1.6" />
  </>,
);

/** 导出：下载工具列表为 JSON */
export const IconDownload = wrap(
  <>
    <path d="M12 3v12" />
    <path d="m7 10 5 5 5-5" />
    <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
  </>,
);

/** 图片：插入图片按钮 */
export const IconImage = wrap(
  <>
    <rect x="3" y="3" width="18" height="18" rx="2.5" />
    <circle cx="8.5" cy="8.5" r="1.6" />
    <path d="m21 15.5-4.6-4.6a2 2 0 0 0-2.8 0L4 20.5" />
  </>,
);

/** 导入：从文件或文本恢复工具列表 */
export const IconUpload = wrap(
  <>
    <path d="M12 16V4" />
    <path d="m7 9 5-5 5 5" />
    <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
  </>,
);

/** 复制：为工具创建一份副本 */
export const IconCopy = wrap(
  <>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
  </>,
);

/** 锁定：个性化运行环境 */
export const IconLock = wrap(
  <>
    <rect x="5" y="10" width="14" height="11" rx="2" />
    <path d="M8 10V7a4 4 0 0 1 8 0v3" />
  </>,
);

export const IconCheckCircle = wrap(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="m8 12.5 2.5 2.5L16 9.5" />
  </>,
);

export const IconInfo = wrap(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 8h.01" />
  </>,
);

export const IconWarning = wrap(
  <>
    <path d="M10.3 3.9 2.4 17.4A2 2 0 0 0 4.1 20.5h15.8a2 2 0 0 0 1.7-3.1L13.7 3.9a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9v4.5M12 17h.01" />
  </>,
);

export const IconLog = wrap(
  <>
    <rect x="4" y="3" width="16" height="18" rx="2" />
    <path d="M8 8h8M8 12h8M8 16h5" />
  </>,
);

/** 展开 / 收起：实心小三角（区别于调整顺序的轮廓箭头） */
export const IconCaret = wrap(<path d="M6 9h12l-6 8z" fill="currentColor" stroke="none" />);

/** 失败策略：盾牌 + 勾 */
export const IconShield = wrap(
  <>
    <path d="M12 3 4 6v5.5c0 4.6 3.2 8 8 9.5 4.8-1.5 8-4.9 8-9.5V6z" />
    <path d="m8.8 11.8 2.3 2.3 4.2-4.3" />
  </>,
);
