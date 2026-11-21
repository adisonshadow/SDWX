#Requires -Version 3.0
<#
.SYNOPSIS
  测量适配程序（measurement-exe）curl 冒烟测试。

.DESCRIPTION
  所有 HTTP 请求都用 Windows 自带的 curl.exe 发出，用来确认这台工位机上的适配程序
  「在听、能收任务、能把结果回调出去」。默认只做只读检查，不改配置、不下发任务。

  检查步骤：
    1. 端口连通 + 健康检查        GET  /api/measurement/health
    2. 回调地址                    GET  /api/measurement/callback（-FixCallback 时 PUT）
    3. 本地回环准备（仅 -Loopback）在本机起临时接收端，临时把回调地址指过去
    4. 下发测量任务                POST /api/measurement/tasks（-Dispatch / -Loopback）
    5. 等结果 / 校验回调           GET  /api/measurement/logs，按 taskId 过滤

  端口默认 3133。程序启动时若设了环境变量 MEASUREMENT_PORT，用 -Port 指定实际端口。

.PARAMETER Target
  适配程序所在机器，默认 127.0.0.1。也可以是工位机 IP，例如 192.168.3.133。

.PARAMETER Port
  HTTP 端口，默认 3133。

.PARAMETER Dispatch
  下发一条测试测量任务。任务会出现在适配程序面板上，覆盖模式下会替换当前未提交的任务。
  下发后默认等 180 秒，操作员在面板上完成后脚本报告回调是否送达。

.PARAMETER Device
  任务设备类型，默认 barcode（条码枪，扫一次就能完成）。常用值：
  barcode、digital_micrometer、handheld_cmm、deflection_gauge、camera、endoscope。

.PARAMETER Params
  采集项 code，逗号或分号分隔；不填时按设备取默认项，例如：
  -Params outer_diameter,length

.PARAMETER TaskId
  指定任务号；不填时自动生成 CURL-yyyyMMdd-HHmmss-NNN。
  配合 -Wait 也可以只查询某条已有任务的结果。

.PARAMETER FixCallback
  把回调地址改成指定 URL（会写程序旁边的 callback.json），例如：
  -FixCallback http://127.0.0.1:5180/api/collect/measurement-exe

.PARAMETER Loopback
  不依赖 BFF：在本机起一个临时回调接收端，临时把回调地址指过去，下发任务，
  等回调送达后打印报文，结束时自动恢复原回调地址。
  适配程序若用 MEASUREMENT_AUTOTEST=1 + MEASUREMENT_MOCK_COLLECT=1 启动，
  脚本会自动模拟采集并提交；否则请在面板上完成测量并点「提交测量」。
  注意：测试期间回调会指向本机接收端，别用正在跑正式业务的工位机做这一步；
  脚本结束（包括 Ctrl+C）会自动恢复，中途被强杀时请手动改回原地址。

.PARAMETER Wait
  等待结果/回调的秒数。-1（默认）表示自动：-Dispatch 等 180 秒、-Loopback 等 120 秒、
  只做检查时不等。0 表示立即返回。

.EXAMPLE
  .\curl-smoke.ps1
  只读检查：端口、健康、回调地址、最近日志。

.EXAMPLE
  .\curl-smoke.ps1 -Dispatch
  下发一条条码任务，操作员扫码提交后，脚本确认回调是否送达。

.EXAMPLE
  .\curl-smoke.ps1 -Loopback
  在本机起接收端，完整验证「下发 → 采集 → 提交 → 回调」这条链路。

.EXAMPLE
  .\curl-smoke.ps1 -Target 192.168.3.133 -FixCallback http://127.0.0.1:5180/api/collect/measurement-exe
  给另一台工位机登记回调地址（不跟着做回环测试）。

.EXAMPLE
  .\curl-smoke.ps1 -TaskId CURL-20261121-213000-123 -Wait 60
  只查这条任务的结果：面板提交后重跑这一句即可。
