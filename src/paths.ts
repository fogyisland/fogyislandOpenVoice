import path from 'node:path';
import { AppError } from './errors.js';

const EXTENSION_SIGNATURES: ReadonlyArray<{ magic: Uint8Array; ext: string }> = [
  { magic: new Uint8Array([0x52, 0x49, 0x46, 0x46]), ext: '.wav' },
  { magic: new Uint8Array([0x49, 0x44, 0x33]), ext: '.mp3' },
  { magic: new Uint8Array([0xff, 0xfb]), ext: '.mp3' },
  { magic: new Uint8Array([0x66, 0x4c, 0x61, 0x43]), ext: '.flac' },
  { magic: new Uint8Array([0x4f, 0x67, 0x67, 0x53]), ext: '.ogg' },
  { magic: new Uint8Array([0x4d, 0x34, 0x41, 0x20]), ext: '.m4a' },
];

/** Resolve a user-controlled relative path, rejecting traversal outside `base`. */
export function safeResolve(base: string, candidate: string): string {
  const resolved = path.resolve(base, candidate);
  const relative = path.relative(base, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new AppError('INVALID_PATH', '非法路径：不允许访问数据目录之外的文件', 400);
  }
  return resolved;
}

/** Return the audio extension inferred from a file's magic bytes. */
export function detectAudioExtension(bytes: Uint8Array): string | null {
  for (const signature of EXTENSION_SIGNATURES) {
    if (
      bytes.length >= signature.magic.length &&
      signature.magic.every((byte, index) => bytes[index] === byte)
    ) {
      return signature.ext;
    }
  }
  return null;
}

/** Validate that a filename consists only of safe characters. */
export function isSafeFileName(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && !name.startsWith('.') && name.length <= 180;
}

/** Convert an absolute output path into its public URL. */
export function toAudioUrl(outputsDir: string, outputPath: string): string {
  const fileName = path.basename(outputPath);
  if (!isSafeFileName(fileName)) {
    throw new AppError('INVALID_PATH', '输出文件名不合法', 500);
  }
  void outputsDir;
  return `/api/audio/${encodeURIComponent(fileName)}`;
}
