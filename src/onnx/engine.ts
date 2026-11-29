import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import * as ort from 'onnxruntime-node';
import { AppError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { AppConfig, EngineCapabilities, SynthesisResult } from '../types.js';
import { decodeWav, encodeWav, loadAudio, resample, spectrogram } from './audio.js';

const SAMPLE_RATE = 22050;

/** Pure Node inference engine using ONNX Runtime (no Python at runtime). */
export class OnnxEngine {
  private extractSession: ort.InferenceSession | null = null;
  private colorSession: ort.InferenceSession | null = null;
  private capabilitiesValue: EngineCapabilities | null = null;
  private ready = false;
  public lastError: string | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
  ) {}

  public get capabilities(): EngineCapabilities | null {
    return this.capabilitiesValue;
  }

  public get isReady(): boolean {
    return this.ready;
  }

  public async start(): Promise<EngineCapabilities> {
    if (this.ready && this.capabilitiesValue) {
      return this.capabilitiesValue;
    }
    this.lastError = null;
    const extractPath = path.join(this.config.onnxModelDir, 'tone_extract.onnx');
    const colorPath = path.join(this.config.onnxModelDir, 'tone_color.onnx');
    for (const [file, label] of [[extractPath, 'tone_extract.onnx'], [colorPath, 'tone_color.onnx']] as const) {
      if (!fs.existsSync(file)) {
        this.lastError = '缺少 ONNX 模型，请在启动时选择下载或执行 npm run model:onnx:download';
        throw new AppError(
          'ONNX_MODEL_MISSING',
          `缺少 ONNX 模型 ${label}。启动时应选择下载，或执行 node scripts/onnx-model.mjs --download`,
          503,
        );
      }
    }

    this.logger.info('加载 ONNX 模型（纯 Node 推理）…');
    const started = Date.now();
    try {
      this.extractSession = await ort.InferenceSession.create(extractPath, {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'all',
      });
      this.colorSession = await ort.InferenceSession.create(colorPath, {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'all',
      });
    } catch (error) {
      this.lastError = `ONNX 模型加载失败：${String(error)}`;
      throw new AppError('ONNX_LOAD', this.lastError, 503);
    }

    this.capabilitiesValue = {
      device: 'onnx-cpu',
      styles: ['default'],
      languages: ['zh', 'en', 'es', 'fr', 'ja', 'ko', 'de', 'ru', 'it', 'pt'],
      baseProviders: ['openai'],
      sampleRate: SAMPLE_RATE,
      version: 'v2-onnx',
      modelVersion: 'v2-onnx',
      watermark: false,
      engineVersion: '1.1.0-onnx',
    };
    this.ready = true;
    this.logger.info(`ONNX 模型就绪，用时 ${Date.now() - started} ms`);
    return this.capabilitiesValue;
  }

  public async request<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
    if (!this.ready) {
      await this.start();
    }
    if (method === 'status') {
      return this.capabilitiesValue as unknown as T;
    }
    if (method === 'detect_watermark') {
      throw new AppError('NOT_SUPPORTED', 'ONNX 模式暂不支持水印检测，请用 Python 模式', 501);
    }
    if (method !== 'synthesize') {
      throw new AppError('UNKNOWN_METHOD', `未知方法：${method}`, 500);
    }
    return Promise.race([
      this.synthesize<T>(params),
      new Promise<T>((_resolve, reject) => {
        setTimeout(() => reject(new AppError('SYNTHESIS_TIMEOUT', `合成超时（${Math.round(timeoutMs / 1000)} 秒）`, 504)), timeoutMs);
      }),
    ]);
  }

  public async stop(): Promise<void> {
    this.ready = false;
    this.extractSession = null;
    this.colorSession = null;
  }

  private async synthesize<T>(params: Record<string, unknown>): Promise<T> {
    const text = String(params.text ?? '').trim();
    const voice = String(params.voice ?? '') || this.config.openaiTtsVoice;
    const referencePath = String(params.referencePath ?? '');
    const outputPath = String(params.outputPath ?? '');
    const tau = Number(params.tau ?? 0.3);
    const speed = Number(params.speed ?? 1);
    if (!text) {
      throw new AppError('EMPTY_TEXT', '文本不能为空', 400);
    }
    if (!referencePath || !fs.existsSync(referencePath)) {
      throw new AppError('VOICE_NOT_FOUND', '参考音频不存在', 404);
    }
    if (!outputPath) {
      throw new AppError('INVALID_PATH', '缺少输出路径', 500);
    }

    this.logger.info(`ONNX 合成：通过 OpenAI 兼容接口生成基础语音（${voice}）…`);
    const baseBuffer = await this.speechRequest(text, voice, speed);
    const decoded = decodeWav(baseBuffer);
    const baseSamples = resample(decoded.samples, decoded.sampleRate, SAMPLE_RATE);
    const reference = loadAudio(referencePath);
    const referenceSamples = resample(reference.samples, reference.sampleRate, SAMPLE_RATE);

    const baseSpec = spectrogram(baseSamples);
    const referenceSpec = spectrogram(referenceSamples);
    if (baseSpec.frames > 32768 || referenceSpec.frames > 32768) {
      throw new AppError('AUDIO_TOO_LONG', '音频过长，ONNX 转换器单次最多支持约 380 秒', 400);
    }

    const sourceEmbedding = await this.extractTone(baseSpec);
    const targetEmbedding = await this.extractTone(referenceSpec);
    const waveform = await this.convertTone(baseSpec, sourceEmbedding, targetEmbedding, tau);

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, encodeWav(waveform, SAMPLE_RATE));
    const duration = waveform.length / SAMPLE_RATE;
    this.logger.info(`ONNX 合成完成：${duration.toFixed(1)}s`);
    return { outputPath, durationSec: Number(duration.toFixed(3)), sampleRate: SAMPLE_RATE } as T;
  }

  private async extractTone(spec: { data: Float32Array; frames: number }): Promise<Float32Array> {
    if (!this.extractSession) {
      throw new AppError('ONNX_NOT_READY', 'ONNX 会话未就绪', 503);
    }
    const result = await this.extractSession.run({
      input: new ort.Tensor('float32', spec.data, [1, spec.frames, 513]),
    });
    const output = result.tone_embedding;
    if (!output) {
      throw new AppError('ONNX_OUTPUT', '音色提取模型未返回 tone_embedding', 500);
    }
    return new Float32Array(output.data as Float32Array);
  }

  private async convertTone(
    spec: { data: Float32Array; frames: number },
    source: Float32Array,
    target: Float32Array,
    tau: number,
  ): Promise<Float32Array> {
    if (!this.colorSession) {
      throw new AppError('ONNX_NOT_READY', 'ONNX 会话未就绪', 503);
    }
    const result = await this.colorSession.run({
      audio: new ort.Tensor('float32', spec.data, [1, 513, spec.frames]),
      audio_length: new ort.Tensor('int64', BigInt64Array.of(BigInt(spec.frames)), [1]),
      src_tone: new ort.Tensor('float32', source, [1, 256, 1]),
      dest_tone: new ort.Tensor('float32', target, [1, 256, 1]),
      tau: new ort.Tensor('float32', Float32Array.of(tau), [1]),
    });
    const output = result.converted_audio;
    if (!output) {
      throw new AppError('ONNX_OUTPUT', '转换模型未返回 converted_audio', 500);
    }
    return new Float32Array(output.data as Float32Array);
  }

  private speechRequest(text: string, voice: string, speed: number): Promise<Buffer> {
    const url = new URL(`${this.config.openaiBaseUrl.replace(/\/$/, '')}/audio/speech`);
    const body = JSON.stringify({
      model: this.config.openaiTtsModel,
      voice,
      input: text,
      speed,
      response_format: 'wav',
    });
    const transport = url.protocol === 'https:' ? https : http;
    return new Promise<Buffer>((resolve, reject) => {
      const request = transport.request(
        url,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.config.openaiApiKey}`,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
          timeout: 180_000,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            const payload = Buffer.concat(chunks);
            if ((response.statusCode ?? 500) >= 300) {
              reject(new AppError(
                'TTS_HTTP',
                `基础语音服务返回 HTTP ${response.statusCode}：${payload.toString('utf8').slice(0, 500)}`,
                502,
              ));
              return;
            }
            resolve(payload);
          });
        },
      );
      request.on('error', (error) => reject(new AppError('TTS_CONNECT', `无法连接基础语音服务：${error.message}`, 502)));
      request.on('timeout', () => request.destroy(new Error('TTS 请求超时')));
      request.write(body);
      request.end();
    });
  }
}
