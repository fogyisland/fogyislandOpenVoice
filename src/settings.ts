import fs from 'node:fs';
import path from 'node:path';
import { AppError } from './errors.js';
import type { AppConfig } from './types.js';

const WRITABLE_KEYS = [
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_TTS_MODEL',
  'OPENAI_TTS_VOICE',
  'ONNX_MODEL_DOWNLOAD',
] as const;

type WritableKey = (typeof WRITABLE_KEYS)[number];

export interface PublicSettings {
  engine: string;
  openaiBaseUrl: string;
  openaiApiKey: string;
  openaiTtsModel: string;
  openaiTtsVoice: string;
  onnxModelDownload: string;
  onnxModelReady: boolean;
}

function readValues(rootDir: string): Map<string, string> {
  const values = new Map<string, string>();
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) {
    return values;
  }
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    const separator = line.indexOf('=');
    if (separator > 0 && !line.startsWith('#')) {
      values.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
    }
  }
  return values;
}

function mask(value: string): string {
  if (!value) {
    return '';
  }
  return value.length <= 4 ? '****' : `${value.slice(0, 4)}****`;
}

export function getPublicSettings(config: AppConfig): PublicSettings {
  const values = readValues(config.rootDir);
  const onnxFiles = ['tone_extract.onnx', 'tone_color.onnx'].map((name) =>
    path.join(config.onnxModelDir, name),
  );
  return {
    engine: config.engine,
    openaiBaseUrl: values.get('OPENAI_BASE_URL') ?? config.openaiBaseUrl,
    openaiApiKey: mask(values.get('OPENAI_API_KEY') ?? config.openaiApiKey),
    openaiTtsModel: values.get('OPENAI_TTS_MODEL') ?? config.openaiTtsModel,
    openaiTtsVoice: values.get('OPENAI_TTS_VOICE') ?? config.openaiTtsVoice,
    onnxModelDownload: values.get('ONNX_MODEL_DOWNLOAD') ?? config.onnxModelDownload,
    onnxModelReady: onnxFiles.every((file) => fs.existsSync(file)),
  };
}

function writeValue(rootDir: string, key: WritableKey, value: string): void {
  const envPath = path.join(rootDir, '.env');
  const lines = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim() !== '')
    : [];
  let replaced = false;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index]?.startsWith(`${key}=`)) {
      lines[index] = `${key}=${value}`;
      replaced = true;
      break;
    }
  }
  if (!replaced) {
    lines.push(`${key}=${value}`);
  }
  while (lines[lines.length - 1] === '') {
    lines.pop();
  }
  lines.push('');
  fs.writeFileSync(envPath, lines.join('\n'), 'utf8');
}

/** Update whitelisted .env keys and apply them to the running process. */
export function updateSettings(
  config: AppConfig,
  patch: Record<string, unknown>,
): PublicSettings {
  const updates: Partial<Record<WritableKey, string>> = {};
  const current = getPublicSettings(config);

  if (typeof patch.openaiBaseUrl === 'string') {
    const value = patch.openaiBaseUrl.trim();
    if (value && !/^https?:\/\//i.test(value)) {
      throw new AppError('INVALID_BASE_URL', '接口地址必须以 http:// 或 https:// 开头', 400);
    }
    updates.OPENAI_BASE_URL = value;
  }
  if (typeof patch.openaiApiKey === 'string') {
    const value = patch.openaiApiKey.trim();
    if (value !== current.openaiApiKey && value !== '****') {
      updates.OPENAI_API_KEY = value;
    }
  }
  if (typeof patch.openaiTtsModel === 'string') {
    updates.OPENAI_TTS_MODEL = patch.openaiTtsModel.trim().slice(0, 120);
  }
  if (typeof patch.openaiTtsVoice === 'string') {
    updates.OPENAI_TTS_VOICE = patch.openaiTtsVoice.trim().slice(0, 120);
  }

  for (const [key, value] of Object.entries(updates)) {
    writeValue(config.rootDir, key as WritableKey, value ?? '');
  }

  if (updates.OPENAI_BASE_URL !== undefined) {
    config.openaiBaseUrl = updates.OPENAI_BASE_URL || 'https://api.openai.com/v1';
  }
  if (updates.OPENAI_API_KEY !== undefined) {
    config.openaiApiKey = updates.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = updates.OPENAI_API_KEY;
  }
  if (updates.OPENAI_TTS_MODEL !== undefined) {
    config.openaiTtsModel = updates.OPENAI_TTS_MODEL;
  }
  if (updates.OPENAI_TTS_VOICE !== undefined) {
    config.openaiTtsVoice = updates.OPENAI_TTS_VOICE;
  }

  return getPublicSettings(config);
}
