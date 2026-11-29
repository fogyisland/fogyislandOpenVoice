import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { AppError } from './errors.js';
import type { Logger } from './logger.js';
import type { AppConfig, EngineCapabilities } from './types.js';

interface ProtocolMessage {
  type?: string;
  id?: string | null;
  payload?: Record<string, unknown>;
  error?: { code?: string; message?: string };
}

interface PendingRequest {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ReadyWaiter {
  resolve: (capabilities: EngineCapabilities) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

type EngineState = 'stopped' | 'starting' | 'ready' | 'failed';

/** Manages the Python inference sidecar over newline-delimited JSON on stdio. */
export class EngineClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private capabilitiesValue: EngineCapabilities | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly readyWaiters: ReadyWaiter[] = [];
  private readonly stderrBuffer: string[] = [];
  private state: EngineState = 'stopped';
  private stopping = false;
  private failureReason = '';

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
  ) {}

  public get capabilities(): EngineCapabilities | null {
    return this.capabilitiesValue;
  }

  public get isReady(): boolean {
    return this.state === 'ready';
  }

  public get lastError(): string | null {
    return this.failureReason || null;
  }

  /** Start the engine and resolve once its models are loaded. */
  public async start(): Promise<EngineCapabilities> {
    if (this.state === 'ready' && this.capabilitiesValue) {
      return this.capabilitiesValue;
    }
    if (this.state === 'failed') {
      throw this.engineError(this.failureReason || '推理引擎不可用');
    }
    this.spawnIfNeeded();
    return this.waitReady(240_000);
  }

  /** Send a request to the engine and wait for its correlated response. */
  public async request<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
    if (this.state !== 'ready') {
      await this.start();
    }
    if (!this.child || !this.child.stdin.writable) {
      throw this.engineError('推理引擎进程不可写');
    }

