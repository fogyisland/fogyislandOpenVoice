import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { AppError } from './errors.js';
import { applySecurityHeaders, readBody, readJsonBody, sendError, sendFile, sendJson } from './http.js';
import { isSafeFileName, safeResolve } from './paths.js';
import { getPublicSettings, updateSettings } from './settings.js';
import type { Logger } from './logger.js';
import type { AppConfig, InferenceEngine, Language, SynthesisRequest } from './types.js';
import type { JobManager } from './job-manager.js';
import type { VoiceLibrary } from './voice-library.js';

export interface ServerDependencies {
  config: AppConfig;
  logger: Logger;
  engine: InferenceEngine;
  jobs: JobManager;
  voices: VoiceLibrary;
}

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Create the HTTP server serving both the REST API and the static web UI. */
export function createServer(dependencies: ServerDependencies): http.Server {
  const { config, logger, engine, jobs, voices } = dependencies;
  const webDir = path.join(config.rootDir, 'web');
  const startedAt = Date.now();

  return http.createServer((request, response) => {
    applySecurityHeaders(response);
    void handleRequest(request, response).catch((error) => {
      if (!response.headersSent) {
        sendError(response, error);
      } else {
        response.destroy();
      }
      logger.error(`请求处理失败：${request.method} ${request.url} - ${String(error)}`);
    });
  });

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new AppError('INVALID_URL', 'URL 编码不合法', 400);
    }

    if (pathname.startsWith('/api/')) {
      await handleApi(method, pathname, url, request, response);
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      throw new AppError('METHOD_NOT_ALLOWED', '不支持的请求方法', 405);
    }
    await serveStatic(pathname, request, response);
  }

  async function handleApi(
    method: string,
    pathname: string,
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (pathname === '/api/health' && method === 'GET') {
      sendJson(response, 200, {
        ok: engine.isReady,
        engine: {
          ready: engine.isReady,
          capabilities: engine.capabilities,
        },
        engines: engine.describe?.() ?? {},
        queuedJobs: jobs.list().filter((job) => job.status === 'queued' || job.status === 'running').length,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        version: '1.0.0',
      });
      return;
    }

    if (pathname === '/api/settings' && method === 'GET') {
      sendJson(response, 200, { settings: getPublicSettings(config) });
      return;
    }

    if (pathname === '/api/settings' && method === 'POST') {
      const body = await readJsonBody<Record<string, unknown>>(request);
      const settings = updateSettings(config, body);
      sendJson(response, 200, { settings });
      return;
    }

    if (pathname === '/api/voices' && method === 'GET') {
      sendJson(response, 200, { voices: await voices.list() });
      return;
    }

    if (pathname === '/api/voices' && method === 'POST') {
      const name =
        String(request.headers['x-voice-name'] ?? url.searchParams.get('name') ?? '参考音频');
      const bytes = await readBody(request, config.maxUploadBytes);
      const voice = await voices.add(name, bytes);
      sendJson(response, 201, { voice });
      return;
    }

    const voiceMatch = /^\/api\/voices\/([^/]+)$/.exec(pathname);
    if (voiceMatch?.[1] && method === 'DELETE') {
      await voices.remove(voiceMatch[1]);
      sendJson(response, 200, { ok: true });
      return;
    }

    const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
    if (jobMatch?.[1] && method === 'GET') {
      const job = jobs.get(jobMatch[1]);
      if (!job) {
        throw new AppError('JOB_NOT_FOUND', '任务不存在', 404);
      }
      sendJson(response, 200, { job });
      return;
    }

    if (pathname === '/api/jobs' && method === 'GET') {
      sendJson(response, 200, { jobs: jobs.list() });
      return;
    }

    if (pathname === '/api/synthesize' && method === 'POST') {
      const body = await readJsonBody<Partial<SynthesisRequest>>(request);
      const requestPayload = parseSynthesisRequest(body, config.maxTextLength, config.engine);
      const job = jobs.submit(requestPayload);
      sendJson(response, 202, { jobId: job.id });
      return;
    }

    if (pathname === '/api/watermark/detect' && method === 'POST') {
      const bytes = await readBody(request, config.maxUploadBytes);
      if (bytes.byteLength < 1024) {
        throw new AppError('FILE_TOO_SMALL', '音频文件过小', 400);
      }
      const filePath = path.join(config.processedDir, `wm-${randomUUID()}.wav`);
      await fs.writeFile(filePath, bytes);
      try {
        const result = await engine.request<{ detected: boolean; message: string | null }>(
          'detect_watermark',
          { audioPath: filePath, message: config.watermarkMessage, engine: 'python' },
          Math.min(config.synthesisTimeoutMs, 120_000),
        );
        sendJson(response, 200, { result });
      } finally {
        await fs.unlink(filePath).catch(() => undefined);
      }
      return;
    }

    const audioMatch = /^\/api\/audio\/([^/]+)$/.exec(pathname);
    if (audioMatch?.[1] && (method === 'GET' || method === 'HEAD')) {
      const id = audioMatch[1];
      if (isSafeFileName(id)) {
        const outputPath = path.join(config.outputsDir, id);
        const stats = await fs.stat(outputPath).catch(() => null);
        if (stats?.isFile()) {
          await sendFile(request, response, outputPath, 'audio/wav', false);
          return;
        }
      }
      const audio = await voices.resolveAudio(id);
      await sendFile(request, response, audio.filePath, audio.contentType, false);
      return;
    }

    throw new AppError('NOT_FOUND', '接口不存在', 404);
  }

  async function serveStatic(
    pathname: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const relative =
      pathname === '/' ? 'index.html' : pathname === '/node' ? 'node.html' : pathname.replace(/^\/+/, '');
    const filePath = safeResolve(webDir, relative);
    const extension = path.extname(filePath).toLowerCase();
    const contentType = STATIC_MIME[extension];
    if (!contentType) {
      throw new AppError('NOT_FOUND', '资源不存在', 404);
    }
    try {
      await sendFile(request, response, filePath, contentType, extension !== '.html');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new AppError('NOT_FOUND', '资源不存在', 404);
      }
      throw error;
    }
  }
}

function parseSynthesisRequest(
  body: Partial<SynthesisRequest>,
  maxTextLength: number,
  defaultEngine: 'python' | 'onnx',
): SynthesisRequest {
  const text = typeof body.text === 'string' ? body.text : '';
  const voiceId = typeof body.voiceId === 'string' ? body.voiceId : '';
  const language: Language = typeof body.language === 'string' && body.language ? body.language : 'auto';
  const style = typeof body.style === 'string' && body.style ? body.style : 'default';
  const speed = typeof body.speed === 'number' ? body.speed : 1;
  const tau = typeof body.tau === 'number' ? body.tau : 0.3;
  const baseProvider = typeof body.baseProvider === 'string' && body.baseProvider ? body.baseProvider : 'builtin';
  const voice = typeof body.voice === 'string' ? body.voice : '';

  if (text.length > maxTextLength) {
    throw new AppError('TEXT_TOO_LONG', `文本长度不能超过 ${maxTextLength} 字符`, 400);
  }
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(baseProvider)) {
    throw new AppError('INVALID_PROVIDER', '基础说话人标识不合法', 400);
  }
  const engine = body.engine === 'onnx' || body.engine === 'python' ? body.engine : defaultEngine;
  return { text, voiceId, language, style, speed, tau, baseProvider, voice, engine };
}
