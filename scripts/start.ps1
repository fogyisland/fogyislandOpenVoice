param(
  [switch]$SkipInstall,
  [switch]$ForceSetup
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$localNode = Join-Path $root 'node\node.exe'
if (Test-Path $localNode) {
  $env:PATH = "$(Join-Path $root 'node');$env:PATH"
  $nodeCmd = $localNode
  Write-Host "使用项目自带 Node 运行时：$(& $nodeCmd --version)" -ForegroundColor Green
} else {
  $nodeCmd = 'node'
}

$nodeMajor = [int]((& $nodeCmd --version).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 22) {
  Write-Error "需要 Node.js 22+（推荐 24 LTS），当前版本：$(& $nodeCmd --version)"
}

& $nodeCmd scripts/onnx-model.mjs --ensure
if ($LASTEXITCODE -ne 0) { Write-Error 'ONNX 模型检查失败。' }

Write-Host '检查模型文件（Model 目录）…' -ForegroundColor Cyan
& $nodeCmd scripts/model-check.mjs
if ($LASTEXITCODE -ne 0) {
  Write-Error '模型文件缺失或不完整，请按 README 下载 V1 权重并解压到 Model 目录。'
}

if (-not $SkipInstall) {
  if (-not (Test-Path (Join-Path $root 'node_modules'))) {
    Write-Host '安装依赖…' -ForegroundColor Cyan
    npm install
  }
}

if ($ForceSetup -or -not (Test-Path (Join-Path $root '.env'))) {
  node scripts/setup-check.mjs --force
}

Write-Host '编译 TypeScript…' -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) {
  Write-Error '编译失败，已停止启动。'
}

Write-Host '启动 OpenVoice Node…' -ForegroundColor Green
npm start
