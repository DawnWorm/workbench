/**
 * 增强 Markdown 围栏解析：转发到共享实现 `@workbench/shared`。
 * 保留原导出名以兼容既有导入路径与调用方。
 */
export type { EmbedSpec, EmbedFenceBlock } from '@workbench/shared';
export {
  parseEmbedFence,
  serializeEmbedFence,
  replaceEmbedFence,
  scanEmbedFences,
} from '@workbench/shared';
