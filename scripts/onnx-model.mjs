#!/usr/bin/env node
/** Check / download the ONNX models used by the pure-Node inference engine. */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_URL = 'https://huggingface.co/Hinotsuba/OpenVoice-ONNX-v2/resolve/main';
const FILES = ['tone_extract.onnx', 'tone_color.onnx', 'tone_config.json'];

function envValue(key, fallback) {
  const envPath = path.join(root, '.env');
  if (!fs.existsSync(envPath)) {
    return fallback;
  }
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    if (line.startsWith(`${key}=`)) {
      return line.slice(key.length + 1).trim();
    }
  }
  return fallback;
}

function modelDir() {
  const value = envValue('ONNX_MODEL_DIR', './ModelONNX');
  return path.isAbsolute(value) ? value : path.resolve(root, value);
}

function missingFiles() {
  const directory = modelDir();
  return FILES.filter((name) => {
    const target = path.join(directory, name);
    return !fs.existsSync(target) || fs.statSync(target).size === 0;
  });
}

function downloadOne(name) {
  const destination = path.join(modelDir(), name);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  process.stdout.write(`  下载 ${name} …\n`);
  const url = `${MODEL_URL}/${name}`;
  const result = process.platform === 'win32'
    ? spawnSync('powershell', [
        '-NoProfile', '-Command',
        `$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri '${url}' -OutFile '${destination}' -UseBasicParsing -TimeoutSec 600`,
      ], { encoding: 'utf8', timeout: 700_000 })
    : spawnSync('curl', ['-fL', '--retry', '3', '-o', destination, url], {
        encoding: 'utf8', timeout: 700_000,
      });
  if (result.error || result.status !== 0) {
    throw new Error(`下载失败 ${name}: ${result.error?.message ?? result.stderr?.trim() ?? result.status}`);
  }
  if (fs.statSync(destination).size === 0) {
    throw new Error(`下载为空 ${name}`);
  }
}

async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (answer) => {
    rl.close();
    resolve(answer.trim().toLowerCase());
  }));
}

async function main() {
  const command = process.argv[2] ?? '--ensure';
  const engine = envValue('ENGINE', 'python');
  if (command === '--ensure' && engine !== 'onnx') {
    process.stdout.write('当前 ENGINE=python，跳过 ONNX 模型检查。\n');
    return;
  }

  const missing = missingFiles();
  if (missing.length === 0) {
    process.stdout.write(`ONNX 模型就绪：${modelDir()}（3/3 文件）\n`);
    return;
  }
  process.stdout.write(`ONNX 模型缺失：${missing.join(', ')}\n`);

  if (command === '--check') {
    process.exitCode = 1;
    return;
  }

  let shouldDownload = command === '--download';
  const preference = envValue('ONNX_MODEL_DOWNLOAD', 'prompt');
  if (!shouldDownload && preference === 'yes') {
    shouldDownload = true;
  } else if (!shouldDownload && preference === 'no') {
    process.stdout.write('已配置 ONNX_MODEL_DOWNLOAD=no，跳过下载。\n');
    return;
  } else if (!shouldDownload && process.stdin.isTTY) {
    const answer = await ask('是否现在下载 ONNX 模型（约 153 MB）？[Y/n] ');
    shouldDownload = answer !== 'n' && answer !== 'no';
  } else if (!shouldDownload) {
    process.stdout.write('非交互环境且未设置 ONNX_MODEL_DOWNLOAD=yes，跳过下载。\n');
    return;
  }

  if (!shouldDownload) {
    process.stdout.write('已跳过下载；ONNX 模式将无法启动，可稍后执行 node scripts/onnx-model.mjs --download。\n');
    return;
  }
  for (const name of FILES) {
    if (!missing.includes(name)) {
      continue;
    }
    downloadOne(name);
  }
  fs.writeFileSync(
    path.join(modelDir(), 'manifest.json'),
    JSON.stringify({ source: 'Hinotsuba/OpenVoice-ONNX-v2', files: FILES, createdAt: new Date().toISOString() }, null, 2),
    'utf8',
  );
  process.stdout.write('ONNX 模型下载完成。\n');
}

main().catch((error) => {
  process.stderr.write(`错误：${error.message}\n`);
  process.exitCode = 1;
});
