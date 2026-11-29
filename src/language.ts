import type { Language, ResolvedLanguage } from './types.js';

const CJK_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]/u;

/** Detect Simplified/Traditional Chinese or Japanese text as 'zh'. */
export function detectLanguage(text: string): ResolvedLanguage {
  return CJK_PATTERN.test(text) ? 'zh' : 'en';
}

/** Resolve an explicit language choice, or auto-detect from the text. */
export function resolveLanguage(requested: Language, text: string): ResolvedLanguage {
  if (requested === 'auto') {
    return detectLanguage(text);
  }
  return requested;
}

/** English styles that can reuse the shared "style" speaker embedding. */
export function normalizeStyle(style: string, availableStyles: readonly string[]): string {
  if (availableStyles.includes(style)) {
    return style;
  }
  return availableStyles[0] ?? 'default';
}