#>
[CmdletBinding()]
param(
  [string]$Target = '127.0.0.1',
  [int]$Port = 3133,
  [switch]$Dispatch,
  [string]$Device = 'barcode',
  [string[]]$Params = @(),
  [string]$TaskId = '',
  [string]$FixCallback = '',
  [switch]$Loopback,
  [int]$Wait = -1
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

$Target = ($Target -replace '^https?://', '').TrimEnd('/')
$script:baseUrl = 'http://{0}:{1}' -f $Target, $Port
$script:utf8 = New-Object System.Text.UTF8Encoding($false)
$script:respFile = Join-Path ([IO.Path]::GetTempPath()) ('measurement-smoke-' + $PID + '.json')
$script:results = New-Object System.Collections.ArrayList
$script:failures = 0
$script:taskId = $TaskId
$script:originalCallback = $null
$script:callbackChanged = $false
$script:receiver = $null
$script:standard = $null
$script:curlVersion = ''

# ---------------------------------------------------------------- 输出小工具

function Write-Step([string]$Title) {
  Write-Host ''
  Write-Host ("== {0} ==" -f $Title) -ForegroundColor Cyan
}

function Write-Note([string]$Text) {
  Write-Host ("   {0}" -f $Text) -ForegroundColor Gray
}

function Write-Ok([string]$Text) {
  Write-Host ("   [OK] {0}" -f $Text) -ForegroundColor Green
}

function Write-Warn([string]$Text) {
  Write-Host ("   [!] {0}" -f $Text) -ForegroundColor Yellow
}

function Write-Bad([string]$Text) {
  Write-Host ("   [FAIL] {0}" -f $Text) -ForegroundColor Red
}

function Add-Result([string]$Name, [string]$State, [string]$Detail) {
  [void]$script:results.Add([pscustomobject]@{ Name = $Name; State = $State; Detail = $Detail })
  if ($State -eq 'fail') { $script:failures++ }
}

function Trim-Text([string]$Text, [int]$Max = 300) {
  if ($null -eq $Text) { return '' }
  $single = ($Text -replace '\s+', ' ').Trim()
  if ($single.Length -le $Max) { return $single }
  return $single.Substring(0, $Max) + '...'
}

function Get-CurlHint([int]$Code) {
  switch ($Code) {
    0 { return '成功' }
    6 { return '主机名解析失败' }
    7 { return '连接被拒绝（端口没在监听，或程序没启动）' }
    28 { return '连接或响应超时' }
    52 { return '服务器没有返回内容' }
    55 { return '发送数据失败' }
    56 { return '接收数据失败' }
    default { return ('curl 退出码 ' + $Code) }
  }
}

# ---------------------------------------------------------------- HTTP（curl）

function Invoke-CurlRequest {
  param(
    [Parameter(Mandatory = $true)][string]$Method,
    [Parameter(Mandatory = $true)][string]$Path,
    $JsonBody = $null,
    [int]$TimeoutSec = 5,
    [switch]$Quiet
  )

  if (-not $Quiet) {
    Write-Host ("   > curl -sS -X {0} {1}{2}" -f $Method, $script:baseUrl, $Path) -ForegroundColor DarkGray
  }

  if (Test-Path -LiteralPath $script:respFile) {
    Remove-Item -LiteralPath $script:respFile -Force -ErrorAction SilentlyContinue
  }

  $curlArgs = @('--noproxy', '*', '-sS', '-m', [string]$TimeoutSec, '-X', $Method,
                '-o', $script:respFile, '-w', '%{http_code}')

  $bodyFile = $null
  if ($null -ne $JsonBody) {
    $bodyText = ConvertTo-Json -InputObject $JsonBody -Depth 10 -Compress
    $bodyFile = [IO.Path]::GetTempFileName()
    [IO.File]::WriteAllText($bodyFile, $bodyText, $script:utf8)
    $curlArgs += @('-H', 'Content-Type: application/json; charset=utf-8', '--data-binary', ('@' + $bodyFile))
  }
  $curlArgs += ($script:baseUrl + $Path)

  $statusText = ''
  try {
    $statusText = (& curl.exe @curlArgs 2>$null) -join ''
  } catch {
    $statusText = ''
  }
  $exitCode = $LASTEXITCODE

  $status = 0
  if ($statusText -match '(\d{3})') { $status = [int]$Matches[1] }

  $body = ''
  if (Test-Path -LiteralPath $script:respFile) {
    try { $body = [IO.File]::ReadAllText($script:respFile, $script:utf8) } catch { $body = '' }
  }
  if ($bodyFile) {
    Remove-Item -LiteralPath $bodyFile -Force -ErrorAction SilentlyContinue
  }

  $json = $null
  if ($body -and $body.TrimStart().StartsWith('{')) {
    try { $json = $body | ConvertFrom-Json } catch { $json = $null }
  }

  return [pscustomobject]@{
    Status   = $status
    Body     = $body
    Json     = $json
    ExitCode = [int]$exitCode
    Hint     = (Get-CurlHint ([int]$exitCode))
    Url      = ($script:baseUrl + $Path)
  }
}

function Get-ErrorText($Response) {
  if ($Response.Status -eq 0) { return ('无法连接：' + $Response.Hint) }
  if ($Response.Json -and $Response.Json.code) {
    return ('HTTP {0} {1} {2}' -f $Response.Status, $Response.Json.code, $Response.Json.message)
  }
  return ('HTTP {0} {1}' -f $Response.Status, (Trim-Text $Response.Body 200))
}

function Show-ConnectFailure($Response) {
  Write-Host ''
  Write-Bad ('无法访问 {0}：{1}' -f $Response.Url, $Response.Hint)
  Write-Host '   按顺序排查：' -ForegroundColor Yellow
  Write-Host '   1. 测量适配程序是否在运行：任务管理器里找 measurement-adapter.exe，托盘里能看到程序图标。'
  Write-Host '   2. 端口：默认 3133；启动时设过 MEASUREMENT_PORT 的话，用 -Port 指定实际端口。'
  Write-Host '   3. 本机端口是否在监听：netstat -ano | findstr :3133'
  Write-Host '   4. 远程工位机：-Target <工位机IP>，并确认防火墙放行 TCP 3133（安装包会自动放行）。'
}

function Show-ConnectAlternative($Response) {
  Write-Warn ('{0} 有响应，但不是测量适配程序（HTTP {1}）：{2}' -f $Response.Url, $Response.Status, (Trim-Text $Response.Body 120))
  Write-Note '确认端口没被别的程序占用，或者 -Port 写错了。'
}

# ---------------------------------------------------------------- 标准参数 / 任务报文

function Import-StandardParams {
  $path = Join-Path (Split-Path -Parent $PSScriptRoot) 'standard-params.json'
  if (-not (Test-Path -LiteralPath $path)) { return }
  try {
    $text = Get-Content -LiteralPath $path -Raw -Encoding UTF8
    $script:standard = $text | ConvertFrom-Json
  } catch {
    $script:standard = $null
  }
}

function Get-ParamDef([string]$DeviceType, [string]$Code) {
  if (-not $script:standard) { return $null }
  foreach ($device in $script:standard.devices) {
    if ([string]$device.deviceType -ne $DeviceType) { continue }
    foreach ($param in $device.params) {
      if ([string]$param.code -eq $Code) { return $param }
    }
  }
  return $null
}

function New-Requirement([string]$DeviceType, [string]$Code) {
  $def = Get-ParamDef -DeviceType $DeviceType -Code $Code
  $valueType = 'number'
  if ($def) { $valueType = [string]$def.valueType }

  switch ($valueType) {
    'number' {
      $nominals = @{
        inner_diameter = 50; outer_diameter = 24.2; length = 100; thickness = 2
        span = 500; deflection = 1.2; residual_deflection = 0.05
        roundness = 0.01; cylindricity = 0.01; guide_wear = 0.05; coaxiality = 0.01
      }
      $requirement = [ordered]@{}
      if ($nominals.ContainsKey($Code)) { $requirement['nominal'] = $nominals[$Code] }
      if (@('inner_diameter', 'outer_diameter', 'length', 'thickness', 'deflection', 'residual_deflection') -contains $Code) {
        $requirement['upper'] = 0.05
        $requirement['lower'] = -0.05
      }
      $requirement['note'] = 'curl 冒烟测试'
      return $requirement
    }
    'image' { return [ordered]@{ note = 'curl 冒烟测试：拍照后在面板提交' } }
    'file' { return [ordered]@{ note = 'curl 冒烟测试：报告可选，不填也能提交' } }
    'boolean' { return $null }
    default { return [ordered]@{ note = 'curl 冒烟测试' } }
  }
}

function Get-TestCodes {
  $defaults = @{
    barcode = @('barcode')
    digital_micrometer = @('outer_diameter')
    handheld_cmm = @('inner_diameter')
    deflection_gauge = @('deflection')
    camera = @('photo')
    endoscope = @('snapshot')
  }

  if ($Params -and @($Params).Count -gt 0) {
    $list = @()
    foreach ($item in @($Params)) {
      $list += ($item -split '[,;\s]+' | Where-Object { $_ })
    }
    return $list
  }
  if ($defaults.ContainsKey($Device)) { return $defaults[$Device] }
  return @()
}

function New-TestTaskBody([string]$DeviceType, [string[]]$Codes, [string]$Id) {
  $paramList = @()
  foreach ($code in $Codes) {
    $param = [ordered]@{ code = $code }
    $requirement = New-Requirement -DeviceType $DeviceType -Code $code
    if ($null -ne $requirement) { $param['requirement'] = $requirement }
    $paramList += $param
  }
  return [ordered]@{
    taskId     = $Id
    deviceType = $DeviceType
    params     = @($paramList)
    context    = [ordered]@{
      bizObject = 'curl 冒烟测试'
      bizRef    = $Id
      part      = '联调测试件'
      workCard  = 'CURL-TEST'
      location  = '本机'
    }
  }
}

function Show-TaskError($Response) {
  Write-Bad (Get-ErrorText $Response)
  if (-not $Response.Json) { return }
  switch ([string]$Response.Json.code) {
    'CALLBACK_NOT_REGISTERED' {
      Write-Note '先登记回调地址：.\curl-smoke.ps1 -FixCallback http://127.0.0.1:5180/api/collect/measurement-exe'
    }
    'TASK_DUPLICATED' {
      Write-Note '任务号已存在，换一个 -TaskId，或等面板上这条任务结束。'
    }
    'DEVICE_TYPE_UNKNOWN' {
      Write-Note '设备类型不在 standard-params.json 里，检查 -Device。'
    }
    'PARAM_UNKNOWN' {
      Write-Note '采集项 code 不在该设备的标准参数里，检查 -Params。'
    }
    'PARAMS_EMPTY' {
      Write-Note 'params 为空：给 -Params 指定采集项。'
    }
  }
}

# ---------------------------------------------------------------- 日志轮询

function Wait-TaskOutcome {
  param([string]$Id, [int]$Seconds)

  $terminal = @('completed', 'failed', 'callback_failed', 'rejected')
  $deadline = (Get-Date).AddSeconds($Seconds)
  $start = Get-Date
  $lastBeat = Get-Date
  $seen = @{}

  Write-Host ("   等待 taskId={0} 的最终结果，最多 {1} 秒（Ctrl+C 可中断，任务不会丢）…" -f $Id, $Seconds) -ForegroundColor DarkGray

  while ((Get-Date) -lt $deadline) {
    $logs = Invoke-CurlRequest -Method GET -Path '/api/measurement/logs?limit=200' -TimeoutSec 5 -Quiet
    if ($logs.Status -ne 200) {
      Write-Warn ('读日志失败：' + (Get-ErrorText $logs))
      return 'unknown'
    }
    if ($logs.Json -and $logs.Json.logs) {
      foreach ($entry in $logs.Json.logs) {
        if ([string]$entry.taskId -ne $Id) { continue }
        $key = '{0}|{1}|{2}' -f $entry.time, $entry.outcome, $entry.message
        if ($seen.ContainsKey($key)) { continue }
        $seen[$key] = $true
        $line = '   [{0}] {1} {2}' -f $entry.outcome, $entry.time, $entry.message
        if ($entry.errorCode) { $line += ' (' + $entry.errorCode + ')' }
        Write-Host $line -ForegroundColor DarkGray
        if ($terminal -contains [string]$entry.outcome) { return [string]$entry.outcome }
      }
    }
    if (((Get-Date) - $lastBeat).TotalSeconds -ge 20) {
      Write-Host ("   …仍在等待（已等 {0:N0} 秒）" -f ((Get-Date) - $start).TotalSeconds) -ForegroundColor DarkGray
      $lastBeat = Get-Date
    }
    Start-Sleep -Milliseconds 1500
  }
  return 'pending'
}

function Show-Logs([int]$Limit) {
  $r = Invoke-CurlRequest -Method GET -Path ('/api/measurement/logs?limit=' + $Limit) -TimeoutSec 5 -Quiet
  if ($r.Status -ne 200 -or -not $r.Json) {
    Write-Warn ('读日志失败：' + (Get-ErrorText $r))
    return
  }
  Write-Host ("   最近 {0} 条（内存里共 {1} 条，上限 {2} 条，不含测量值和图片）：" -f $Limit, $r.Json.count, $r.Json.retainedMax) -ForegroundColor Gray
  foreach ($entry in $r.Json.logs) {
    $tid = ''
    if ($entry.taskId) { $tid = ' ' + $entry.taskId }
    $err = ''
    if ($entry.errorCode) { $err = ' ' + $entry.errorCode }
    Write-Host ("   {0} {1}{2}{3} {4}" -f $entry.time, $entry.outcome, $tid, $err, $entry.message) -ForegroundColor DarkGray
  }
}

# ---------------------------------------------------------------- 本地回环接收端

function Start-CallbackReceiver {
  $shared = [hashtable]::Synchronized(@{
    posts = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList))
    stop  = $false
  })
  $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port

  $runspace = [runspacefactory]::CreateRunspace()
  $runspace.Open()
  $powerShell = [powershell]::Create()
  $powerShell.Runspace = $runspace
  $runspace.SessionStateProxy.SetVariable('Listener', $listener)
  $runspace.SessionStateProxy.SetVariable('Shared', $shared)
  [void]$powerShell.AddScript(@'
while (-not $Shared.stop) {
  $client = $null
  try { $client = $Listener.AcceptTcpClient() } catch { break }
  try {
    $stream = $client.GetStream()
    $stream.ReadTimeout = 8000
    $header = ''
    $one = New-Object byte[] 1
    while ($header.Length -lt 200000) {
      $n = $stream.Read($one, 0, 1)
      if ($n -le 0) { break }
      $header += [char]$one[0]
      if ($header.EndsWith("`r`n`r`n")) { break }
    }
    $len = 0
    if ($header -match '(?i)Content-Length:\s*(\d+)') { $len = [int]$Matches[1] }
    $bodyBytes = New-Object byte[] ([Math]::Max($len, 0))
    $got = 0
    while ($got -lt $len) {
      $n = $stream.Read($bodyBytes, $got, $len - $got)
      if ($n -le 0) { break }
      $got += $n
    }
    [void]$Shared.posts.Add([Text.Encoding]::UTF8.GetString($bodyBytes, 0, $got))
    $resp = "HTTP/1.1 200 OK`r`nContent-Type: application/json; charset=utf-8`r`nContent-Length: 2`r`nConnection: close`r`n`r`nOK"
    $out = [Text.Encoding]::ASCII.GetBytes($resp)
    $stream.Write($out, 0, $out.Length)
    $stream.Flush()
  } catch {
  } finally {
    if ($client) { $client.Close() }
  }
}
'@)
  [void]$powerShell.BeginInvoke()

  return [pscustomobject]@{
    Shared     = $shared
    Listener   = $listener
    Runspace   = $runspace
    PowerShell = $powerShell
    Port       = $port
  }
}

