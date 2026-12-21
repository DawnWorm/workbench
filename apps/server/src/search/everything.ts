import fs from 'node:fs';
import path from 'node:path';
import { which } from '../services/runtime.detector.js';

export interface EverythingCli {
  path: string;
  manual: boolean;
}

/**
 * 按「手动关联 → PATH → 常见安装目录」探测 Everything 命令行 es.exe。
 * 常见目录覆盖 Program Files、Program Files (x86) 与当前用户目录。
 */
export function findEverythingCli(manual?: string): EverythingCli | undefined {
  const trimmed = manual?.trim();
  if (trimmed && fs.existsSync(trimmed)) return { path: trimmed, manual: true };

  const found = which('es');
  if (found) return { path: found, manual: false };

  const candidates: string[] = [];
  if (process.env.ProgramFiles) {
    candidates.push(path.join(process.env.ProgramFiles, 'Everything', 'es.exe'));
  }
  const programFilesX86 = process.env['ProgramFiles(x86)'];
  if (programFilesX86) {
    candidates.push(path.join(programFilesX86, 'Everything', 'es.exe'));
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Everything', 'es.exe'));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return { path: candidate, manual: false };
  }
  return undefined;
}
