import type { LogLevel } from './types.js';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface Logger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
  tail(): string[];
}

export function createLogger(level: LogLevel): Logger {
  const buffer: string[] = [];

  const write = (severity: LogLevel, message: string, meta?: unknown): void => {
    if (LEVEL_WEIGHT[severity] < LEVEL_WEIGHT[level]) {
      return;
    }
    const line = `${new Date().toISOString()} [${severity.toUpperCase()}] ${message}`;
    buffer.push(meta === undefined ? line : `${line} ${safeStringify(meta)}`);
    if (buffer.length > 200) {
      buffer.shift();
    }
    const target = severity === 'error' || severity === 'warn' ? process.stderr : process.stdout;
    target.write(`${line}\n`);
    if (meta !== undefined) {
      target.write(`${safeStringify(meta)}\n`);
    }
  };

  return {
    debug: (message, meta) => write('debug', message, meta),
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
    tail: () => [...buffer],
  };
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