    const id = randomUUID();
    const payload = JSON.stringify({ id, method, params }) + '\n';
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new AppError(
            'SYNTHESIS_TIMEOUT',
            `推理超时（${Math.round(timeoutMs / 1000)} 秒）。长文本请拆分后重试。`,
            504,
          ),
        );
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        timer,
      });

      this.child?.stdin.write(payload, (error) => {
        if (error) {
          const pending = this.pending.get(id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pending.delete(id);
          }
          reject(this.engineError(`写入推理引擎失败：${error.message}`));
        }
      });
    });
  }

  /** Gracefully stop the engine, killing it if it does not exit in time. */
  public async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child) {
      return;
    }
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null) {
        resolve();
        return;
      }
      child.once('exit', () => resolve());
    });
    if (this.state === 'ready' && child.stdin.writable) {
      child.stdin.write(JSON.stringify({ id: 'shutdown', method: 'shutdown', params: {} }) + '\n');
    }
    const timeout = setTimeout(() => child.kill(), 5000);
    await exited;
    clearTimeout(timeout);
    this.child = null;
    this.state = 'stopped';
  }

  private spawnIfNeeded(): void {
    if (this.child && (this.state === 'starting' || this.state === 'ready')) {
      return;
    }
    this.state = 'starting';
    this.failureReason = '';
    this.capabilitiesValue = null;

    const script = path.join(this.config.rootDir, 'engine', 'openvoice_engine.py');
    const args = [
      '-u',
      script,
      '--source-dir',
      this.config.sourceDir,
      '--checkpoints-dir',
      this.config.checkpointsDir,
      '--device',
      this.config.device,
      '--model-version',
      this.config.modelVersion,
      '--v2-dir',
      this.config.v2Dir,
    ];
    if (this.config.watermark) {
      args.push('--watermark');
    }
    if (this.config.useVad) {
      args.push('--use-vad');
    }

    this.logger.info(`启动 Python 推理引擎：${this.config.pythonBin}`);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.config.pythonBin, args, {
        cwd: path.dirname(script),
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          PYTHONIOENCODING: 'utf-8',
          OPENAI_API_KEY: this.config.openaiApiKey,
          OPENAI_BASE_URL: this.config.openaiBaseUrl,
          OPENAI_TTS_MODEL: this.config.openaiTtsModel,
          OPENAI_TTS_VOICE: this.config.openaiTtsVoice,
          MELOTTS_SPEAKER: this.config.melottsSpeaker,
        },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.failStart(this.engineError(`无法启动 Python：${String(error)}`));
      return;
    }
    this.child = child;

    child.on('error', (error) => {
      this.failStart(this.engineError(`无法启动 Python（${this.config.pythonBin}）：${error.message}`));
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (!line.trim()) {
          continue;
        }
        this.stderrBuffer.push(line);
        if (this.stderrBuffer.length > 120) {
          this.stderrBuffer.shift();
        }
        this.logger.debug(`[python] ${line}`);
      }
    });

    child.stdout.setEncoding('utf8');
    let stdoutBuffer = '';
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      let newlineIndex = stdoutBuffer.indexOf('\n');
      while (newlineIndex >= 0) {
        const line = stdoutBuffer.slice(0, newlineIndex).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        if (line) {
          this.handleMessage(line);
        }
        newlineIndex = stdoutBuffer.indexOf('\n');
      }
    });

    child.on('exit', (code, signal) => {
      const detail = `推理引擎退出（code=${String(code)}, signal=${String(signal)}）`;
      this.failureReason = detail;
      this.state = 'failed';
      this.capabilitiesValue = null;
      this.rejectPending(this.engineError(detail));
      if (!this.stopping) {
        const tail = this.stderrBuffer.slice(-8).join('\n');
        this.logger.error(`${detail}${tail ? `\n${tail}` : ''}`);
      }
    });
  }

  private handleMessage(line: string): void {
    let message: ProtocolMessage;
    try {
      message = JSON.parse(line) as ProtocolMessage;
    } catch {
      this.logger.debug(`[python] ${line}`);
      return;
    }

    if (message.type === 'ready' && message.payload) {
      this.capabilitiesValue = message.payload as unknown as EngineCapabilities;
      this.state = 'ready';
      this.logger.info(
        `推理引擎就绪：device=${this.capabilitiesValue.device}, ` +
          `version=${this.capabilitiesValue.version}, styles=${this.capabilitiesValue.styles.length}`,
      );
      for (const waiter of this.readyWaiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.resolve(this.capabilitiesValue);
      }
      return;
    }

    if (message.type === 'fatal') {
      const detail = message.error?.message ?? '推理引擎启动失败';
      this.failStart(this.engineError(detail, message.error?.code));
      return;
    }

    if (!message.id) {
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.type === 'error') {
      pending.reject(
        new AppError(
          message.error?.code ?? 'ENGINE_ERROR',
          message.error?.message ?? '推理引擎返回未知错误',
          500,
        ),
      );
    } else {
      pending.resolve(message.payload ?? {});
    }
  }

  private waitReady(timeoutMs: number): Promise<EngineCapabilities> {
    if (this.state === 'ready' && this.capabilitiesValue) {
      return Promise.resolve(this.capabilitiesValue);
    }
    if (this.state === 'failed') {
      return Promise.reject(this.engineError(this.failureReason || '推理引擎不可用'));
    }
    return new Promise<EngineCapabilities>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.readyWaiters.findIndex((waiter) => waiter.timer === timer);
        if (index >= 0) {
          this.readyWaiters.splice(index, 1);
        }
        reject(
          this.engineError(
            `模型加载超时（${Math.round(timeoutMs / 1000)} 秒）。请查看日志或检查模型文件。`,
          ),
        );
      }, timeoutMs);
      this.readyWaiters.push({ resolve, reject, timer });
    });
  }

  private failStart(error: Error): void {
    this.state = 'failed';
    this.failureReason = error.message;
    this.rejectPending(error);
    for (const waiter of this.readyWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  private rejectPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  private engineError(message: string, code = 'ENGINE_ERROR'): AppError {
    const tail = this.stderrBuffer.slice(-6).join('\n');
    const fullMessage = tail && code === 'ENGINE_ERROR' ? `${message}\n${tail}` : message;
    return new AppError(code, fullMessage, 503);
  }
}
