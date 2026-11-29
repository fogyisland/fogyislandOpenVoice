import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';
import type { Logger } from './logger.js';
import type { AppConfig, Voice, VoiceRecord } from './types.js';
import { detectAudioExtension, isSafeFileName } from './paths.js';

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.flac', '.ogg', '.m4a']);
const MIME_TYPES: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
};

export interface AudioFile {
  filePath: string;
  contentType: string;
  size: number;
}

/** Manages built-in sample voices and user-uploaded reference audio. */
export class VoiceLibrary {
  private readonly records = new Map<string, VoiceRecord>();
  private metadataPath = '';

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
  ) {}

  public async initialize(): Promise<void> {
    await fs.mkdir(this.config.voicesDir, { recursive: true });
    await fs.mkdir(this.config.outputsDir, { recursive: true });
    await fs.mkdir(this.config.processedDir, { recursive: true });
    this.metadataPath = path.join(this.config.voicesDir, 'voices.json');
    try {
      const raw = await fs.readFile(this.metadataPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, VoiceRecord>;
      for (const [id, record] of Object.entries(parsed)) {
        if (record && typeof record.fileName === 'string' && isSafeFileName(record.fileName)) {
          this.records.set(id, record);
        }
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        this.logger.warn(`读取音色元数据失败，将以空列表启动：${String(error)}`);
      }
    }
  }

  public async list(): Promise<Voice[]> {
    const voices: Voice[] = [];
    for (const id of this.records.keys()) {
      voices.push(this.toVoice(id, this.records.get(id) as VoiceRecord, 'upload'));
    }

    try {
      const entries = await fs.readdir(this.config.samplesDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
          continue;
        }
        const stats = await fs.stat(path.join(this.config.samplesDir, entry.name));
        const id = `sample_${path.basename(entry.name, path.extname(entry.name))}`;
        voices.push({
          id,
          name: this.friendlyName(path.basename(entry.name, path.extname(entry.name))),
          source: 'sample',
          fileName: entry.name,
          url: `/api/audio/${encodeURIComponent(id)}`,
          size: stats.size,
          createdAt: stats.birthtime.toISOString(),
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn(`读取内置示例音色失败：${String(error)}`);
      }
    }

    return voices.sort((left, right) => {
      if (left.source !== right.source) {
        return left.source === 'sample' ? -1 : 1;
      }
      return left.createdAt.localeCompare(right.createdAt);
    });
  }

  public async add(nameHint: string, bytes: Uint8Array): Promise<Voice> {
    if (bytes.byteLength > this.config.maxUploadBytes) {
      throw new AppError(
        'FILE_TOO_LARGE',
        `参考音频不能超过 ${Math.round(this.config.maxUploadBytes / 1024 / 1024)} MB`,
        413,
      );
    }
    if (bytes.byteLength < 1024) {
      throw new AppError('FILE_TOO_SMALL', '参考音频文件过小，请上传至少 1 秒的有效音频', 400);
    }
    const extension = detectAudioExtension(bytes);
    if (!extension) {
      throw new AppError(
        'UNSUPPORTED_AUDIO',
        '无法识别音频格式，请上传 WAV、MP3、FLAC、OGG 或 M4A 文件',
        400,
      );
    }

    const id = randomUUID();
    const fileName = `${id}${extension}`;
    await fs.writeFile(path.join(this.config.voicesDir, fileName), bytes);

    const record: VoiceRecord = {
      name: this.sanitizeName(nameHint),
      fileName,
      size: bytes.byteLength,
      createdAt: new Date().toISOString(),
    };
    this.records.set(id, record);
    await this.persist();
    this.logger.info(`上传参考音频：${record.name}（${fileName}）`);
    return this.toVoice(id, record, 'upload');
  }

  public async remove(id: string): Promise<void> {
    const record = this.records.get(id);
    if (!record) {
      throw new AppError('VOICE_NOT_FOUND', '音色不存在', 404);
    }
    await fs.unlink(path.join(this.config.voicesDir, record.fileName)).catch(() => undefined);
    this.records.delete(id);
    await this.persist();
  }

  /** Resolve a public audio id to a local file for streaming. */
  public async resolveAudio(id: string): Promise<AudioFile> {
    if (!isSafeFileName(id)) {
      throw new AppError('INVALID_PATH', '非法音频 ID', 400);
    }
    if (id.startsWith('sample_')) {
      const suffix = id.slice('sample_'.length);
      const entries = await fs.readdir(this.config.samplesDir).catch(() => [] as string[]);
      const match = entries.find((entry) => path.basename(entry, path.extname(entry)) === suffix);
      if (!match || !AUDIO_EXTENSIONS.has(path.extname(match).toLowerCase())) {
        throw new AppError('VOICE_NOT_FOUND', '示例音色不存在', 404);
      }
      const filePath = path.join(this.config.samplesDir, match);
      return {
        filePath,
        contentType: MIME_TYPES[path.extname(match).toLowerCase()] ?? 'application/octet-stream',
        size: (await fs.stat(filePath)).size,
      };
    }

    const record = this.records.get(id);
    if (!record) {
      throw new AppError('VOICE_NOT_FOUND', '音色不存在', 404);
    }
    const filePath = path.join(this.config.voicesDir, record.fileName);
    return {
      filePath,
      contentType: MIME_TYPES[path.extname(record.fileName).toLowerCase()] ?? 'application/octet-stream',
      size: record.size,
    };
  }

  /** Resolve a voice id to an absolute path usable by the Python engine. */
  public async referencePathFor(id: string): Promise<string> {
    const audio = await this.resolveAudio(id);
    return audio.filePath;
  }

  public async outputPathFor(fileName: string): Promise<string> {
    if (!isSafeFileName(fileName)) {
      throw new AppError('INVALID_PATH', '非法输出文件名', 400);
    }
    return path.join(this.config.outputsDir, fileName);
  }

  private toVoice(id: string, record: VoiceRecord, source: Voice['source']): Voice {
    return {
      id,
      name: record.name,
      source,
      fileName: record.fileName,
      url: `/api/audio/${encodeURIComponent(id)}`,
      size: record.size,
      createdAt: record.createdAt,
    };
  }

  private sanitizeName(name: string): string {
    const cleaned = name.replace(/[\r\n\t\u0000-\u001f]/g, ' ').trim().slice(0, 80);
    return cleaned || '未命名参考音频';
  }

  private friendlyName(name: string): string {
    return name.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  private async persist(): Promise<void> {
    const temporary = `${this.metadataPath}.tmp`;
    const payload: Record<string, VoiceRecord> = {};
    for (const [id, record] of this.records) {
      payload[id] = record;
    }
    await fs.writeFile(temporary, JSON.stringify(payload, null, 2), 'utf8');
    await fs.rename(temporary, this.metadataPath);
  }
}
