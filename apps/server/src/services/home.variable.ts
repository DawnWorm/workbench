import type { Pipeline, Settings, Step } from '@workbench/shared';

/**
 * 本机 Home 变量（${WB_HOME} / {{WB_HOME}}）的解析与替换。
 *
 * 设计要点：
 * - Home 是「执行期机器路径」，不属于运行时快照：锁定工具也读取当前设置值，
 *   因此这里只依赖 Settings，不读 Tool.runtimeOverride。
 * - 所有平台动作由 PlatformAdapter 承担（检测在 /api/runtime/home），本模块只做纯字符串处理。
 */
/** 从设置中读取 Home 路径；空/未配置返回 undefined */
export function resolveHomePath(settings?: Settings): string | undefined {
  const p = settings?.runtime?.home?.path?.trim();
  return p || undefined;
}

/**
 * 替换文本里的 Home 变量：纯字符串替换，不加引号。
 *
 * 为什么不自动转义：存量脚本把路径写在引号里（PowerShell `$base = 'C:\Users\AI\...'`）
 * 或裸写（`cd C:\Users\AI\...`）两种都有。若在替换时统一加引号，带引号的脚本会变成
 * `''C:\Users\AI'\...'` 这种破坏语法的写法。让 `${WB_HOME}` 等价于原来的裸路径，
 * 由脚本作者按原有写法自行决定是否包引号，可保证迁移前后语义完全一致。
 *
 * 工具参数模板（`{{name}}` / `${name}`）采用同一策略，见 tool.executor 的 template 注入。
 */
export function substituteHome(
  text: string,
  home: string,
  style: 'both' | 'mustache' = 'both',
): string {
  const mustache = text.replaceAll('{{WB_HOME}}', home);
  return style === 'mustache' ? mustache : mustache.replaceAll('${WB_HOME}', home);
}

/** 替换单个步骤（含平台变体）里的 Home 变量 */
function substituteStep(step: Step, home: string, style: 'both' | 'mustache'): Step {
  const next: Step = {
    ...step,
    command: substituteHome(step.command, home, style),
    cwd: step.cwd ? substituteHome(step.cwd, home, style) : step.cwd,
  };
  if (step.variants) {
    next.variants = Object.fromEntries(
      Object.entries(step.variants).map(([k, v]) => [
        k,
        {
          ...v,
          command: v.command ? substituteHome(v.command, home, style) : v.command,
          cwd: v.cwd ? substituteHome(v.cwd, home, style) : v.cwd,
        },
      ]),
    ) as Step['variants'];
  }
  return next;
}

/** 对整条流水线的每个步骤应用 Home 替换（不改原对象） */
export function applyHomeToPipeline(
  pipeline: Pipeline,
  home: string,
  style: 'both' | 'mustache' = 'both',
): Pipeline {
  return { ...pipeline, steps: (pipeline.steps ?? []).map((s) => substituteStep(s, home, style)) };
}
