import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../errors.js';

const N_FFT = 1024;
const HOP = 256;
const PAD = (N_FFT - HOP) / 2;
const BINS = N_FFT / 2 + 1;

export interface PcmAudio {
  samples: Float32Array;
  sampleRate: number;
}

/** Decode a PCM WAV buffer (16-bit int or 32-bit float) to mono float samples. */
export function decodeWav(buffer: Buffer): PcmAudio {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF') {
    throw new AppError('INVALID_WAV', '不是有效的 WAV 文件', 400);
  }
  let fmtOffset = -1;
  let dataOffset = -1;
  let dataLength = 0;
  let channels = 1;
  let bits = 16;
  let sampleRate = 22050;
  let format = 1;

  for (let offset = 12; offset + 8 <= buffer.length; ) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= buffer.length) {
      fmtOffset = body;
      format = buffer.readUInt16LE(body);
      channels = buffer.readUInt16LE(body + 2);
      sampleRate = buffer.readUInt32LE(body + 4);
      bits = buffer.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataOffset = body;
      dataLength = Math.min(size, buffer.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }

  if (fmtOffset < 0 || dataOffset < 0 || (format !== 1 && format !== 3)) {
    throw new AppError('UNSUPPORTED_WAV', 'WAV 格式不受支持（仅 PCM / IEEE Float）', 400);
  }
  if (channels < 1 || channels > 8 || (bits !== 16 && bits !== 32)) {
    throw new AppError('UNSUPPORTED_WAV', `不支持的 WAV 通道/位深：${channels}ch / ${bits}bit`, 400);
  }

  const frameCount = Math.floor(dataLength / (channels * (bits / 8)));
  const mono = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      const position = dataOffset + (frame * channels + channel) * (bits / 8);
      const value = bits === 16
        ? buffer.readInt16LE(position) / 32768
        : buffer.readFloatLE(position);
      sum += value;
    }
    mono[frame] = sum / channels;
  }
  return { samples: mono, sampleRate };
}

/** Encode float samples as 16-bit PCM WAV. */
export function encodeWav(samples: Float32Array, sampleRate: number): Buffer {
  const dataSize = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index] ?? 0));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + index * 2);
  }
  return buffer;
}

/** Load any supported audio file, using ffmpeg for non-WAV formats. */
export function loadAudio(filePath: string): PcmAudio {
  const raw = fs.readFileSync(filePath);
  if (path.extname(filePath).toLowerCase() === '.wav') {
    return decodeWav(raw);
  }
  const ffmpeg = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const result = spawnSync(
    ffmpeg,
    ['-v', 'error', '-i', filePath, '-f', 's16le', '-ac', '1', '-ar', '22050', 'pipe:1'],
    { maxBuffer: 256 * 1024 * 1024, timeout: 120_000 },
  );
  if (result.error || result.status !== 0 || !result.stdout || result.stdout.length < 1024) {
    throw new AppError(
      'AUDIO_DECODE',
      `无法解码参考音频，请安装 ffmpeg 或改用 WAV 文件：${result.error?.message ?? result.stderr?.toString().trim() ?? ''}`,
      400,
    );
  }
  const samples = new Float32Array(result.stdout.length / 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = result.stdout.readInt16LE(index * 2) / 32768;
  }
  return { samples, sampleRate: 22050 };
}

/** Linear interpolation resampler. */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) {
    return samples;
  }
  const length = Math.max(1, Math.floor((samples.length * to) / from));
  const output = new Float32Array(length);
  const ratio = from / to;
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, samples.length - 1);
    const fraction = position - left;
    output[index] = (samples[left] ?? 0) * (1 - fraction) + (samples[right] ?? 0) * fraction;
  }
  return output;
}

/** Linear-magnitude spectrogram matching OpenVoice's spectrogram_torch. */
export function spectrogram(samples: Float32Array): { data: Float32Array; frames: number } {
  const padded = new Float32Array(samples.length + PAD * 2);
  for (let index = 0; index < PAD; index += 1) {
    padded[index] = samples[Math.min(PAD - index, samples.length - 1)] ?? 0;
  }
  padded.set(samples, PAD);
  for (let index = 0; index < PAD; index += 1) {
    padded[samples.length + PAD + index] = samples[Math.max(samples.length - 2 - index, 0)] ?? 0;
  }

  const frames = Math.floor((padded.length - N_FFT) / HOP) + 1;
  if (frames < 1) {
    throw new AppError('AUDIO_TOO_SHORT', '参考音频太短，无法提取特征', 400);
  }
  const data = new Float32Array(frames * BINS);
  const window = new Float64Array(N_FFT);
  for (let index = 0; index < N_FFT; index += 1) {
    window[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / N_FFT);
  }

  const real = new Float64Array(N_FFT);
  const imaginary = new Float64Array(N_FFT);
  for (let frame = 0; frame < frames; frame += 1) {
    const start = frame * HOP;
    for (let index = 0; index < N_FFT; index += 1) {
      real[index] = (padded[start + index] ?? 0) * (window[index] ?? 0);
      imaginary[index] = 0;
    }
    fft(real, imaginary);
    for (let bin = 0; bin < BINS; bin += 1) {
      data[frame * BINS + bin] = Math.sqrt(
        (real[bin] ?? 0) ** 2 + (imaginary[bin] ?? 0) ** 2 + 1e-6,
      );
    }
  }
  return { data, frames };
}

/** In-place iterative radix-2 FFT. */
function fft(real: Float64Array, imaginary: Float64Array): void {
  const size = real.length;
  for (let index = 1, j = 0; index < size; index += 1) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (index < j) {
      [real[index], real[j]] = [real[j] ?? 0, real[index] ?? 0];
      [imaginary[index], imaginary[j]] = [imaginary[j] ?? 0, imaginary[index] ?? 0];
    }
  }
  for (let length = 2; length <= size; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const stepReal = Math.cos(angle);
    const stepImaginary = Math.sin(angle);
    for (let offset = 0; offset < size; offset += length) {
      let factorReal = 1;
      let factorImaginary = 0;
      for (let index = 0; index < length / 2; index += 1) {
        const even = offset + index;
        const odd = even + length / 2;
        const nextReal = (real[odd] ?? 0) * factorReal - (imaginary[odd] ?? 0) * factorImaginary;
        const nextImaginary = (real[odd] ?? 0) * factorImaginary + (imaginary[odd] ?? 0) * factorReal;
        real[odd] = (real[even] ?? 0) - nextReal;
        imaginary[odd] = (imaginary[even] ?? 0) - nextImaginary;
        real[even] = (real[even] ?? 0) + nextReal;
        imaginary[even] = (imaginary[even] ?? 0) + nextImaginary;
        const newFactorReal = factorReal * stepReal - factorImaginary * stepImaginary;
        factorImaginary = factorReal * stepImaginary + factorImaginary * stepReal;
        factorReal = newFactorReal;
      }
    }
  }
}
