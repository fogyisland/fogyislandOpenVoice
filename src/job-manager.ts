import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { AppError, toErrorPayload } from './errors.js';
import type { Logger } from './logger.js';
import type { AppConfig, InferenceEngine, Job, SynthesisRequest, SynthesisResult } from './types.js';
import type { VoiceLibrary } from './voice-library.js';
import { toAudioUrl } from './paths.js';
import { resolveLanguage } from './language.js';

const MAX_RETAINED_JOBS = 100;

/** Sequential synthesis queue: a single worker avoids GPU/CPU contention. */
export class JobManager {
  private readonly jobs = new Map<string, Job>();
  private readonly queue: Job[] = [];
  private running = false;
  private closing = false;

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
    private readonly engine: InferenceEngine,
    private readonly voices: VoiceLibrary,
  ) {}

  public submit(request: SynthesisRequest): Job {
    if (this.closing) {
      throw new AppError('SERVER_CLOSING', '服务正在关闭，请稍后重试', 503);
    }
    const text = request.text.trim();
    if (!text) {
      throw new AppError('EMPTY_TEXT', '请输入要合成的文本', 400);
    }
    if (text.length > this.config.maxTextLength) {
      throw new AppError(
        'TEXT_TOO_LONG',
        `文本长度不能超过 ${this.config.maxTextLength} 字符，当前 ${text.length} 字符`,
        400,
      );
    }
    if (!request.voiceId) {
      throw new AppError('MISSING_VOICE', '请选择参考音色', 400);
    }
    const provider = typeof request.baseProvider === 'string' && request.baseProvider
      ? request.baseProvider
      : 'builtin';
    const availableProviders = this.engine.capabilities?.baseProviders ?? [];
    if (availableProviders.length > 0 && !availableProviders.includes(provider)) {
      throw new AppError(
        'INVALID_PROVIDER',
        `基础说话人不可用：${provider}，当前可用：${availableProviders.join(', ')}`,
        400,
      );
    }
    if (!Number.isFinite(request.speed) || request.speed < 0.5 || request.speed > 2) {
      throw new AppError('INVALID_SPEED', '语速必须在 0.5 到 2.0 之间', 400);
    }
    if (!Number.isFinite(request.tau) || request.tau < 0.05 || request.tau > 1) {
      throw new AppError('INVALID_TAU', '相似度（tau）必须在 0.05 到 1.0 之间', 400);
    }

    const job: Job = {
      id: randomUUID(),
      status: 'queued',
      phase: '排队中',
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      request: {
        ...request,
        text,
        language: request.language === 'auto' ? resolveLanguage('auto', text) : request.language,
        baseProvider: provider,
        voice: typeof request.voice === 'string' ? request.voice : '',
        engine: request.engine === 'onnx' ? 'onnx' : 'python',
      },
      result: null,
      error: null,
    };
    this.jobs.set(job.id, job);
    this.trimHistory();
    this.queue.push(job);
    void this.drain();
    return job;
  }

  public get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  public list(): Job[] {
    return [...this.jobs.values()].reverse();
  }

  public beginShutdown(): void {
    this.closing = true;
  }

  private trimHistory(): void {
    while (this.jobs.size > MAX_RETAINED_JOBS) {
      const oldest = this.jobs.keys().next();
      if (oldest.done) {
        break;
      }
      this.jobs.delete(oldest.value);
    }
  }

  private async drain(): Promise<void> {
    if (this.running || this.closing) {
      return;
    }
    this.running = true;
    try {
      while (this.queue.length > 0 && !this.closing) {
        const job = this.queue.shift();
        if (job) {
          await this.execute(job);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async execute(job: Job): Promise<void> {
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    job.phase = '准备参考音色';

    try {
      const referencePath = await this.voices.referencePathFor(job.request.voiceId);
      const outputPath = await this.voices.outputPathFor(`${job.id}.wav`);
      const style =
        job.request.baseProvider === 'builtin' && job.request.language === 'zh'
          ? 'default'
          : job.request.style;

      job.phase = '合成中（首次运行加载模型可能需要几十秒）';
      const result = await this.engine.request<SynthesisResult>(
        'synthesize',
        {
          text: job.request.text,
          language: job.request.language,
          style,
          baseProvider: job.request.baseProvider,
          voice: job.request.voice,
          referencePath,
          outputPath,
          speed: job.request.speed,
          tau: job.request.tau,
          watermarkMessage: this.config.watermarkMessage,
          engine: job.request.engine,
        },
        this.config.synthesisTimeoutMs,
      );

      if (path.dirname(path.resolve(result.outputPath)) !== path.resolve(this.config.outputsDir)) {
        throw new AppError('INVALID_OUTPUT', '推理引擎返回了非法输出路径', 500);
      }

      job.phase = '完成';
      job.status = 'succeeded';
      job.result = {
        audioUrl: toAudioUrl(this.config.outputsDir, result.outputPath),
        durationSec: result.durationSec,
        sampleRate: result.sampleRate,
      };
      this.logger.info(`合成成功：${job.id}（${result.durationSec}s）`);
    } catch (error) {
      const payload = toErrorPayload(error);
      job.status = 'failed';
      job.phase = '失败';
      job.error = { code: payload.code, message: payload.message };
      this.logger.warn(`合成失败：${job.id} - ${payload.code}: ${payload.message}`);
    } finally {
      job.finishedAt = new Date().toISOString();
    }
  }
}
