#!/usr/bin/env node
/** Cross-platform local setup assistant: detects Node, Python and checkpoints,
 * then writes a .env file. It never downloads or installs anything silently. */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkModelDir,
  checkV2ModelDir,
  readEnvValue,
  resolveModelDir,
  resolveV2Dir,
} from './model-check.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const force = process.argv.includes('--force');

function print(message = '') {
  process.stdout.write(`${message}\n`);
}

function commandExists(command, args = ['--version']) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return !result.error && result.status === 0 ? (result.stdout || result.stderr).trim() : null;
}

function pythonCandidateWorks(candidate) {
  if (!candidate) {
    return false;
  }
  const absolute = path.isAbsolute(candidate) ? candidate : path.resolve(rootDir, candidate);
  if (!fs.existsSync(absolute)) {
    return false;
  }
  const result = spawnSync(
    absolute,
    ['-c', 'import sys,torch,librosa,soundfile; print(sys.version.split()[0])'],
    { encoding: 'utf8', windowsHide: true, timeout: 60000 },
  );
  return !result.error && result.status === 0;
}

function detectPython() {
  const candidates = [
    process.env.PYTHON_BIN,
    path.join(rootDir, '.venv', isWindows ? 'Scripts' : 'bin', isWindows ? 'python.exe' : 'python'),
    'C:\\ToolDevelop\\ComfyUI\\envs\\openvoice\\venv\\Scripts\\python.exe',
    'D:\\ToolDevelop\\ComfyUI\\envs\\openvoice\\venv\\Scripts\\python.exe',
    isWindows ? 'py' : 'python3',
    'python',
  ].filter(Boolean);

  for (const candidate of candidates) {
    const absolute = path.isAbsolute(candidate) ? candidate : path.resolve(candidate);
    if (path.isAbsolute(candidate) && pythonCandidateWorks(candidate)) {
      return { bin: absolute, verified: true };
    }
    if (!path.isAbsolute(candidate) && commandExists(candidate)) {
      const version = commandExists(candidate, ['-c', 'import torch; print(torch.__version__)']);
      return { bin: candidate, verified: Boolean(version) };
    }
  }
  return { bin: isWindows ? 'python' : 'python3', verified: false };
}

function detectCheckpoints() {
  const candidates = [
    path.join(rootDir, 'Model'),
    path.join(rootDir, 'engine', 'checkpoints'),
    'C:\\ToolDevelop\\ComfyUI\\envs\\openvoice\\checkpoints',
    'D:\\ToolDevelop\\ComfyUI\\envs\\openvoice\\checkpoints',
  ];
  for (const candidate of candidates) {
    const converter = path.join(candidate, 'converter', 'checkpoint.pth');
    const en = path.join(candidate, 'base_speakers', 'EN', 'checkpoint.pth');
    const zh = path.join(candidate, 'base_speakers', 'ZH', 'checkpoint.pth');
    if (fs.existsSync(converter) && fs.existsSync(en) && fs.existsSync(zh)) {
      return candidate;
    }
  }
  return path.join(rootDir, 'engine', 'checkpoints');
}

print('OpenVoice Node · 本地环境检查');
print('─'.repeat(48));

const nodeMajor = Number(process.versions.node.split('.')[0]);
const isLts = nodeMajor >= 22 && nodeMajor % 2 === 0;
print(`Node.js     : ${process.version}${isLts ? '  ✓ LTS 版本' : '  ⚠ 非 LTS 版本'}`);
if (!isLts) {
  print('  推荐安装 Node 24 LTS：https://nodejs.org/ 或执行 nvm use 24');
}

const bundledNode = path.join(rootDir, 'node', isWindows ? 'node.exe' : path.join('bin', 'node'));
if (fs.existsSync(bundledNode)) {
  const version = spawnSync(bundledNode, ['--version'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  print(`自带运行时  : ${bundledNode}  ✓ ${(version.stdout ?? '').trim()}`);
} else {
  print('自带运行时  : 未打包（执行 npm run bundle:node 可生成精简版）');
}

const python = detectPython();
print(`Python      : ${python.bin}${python.verified ? '  ✓ 依赖可用' : '  ⚠ 未验证依赖'}`);
if (!python.verified) {
  print('  请创建虚拟环境并安装依赖：');
  print(isWindows ? '    py -3.10 -m venv .venv' : '    python3 -m venv .venv');
  print(isWindows ? '    .venv\\Scripts\\pip install -r engine\\requirements.txt' : '    .venv/bin/pip install -r engine/requirements.txt');
}

const checkpoints = detectCheckpoints();
const modelVersion = readEnvValue(rootDir, 'MODEL_VERSION', 'v1');
const modelResult = modelVersion === 'v2'
  ? checkV2ModelDir(resolveV2Dir(rootDir))
  : checkModelDir(resolveModelDir(rootDir));
if (modelResult.ok) {
  print(`模型权重    : ${modelResult.dir}  ✓ ${modelResult.files}/${modelResult.files} 文件齐全（${(modelResult.bytes / 1024 / 1024).toFixed(1)} MB）`);
} else {
  print(`模型权重    : ${modelResult.dir}  ✗ 不完整`);
  if (modelResult.missing.length > 0) {
    print(`  缺少：${modelResult.missing.join(', ')}`);
  }
  if (modelResult.tooSmall.length > 0) {
    print(`  文件过小：${modelResult.tooSmall.join(', ')}`);
  }
  print('  请下载官方 V1 权重 zip 并解压到 Model/ 目录（见 README）。');
}
void checkpoints;

const envPath = path.join(rootDir, '.env');
if (fs.existsSync(envPath) && !force) {
  print(`\n.env 已存在，保持不变（使用 --force 覆盖）。`);
} else {
  const content = [
    '# Generated by npm run setup',
    'PORT=4877',
    'HOST=127.0.0.1',
    `PYTHON_BIN=${python.bin}`,
    'OPENVOICE_SOURCE_DIR=./engine/OpenVoice',
    `OPENVOICE_CHECKPOINTS_DIR=${checkpoints}`,
    'SAMPLES_DIR=./engine/samples',
    'DEVICE=auto',
    'LOG_LEVEL=info',
    '',
  ].join('\n');
  fs.writeFileSync(envPath, content, 'utf8');
  print(`\n已写入 .env → ${envPath}`);
}

print('\n下一步：npm run build && npm start');
print('─'.repeat(48));
