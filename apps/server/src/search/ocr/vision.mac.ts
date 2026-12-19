import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { which } from '../../services/runtime.detector.js';
import type { OcrEngine, OcrOptions, OcrPage } from './types.js';

const execFileP = promisify(execFile);

/** Vision OCR 辅助程序源码（PDFKit 渲染 + Vision 识别，按页输出 JSON 行） */
const SWIFT_SOURCE = String.raw`import Foundation
import PDFKit
import Vision
import AppKit

let args = CommandLine.arguments
guard args.count >= 2 else {
  FileHandle.standardError.write("usage: ocr-vision <file> [maxPages]".data(using: .utf8)!)
  exit(2)
}
let filePath = args[1]
let maxPages = args.count >= 3 ? (Int(args[2]) ?? 30) : 30
let languages = ["zh-Hans", "zh-Hant", "en-US"]

func emit(page: Int, text: String, confidence: Float) {
  let obj: [String: Any] = ["page": page, "text": text, "confidence": Double(confidence)]
  if let data = try? JSONSerialization.data(withJSONObject: obj), let line = String(data: data, encoding: .utf8) {
    print(line)
  }
}

func recognize(_ cg: CGImage) -> (String, Float) {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.recognitionLanguages = languages
  request.usesLanguageCorrection = true
  let handler = VNImageRequestHandler(cgImage: cg, options: [:])
  do { try handler.perform([request]) } catch { return ("", 0) }
  guard let observations = request.results else { return ("", 0) }
  var lines: [String] = []
  var total: Float = 0
  for obs in observations {
    if let candidate = obs.topCandidates(1).first {
      lines.append(candidate.string)
      total += candidate.confidence
    }
  }
  let avg = observations.isEmpty ? 0 : total / Float(observations.count)
  return (lines.joined(separator: "\n"), avg)
}

func renderPage(_ page: PDFPage, scale: CGFloat) -> CGImage? {
  let bounds = page.bounds(for: .mediaBox)
  let size = CGSize(width: max(1, bounds.width * scale), height: max(1, bounds.height * scale))
  let image = NSImage(size: size)
  image.lockFocus()
  NSColor.white.setFill()
  NSRect(origin: .zero, size: size).fill()
  if let ctx = NSGraphicsContext.current?.cgContext {
    ctx.saveGState()
    ctx.scaleBy(x: scale, y: scale)
    page.draw(with: .mediaBox, to: ctx)
    ctx.restoreGState()
  }
  image.unlockFocus()
  guard let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) else { return nil }
  return rep.cgImage
}

let url = URL(fileURLWithPath: filePath)
let ext = url.pathExtension.lowercased()

if ext == "pdf", let doc = PDFDocument(url: url) {
  let count = min(doc.pageCount, maxPages)
  for i in 0..<count {
    guard let page = doc.page(at: i), let cg = renderPage(page, scale: 2.0) else { continue }
    let (text, confidence) = recognize(cg)
    emit(page: i + 1, text: text, confidence: confidence)
  }
} else if let image = NSImage(contentsOf: url) {
  guard let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let cg = rep.cgImage else {
    FileHandle.standardError.write("cannot decode image".data(using: .utf8)!)
    exit(3)
  }
  let (text, confidence) = recognize(cg)
  emit(page: 1, text: text, confidence: confidence)
} else {
  FileHandle.standardError.write("unsupported file".data(using: .utf8)!)
  exit(4)
}
`;

/** macOS Vision OCR：首次使用用 swiftc 编译辅助程序并缓存到 dataDir/ocr */
export function createVisionEngine(dataDir: string): OcrEngine {
  const swiftc = which('swiftc');
  const darwinMajor = Number(os.release().split('.')[0]);
  const versionOk = Number.isFinite(darwinMajor) && darwinMajor >= 20; // macOS 11+

  if (!swiftc) {
    return {
      name: 'vision',
      available: false,
      reason: '未检测到 swiftc，无法编译 Vision OCR 辅助程序',
      recognize: async () => [],
    };
  }
  if (!versionOk) {
    return {
      name: 'vision',
      available: false,
      reason: 'macOS 版本过低（需 11+）',
      recognize: async () => [],
    };
  }

  const dir = path.join(dataDir, 'ocr');
  const sourcePath = path.join(dir, 'ocr-vision.swift');
  const binaryPath = path.join(dir, 'ocr-vision');
  let compiled = false;

  const ensureCompiled = async (): Promise<void> => {
    if (compiled && fs.existsSync(binaryPath)) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(sourcePath, SWIFT_SOURCE, 'utf8');
    await execFileP(swiftc, ['-O', '-o', binaryPath, sourcePath], { timeout: 120_000, windowsHide: true });
    compiled = true;
  };

  return {
    name: 'vision',
    available: true,
    async recognize(file: string, options: OcrOptions): Promise<OcrPage[]> {
      await ensureCompiled();
      const { stdout } = await execFileP(binaryPath, [file, String(options.maxPages)], {
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
      });
      const pages: OcrPage[] = [];
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const row = JSON.parse(trimmed) as { page: number; text: string; confidence?: number };
          if (typeof row.page === 'number') pages.push({ page: row.page, text: row.text ?? '', confidence: row.confidence });
        } catch {
          /* 忽略非 JSON 输出 */
        }
      }
      return pages;
    },
  };
}
