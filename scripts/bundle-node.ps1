param(
  [string]$Version = '',
  [switch]$WithNpm
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root = Split-Path -Parent $PSScriptRoot
$nodeDir = Join-Path $root 'node'
$nvmrc = Join-Path $root '.nvmrc'
$major = if (Test-Path $nvmrc) { (Get-Content $nvmrc -TotalCount 1).Trim() } else { '24' }

if (-not $Version) {
  Write-Host "查询 Node v$major 最新 LTS 版本…" -ForegroundColor Cyan
  $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 30
  $match = $index | Where-Object { $_.version -like "v$major.*" -and $_.lts -ne $false } | Select-Object -First 1
  if (-not $match) { throw "找不到 Node v$major 的 LTS 版本" }
  $Version = $match.version
}

$url = "https://nodejs.org/dist/$Version/node-$Version-win-x64.zip"
$work = Join-Path $env:TEMP "openvoice-node-$Version"
$zip = Join-Path $work 'node.zip'
$extract = Join-Path $work 'extract'

Write-Host "下载 $Version（约 36 MB）…" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $work | Out-Null
Invoke-WebRequest -Uri $url -OutFile $zip -TimeoutSec 300
Expand-Archive -Path $zip -DestinationPath $extract -Force

$source = Join-Path $extract "node-$Version-win-x64"
if (-not (Test-Path (Join-Path $source 'node.exe'))) { throw "解压结果中找不到 node.exe：$source" }

if (Test-Path $nodeDir) { Remove-Item -LiteralPath $nodeDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $nodeDir | Out-Null

Copy-Item -LiteralPath (Join-Path $source 'node.exe') -Destination $nodeDir
Copy-Item -LiteralPath (Join-Path $source 'LICENSE') -Destination $nodeDir -ErrorAction SilentlyContinue

if ($WithNpm) {
  Copy-Item -LiteralPath (Join-Path $source 'npm.cmd') -Destination $nodeDir -ErrorAction SilentlyContinue
  Copy-Item -LiteralPath (Join-Path $source 'npx.cmd') -Destination $nodeDir -ErrorAction SilentlyContinue
  Copy-Item -LiteralPath (Join-Path $source 'corepack.cmd') -Destination $nodeDir -ErrorAction SilentlyContinue
  Copy-Item -LiteralPath (Join-Path $source 'node_modules') -Destination $nodeDir -Recurse
}

Set-Content -LiteralPath (Join-Path $nodeDir 'VERSION') -Value "$Version (LTS, win-x64$(if ($WithNpm) { ', with npm' } else { ', runtime only' }))" -Encoding utf8

$actual = & (Join-Path $nodeDir 'node.exe') --version
if ($actual -ne $Version) { throw "版本校验失败：期望 $Version，实际 $actual" }

$bytes = (Get-ChildItem -LiteralPath $nodeDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host "已生成自带运行时：$nodeDir" -ForegroundColor Green
Write-Host "版本：$actual  体积：$([math]::Round($bytes / 1MB, 1)) MB" -ForegroundColor Green
if (-not $WithNpm) {
  Write-Host '提示：这是仅运行时包；若需要在目标机器上重新安装依赖，请加 -WithNpm 重新打包。'
}

Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
