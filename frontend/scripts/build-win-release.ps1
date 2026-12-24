param(
  [switch]$OpenFolder,
  [switch]$WithBuiltin
)

$ErrorActionPreference = 'Stop'
$frontendDir = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $frontendDir

function Invoke-Checked {
  param(
    [string]$Label,
    [scriptblock]$Action
  )
  $global:LASTEXITCODE = 0
  & $Action
  if ($LASTEXITCODE -ne 0) {
    throw "构建步骤失败（$Label），退出码：$LASTEXITCODE"
  }
}

Write-Host "`n=== 《哀鸿 · 雪落无声》PC Windows 客户端一键构建 ===" -ForegroundColor Cyan

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  throw '未检测到 Node.js / npm，请先安装 Node.js 22+。'
}

if (-not (Test-Path (Join-Path $frontendDir 'node_modules'))) {
  Write-Host '[1/5] 安装前端依赖...' -ForegroundColor Yellow
  Invoke-Checked 'npm install' { npm.cmd install }
}

$logoSrc = Join-Path $frontendDir 'electron\logo-source.jpg'
$iconIco = Join-Path $frontendDir 'electron\icon.ico'
if ((Test-Path $logoSrc) -and ((-not (Test-Path $iconIco)) -or ((Get-Item $logoSrc).LastWriteTime -gt (Get-Item $iconIco).LastWriteTime))) {
  if (Get-Command python -ErrorAction SilentlyContinue) {
    Write-Host '[2/5] 检测到 logo 更新，重新生成多分辨率图标...' -ForegroundColor Yellow
    Invoke-Checked 'build-icon-from-logo' { python .\scripts\build-icon-from-logo.py }
  }
}

Write-Host '[3/5] 执行类型检查与公开边界扫描...' -ForegroundColor Yellow
Invoke-Checked 'typecheck' { npm.cmd run typecheck }
Invoke-Checked 'check:public-boundary' { npm.cmd run check:public-boundary }

Write-Host '[4/5] 构建前端界面、本地引擎包与可选内置配置...' -ForegroundColor Yellow
Invoke-Checked 'build' { npm.cmd run build }
Invoke-Checked 'build:engine' { npm.cmd run build:engine }
$effectiveBuiltin = ($WithBuiltin -or ($env:XUELUO_INCLUDE_BUILTIN -eq '1')) -and ($env:XUELUO_SKIP_BUILTIN -ne '1')
if ($WithBuiltin) {
  Invoke-Checked 'stage-builtin-model' { node .\scripts\stage-builtin-model.mjs --with-builtin }
} else {
  Invoke-Checked 'stage-builtin-model' { node .\scripts\stage-builtin-model.mjs }
}

$pkg = Get-Content (Join-Path $frontendDir 'package.json') -Raw | ConvertFrom-Json
$pkg.version = $pkg.version.Replace('+','.')
$releaseDir = Join-Path $frontendDir 'release'
$outExe = Join-Path $releaseDir ("雪落无声_{0}_绿色便携版.exe" -f $pkg.version)
if (Test-Path $outExe) { Remove-Item -LiteralPath $outExe -Force }

Write-Host '[5/5] 使用 electron-builder 打包独立 Windows .exe...' -ForegroundColor Yellow
Invoke-Checked 'electron-builder' { npx.cmd electron-builder --config electron-builder.cjs --win }

if (-not (Test-Path $outExe)) {
  throw "未找到本轮生成的 Windows 便携包：$outExe"
}

$provPath = Join-Path $releaseDir '.release-provenance.json'
$prov = @{ artifacts = @{} }
if (Test-Path $provPath) {
  try {
    $loaded = Get-Content -LiteralPath $provPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($loaded.artifacts) {
      foreach ($p in $loaded.artifacts.PSObject.Properties) {
        $prov.artifacts[$p.Name] = $p.Value
      }
    }
  } catch {}
}
$exeHash = (Get-FileHash -LiteralPath $outExe -Algorithm SHA256).Hash.ToLowerInvariant()
$prov.artifacts[(Split-Path $outExe -Leaf)] = @{
  sha256 = $exeHash
  mode = $(if ($effectiveBuiltin) { 'with-builtin' } else { 'clean' })
  version = [string]$pkg.version
  builtAt = (Get-Date).ToUniversalTime().ToString('o')
}
[System.IO.File]::WriteAllText($provPath, ($prov | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))

Write-Host "`n构建完成！产物目录：$releaseDir" -ForegroundColor Green
Get-ChildItem $releaseDir -Filter '*.exe' | ForEach-Object {
  Write-Host ("  - 绿色便携版: {0} ({1:N1} MB)" -f $_.FullName, ($_.Length / 1MB)) -ForegroundColor Green
}
$unpackedExe = Join-Path $releaseDir 'win-unpacked\雪落无声.exe'
if (Test-Path $unpackedExe) {
  Write-Host ("  - 免解压直启版: {0}" -f $unpackedExe) -ForegroundColor Green
}

if ($OpenFolder) {
  Start-Process explorer.exe $releaseDir
}
