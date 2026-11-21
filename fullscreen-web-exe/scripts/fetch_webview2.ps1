<#
.SYNOPSIS
  Downloads and extracts the WebView2 SDK used by the build.
#>
[CmdletBinding()]
param(
    [string]$Version = '1.0.4314.35'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$thirdParty = Join-Path $root 'third_party'
$target = Join-Path $thirdParty 'webview2'
$archive = Join-Path $thirdParty "webview2-$Version.zip"

if (Test-Path (Join-Path $target 'build\native\x64\WebView2LoaderStatic.lib')) {
    Write-Host "WebView2 SDK already present: $target"
    exit 0
}

New-Item -ItemType Directory -Force -Path $thirdParty | Out-Null
$url = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$Version/microsoft.web.webview2.$Version.nupkg"
Write-Host "Downloading WebView2 SDK $Version..."
Invoke-WebRequest -Uri $url -OutFile $archive -UseBasicParsing
Expand-Archive -LiteralPath $archive -DestinationPath $target -Force

if (-not (Test-Path (Join-Path $target 'build\native\x64\WebView2LoaderStatic.lib'))) {
    throw "Unexpected WebView2 SDK layout in $target"
}
Write-Host "Ready: $target" -ForegroundColor Green
