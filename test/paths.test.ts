import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { AppError } from '../src/errors.js';
import { detectAudioExtension, isSafeFileName, safeResolve, toAudioUrl } from '../src/paths.js';

describe('safeResolve', () => {
  const base = path.resolve('data', 'outputs');

  it('resolves a normal file name inside the base directory', () => {
    assert.equal(safeResolve(base, 'clip.wav'), path.join(base, 'clip.wav'));
  });

  it('rejects traversal attempts', () => {
    assert.throws(() => safeResolve(base, '..\\secrets.txt'), AppError);
    assert.throws(() => safeResolve(base, '../../etc/passwd'), AppError);
  });
});

describe('detectAudioExtension', () => {
  it('detects WAV from RIFF magic bytes', () => {
    assert.equal(detectAudioExtension(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00])), '.wav');
  });

  it('detects MP3, FLAC and OGG', () => {
    assert.equal(detectAudioExtension(new Uint8Array([0x49, 0x44, 0x33, 0x03])), '.mp3');
    assert.equal(detectAudioExtension(new Uint8Array([0x66, 0x4c, 0x61, 0x43])), '.flac');
    assert.equal(detectAudioExtension(new Uint8Array([0x4f, 0x67, 0x67, 0x53])), '.ogg');
  });

  it('returns null for unknown content', () => {
    assert.equal(detectAudioExtension(new Uint8Array([0x00, 0x01, 0x02])), null);
  });
});

describe('isSafeFileName', () => {
  it('accepts simple names', () => {
    assert.equal(isSafeFileName('clip-01.wav'), true);
  });

  it('rejects paths, hidden files and unsafe characters', () => {
    assert.equal(isSafeFileName('..'), false);
    assert.equal(isSafeFileName('.env'), false);
    assert.equal(isSafeFileName('a/b.wav'), false);
    assert.equal(isSafeFileName('中文.wav'), false);
  });
});

describe('toAudioUrl', () => {
  it('builds an encoded public URL', () => {
    assert.equal(toAudioUrl('/data/outputs', '/data/outputs/job-1.wav'), '/api/audio/job-1.wav');
  });

  it('rejects an output name containing unsafe characters', () => {
    assert.throws(() => toAudioUrl('/data/outputs', '/data/outputs/中文.wav'), AppError);
  });
});
