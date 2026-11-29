import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig, readEnvFile } from '../src/config.js';
import { AppError } from '../src/errors.js';

const projectRoot = path.resolve('project-root');

describe('loadConfig', () => {
  it('applies defaults and resolves data paths against the project root', () => {
    const config = loadConfig(projectRoot);
    assert.equal(config.port, 4877);
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.dataDir, path.join(projectRoot, 'data'));
    assert.equal(config.voicesDir, path.join(config.dataDir, 'voices'));
    assert.equal(config.pythonBin, 'python');
    assert.equal(config.logLevel, 'info');
    assert.equal(config.watermark, false);
  });

  it('lets environment values override defaults', () => {
    const config = loadConfig(projectRoot, {
      PORT: '5000',
      HOST: '0.0.0.0',
      DEVICE: 'cpu',
      WATERMARK: 'true',
      MAX_TEXT_LENGTH: '1200',
      LOG_LEVEL: 'debug',
    });
    assert.equal(config.port, 5000);
    assert.equal(config.host, '0.0.0.0');
    assert.equal(config.device, 'cpu');
    assert.equal(config.watermark, true);
    assert.equal(config.maxTextLength, 1200);
    assert.equal(config.logLevel, 'debug');
  });

  it('rejects out-of-range numeric settings', () => {
    assert.throws(() => loadConfig(projectRoot, { PORT: '70000' }), AppError);
    assert.throws(() => loadConfig(projectRoot, { MAX_UPLOAD_BYTES: '0' }), AppError);
  });
});

describe('readEnvFile', () => {
  it('ignores comments, supports export and strips quotes', () => {
    const filePath = path.join(os.tmpdir(), `openvoice-env-${process.pid}.txt`);
    fs.writeFileSync(
      filePath,
      '# comment\nPORT=4900\nexport HOST="0.0.0.0"\nDEVICE=\'cpu\'\nNO_EQUALS\n',
      'utf8',
    );
    try {
      assert.deepEqual(readEnvFile(filePath), {
        PORT: '4900',
        HOST: '0.0.0.0',
        DEVICE: 'cpu',
      });
    } finally {
      fs.unlinkSync(filePath);
    }
  });

  it('returns an empty map for a missing file', () => {
    assert.deepEqual(readEnvFile(path.join(os.tmpdir(), `missing-openvoice-${process.pid}`)), {});
  });
});
