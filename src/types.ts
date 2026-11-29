export type Language = string;
export type ResolvedLanguage = string;
export type BaseProvider = string;
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface Voice {
  id: string;
  name: string;
  source: 'sample' | 'upload';
  fileName: string;
  url: string;
  size: number;
  createdAt: string;
}

export interface VoiceRecord {
  name: string;
  fileName: string;
  size: number;
  createdAt: string;
}

export interface SynthesisRequest {
  text: string;
  voiceId: string;
  language: Language;
  style: string;
  speed: number;
  tau: number;
  baseProvider: BaseProvider;
  voice: string;
  engine: 'python' | 'onnx';
}

export interface JobResult {
  audioUrl: string;
  durationSec: number;
  sampleRate: number;
}

export interface JobError {
  code: string;
  message: string;
}

export interface Job {
  id: string;
  status: JobStatus;
  phase: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  request: SynthesisRequest;
  result: JobResult | null;
  error: JobError | null;
}

export interface EngineCapabilities {
  device: string;
  styles: string[];
  languages: ResolvedLanguage[];
  baseProviders: BaseProvider[];
  sampleRate: number;
  version: string;
  modelVersion: string;
  watermark: boolean;
  engineVersion: string;
}

export interface InferenceEngine {
  readonly capabilities: EngineCapabilities | null;
  readonly isReady: boolean;
  start(): Promise<EngineCapabilities>;
  request<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T>;
  stop(): Promise<void>;
  readonly lastError?: string | null;
  describe?(): Record<string, unknown>;
}

export interface SynthesisResult {
  outputPath: string;
  durationSec: number;
  sampleRate: number;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AppConfig {
  rootDir: string;
  port: number;
  host: string;
  dataDir: string;
  voicesDir: string;
  outputsDir: string;
  logsDir: string;
  processedDir: string;
  sourceDir: string;
  checkpointsDir: string;
  samplesDir: string;
  pythonBin: string;
  engine: 'python' | 'onnx';
  onnxModelDir: string;
  onnxModelDownload: 'yes' | 'no' | 'prompt';
  device: string;
  modelVersion: string;
  v2Dir: string;
  baseProvider: BaseProvider;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiTtsModel: string;
  openaiTtsVoice: string;
  melottsSpeaker: string;
  synthesisTimeoutMs: number;
  maxTextLength: number;
  maxUploadBytes: number;
  watermark: boolean;
  watermarkMessage: string;
  useVad: boolean;
  logLevel: LogLevel;
}
