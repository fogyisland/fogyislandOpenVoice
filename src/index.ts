import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { EngineClient } from './engine-client.js';
import { OnnxEngine } from './onnx/engine.js';
import { EngineRouter } from './engine-router.js';
import { JobManager } from './job-manager.js';
import { createLogger } from './logger.js';
import { createServer } from './server.js';
import { VoiceLibrary } from './voice-library.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function bootstrap(): Promise<void> {
  const config = loadConfig(rootDir);
  const logger = createLogger(config.logLevel);

  await Promise.all([
    fs.mkdir(config.dataDir, { recursive: true }),
    fs.mkdir(config.voicesDir, { recursive: true }),
    fs.mkdir(config.outputsDir, { recursive: true }),
    fs.mkdir(config.logsDir, { recursive: true }),
    fs.mkdir(config.processedDir, { recursive: true }),
  ]);

  const pythonEngine = new EngineClient(config, logger);
  const onnxEngine = new OnnxEngine(config, logger);
  const engine = new EngineRouter(
    { python: pythonEngine, onnx: onnxEngine },
    config.engine,
  );
  const voices = new VoiceLibrary(config, logger);
  await voices.initialize();
  const jobs = new JobManager(config, logger, engine, voices);

  void pythonEngine.start().catch((error: unknown) => {
    logger.warn(`Python 引擎启动失败；Python 页面将无法合成：${String(error)}`);
  });
  void onnxEngine.start().catch((error: unknown) => {
    logger.warn(`ONNX 引擎启动失败；Node.js 页面将无法合成：${String(error)}`);
  });

  const server = createServer({ config, logger, engine, jobs, voices });
  server.listen(config.port, config.host, () => {
    const url = `http://${config.host}:${config.port}`;
    logger.info('OpenVoice Node 已启动');
    process.stdout.write('\n');
    process.stdout.write(`  ▸ 打开浏览器访问：${url}\n`);
    process.stdout.write(`  ▸ API 健康检查：  ${url}/api/health\n`);
    process.stdout.write(`  ▸ 数据目录：      ${config.dataDir}\n`);
    process.stdout.write(`  ▸ 按 Ctrl+C 停止服务\n\n`);
  });

  server.on('error', (error) => {
    logger.error(`HTTP 服务启动失败：${error.message}`);
    process.exitCode = 1;
  });

  const shutdown = (): void => {
    logger.info('正在关闭服务…');
    jobs.beginShutdown();
    server.close(() => {
      void engine.stop().finally(() => process.exit(0));
    });
    setTimeout(() => {
      logger.warn('关闭超时，强制退出');
      process.exit(0);
    }, 8000).unref();
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`启动失败：${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
