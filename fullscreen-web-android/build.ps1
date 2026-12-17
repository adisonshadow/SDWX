<#
.SYNOPSIS
  Builds FullscreenWeb.apk (Android, Release by default) and copies it to dist\.
#>
[CmdletBinding()]
param(
    [switch]$Clean,
    [switch]$DebugApk
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$dist = Join-Path $root 'dist'

function Find-Jdk {
    if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME 'bin\java.exe'))) {
        return $env:JAVA_HOME
    }
    $roots = @(
        'D:\DEV\tools\jdk',
        'C:\Program Files\Java',
        'C:\Program Files\Eclipse Adoptium',
        'C:\Program Files\Microsoft'
    )
    foreach ($r in $roots) {
        if (-not (Test-Path $r)) { continue }
        $jdk = Get-ChildItem $r -Directory -ErrorAction SilentlyContinue |
            Where-Object { Test-Path (Join-Path $_.FullName 'bin\java.exe') } |
            Sort-Object Name -Descending |
            Select-Object -First 1
        if ($jdk) { return $jdk.FullName }
    }
    if (Get-Command java -ErrorAction SilentlyContinue) {
        $java = (Get-Command java).Source
        return (Split-Path -Parent (Split-Path -Parent $java))
    }
    throw '未找到 JDK 17。请设置 JAVA_HOME 后重试。'
}

function Find-Sdk {
    $candidates = @($env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, 'D:\DEV\tools\android-sdk', "$env:LOCALAPPDATA\Android\Sdk")
    foreach ($c in $candidates) {
        if ($c -and (Test-Path (Join-Path $c 'platforms'))) { return $c }
    }
    throw '未找到 Android SDK。请设置 ANDROID_HOME 或创建 local.properties。'
}

function Find-Gradle {
    $candidates = @()
    if ($env:GRADLE_HOME) { $candidates += (Join-Path $env:GRADLE_HOME 'bin\gradle.bat') }
    $candidates += 'D:\DEV\tools\gradle\gradle-8.9\bin\gradle.bat'
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return $c }
    }
    $cmd = Get-Command gradle.bat -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

$env:JAVA_HOME = Find-Jdk

$localProps = Join-Path $root 'local.properties'
if (-not (Test-Path $localProps)) {
    $sdk = Find-Sdk
    "sdk.dir=$($sdk.Replace('\', '\\'))" | Set-Content -Path $localProps -Encoding ASCII
}

$gradlew = Join-Path $root 'gradlew.bat'
$localGradle = Find-Gradle
$tasks = if ($DebugApk) { @('assembleDebug') } else { @('testDebugUnitTest', 'assembleRelease') }
if ($Clean) { $tasks = @('clean') + $tasks }
$gradleArgs = $tasks + @('--console=plain', '--no-daemon')

if ($localGradle) {
    & $localGradle -p $root @gradleArgs
} elseif (Test-Path $gradlew) {
    & $gradlew @gradleArgs
} else {
    $gradle = (Get-Command gradle -ErrorAction Stop).Source
    & $gradle @gradleArgs
}
if ($LASTEXITCODE -ne 0) { throw "Gradle build failed ($LASTEXITCODE)" }

$apk = if ($DebugApk) {
    Join-Path $root 'app\build\outputs\apk\debug\app-debug.apk'
} else {
    Join-Path $root 'app\build\outputs\apk\release\app-release.apk'
}
if (-not (Test-Path $apk)) { throw "Expected output not found: $apk" }

New-Item -ItemType Directory -Force -Path $dist | Out-Null
$target = Join-Path $dist 'FullscreenWeb.apk'
Copy-Item -Force $apk $target

$hash = (Get-FileHash -Algorithm SHA256 $target).Hash.ToLowerInvariant()
"$hash  FullscreenWeb.apk" | Set-Content -Path (Join-Path $dist 'SHA256SUMS.txt') -Encoding ASCII

$size = [math]::Round((Get-Item $target).Length / 1MB, 2)
Write-Host ""
Write-Host "Built: $target ($size MB)" -ForegroundColor Green
