#!/usr/bin/env node
/** Download OpenVoice V2 checkpoints from the official Hugging Face repo into ./ModelV2. */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'ModelV2');
const base = 'https://huggingface.co/myshell-ai/OpenVoiceV2/resolve/main';

const files = [
  'converter/config.json',
  'converter/checkpoint.pth',
  'base_speakers/ses/en-au.pth',
  'base_speakers/ses/en-br.pth',
  'base_speakers/ses/en-default.pth',
  'base_speakers/ses/en-india.pth',
  'base_speakers/ses/en-newest.pth',
  'base_speakers/ses/en-us.pth',
  'base_speakers/ses/es.pth',
  'base_speakers/ses/fr.pth',
  'base_speakers/ses/jp.pth',
  'base_speakers/ses/kr.pth',
  'base_speakers/ses/zh.pth',
];

async function download(relative) {
  const destination = path.join(target, ...relative.split('/'));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  if (fs.existsSync(destination) && fs.statSync(destination).size > 0) {
    process.stdout.write(`  skip  ${relative}\n`);
    return;
  }
  process.stdout.write(`  fetch ${relative}\n`);
  const url = `${base}/${relative}`;
  const result = process.platform === 'win32'
    ? spawnSync('powershell', [
        '-NoProfile', '-Command',
        `$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri '${url}' -OutFile '${destination}' -UseBasicParsing -TimeoutSec 600`,
      ], { encoding: 'utf8', timeout: 700_000 })
    : spawnSync('curl', ['-fL', '--retry', '3', '-o', destination, url], {
        encoding: 'utf8', timeout: 700_000,
      });
  if (result.error || result.status !== 0) {
    throw new Error(`下载失败 ${relative}: ${result.error?.message ?? result.stderr?.trim() ?? result.status}`);
  }
  if (fs.statSync(destination).size === 0) {
    throw new Error(`下载为空 ${relative}`);
  }
}

async function main() {
  process.stdout.write(`OpenVoice V2 权重 → ${target}\n`);
  for (const file of files) {
    await download(file);
  }
  const bytes = files.reduce((total, relative) => {
    const targetPath = path.join(target, ...relative.split('/'));
    return total + fs.statSync(targetPath).size;
  }, 0);
  fs.writeFileSync(
    path.join(target, 'manifest.json'),
    JSON.stringify({ version: 'v2-0417', files: files.length, bytes, createdAt: new Date().toISOString() }, null, 2),
    'utf8',
  );
  process.stdout.write(`完成：${files.length} 个文件，${(bytes / 1024 / 1024).toFixed(1)} MB\n`);
  process.stdout.write('启用方式：在 .env 中设置 MODEL_VERSION=v2、OPENVOICE_V2_DIR=./ModelV2，并使用 melotts 基础说话人。\n');
}

main().catch((error) => {
  process.stderr.write(`失败：${error.message}\n`);
  process.exit(1);
});
