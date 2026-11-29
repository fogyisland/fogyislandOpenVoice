import fs from 'node:fs';
import path from 'node:path';
import { AppError } from './errors.js';
import type { AppConfig, LogLevel } from './types.js';

type EnvMap = Record<string, string | undefined>;

const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

/** Load configuration from process.env with an optional .env file as fallback. */
export function loadConfig(rootDir: string, env: EnvMap = process.env): AppConfig {
  const fileValues = readEnvFile(path.join(rootDir, '.env'));
  const get = (key: string, fallback: string): string => {
    const value = env[key] ?? fileValues[key] ?? fallback;
    return value.trim();
  };

  const resolvePath = (key: string, fallback: string): string => {
    const value = get(key, fallback);
    return path.isAbsolute(value) ? path.normalize(value) : path.resolve(rootDir, value);
  };

  const dataDir = resolvePath('DATA_DIR', './data');
  const logLevelValue = get('LOG_LEVEL', 'info') as LogLevel;

  return {
    rootDir,
    port: parseInteger(get('PORT', '4877'), 'PORT', 1, 65535),
    host: get('HOST', '127.0.0.1'),
    dataDir,
    voicesDir: path.join(dataDir, 'voices'),
    outputsDir: path.join(dataDir, 'outputs'),
    logsDir: path.join(dataDir, 'logs'),
    processedDir: path.join(dataDir, 'processed'),
    sourceDir: resolvePath('OPENVOICE_SOURCE_DIR', './engine/OpenVoice'),
    checkpointsDir: resolvePath('OPENVOICE_CHECKPOINTS_DIR', './engine/checkpoints'),
    samplesDir: resolvePath('SAMPLES_DIR', './engine/samples'),
    pythonBin: get('PYTHON_BIN', 'python'),
    engine: get('ENGINE', 'python') === 'onnx' ? 'onnx' : 'python',
    onnxModelDir: resolvePath('ONNX_MODEL_DIR', './ModelONNX'),
    onnxModelDownload: (() => {
      const value = get('ONNX_MODEL_DOWNLOAD', 'prompt').toLowerCase();
      return value === 'yes' || value === 'no' ? value : 'prompt';
    })(),
    device: get('DEVICE', 'auto'),
    modelVersion: get('MODEL_VERSION', 'v1'),
    v2Dir: resolvePath('OPENVOICE_V2_DIR', './ModelV2'),
    baseProvider: get('BASE_SPEAKER_PROVIDER', 'builtin'),
    openaiApiKey: get('OPENAI_API_KEY', ''),
    openaiBaseUrl: get('OPENAI_BASE_URL', 'https://api.openai.com/v1'),
    openaiTtsModel: get('OPENAI_TTS_MODEL', 'tts-1'),
    openaiTtsVoice: get('OPENAI_TTS_VOICE', 'nova'),
    melottsSpeaker: get('MELOTTS_SPEAKER', ''),
    synthesisTimeoutMs: parseInteger(
      get('SYNTHESIS_TIMEOUT_MS', '300000'),
      'SYNTHESIS_TIMEOUT_MS',
      1000,
      3_600_000,
    ),
    maxTextLength: parseInteger(get('MAX_TEXT_LENGTH', '500'), 'MAX_TEXT_LENGTH', 1, 5000),
    maxUploadBytes: parseInteger(
      get('MAX_UPLOAD_BYTES', '20971520'),
      'MAX_UPLOAD_BYTES',
      1024,
      200_000_000,
    ),
    watermark: get('WATERMARK', 'false').toLowerCase() === 'true',
    watermarkMessage: get('WATERMARK_MESSAGE', '@OpenVoiceNode'),
    useVad: get('USE_VAD', 'false').toLowerCase() === 'true',
    logLevel: LOG_LEVELS.includes(logLevelValue) ? logLevelValue : 'info',
  };
}

/** A deliberately minimal dotenv reader; KEY=VALUE, # comments and quotes. */
export function readEnvFile(filePath: string): EnvMap {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw new AppError('CONFIG_READ', `无法读取配置文件：${filePath}`, 500, String(error));
  }

  const result: EnvMap = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const normalized = line.startsWith('export ') ? line.slice(7) : line;
    const separator = normalized.indexOf('=');
    if (separator < 1) {
      continue;
    }
    const key = normalized.slice(0, separator).trim();
    let value = normalized.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function parseInteger(raw: string, key: string, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new AppError(
      'CONFIG_INVALID',
      `${key} 必须是 ${min} 到 ${max} 之间的整数，当前值：${raw}`,
      500,
    );
  }
  return value;
}
