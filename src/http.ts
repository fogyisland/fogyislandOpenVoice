import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppError, toErrorPayload } from './errors.js';

/** Read a request body with a hard size limit. */
export async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > limit) {
      throw new AppError('REQUEST_TOO_LARGE', '请求体过大', 413);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/** Parse a JSON request body, rejecting malformed payloads clearly. */
export async function readJsonBody<T>(request: IncomingMessage, limit = 64 * 1024): Promise<T> {
  const buffer = await readBody(request, limit);
  if (buffer.byteLength === 0) {
    throw new AppError('EMPTY_BODY', '请求体为空', 400);
  }
  try {
    return JSON.parse(buffer.toString('utf8')) as T;
  } catch (error) {
    throw new AppError('INVALID_JSON', `请求体不是合法 JSON：${String(error)}`, 400);
  }
}

export function sendJson(response: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  response.end(body);
}

export function sendError(response: ServerResponse, error: unknown): void {
  const payload = toErrorPayload(error);
  const body: Record<string, unknown> = {
    ok: false,
    error: { code: payload.code, message: payload.message },
  };
  if (payload.details !== undefined) {
    body.error = { ...(body.error as object), details: payload.details };
  }
  sendJson(response, payload.statusCode, body);
}

export function applySecurityHeaders(response: ServerResponse): void {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
}

/** Stream a local file with basic caching and HEAD support. */
export async function sendFile(
  request: IncomingMessage,
  response: ServerResponse,
  filePath: string,
  contentType: string,
  immutable = false,
): Promise<void> {
  const stats = await fs.stat(filePath);
  response.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stats.size,
    'Cache-Control': immutable ? 'public, max-age=86400' : 'no-cache',
    'Accept-Ranges': 'none',
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  const stream = createReadStream(filePath);
  stream.on('error', () => response.destroy());
  stream.pipe(response);
}
