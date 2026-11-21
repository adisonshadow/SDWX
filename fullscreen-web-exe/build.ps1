<#
.SYNOPSIS
  Builds FullscreenWeb.exe (x64, Release, statically linked CRT).
#>
[CmdletBinding()]
param(
    [switch]$Clean,
    [switch]$Run
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$build = Join-Path $root 'build'
$dist = Join-Path $root 'dist'

$cmake = (Get-Command cmake -ErrorAction Stop).Source

if ($Clean) {
    if (Test-Path $build) { Remove-Item -Recurse -Force $build }
    if (Test-Path $dist) { Remove-Item -Recurse -Force $dist }
}

$configure = @(
    '-S', $root,
    '-B', $build,
    '-G', 'Visual Studio 17 2022',
    '-A', 'x64'
)
& $cmake @configure
if ($LASTEXITCODE -ne 0) { throw "CMake configure failed ($LASTEXITCODE)" }

& $cmake --build $build --config Release --parallel
if ($LASTEXITCODE -ne 0) { throw "Build failed ($LASTEXITCODE)" }

New-Item -ItemType Directory -Force -Path $dist | Out-Null
$exe = Join-Path $dist 'FullscreenWeb.exe'
if (-not (Test-Path $exe)) { throw "Expected output not found: $exe" }

$size = [math]::Round((Get-Item $exe).Length / 1MB, 2)
Write-Host ""
Write-Host "Built: $exe ($size MB)" -ForegroundColor Green

if ($Run) {
    Start-Process -FilePath $exe
}
