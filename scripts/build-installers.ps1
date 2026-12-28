<#
.SYNOPSIS
  Build SecureAssess-Server-Setup.exe and SecureAssess-Student-Setup.exe.
  Run on Windows (or the GitHub Actions windows runner in docs/INSTALLERS.md).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-installers.ps1

  Needs: Node.js 20+, Python 3 + Pillow (icon), NSIS 3 (makensis).
  The bundled Node runtime is downloaded once from nodejs.org and verified
  against the official SHASUMS256.txt. It is never committed to git.
#>
param(
  [string]$NodeVersion = "20.19.5",
  [switch]$SkipDownload
)
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $root
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
# Windows file version must be numeric: 0.1.0-beta -> 0.1.0.0
$numericVersion = (($version -replace '-.*$', '') + '.0')
$build = Join-Path $root "build"
New-Item -ItemType Directory -Force -Path $build | Out-Null

foreach ($tool in @("node", "npm", "python", "makensis")) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "$tool was not found. Install Node.js 20+, Python 3 (pip install pillow) and NSIS 3, then run again."
  }
}

Write-Host "==> Building SecureAssess $version"
npm ci
npm run build

Write-Host "==> Assembling payloads"
node installer/build-payload.mjs --target server  --out build/payload-server
node installer/build-payload.mjs --target student --out build/payload-student

# Bundled Node runtime (pinned + checksum-verified from nodejs.org).
$runtimeDir = Join-Path $build "runtime"
$nodeExe = Join-Path $runtimeDir "node.exe"
if (-not (Test-Path $nodeExe) -or -not $SkipDownload) {
  $zipName = "node-v$NodeVersion-win-x64.zip"
  $base = "https://nodejs.org/dist/v$NodeVersion"
  Write-Host "==> Downloading Node $NodeVersion runtime"
  Invoke-WebRequest "$base/$zipName" -OutFile (Join-Path $build $zipName)
  Invoke-WebRequest "$base/SHASUMS256.txt" -OutFile (Join-Path $build "SHASUMS256.txt")
  $expected = (Select-String -Path (Join-Path $build "SHASUMS256.txt") -Pattern $zipName).Line.Split(" ")[0]
  $actual = (Get-FileHash (Join-Path $build $zipName) -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $expected.ToLower()) { throw "Node runtime checksum mismatch. Refusing to bundle it." }
  Expand-Archive (Join-Path $build $zipName) -DestinationPath $build -Force
  New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
  Copy-Item (Join-Path $build "node-v$NodeVersion-win-x64\node.exe") $nodeExe -Force
}
foreach ($payload in @("payload-server", "payload-student")) {
  New-Item -ItemType Directory -Force -Path (Join-Path $build "$payload\runtime") | Out-Null
  Copy-Item $nodeExe (Join-Path $build "$payload\runtime\node.exe") -Force
}

Write-Host "==> Drawing icon"
python installer/make-icon.py (Join-Path $build "secureassess.ico")

Write-Host "==> Building installers with NSIS"
Push-Location installer
try {
  makensis "/DVERSION=$version" "/DNUMERIC_VERSION=$numericVersion" "/DPAYLOAD=..\build\payload-server"  "/DICON=..\build\secureassess.ico" server.nsi
  if ($LASTEXITCODE -ne 0) { throw "Server installer build failed." }
  makensis "/DVERSION=$version" "/DNUMERIC_VERSION=$numericVersion" "/DPAYLOAD=..\build\payload-student" "/DICON=..\build\secureassess.ico" student.nsi
  if ($LASTEXITCODE -ne 0) { throw "Student installer build failed." }
} finally { Pop-Location }

Write-Host "==> Release manifest + checksums"
node scripts/make-release-manifest.mjs --dir build --version $version

Get-ChildItem $build -Filter "SecureAssess-*-Setup-*.exe" | ForEach-Object {
  Write-Host ("Built: {0} ({1:N1} MB)" -f $_.Name, ($_.Length / 1MB))
}
Write-Host "Done. Pilot on ONE server PC and ONE student PC before the whole lab (docs/INSTALLERS.md)."
