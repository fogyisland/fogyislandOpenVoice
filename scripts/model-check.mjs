#!/usr/bin/env node
/** Verify that OpenVoice V1 checkpoints are present and unchanged before starting. */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODEL_URL = 'https://myshell-public-repo-host.s3.amazonaws.com/openvoice/checkpoints_1226.zip';
const MODEL_VERSION = 'v1-checkpoints_1226';
const MANIFEST_NAME = 'manifest.json';

const REQUIRED = [
  ['base_speakers/EN/config.json', 1],
  ['base_speakers/EN/checkpoint.pth', 50 * 1024 * 1024],
  ['base_speakers/EN/en_default_se.pth', 1],
  ['base_speakers/EN/en_style_se.pth', 1],
  ['base_speakers/ZH/config.json', 1],
  ['base_speakers/ZH/checkpoint.pth', 50 * 1024 * 1024],
  ['base_speakers/ZH/zh_default_se.pth', 1],
  ['converter/config.json', 1],
  ['converter/checkpoint.pth', 50 * 1024 * 1024],
];

export function readEnvValue(rootDir, key, fallback = '') {
  const envPath = path.join(rootDir, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      if (line.startsWith(`${key}=`)) {
        return line.slice(key.length + 1).trim();
      }
    }
  }
  return fallback;
}

export function resolveModelDir(rootDir) {
  const value = readEnvValue(rootDir, 'OPENVOICE_CHECKPOINTS_DIR', './Model');
  return path.isAbsolute(value) ? value : path.resolve(rootDir, value);
}

export function resolveV2Dir(rootDir) {
  const value = readEnvValue(rootDir, 'OPENVOICE_V2_DIR', './ModelV2');
  return path.isAbsolute(value) ? value : path.resolve(rootDir, value);
}

/** Check the V2 converter and at least one base-speaker embedding. */
export function checkV2ModelDir(dir) {
  const required = [
    ['converter/config.json', 1],
    ['converter/checkpoint.pth', 50 * 1024 * 1024],
  ];
  const missing = [];
  const tooSmall = [];
  let bytes = 0;
  for (const [relative, minimum] of required) {
    const target = path.join(dir, ...relative.split('/'));
    if (!fs.existsSync(target)) {
      missing.push(relative);
      continue;
    }
    const size = fs.statSync(target).size;
    bytes += size;
    if (size < minimum) {
      tooSmall.push(`${relative} (${(size / 1024 / 1024).toFixed(1)} MB)`);
    }
  }
  const seDir = path.join(dir, 'base_speakers', 'ses');
  const seFiles = fs.existsSync(seDir)
    ? fs.readdirSync(seDir).filter((name) => name.endsWith('.pth'))
    : [];
  if (seFiles.length === 0) {
    missing.push('base_speakers/ses/*.pth');
  }
  return {
    ok: missing.length === 0 && tooSmall.length === 0,
    missing,
    tooSmall,
    bytes,
    files: required.length + 1,
    dir,
    version: 'v2',
  };
}

function readManifest(dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_NAME), 'utf8'));
    return parsed?.version === MODEL_VERSION && Array.isArray(parsed.files) ? parsed : null;
  } catch {
    return null;
  }
}

function writeManifest(dir, entries) {
  const payload = {
    version: MODEL_VERSION,
    createdAt: new Date().toISOString(),
    files: entries,
  };
  fs.writeFileSync(path.join(dir, MANIFEST_NAME), JSON.stringify(payload, null, 2), 'utf8');
}

/** Return { ok, missing, tooSmall, changed, manifestStatus, bytes, files, dir }. */
export function checkModelDir(dir) {
  const missing = [];
  const tooSmall = [];
  const entries = [];
  let bytes = 0;

  for (const [relative, minimum] of REQUIRED) {
    const target = path.join(dir, ...relative.split('/'));
    if (!fs.existsSync(target)) {
      missing.push(relative);
      continue;
    }
    const stats = fs.statSync(target);
    bytes += stats.size;
    entries.push({ path: relative, size: stats.size, mtime: Math.round(stats.mtimeMs) });
    if (stats.size < minimum) {
      tooSmall.push(`${relative} (${(stats.size / 1024 / 1024).toFixed(1)} MB)`);
    }
  }

  const ok = missing.length === 0 && tooSmall.length === 0;
  const manifest = readManifest(dir);
  let manifestStatus = 'unavailable';
  const changed = [];

  if (!ok) {
    return { ok, missing, tooSmall, changed, manifestStatus, bytes, files: REQUIRED.length, dir };
  }

  if (!manifest) {
    writeManifest(dir, entries);
    manifestStatus = 'created';
  } else {
    manifestStatus = 'match';
    const previous = new Map(manifest.files.map((item) => [item.path, item]));
    for (const entry of entries) {
      const old = previous.get(entry.path);
      if (!old || old.size !== entry.size || old.mtime !== entry.mtime) {
        changed.push(entry.path);
      }
    }
    if (changed.length > 0) {
      manifestStatus = 'changed';
    }
  }

  return { ok, missing, tooSmall, changed, manifestStatus, bytes, files: REQUIRED.length, dir };
}

function printReport(result) {
  process.stdout.write(`Model directory: ${result.dir}\n`);
  if (!result.ok) {
    if (result.missing.length > 0) {
      process.stdout.write(`  MISSING: ${result.missing.join(', ')}\n`);
    }
    if (result.tooSmall.length > 0) {
      process.stdout.write(`  INCOMPLETE: ${result.tooSmall.join(', ')}\n`);
    }
    if (result.version === 'v2') {
      process.stdout.write('  Please run: node scripts/bundle-model-v2.mjs\n');
      process.stdout.write('  or download from https://huggingface.co/myshell-ai/OpenVoiceV2 into ModelV2/\n');
    } else {
      process.stdout.write(`  Please download ${MODEL_URL}\n`);
      process.stdout.write('  and extract it into the Model/ directory, then restart.\n');
    }
    return;
  }

  process.stdout.write(`  OK: ${result.files}/${result.files} files present (${(result.bytes / 1024 / 1024).toFixed(1)} MB)\n`);
  if (result.manifestStatus === 'created') {
    process.stdout.write('  Manifest created. Future starts will verify file integrity.\n');
  } else if (result.manifestStatus === 'changed') {
    process.stdout.write(`  WARNING: ${result.changed.length} model file(s) changed since last check (possible update or corruption).\n`);
    process.stdout.write(`  Changed: ${result.changed.join(', ')}\n`);
  } else if (result.manifestStatus === 'match') {
    process.stdout.write('  Integrity: unchanged since last check. No update needed.\n');
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (readEnvValue(root, 'ENGINE', 'python') === 'onnx') {
    process.stdout.write('ENGINE=onnx：跳过 V1/V2 PyTorch 权重检查（使用 ModelONNX/）。\n');
    process.exit(0);
  }
  const version = readEnvValue(root, 'MODEL_VERSION', 'v1');
  const result = version === 'v2'
    ? checkV2ModelDir(resolveV2Dir(root))
    : checkModelDir(resolveModelDir(root));
  printReport(result);
  process.exit(result.ok ? 0 : 1);
}
