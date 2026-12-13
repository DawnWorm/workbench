import { useState } from 'react';
import type { AgentImage } from '@workbeach/shared';

function srcOf(img: AgentImage): string {
  return `data:${img.mediaType};base64,${img.data}`;
}

/** 聊天图片：缩略图网格 + 点击放大（点击遮罩关闭） */
export function ChatImages({ images, compact }: { images: AgentImage[]; compact?: boolean }) {
  const [active, setActive] = useState<AgentImage | null>(null);
  if (!images.length) return null;

  return (
    <div className={`chat-images ${compact ? 'compact' : ''}`}>
      {images.map((img, i) => (
        <button
          type="button"
          key={i}
          className="chat-image-thumb"
          onClick={() => setActive(img)}
          title="点击查看大图"
        >
          <img src={srcOf(img)} alt={`图片 ${i + 1}`} loading="lazy" />
        </button>
      ))}
      {active && (
        <div
          className="chat-image-lightbox"
          role="dialog"
          aria-label="图片预览"
          onClick={() => setActive(null)}
        >
          <img src={srcOf(active)} alt="图片预览" />
        </div>
      )}
    </div>
  );
}
