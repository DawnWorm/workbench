import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pipeline, RuntimeKind, Step, StepType, ToolParam } from '@workbench/shared';

/**
 * 参数注入纯函数：工具执行与流水线脚本执行共用。
 *
 * 行为与 `ToolExecutor.executeCommand` 现有实现**逐分支一致**（K4 裸值替换）：
 * - env → `WB_ARG_<name>`；flag → `--<name>=<value>`；positional → 追加裸值
 * - template → 对首步 command 做 `{{name}}` / `${name}` 替换，**不加引号**
 * - 值为空且非必填 → 跳过
 * - Java 且（Windows 或参数含空格/引号/反斜杠）→ 写 `@argfile` 并以 `['@file']` 替换 programArgs
 *
 * 不修改入参对象。
 */
export interface InjectInput {
  /** 已 applyPipelineVariants 的步骤 */
  steps: Step[];
  params: ToolParam[] | undefined;
  /** validateParamValues 的输出 */
  values: Record<string, string>;
  firstStepType: StepType;
  /** 基础环境变量（通常为 runtime.env），会与注入结果合并 */
  baseEnv?: Record<string, string>;
  /** 解析后的运行时种类（Java 才走 @argfile 分支） */
  runtimeKind?: RuntimeKind;
  /**
   * template 注入的替换风格：
   * - both（默认）：`{{name}}` + `${name}`
   * - mustache：仅 `{{name}}`（语言代码块，避免误替换 JS 模板字符串 / Java 文本块）
   */
  templateStyle?: 'both' | 'mustache';
}

export interface InjectOutput {
  pipeline: Pipeline;
  env: Record<string, string>;
  programArgs: string[];
  /** Java @argfile 临时目录（调用方负责清理） */
  argDir?: string;
}

export function injectParams(input: InjectInput): InjectOutput {
  const { steps, params, values, firstStepType } = input;
  const env: Record<string, string> = { ...(input.baseEnv ?? {}) };
  const programArgs: string[] = [];
  let pipeline: Pipeline = { steps };

  for (const p of params ?? []) {
    const value = values[p.name] ?? '';
    if (!value && !p.required) continue;
    const inject = p.inject ?? (firstStepType === 'script-file' ? 'positional' : 'env');
    if (inject === 'env') {
      env[`WB_ARG_${p.name}`] = value;
    } else if (inject === 'flag') {
      programArgs.push(`--${p.name}=${value}`);
    } else if (inject === 'positional') {
      programArgs.push(value);
    } else if (inject === 'template') {
      // 与 ${WB_HOME} 保持一致：裸值替换，不加引号。
      // 脚本里若已写 'BRANCH_{{branch}}'，加引号会变成 'BRANCH_'20261217'' 破坏语法。
      const copy = steps.map((s) => ({ ...s }));
      copy[0].command = copy[0].command.replaceAll(`{{${p.name}}}`, value);
      if (input.templateStyle !== 'mustache') {
        copy[0].command = copy[0].command.replaceAll(`\${${p.name}}`, value);
      }
      pipeline = { steps: copy };
    }
  }

  // Java 参数含空格或引号时改用 @argfile，避免 Windows/终端的 quoting 灾难
  let argDir: string | undefined;
  if (input.runtimeKind === 'java' && programArgs.length) {
    const needsArgfile =
      process.platform === 'win32' || programArgs.some((a) => /[\s"'\\]/.test(a));
    if (needsArgfile) {
      argDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-argfile-'));
      const file = path.join(argDir, 'args.txt');
      const escaped = programArgs.map((a) => `"${a.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
      fs.writeFileSync(file, `${escaped.join('\n')}\n`, 'utf8');
      return { pipeline, env, programArgs: [`@${file}`], argDir };
    }
  }

  return { pipeline, env, programArgs, argDir };
}