function Stop-CallbackReceiver {
  if (-not $script:receiver) { return }
  try { $script:receiver.Shared.stop = $true } catch { }
  try { $script:receiver.Listener.Stop() } catch { }
  try { $script:receiver.PowerShell.Stop() } catch { }
  try { $script:receiver.PowerShell.Dispose() } catch { }
  try { $script:receiver.Runspace.Close() } catch { }
  try { $script:receiver.Runspace.Dispose() } catch { }
  $script:receiver = $null
}

function Wait-CallbackPost([int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  Write-Host ("   等待适配程序回调到本机接收端，最多 {0} 秒…" -f $Seconds) -ForegroundColor DarkGray
  while ((Get-Date) -lt $deadline) {
    if ($script:receiver -and $script:receiver.Shared.posts.Count -gt 0) {
      return [string]$script:receiver.Shared.posts[0]
    }
    Start-Sleep -Milliseconds 200
  }
  return $null
}

function Restore-Callback {
  if (-not $script:callbackChanged) { return }
  $url = $script:originalCallback
  if (-not $url) {
    Write-Warn '临时回调地址没有恢复（原来没有登记回调地址）。请到适配程序「设置 → 通用」里改成正式地址。'
    return
  }
  $r = Invoke-CurlRequest -Method PUT -Path '/api/measurement/callback' -JsonBody @{ callbackUrl = $url } -TimeoutSec 5 -Quiet
  if ($r.Status -eq 200) {
    Write-Note ('已恢复原回调地址：' + $url)
  } else {
    Write-Bad ('恢复回调地址失败，请手动改成 ' + $url)
  }
}

# ---------------------------------------------------------------- 回调内容

function Format-Value($Value) {
  if ($null -eq $Value) { return 'null' }
  if ($Value -is [string]) { return (Trim-Text $Value 60) }
  if ($Value -is [array]) { return ('数组 ' + @($Value).Count + ' 项') }
  if ($Value.fileName) { return ('文件 ' + [string]$Value.fileName) }
  return (Trim-Text (ConvertTo-Json -InputObject $Value -Depth 5 -Compress) 80)
}

function Show-CallbackPayload([string]$Raw, [string]$ExpectedTaskId) {
  $payload = $null
  try { $payload = $Raw | ConvertFrom-Json } catch { $payload = $null }

  if (-not $payload) {
    Write-Bad '收到的回调不是合法 JSON'
    Add-Result '回调内容' 'fail' '非 JSON'
    return $false
  }

  $status = [string]$payload.status
  $receivedTaskId = [string]$payload.taskId
  Write-Host '   回调报文：' -ForegroundColor Gray
  Write-Host ("     taskId     {0}" -f $receivedTaskId) -ForegroundColor DarkGray
  Write-Host ("     deviceType {0}" -f [string]$payload.deviceType) -ForegroundColor DarkGray
  Write-Host ("     status     {0}" -f $status) -ForegroundColor DarkGray
  Write-Host ("     completedAt {0}" -f [string]$payload.completedAt) -ForegroundColor DarkGray
  if ($payload.results) {
    foreach ($row in @($payload.results)) {
      $unit = ''
      if ($row.unit) { $unit = ' ' + [string]$row.unit }
      Write-Host ("     {0} = {1}{2}" -f [string]$row.code, (Format-Value $row.value), $unit) -ForegroundColor DarkGray
    }
  }
  if ($payload.error) {
    Write-Host ("     error      {0} {1}" -f [string]$payload.error.code, [string]$payload.error.message) -ForegroundColor DarkGray
  }

  $saved = Join-Path ([IO.Path]::GetTempPath()) ('measurement-callback-' + $ExpectedTaskId + '.json')
  try { [IO.File]::WriteAllText($saved, $Raw, $script:utf8) } catch { $saved = '' }
  if ($saved) { Write-Note ('完整报文已存到 ' + $saved) }

  if ($receivedTaskId -ne $ExpectedTaskId) {
    Write-Bad ('任务号不对：期望 {0}，收到 {1}' -f $ExpectedTaskId, $receivedTaskId)
    Add-Result '回调内容' 'fail' 'taskId 不一致'
    return $false
  }
  if ($status -ne 'completed') {
    Write-Bad ('回调 status 是 {0}，不是 completed' -f $status)
    Add-Result '回调内容' 'fail' ('status=' + $status)
    return $false
  }
  Write-Ok '回调内容正确，taskId 和 status 都对得上'
  Add-Result '回调内容' 'ok' 'taskId/status 校验通过'
  return $true
}

# ---------------------------------------------------------------- 主流程

function Get-WaitSeconds {
  if ($Wait -ge 0) { return $Wait }
  if ($Loopback) { return 120 }
  if ($Dispatch) { return 180 }
  return 0
}

function Invoke-SmokeTest {
  Write-Host ''
  Write-Host '测量适配程序 curl 冒烟测试' -ForegroundColor White
  Write-Host ("目标 {0}" -f $script:baseUrl) -ForegroundColor Gray
  Write-Host $script:curlVersion -ForegroundColor DarkGray
  Write-Host '默认只读；加 -Dispatch 下发测试任务，加 -Loopback 验证回调链路。' -ForegroundColor DarkGray

  # 1. 端口与健康检查
  Write-Step '1. 端口与健康检查'
  $health = Invoke-CurlRequest -Method GET -Path '/api/measurement/health' -TimeoutSec 3
  if ($health.Status -eq 0) {
    Show-ConnectFailure $health
    Add-Result '端口连通' 'fail' $health.Hint
    return 1
  }
  if ($health.Status -ne 200) {
    Show-ConnectAlternative $health
    Add-Result '端口连通' 'fail' ('HTTP ' + $health.Status)
    return 1
  }

  Add-Result '端口连通' 'ok' ('HTTP 200, ' + $script:baseUrl)
  $revision = ''
  if ($health.Json) { $revision = [string]$health.Json.standardRevision }
  if ($health.Json -and [string]$health.Json.status -eq 'ok') {
    Write-Ok ('健康检查 status=ok，standardRevision={0}' -f $revision)
    Add-Result '健康检查' 'ok' ('standardRevision=' + $revision)
  } else {
    Write-Bad ('健康检查返回异常：' + (Trim-Text $health.Body 200))
    Add-Result '健康检查' 'fail' (Trim-Text $health.Body 120)
    return 1
  }

  # 2. 回调地址
  Write-Step '2. 回调地址'
  $cb = Invoke-CurlRequest -Method GET -Path '/api/measurement/callback'
  $currentCallback = ''
  if ($cb.Status -eq 200 -and $cb.Json) { $currentCallback = [string]$cb.Json.callbackUrl }
  if ($currentCallback) {
    Write-Ok ('已登记：' + $currentCallback)
    Add-Result '回调地址' 'ok' $currentCallback
  } else {
    Write-Warn '尚未登记回调地址，任务会被拒绝（CALLBACK_NOT_REGISTERED）'
    Add-Result '回调地址' 'warn' '未登记'
  }

  if ($FixCallback) {
    $newUrl = $FixCallback.Trim()
    if ($newUrl -notmatch '^https?://') {
      Write-Bad '-FixCallback 必须以 http:// 或 https:// 开头'
      Add-Result '修改回调地址' 'fail' 'URL 不合法'
      return 1
    }
    Write-Step '2b. 修改回调地址'
    Write-Note ('原地址：' + $(if ($currentCallback) { $currentCallback } else { '(空)' }))
    $put = Invoke-CurlRequest -Method PUT -Path '/api/measurement/callback' -JsonBody @{ callbackUrl = $newUrl }
    if ($put.Status -eq 200 -and $put.Json -and [string]$put.Json.callbackUrl -eq $newUrl) {
      Write-Ok ('已改为：' + $newUrl)
      Add-Result '修改回调地址' 'ok' $newUrl
      foreach ($item in $script:results) {
        if ($item.Name -eq '回调地址') { $item.State = 'ok'; $item.Detail = $newUrl }
      }
    } else {
      Show-TaskError $put
      Add-Result '修改回调地址' 'fail' (Get-ErrorText $put)
      return 1
    }
  }

  # 3. 本地回环准备
  if ($Loopback) {
    Write-Step '3. 本地回环准备'
    $script:receiver = Start-CallbackReceiver
    $receiverUrl = 'http://127.0.0.1:{0}/api/measurement/result' -f $script:receiver.Port
    Write-Note ('临时接收端：' + $receiverUrl)
    Write-Note ('原回调地址：' + $(if ($currentCallback) { $currentCallback } else { '(空)' }))

    $put = Invoke-CurlRequest -Method PUT -Path '/api/measurement/callback' -JsonBody @{ callbackUrl = $receiverUrl }
    if ($put.Status -ne 200) {
      Write-Bad ('临时修改回调地址失败：' + (Get-ErrorText $put))
      Add-Result '回环准备' 'fail' '无法改回调地址'
      return 1
    }
    $script:originalCallback = $currentCallback
    $script:callbackChanged = ($currentCallback -ne $receiverUrl)
    Write-Ok '回调地址已临时指到本机接收端'
    Add-Result '回环准备' 'ok' $receiverUrl
  } else {
    Write-Step '3. 本地回环准备（跳过）'
    Write-Note '加 -Loopback 可在不依赖 BFF 的情况下验证回调链路。'
    Add-Result '回环准备' 'skip' '未加 -Loopback'
  }

  # 4. 下发测量任务
  $needDispatch = $Dispatch -or $Loopback
  if (-not $needDispatch) {
    Write-Step '4. 下发测量任务（跳过）'
    Write-Note '加 -Dispatch 下发一条测试任务；任务会出现在本机适配程序面板上。'
    Add-Result '任务下发' 'skip' '未加 -Dispatch'
  } else {
    Write-Step '4. 下发测量任务'
    if (-not $script:taskId) {
      $script:taskId = 'CURL-{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), (Get-Random -Minimum 100 -Maximum 999)
    }
    $codes = @(Get-TestCodes)
    if ($codes.Count -eq 0) {
      Write-Warn ('设备 {0} 没有默认采集项，params 会是空数组（用来验证错误码）' -f $Device)
    }
    $body = New-TestTaskBody -DeviceType $Device -Codes $codes -Id $script:taskId
    Write-Note ('taskId：' + $script:taskId)
    Write-Note ('deviceType：' + $Device + '   params：' + ($codes -join ', '))
    Write-Host ('   报文：' + (ConvertTo-Json -InputObject $body -Depth 10 -Compress)) -ForegroundColor DarkGray

    $create = Invoke-CurlRequest -Method POST -Path '/api/measurement/tasks' -JsonBody $body -TimeoutSec 10
    if ($create.Status -eq 200) {
      $acceptedAt = ''
      if ($create.Json) { $acceptedAt = [string]$create.Json.acceptedAt }
      Write-Ok ('已接受，acceptedAt=' + $acceptedAt)
      Add-Result '任务下发' 'ok' $script:taskId
    } else {
      Show-TaskError $create
      Add-Result '任务下发' 'fail' (Get-ErrorText $create)
      return 1
    }
  }

  # 5. 等结果 / 校验回调
  Write-Step '5. 等结果 / 校验回调'
  $waitSeconds = Get-WaitSeconds
  $callbackOk = $false

  if ($script:taskId -and $waitSeconds -gt 0 -and -not $Loopback) {
    $outcome = Wait-TaskOutcome -Id $script:taskId -Seconds $waitSeconds
    switch ($outcome) {
      'completed' {
        Write-Ok '回调已送达（status=completed），BFF 那边应该收到结果了'
        Add-Result '回调送达' 'ok' 'completed'
      }
      'failed' {
        Write-Warn '任务失败，但失败结果已经回调（status=failed）'
        Add-Result '回调送达' 'ok' 'failed（失败结果也已回调）'
      }
      'callback_failed' {
        Write-Bad '回调没有送达：适配程序提交了，但 BFF 没收到'
        Write-Note '检查回调地址能不能从这台工位机访问、BFF 是否在跑、防火墙。'
        Add-Result '回调送达' 'fail' 'CALLBACK_FAILED'
      }
      'rejected' {
        Write-Bad '任务被拒绝，见上面的日志'
        Add-Result '回调送达' 'fail' 'rejected'
      }
      default {
        Write-Warn ('{0} 秒内没有等到提交结果，任务还留在面板上' -f $waitSeconds)
        Write-Note ('稍后再查：.\curl-smoke.ps1 -TaskId ' + $script:taskId + ' -Wait 60')
        Add-Result '回调送达' 'warn' 'pending'
      }
    }
  } elseif ($Loopback) {
    # 有 AUTOTEST 就自动模拟采集并提交；没有就让操作员在面板上点。
    $autoDone = $false
    $info = Invoke-CurlRequest -Method GET -Path ('/api/measurement/test/task?taskId=' + [uri]::EscapeDataString($script:taskId)) -TimeoutSec 5 -Quiet
    if ($info.Status -eq 200 -and $info.Json) {
      $autoDone = $true
      foreach ($item in @($info.Json.items)) {
        if ($item.collected) { continue }
        $collect = Invoke-CurlRequest -Method POST -Path '/api/measurement/test/collect' -JsonBody @{ taskId = $script:taskId; code = [string]$item.code } -TimeoutSec 10 -Quiet
        if ($collect.Status -eq 200) {
          Write-Ok ('模拟采集 ' + [string]$item.code)
        } else {
          Write-Warn ('模拟采集 ' + [string]$item.code + ' 失败：' + (Get-ErrorText $collect))
          Write-Note '需要在设置里启用开发模拟采集，或用 MEASUREMENT_MOCK_COLLECT=1 启动。'
          $autoDone = $false
          break
        }
      }
      if ($autoDone) {
        $submit = Invoke-CurlRequest -Method POST -Path '/api/measurement/test/submit' -JsonBody @{ taskId = $script:taskId } -TimeoutSec 15 -Quiet
        if ($submit.Status -eq 200 -and $submit.Json -and $submit.Json.delivered) {
          Write-Ok '已提交，适配程序报告 delivered=true'
        } else {
          Write-Warn ('提交了但回调没送达：' + (Get-ErrorText $submit))
          $autoDone = $false
        }
      }
    } else {
      Write-Note '本实例没开 MEASUREMENT_AUTOTEST，无法自动模拟采集。'
    }

    if (-not $autoDone) {
      Write-Host ''
      Write-Host ('   请到本机适配程序面板上完成这条任务（taskId={0}），然后点「提交测量」。' -f $script:taskId) -ForegroundColor Yellow
      Write-Note '数值项可以先点「模拟数据」再提交（需要设置里启用开发模拟采集）。'
    }

    $raw = Wait-CallbackPost -Seconds $waitSeconds
    if ($raw) {
      Write-Host ''
      Write-Host '   收到回调：' -ForegroundColor Green
      $callbackOk = Show-CallbackPayload -Raw $raw -ExpectedTaskId $script:taskId
    } else {
      Write-Bad ('{0} 秒内没有收到回调' -f $waitSeconds)
      Write-Note '面板是不是还没提交？或者任务被覆盖模式下一条任务替换了；也可能是回调被防火墙挡了。'
      Add-Result '回调内容' 'fail' '没有收到回调'
    }
    if ($callbackOk) { Add-Result '回调送达' 'ok' '收到 POST 并校验通过' }
  } else {
    if ($script:taskId) {
      Write-Note ('按 -Wait {0} 不等待；稍后查：.\curl-smoke.ps1 -TaskId {1} -Wait 60' -f $waitSeconds, $script:taskId)
    } elseif ($waitSeconds -gt 0) {
      Write-Note '没有可等的任务：加 -Dispatch 下发一条，或用 -TaskId 指定已有任务。'
    } else {
      Write-Note '没指定要等的任务：加 -Dispatch 下发一条，或 -TaskId 指定已有任务再配 -Wait。'
    }
    Add-Result '回调送达' 'skip' '未等待'
  }

  Write-Host ''
  Write-Host '   适配程序内存日志：' -ForegroundColor Gray
  Show-Logs -Limit 10

  return 0
}

# ---------------------------------------------------------------- 入口

$curlCommand = Get-Command curl.exe -ErrorAction SilentlyContinue
if (-not $curlCommand) {
  Write-Host '找不到 curl.exe。Windows 10 1803 及以上系统自带；Win7 需要先装 curl（或用 Git for Windows 里的 curl.exe 并加入 PATH）。' -ForegroundColor Red
  exit 1
}
$script:curlVersion = ((& curl.exe --version 2>$null) -join ' ').Trim()

if ($Port -lt 1 -or $Port -gt 65535) {
  Write-Host ('-Port 必须是 1 到 65535，当前是 {0}' -f $Port) -ForegroundColor Red
  exit 1
}
if ($Loopback -and $FixCallback) {
  Write-Host '-Loopback 和 -FixCallback 不能同时用：回环测试会临时改回调地址，结束后自动恢复。' -ForegroundColor Red
  exit 1
}
if ($Loopback -and $Target -notmatch '^(127\.0\.0\.1|localhost|::1)$') {
  Write-Host '-Loopback 只能对本机（127.0.0.1）使用：接收端起在本机，远程工位机访问不到。' -ForegroundColor Red
  Write-Host '要测远程工位机，直接用 -Dispatch 或 -TaskId -Wait 看日志。' -ForegroundColor Red
  exit 1
}

Import-StandardParams

$script:exitCode = 0
try {
  $script:exitCode = Invoke-SmokeTest
} finally {
  Restore-Callback
  Stop-CallbackReceiver
  if (Test-Path -LiteralPath $script:respFile) {
    Remove-Item -LiteralPath $script:respFile -Force -ErrorAction SilentlyContinue
  }
}

# 结果汇总
Write-Host ''
Write-Host '== 结果 ==' -ForegroundColor Cyan
foreach ($item in $script:results) {
  $mark = '[--]'
  $color = 'DarkGray'
  switch ($item.State) {
    'ok' { $mark = '[OK]'; $color = 'Green' }
    'warn' { $mark = '[!]'; $color = 'Yellow' }
    'fail' { $mark = '[FAIL]'; $color = 'Red' }
  }
  Write-Host ("   {0,-6} {1}" -f $mark, $item.Name) -ForegroundColor $color -NoNewline
  if ($item.Detail) { Write-Host ("  " + $item.Detail) -ForegroundColor DarkGray } else { Write-Host '' }
}

Write-Host ''
if ($script:failures -gt 0) {
  Write-Host ("结论：有 {0} 项失败，见上面的 [FAIL]。" -f $script:failures) -ForegroundColor Red
} else {
  Write-Host '结论：全部通过。' -ForegroundColor Green
}
if (-not $script:taskId -and $script:failures -eq 0) {
  Write-Host '下一步：.\curl-smoke.ps1 -Dispatch   下发一条任务看面板和回调' -ForegroundColor Gray
  Write-Host '        .\curl-smoke.ps1 -Loopback   不依赖 BFF，验证回调链路' -ForegroundColor Gray
}

exit $script:exitCode
