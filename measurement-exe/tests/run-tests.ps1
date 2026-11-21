$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$candidates = @(
  (Join-Path $root 'build\Release\measurement-adapter.exe'),
  (Join-Path $root 'build\measurement-adapter.exe')
)
$script:exe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $script:exe) {
  Write-Output 'FAIL measurement-adapter.exe not found'
  exit 1
}

$script:proc = $null
$script:listener = $null
$script:shared = $null
$script:listenerPs = $null
$script:listenerRs = $null
$script:callbackUrl = $null
$script:andonListener = $null
$script:andonShared = $null
$script:andonPs = $null
$script:andonRs = $null
$script:andonUrl = $null
$script:modbusListener = $null
$script:modbusShared = $null
$script:modbusPs = $null
$script:modbusRs = $null
$script:modbusPort = 0

function Stop-Adapter {
  Get-Process -Name 'measurement-adapter' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Milliseconds 400
}

function Stop-Callback {
  if ($script:shared) { $script:shared.stop = $true }
  if ($script:listener) {
    try { $script:listener.Stop() } catch {}
  }
  if ($script:listenerPs) {
    try { $script:listenerPs.Stop() | Out-Null } catch {}
    try { $script:listenerPs.Dispose() } catch {}
  }
  if ($script:listenerRs) {
    try { $script:listenerRs.Close() } catch {}
    try { $script:listenerRs.Dispose() } catch {}
  }
  $script:listener = $null
  $script:shared = $null
  $script:listenerPs = $null
  $script:listenerRs = $null
}

function Stop-AndonServer {
  if ($script:andonShared) { $script:andonShared.stop = $true }
  if ($script:andonListener) {
    try { $script:andonListener.Stop() } catch {}
  }
  if ($script:andonPs) {
    try { $script:andonPs.Stop() | Out-Null } catch {}
    try { $script:andonPs.Dispose() } catch {}
  }
  if ($script:andonRs) {
    try { $script:andonRs.Close() } catch {}
    try { $script:andonRs.Dispose() } catch {}
  }
  $script:andonListener = $null
  $script:andonShared = $null
  $script:andonPs = $null
  $script:andonRs = $null
}

function Stop-ModbusServer {
  if ($script:modbusShared) { $script:modbusShared.stop = $true }
  if ($script:modbusListener) {
    try { $script:modbusListener.Stop() } catch {}
  }
  if ($script:modbusPs) {
    try { $script:modbusPs.Stop() | Out-Null } catch {}
    try { $script:modbusPs.Dispose() } catch {}
  }
  if ($script:modbusRs) {
    try { $script:modbusRs.Close() } catch {}
  }
  $script:modbusListener = $null
  $script:modbusShared = $null
  $script:modbusPs = $null
  $script:modbusRs = $null
}

# 假的 Modbus TCP 从站：按请求的起始地址和数量返回 Shared.registers 里的寄存器。
function Start-ModbusServer([int[]]$Registers) {
  Stop-ModbusServer
  $script:modbusShared = [hashtable]::Synchronized(@{
    stop = $false
    requests = 0
    registers = $Registers
  })
  $script:modbusListener = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, 0)
  $script:modbusListener.Start()
  $script:modbusPort = [int]$script:modbusListener.LocalEndpoint.Port
  $script:modbusRs = [runspacefactory]::CreateRunspace()
  $script:modbusRs.Open()
  $script:modbusPs = [powershell]::Create()
  $script:modbusPs.Runspace = $script:modbusRs
  $script:modbusRs.SessionStateProxy.SetVariable('Listener', $script:modbusListener)
  $script:modbusRs.SessionStateProxy.SetVariable('Shared', $script:modbusShared)
  [void]$script:modbusPs.AddScript(@'
while (-not $Shared.stop) {
  $client = $null
  try {
    $client = $Listener.AcceptTcpClient()
  } catch {
    break
  }
  try {
    $stream = $client.GetStream()
    $buf = New-Object byte[] 12
    while (-not $Shared.stop) {
      $read = 0
      while ($read -lt 12) {
        $n = $stream.Read($buf, $read, 12 - $read)
        if ($n -le 0) { throw 'closed' }
        $read += $n
      }
      $Shared.requests = [int]$Shared.requests + 1
      $start = ([int]$buf[8] * 256) + [int]$buf[9]
      $count = ([int]$buf[10] * 256) + [int]$buf[11]
      $regs = $Shared.registers
      $resp = New-Object System.Collections.Generic.List[byte]
      $resp.Add($buf[0]); $resp.Add($buf[1]); $resp.Add(0); $resp.Add(0)
      $len = 3 + $count * 2
      $resp.Add([byte](($len -shr 8) -band 0xFF))
      $resp.Add([byte]($len -band 0xFF))
      $resp.Add($buf[6])
      $resp.Add($buf[7])
      $resp.Add([byte](($count * 2) -band 0xFF))
      for ($i = 0; $i -lt $count; $i++) {
        $idx = $start + $i
        $v = 0
        if ($idx -lt $regs.Count) { $v = [int]$regs[$idx] }
        $resp.Add([byte](($v -shr 8) -band 0xFF))
        $resp.Add([byte]($v -band 0xFF))
      }
      $arr = $resp.ToArray()
      $stream.Write($arr, 0, $arr.Length)
      $stream.Flush()
    }
  } catch {
  } finally {
    if ($client) { $client.Close() }
  }
}
'@)
  [void]$script:modbusPs.BeginInvoke()
}

# float32 -> 两个大端寄存器（ABCD 顺序）
function Get-FloatRegisters([single]$Value) {
  $bytes = [BitConverter]::GetBytes($Value)
  [Array]::Reverse($bytes)
  $hi = (([int]$bytes[0]) * 256) + [int]$bytes[1]
  $lo = (([int]$bytes[2]) * 256) + [int]$bytes[3]
  return @($hi, $lo)
}

function Fail([string]$detail) {
  Write-Output "FAIL $detail"
  exit 1
}

function Start-CallbackListener {
  Stop-Callback
  $script:shared = [hashtable]::Synchronized(@{
    status = 200
    stop = $false
    posts = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList))
  })
  $script:listener = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, 0)
  $script:listener.Start()
  $port = $script:listener.LocalEndpoint.Port
  $script:callbackUrl = "http://127.0.0.1:$port/api/measurement/result"
  $script:listenerRs = [runspacefactory]::CreateRunspace()
  $script:listenerRs.Open()
  $script:listenerPs = [powershell]::Create()
  $script:listenerPs.Runspace = $script:listenerRs
  $script:listenerRs.SessionStateProxy.SetVariable('Listener', $script:listener)
  $script:listenerRs.SessionStateProxy.SetVariable('Shared', $script:shared)
  [void]$script:listenerPs.AddScript(@'
while (-not $Shared.stop) {
  $client = $null
  try {
    $client = $Listener.AcceptTcpClient()
  } catch {
    break
  }
  try {
    $stream = $client.GetStream()
    $stream.ReadTimeout = 8000
    $header = ''
    $one = New-Object byte[] 1
    while ($header.Length -lt 1000000) {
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
    $body = [Text.Encoding]::UTF8.GetString($bodyBytes, 0, $got)
    [void]$Shared.posts.Add($body)
    $status = 200
    try { $status = [int]$Shared.status } catch { $status = 200 }
    $reason = 'OK'
    if ($status -lt 200 -or $status -ge 300) { $reason = 'ERR' }
    $resp = "HTTP/1.1 $status $reason`r`nContent-Length: 0`r`nConnection: close`r`n`r`n"
    $out = [Text.Encoding]::ASCII.GetBytes($resp)
    $stream.Write($out, 0, $out.Length)
    $stream.Flush()
  } catch {
  } finally {
    if ($client) { $client.Close() }
  }
}
'@)
  [void]$script:listenerPs.BeginInvoke()
}

function Start-AndonServer {
  Stop-AndonServer
  $script:andonShared = [hashtable]::Synchronized(@{
    status = 200
    body = '{"status":"green","message":"运行中"}'
    stop = $false
    hits = 0
  })
  $script:andonListener = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, 0)
  $script:andonListener.Start()
  $port = $script:andonListener.LocalEndpoint.Port
  $script:andonUrl = "http://127.0.0.1:$port/api/andon/status"
  $script:andonRs = [runspacefactory]::CreateRunspace()
  $script:andonRs.Open()
  $script:andonPs = [powershell]::Create()
  $script:andonPs.Runspace = $script:andonRs
  $script:andonRs.SessionStateProxy.SetVariable('Listener', $script:andonListener)
  $script:andonRs.SessionStateProxy.SetVariable('Shared', $script:andonShared)
  [void]$script:andonPs.AddScript(@'
while (-not $Shared.stop) {
  $client = $null
  try {
    $client = $Listener.AcceptTcpClient()
  } catch {
    break
  }
  try {
    $stream = $client.GetStream()
    $stream.ReadTimeout = 5000
    $header = ''
    $one = New-Object byte[] 1
    while ($header.Length -lt 100000) {
      $n = $stream.Read($one, 0, 1)
      if ($n -le 0) { break }
      $header += [char]$one[0]
      if ($header.EndsWith("`r`n`r`n")) { break }
    }
    $Shared.hits = [int]$Shared.hits + 1
    $status = [int]$Shared.status
    $reason = 'OK'
    if ($status -lt 200 -or $status -ge 300) { $reason = 'ERR' }
    $bodyBytes = [Text.Encoding]::UTF8.GetBytes([string]$Shared.body)
    $head = "HTTP/1.1 $status $reason`r`nContent-Type: application/json; charset=utf-8`r`nContent-Length: $($bodyBytes.Length)`r`nConnection: close`r`n`r`n"
    $out = [Text.Encoding]::ASCII.GetBytes($head)
    $stream.Write($out, 0, $out.Length)
    $stream.Write($bodyBytes, 0, $bodyBytes.Length)
    $stream.Flush()
  } catch {
  } finally {
    if ($client) { $client.Close() }
  }
}
'@)
  [void]$script:andonPs.BeginInvoke()
}

function Clear-Posts {
  if ($script:shared) { $script:shared.posts.Clear() }
}

function Start-Adapter([int]$TimeoutSeconds, [int]$RetryMs, [bool]$Autotest, [string]$ProcessMode = '') {
  Stop-Adapter
  $dir = Split-Path -Parent $script:exe
  Remove-Item (Join-Path $dir 'callback.json') -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $dir 'config.json') -Force -ErrorAction SilentlyContinue
  if ($Autotest) { $env:MEASUREMENT_AUTOTEST = '1' }
  else { Remove-Item Env:MEASUREMENT_AUTOTEST -ErrorAction SilentlyContinue }
  $env:MEASUREMENT_ENDOSCOPE = '0'
  $env:MEASUREMENT_ANDON_DEVICE = '0'
  $env:MEASUREMENT_CAMERA = '0'
  if ($ProcessMode) { $env:MEASUREMENT_PROCESS_MODE = $ProcessMode }
  else { Remove-Item Env:MEASUREMENT_PROCESS_MODE -ErrorAction SilentlyContinue }
  $env:MEASUREMENT_CONFIRM_TIMEOUT_SECONDS = "$TimeoutSeconds"
  $env:MEASUREMENT_CALLBACK_RETRY_MS = "$RetryMs"
  $env:MEASUREMENT_PORT = '3133'
  $env:MEASUREMENT_MOCK_COLLECT = '1'
  $script:proc = Start-Process -FilePath $script:exe -WorkingDirectory $dir -PassThru
  $deadline = (Get-Date).AddSeconds(20)
  do {
    try {
      $req = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:3133/api/measurement/health')
      $req.Method = 'GET'
      $req.Timeout = 1000
      $resp = $req.GetResponse()
      $code = [int]$resp.StatusCode
      $resp.Close()
      if ($code -eq 200) { return }
    } catch {
      Start-Sleep -Milliseconds 200
    }
  } while ((Get-Date) -lt $deadline)
  Fail 'adapter did not become healthy'
}

function Invoke-Api([string]$Method, [string]$Path, [string]$JsonBody) {
  $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:3133$Path")
  $req.Method = $Method
  $req.Timeout = 30000
  if ($Method -ne 'GET') {
    $req.ContentType = 'application/json; charset=utf-8'
    $bytes = [Text.Encoding]::UTF8.GetBytes($(if ($JsonBody) { $JsonBody } else { '' }))
    $req.ContentLength = $bytes.Length
    $stream = $req.GetRequestStream()
    if ($bytes.Length -gt 0) { $stream.Write($bytes, 0, $bytes.Length) }
    $stream.Close()
  }
  try {
    $resp = $req.GetResponse()
    $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
    $text = $reader.ReadToEnd()
    $code = [int]$resp.StatusCode
    $resp.Close()
    return @{ Status = $code; Body = $text }
  } catch [System.Net.WebException] {
    $resp = $_.Exception.Response
    if (-not $resp) { Fail "$Method $Path exception $($_.Exception.Message)" }
    $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
    $text = $reader.ReadToEnd()
    $code = [int]$resp.StatusCode
    return @{ Status = $code; Body = $text }
  }
}

function Assert-Status([hashtable]$Response, [int]$Status, [string]$Detail) {
  if ($Response.Status -ne $Status) {
    Fail "$Detail expected HTTP $Status got $($Response.Status) body $($Response.Body)"
  }
}

function Assert-Code([hashtable]$Response, [int]$Status, [string]$Code, [string]$Detail) {
  Assert-Status $Response $Status $Detail
  $parsed = $null
  try { $parsed = $Response.Body | ConvertFrom-Json } catch { Fail "$Detail body is not JSON $($Response.Body)" }
  if ($parsed.code -ne $Code) {
    Fail "$Detail expected code $Code got $($parsed.code) body $($Response.Body)"
  }
}

function Wait-PostCount([int]$Count, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if ($script:shared.posts.Count -ge $Count) { return $true }
    Start-Sleep -Milliseconds 100
  }
  return $false
}

try {
  Write-Output 'CASE autotest routes hidden'
  Start-Adapter -TimeoutSeconds 1800 -RetryMs 0 -Autotest $false
  $health = Invoke-Api 'GET' '/api/measurement/health' $null
  Assert-Status $health 200 'health'
  $healthJson = $health.Body | ConvertFrom-Json
  if ($healthJson.status -ne 'ok' -or $healthJson.standardRevision -ne '2026-11-21') {
    Fail "health body $($health.Body)"
  }
  $before = Invoke-Api 'GET' '/api/measurement/logs' $null
  $health2 = Invoke-Api 'GET' '/api/measurement/health' $null
  $after = Invoke-Api 'GET' '/api/measurement/logs' $null
  Assert-Status $health2 200 'health again'
  $beforeCount = ($before.Body | ConvertFrom-Json).count
  $afterCount = ($after.Body | ConvertFrom-Json).count
  if ($beforeCount -ne $afterCount) { Fail "health wrote a log before=$beforeCount after=$afterCount" }
  $hidden = Invoke-Api 'POST' '/api/measurement/test/collect' '{"taskId":"x","code":"y"}'
  Assert-Status $hidden 404 'test route without autotest'
  $hiddenEndo = Invoke-Api 'POST' '/api/measurement/test/endoscope/event' '{"name":"camera-test.png"}'
  Assert-Status $hiddenEndo 404 'endoscope test route without autotest'
  Write-Output 'OK hidden test route and health'

  Write-Output 'CASE validation and submit'
  Start-CallbackListener
  Start-Adapter -TimeoutSeconds 1800 -RetryMs 0 -Autotest $true
  $noCb = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"t-nocb","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'
  Assert-Code $noCb 400 'CALLBACK_NOT_REGISTERED' 'missing callback'
  $emptyCb = Invoke-Api 'PUT' '/api/measurement/callback' '{"callbackUrl":""}'
  Assert-Code $emptyCb 400 'CALLBACK_URL_EMPTY' 'empty callback'
  $missingCb = Invoke-Api 'PUT' '/api/measurement/callback' '{}'
  Assert-Code $missingCb 400 'CALLBACK_URL_EMPTY' 'missing callback field'
  $put = Invoke-Api 'PUT' '/api/measurement/callback' (@{ callbackUrl = $script:callbackUrl } | ConvertTo-Json -Compress)
  Assert-Status $put 200 'register callback'
  $got = Invoke-Api 'GET' '/api/measurement/callback' $null
  Assert-Status $got 200 'read callback'
  $gotJson = $got.Body | ConvertFrom-Json
  if ($gotJson.callbackUrl -ne $script:callbackUrl) { Fail "callback url mismatch $($got.Body)" }

  $cases = @(
    @{ Body = '{"deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'; Code = 'TASK_ID_EMPTY'; Name = 'missing taskId' },
    @{ Body = '{"taskId":"","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'; Code = 'TASK_ID_EMPTY'; Name = 'empty taskId' },
    @{ Body = '{"taskId":"t-unknown-device","deviceType":"not_a_device","params":[{"code":"inner_diameter"}]}'; Code = 'DEVICE_TYPE_UNKNOWN'; Name = 'unknown device' },
    @{ Body = '{"taskId":"t-empty-params","deviceType":"handheld_cmm","params":[]}'; Code = 'PARAMS_EMPTY'; Name = 'empty params' },
    @{ Body = '{"taskId":"t-unknown-code","deviceType":"handheld_cmm","params":[{"code":"not_a_param"}]}'; Code = 'PARAM_UNKNOWN'; Name = 'unknown code' },
    @{ Body = '{"taskId":"t-dup-code","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"},{"code":"inner_diameter"}]}'; Code = 'PARAM_DUPLICATED'; Name = 'duplicate code' }
  )
  foreach ($case in $cases) {
    $resp = Invoke-Api 'POST' '/api/measurement/tasks' $case.Body
    Assert-Code $resp 400 $case.Code $case.Name
  }

  $taskBody = @{
    taskId = 'task-cmm-1'
    deviceType = 'handheld_cmm'
    params = @(
      @{ code = 'inner_diameter'; requirement = @{ nominal = 50.0; upper = 0.02; lower = -0.02 } },
      @{ code = 'roundness'; requirement = @{ upper = 0.015 } },
      @{ code = 'cylindricity'; requirement = @{ upper = 0.02 } }
    )
    context = @{ bizRef = 'L5-142.1.1' }
  } | ConvertTo-Json -Compress -Depth 6
  $accepted = Invoke-Api 'POST' '/api/measurement/tasks' $taskBody
  Assert-Status $accepted 200 'accept cmm'
  $acceptedJson = $accepted.Body | ConvertFrom-Json
  if ($acceptedJson.taskId -ne 'task-cmm-1' -or $acceptedJson.deviceType -ne 'handheld_cmm') {
    Fail "accept echo $($accepted.Body)"
  }

  $busy = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-cmm-2","deviceType":"handheld_cmm","params":[{"code":"length"}]}'
  Assert-Code $busy 400 'PARAM_UNKNOWN' 'micrometer code on cmm'
  $dup = Invoke-Api 'POST' '/api/measurement/tasks' $taskBody
  Assert-Code $dup 409 'TASK_DUPLICATED' 'duplicate task id'

  $limitDefault = Invoke-Api 'GET' '/api/measurement/logs' $null
  Assert-Status $limitDefault 200 'logs default'
  $limitDefaultJson = $limitDefault.Body | ConvertFrom-Json
  if ($limitDefaultJson.limit -ne 100 -or $limitDefaultJson.retainedMax -ne 1000) {
    Fail "default limit body $($limitDefault.Body)"
  }
  foreach ($badLimit in @('0', '1001', 'abc', '1.5')) {
    $limitResp = Invoke-Api 'GET' "/api/measurement/logs?limit=$badLimit" $null
    Assert-Code $limitResp 400 'LIMIT_OUT_OF_RANGE' "limit $badLimit"
  }
  $limit200 = Invoke-Api 'GET' '/api/measurement/logs?limit=200' $null
  Assert-Status $limit200 200 'limit 200'
  if (($limit200.Body | ConvertFrom-Json).limit -ne 200) { Fail "limit 200 body $($limit200.Body)" }

  foreach ($code in @('inner_diameter', 'roundness', 'cylindricity')) {
    $collect = Invoke-Api 'POST' '/api/measurement/test/collect' (@{ taskId = 'task-cmm-1'; code = $code } | ConvertTo-Json -Compress)
    Assert-Status $collect 200 "collect $code"
  }
  $view = Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-cmm-1' $null
  Assert-Status $view 200 'view after collect'
  $viewJson = $view.Body | ConvertFrom-Json
  if ($viewJson.items.Count -ne 3) { Fail "expected 3 items $($view.Body)" }
  foreach ($item in $viewJson.items) {
    if (-not $item.collected) { Fail "item not collected $($item.code)" }
  }
  $roundnessBefore = $viewJson.items[1].value
  $cylindricityBefore = $viewJson.items[2].value
  $innerBefore = $viewJson.items[0].value
  $retest = Invoke-Api 'POST' '/api/measurement/test/retest' '{"taskId":"task-cmm-1","code":"inner_diameter"}'
  Assert-Status $retest 200 'retest inner'
  $view2 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-cmm-1' $null).Body | ConvertFrom-Json
  if ($view2.items[0].value -eq $innerBefore) { Fail 'retest did not change inner_diameter' }
  if ($view2.items[1].value -ne $roundnessBefore) { Fail 'retest changed roundness' }
  if ($view2.items[2].value -ne $cylindricityBefore) { Fail 'retest changed cylindricity' }

  $clear = Invoke-Api 'POST' '/api/measurement/test/clear' '{"taskId":"task-cmm-1"}'
  Assert-Status $clear 200 'clear all'
  $view3 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-cmm-1' $null).Body | ConvertFrom-Json
  foreach ($item in $view3.items) {
    if ($item.collected) { Fail "cleared item still collected $($item.code)" }
  }

  Clear-Posts
  foreach ($code in @('inner_diameter', 'roundness', 'cylindricity')) {
    $collect = Invoke-Api 'POST' '/api/measurement/test/collect' (@{ taskId = 'task-cmm-1'; code = $code } | ConvertTo-Json -Compress)
    Assert-Status $collect 200 "recollect $code"
  }
  $submit = Invoke-Api 'POST' '/api/measurement/test/submit' '{"taskId":"task-cmm-1"}'
  Assert-Status $submit 200 'submit cmm'
  if (-not (Wait-PostCount 1 5)) { Fail 'callback was not received' }
  $rawPosts = @($script:shared.posts)
  $cmmRaw = $null
  foreach ($post in $rawPosts) {
    $parsedPost = $post | ConvertFrom-Json
    if ($parsedPost.taskId -eq 'task-cmm-1') { $cmmRaw = $post; break }
  }
  if (-not $cmmRaw) { Fail "no callback for task-cmm-1 posts=$($rawPosts -join ' || ')" }
  $cmm = $cmmRaw | ConvertFrom-Json
  if ($cmm.status -ne 'completed') { Fail "status $($cmm.status)" }
  if ($cmm.standardRevision -ne '2026-11-21') { Fail 'standardRevision' }
  if ($cmm.deviceType -ne 'handheld_cmm') { Fail 'deviceType callback' }
  if ($cmm.context.bizRef -ne 'L5-142.1.1') { Fail "context $($cmmRaw)" }
  if ($null -ne $cmm.error) { Fail "error should be null $($cmmRaw)" }
  if ($cmm.results.Count -ne 3) { Fail "results length $($cmm.results.Count)" }
  if ($cmm.results[0].code -ne 'inner_diameter' -or $cmm.results[1].code -ne 'roundness' -or $cmm.results[2].code -ne 'cylindricity') {
    Fail "result order $($cmmRaw)"
  }
  if ($cmm.results[0].name -ne '内径' -or $cmm.results[0].valueType -ne 'number' -or $cmm.results[0].unit -ne 'mm') {
    Fail "inner fields $($cmmRaw)"
  }
  if ([math]::Abs($cmm.results[0].requirement.nominal - 50.0) -gt 0.0001) { Fail 'nominal not preserved' }
  if ([math]::Abs($cmm.results[0].requirement.lower - (-0.02)) -gt 0.0001) { Fail 'lower not preserved' }
  if ([math]::Abs($cmm.results[1].requirement.upper - 0.015) -gt 0.0001) { Fail 'roundness requirement' }

  $gone = Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-cmm-1' $null
  Assert-Status $gone 404 'task removed after callback'
  $again = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-cmm-4","deviceType":"handheld_cmm","params":[{"code":"coaxiality"}]}'
  Assert-Status $again 200 'device free after callback'

  Clear-Posts
  $imageTask = '{"taskId":"task-endo-1","deviceType":"endoscope","params":[{"code":"snapshot"}]}'
  $imageAccept = Invoke-Api 'POST' '/api/measurement/tasks' $imageTask
  Assert-Status $imageAccept 200 'accept endoscope'
  $imageCollect = Invoke-Api 'POST' '/api/measurement/test/collect' '{"taskId":"task-endo-1","code":"snapshot"}'
  Assert-Status $imageCollect 200 'collect snapshot'
  $imageSubmit = Invoke-Api 'POST' '/api/measurement/test/submit' '{"taskId":"task-endo-1"}'
  Assert-Status $imageSubmit 200 'submit endoscope'
  if (-not (Wait-PostCount 1 5)) { Fail 'image callback missing' }
  $imageRaw = $null
  foreach ($post in @($script:shared.posts)) {
    $parsedPost = $post | ConvertFrom-Json
    if ($parsedPost.taskId -eq 'task-endo-1') { $imageRaw = $post; break }
  }
  if (-not $imageRaw) { Fail 'image callback body missing' }
  if ($imageRaw -notmatch '"value"\s*:\s*\[') { Fail "image value is not an array $imageRaw" }
  if ($imageRaw -notmatch '"mimeType"\s*:\s*"image/jpeg"') { Fail 'mimeType missing' }
  if ($imageRaw -notmatch '"fileName"') { Fail 'fileName missing' }
  if ($imageRaw -notmatch '"contentBase64"\s*:\s*"/9j/') { Fail 'contentBase64 missing' }
  if ($imageRaw -match 'data:') { Fail 'contentBase64 has a data prefix' }

  $logs = Invoke-Api 'GET' '/api/measurement/logs?limit=1000' $null
  Assert-Status $logs 200 'logs after success'
  if ($logs.Body -match 'contentBase64' -or $logs.Body -match '/9j/' -or $logs.Body -match '"value"') {
    Fail "logs contain measurement values $($logs.Body)"
  }
  $logJson = $logs.Body | ConvertFrom-Json
  $sawAccepted = $false
  $sawCompleted = $false
  foreach ($row in @($logJson.logs)) {
    if ($row.taskId -eq 'task-cmm-1' -and $row.outcome -eq 'accepted') { $sawAccepted = $true }
    if ($row.taskId -eq 'task-cmm-1' -and $row.outcome -eq 'completed') { $sawCompleted = $true }
  }
  if (-not $sawAccepted -or -not $sawCompleted) { Fail "missing accepted/completed logs $($logs.Body)" }
  $logFile = Join-Path (Split-Path -Parent $script:exe) 'measurement-adapter.log'
  if (-not (Test-Path $logFile)) { Fail 'log file missing' }
  $logText = [IO.File]::ReadAllText($logFile)
  if ($logText -notmatch 'task-cmm-1') { Fail 'log file missing task' }
  if ($logText -match 'contentBase64' -or $logText -match '/9j/') { Fail 'log file contains measurement image' }
  Write-Output 'OK validation collect retest clear submit image logs'

  Write-Output 'CASE endoscope status and auto attach'
  $endoStatus = Invoke-Api 'GET' '/api/measurement/endoscope' $null
  Assert-Status $endoStatus 200 'endoscope status'
  $endoJson = $endoStatus.Body | ConvertFrom-Json
  if (-not $endoJson.monitor.downloadDir) { Fail 'endoscope downloadDir missing' }
  if (-not $endoJson.monitor.logDir) { Fail 'endoscope logDir missing' }
  $endoEventsEmpty = Invoke-Api 'GET' '/api/measurement/endoscope/events?limit=0' $null
  Assert-Code $endoEventsEmpty 400 'LIMIT_OUT_OF_RANGE' 'endoscope events limit'
  $endoRefresh = Invoke-Api 'POST' '/api/measurement/endoscope/refresh' '{}'
  Assert-Status $endoRefresh 200 'endoscope refresh'

  $endoAccept = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-endo-live","deviceType":"endoscope","params":[{"code":"snapshot"}]}'
  Assert-Status $endoAccept 200 'accept endoscope live task'
  $tinyJpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBxMTEhUTExMWFRUXGBcYGBgYGBoYGBgYGBgaGBgYGBgcIS4lHB4rIRgYJjgmKy8xNTU1GiQ7QDs0Py40NTEBDAwMEA8QHhISHjQrJCs0NDQ2NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NP/AABEIAAEAAQMBIgACEQEDEQH/xAAUAAEAAAAAAAAAAAAAAAAAAAAH/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AfwD/2Q=='
  $injectBody = @{ kind = 'capture'; name = 'camera-202611191600-0001.png'; base64 = $tinyJpeg } | ConvertTo-Json -Compress
  $inject = Invoke-Api 'POST' '/api/measurement/test/endoscope/event' $injectBody
  Assert-Status $inject 200 'inject endoscope event'
  $endoTask = Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-endo-live' $null
  Assert-Status $endoTask 200 'endoscope task after inject'
  $endoTaskJson = $endoTask.Body | ConvertFrom-Json
  $snapshot = @($endoTaskJson.items | Where-Object { $_.code -eq 'snapshot' })[0]
  if (-not $snapshot -or -not $snapshot.collected) { Fail "snapshot not auto collected $($endoTask.Body)" }

  Clear-Posts
  $endoSubmit = Invoke-Api 'POST' '/api/measurement/test/submit' '{"taskId":"task-endo-live"}'
  Assert-Status $endoSubmit 200 'submit endoscope live task'
  if (-not (Wait-PostCount 1 5)) { Fail 'endoscope live callback missing' }
  $endoRaw = $null
  foreach ($post in @($script:shared.posts)) {
    $parsedPost = $post | ConvertFrom-Json
    if ($parsedPost.taskId -eq 'task-endo-live') { $endoRaw = $post; break }
  }
  if (-not $endoRaw) { Fail 'endoscope live callback body missing' }
  $endoCallback = $endoRaw | ConvertFrom-Json
  $endoImage = @($endoCallback.results[0].value)[0]
  if ($endoImage.fileName -ne 'camera-202611191600-0001.png') { Fail "endoscope image fileName $($endoRaw)" }
  if ($endoImage.mimeType -ne 'image/png') { Fail "endoscope image mimeType $($endoRaw)" }
  if (-not $endoImage.contentBase64) { Fail 'endoscope image contentBase64 missing' }
  $endoEvents = Invoke-Api 'GET' '/api/measurement/endoscope/events?limit=10' $null
  Assert-Status $endoEvents 200 'endoscope events after inject'
  if ($endoEvents.Body -notmatch 'camera-202611191600-0001') { Fail 'endoscope events missing injected file' }
  $endoLogDir = Join-Path (Split-Path -Parent $script:exe) 'endoscope\logs'
  $endoJsonl = Get-ChildItem -Path $endoLogDir -Filter 'events_*.jsonl' -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $endoJsonl) { Fail 'endoscope jsonl log missing' }
  if (-not (Select-String -Path $endoJsonl.FullName -Pattern 'camera-202611191600-0001' -Quiet)) {
    Fail 'endoscope jsonl log missing injected event'
  }
  Write-Output 'OK endoscope status auto attach'

  Write-Output 'CASE endoscope report and judgement'
  $reportTask = '{"taskId":"task-endo-report","deviceType":"endoscope","params":[{"code":"snapshot"},{"code":"report"},{"code":"qualified"}],"context":{"bizRef":"ENDO-REPORT"}}'
  $reportAccept = Invoke-Api 'POST' '/api/measurement/tasks' $reportTask
  Assert-Status $reportAccept 200 'accept endo report task'

  $photoInject = @{ kind = 'capture'; name = 'camera-202611201500-0001.png'; base64 = $tinyJpeg } | ConvertTo-Json -Compress
  Assert-Status (Invoke-Api 'POST' '/api/measurement/test/endoscope/event' $photoInject) 200 'endo report photo'

  $reportInject = @{ kind = 'report'; name = 'measure-report-001.docx'; base64 = 'UEsDBBQAAAAIAA==' } | ConvertTo-Json -Compress
  Assert-Status (Invoke-Api 'POST' '/api/measurement/test/endoscope/event' $reportInject) 200 'endo report doc'

  $judge = Invoke-Api 'POST' '/api/measurement/test/task/bool' '{"taskId":"task-endo-report","code":"qualified","value":false}'
  Assert-Status $judge 200 'endo judgement'
  if (($judge.Body | ConvertFrom-Json).value -ne $false) { Fail "judgement echo $($judge.Body)" }

  $reportView = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-endo-report' $null).Body | ConvertFrom-Json
  $reportItems = @{}
  foreach ($item in @($reportView.items)) { $reportItems[$item.code] = $item }
  if (-not $reportItems['snapshot'].collected) { Fail 'endo report photo missing' }
  if (-not $reportItems['report'].collected) { Fail "endo report missing $($reportView | ConvertTo-Json -Compress)" }
  if ($reportItems['report'].value.fileName -ne 'measure-report-001.docx') {
    Fail "endo report name $($reportItems['report'].value.fileName)"
  }
  if ($reportItems['qualified'].value -ne $false) { Fail 'endo qualified not stored' }

  Clear-Posts
  $reportSubmit = Invoke-Api 'POST' '/api/measurement/test/submit' '{"taskId":"task-endo-report"}'
  Assert-Status $reportSubmit 200 'submit endo report task'
  if (-not (Wait-PostCount 1 5)) { Fail 'endo report callback missing' }
  $reportRaw = $null
  foreach ($post in @($script:shared.posts)) {
    $parsed = $post | ConvertFrom-Json
    if ($parsed.taskId -eq 'task-endo-report') { $reportRaw = $post; break }
  }
  if (-not $reportRaw) { Fail 'endo report callback body missing' }
  $reportCb = $reportRaw | ConvertFrom-Json
  if (@($reportCb.results).Count -ne 3) { Fail "endo report results $($reportRaw)" }
  if ($reportCb.results[1].code -ne 'report' -or $reportCb.results[1].valueType -ne 'file') {
    Fail "endo report result $($reportRaw)"
  }
  if ($reportCb.results[1].value.fileName -ne 'measure-report-001.docx') { Fail 'endo report value' }
  if ($reportCb.results[1].value.mimeType -notmatch 'wordprocessingml') { Fail 'endo report mime' }
  if ($reportCb.results[2].value -ne $false) { Fail 'endo qualified callback' }

  # 设备没有生成报告时，报告这一项是可选的，照样能提交。
  $noReportTask = '{"taskId":"task-endo-noreport","deviceType":"endoscope","params":[{"code":"snapshot"},{"code":"report"},{"code":"qualified"}],"context":{"bizRef":"ENDO-NOREPORT"}}'
  Assert-Status (Invoke-Api 'POST' '/api/measurement/tasks' $noReportTask) 200 'accept endo no-report task'
  $photo2 = @{ kind = 'capture'; name = 'camera-202611201501-0002.png'; base64 = $tinyJpeg } | ConvertTo-Json -Compress
  Assert-Status (Invoke-Api 'POST' '/api/measurement/test/endoscope/event' $photo2) 200 'endo no-report photo'
  Assert-Status (Invoke-Api 'POST' '/api/measurement/test/task/bool' '{"taskId":"task-endo-noreport","code":"qualified","value":true}') 200 'endo no-report judgement'
  Clear-Posts
  $noReportSubmit = Invoke-Api 'POST' '/api/measurement/test/submit' '{"taskId":"task-endo-noreport"}'
  Assert-Status $noReportSubmit 200 'submit endo without report'
  if (-not (Wait-PostCount 1 5)) { Fail 'endo no-report callback missing' }
  $noReportRaw = $null
  foreach ($post in @($script:shared.posts)) {
    $parsed = $post | ConvertFrom-Json
    if ($parsed.taskId -eq 'task-endo-noreport') { $noReportRaw = $post; break }
  }
  if (-not $noReportRaw) { Fail 'endo no-report callback body missing' }
  $noReportCb = $noReportRaw | ConvertFrom-Json
  if ($null -ne $noReportCb.results[1].value) { Fail "endo report should be null $($noReportRaw)" }
  if ($noReportCb.results[2].value -ne $true) { Fail 'endo qualified true callback' }
  Write-Output 'OK endoscope report and judgement'

  Write-Output 'CASE andon polling'
  Start-AndonServer
  Start-Adapter -TimeoutSeconds 1800 -RetryMs 0 -Autotest $true
  $putAndonCallback = Invoke-Api 'PUT' '/api/measurement/callback' (@{ callbackUrl = $script:callbackUrl } | ConvertTo-Json -Compress)
  Assert-Status $putAndonCallback 200 'andon callback'
  $andonEmpty = Invoke-Api 'GET' '/api/measurement/andon' $null
  Assert-Status $andonEmpty 200 'andon status'
  $andonEmptyJson = $andonEmpty.Body | ConvertFrom-Json
  if ($andonEmptyJson.enabled) { Fail 'andon should be disabled by default' }
  if ($andonEmptyJson.light -ne 'off') { Fail "andon default light $($andonEmpty.Body)" }

  $missingUrl = Invoke-Api 'PUT' '/api/measurement/andon/config' '{"enabled":true,"apiUrl":"","pollSeconds":5}'
  Assert-Code $missingUrl 400 'ANDON_URL_REQUIRED' 'andon missing url'
  $badUrl = Invoke-Api 'PUT' '/api/measurement/andon/config' '{"enabled":true,"apiUrl":"ftp://127.0.0.1/x","pollSeconds":5}'
  Assert-Code $badUrl 400 'ANDON_URL_INVALID' 'andon bad url'
  $badPoll = Invoke-Api 'PUT' '/api/measurement/andon/config' (@{ enabled = $true; apiUrl = $script:andonUrl; pollSeconds = 1 } | ConvertTo-Json -Compress)
  Assert-Code $badPoll 400 'ANDON_POLL_RANGE' 'andon bad poll'
  $badPollType = Invoke-Api 'PUT' '/api/measurement/andon/config' '{"enabled":true,"apiUrl":"http://127.0.0.1/x","pollSeconds":"5"}'
  Assert-Code $badPollType 400 'ANDON_POLL_RANGE' 'andon bad poll type'

  $andonConfig = Invoke-Api 'PUT' '/api/measurement/andon/config' (@{ enabled = $true; apiUrl = $script:andonUrl; pollSeconds = 2 } | ConvertTo-Json -Compress)
  Assert-Status $andonConfig 200 'andon config'
  if (($andonConfig.Body | ConvertFrom-Json).apiUrl -ne $script:andonUrl) { Fail "andon url echo $($andonConfig.Body)" }

  $deadline = (Get-Date).AddSeconds(8)
  $green = $null
  while ((Get-Date) -lt $deadline) {
    $parsed = (Invoke-Api 'GET' '/api/measurement/andon' $null).Body | ConvertFrom-Json
    if ($parsed.lastSuccessAt) { $green = $parsed; break }
    Start-Sleep -Milliseconds 150
  }
  if (-not $green) { Fail 'andon first poll did not succeed' }
  if ($green.light -ne 'green' -or $green.message -ne '运行中') { Fail "andon green $($green | ConvertTo-Json -Compress)" }
  if ($green.pollCount -lt 1) { Fail 'andon pollCount missing' }

  $script:andonShared.body = '{"status":"yellow","message":"待料"}'
  $refresh = Invoke-Api 'POST' '/api/measurement/andon/refresh' '{}'
  Assert-Status $refresh 200 'andon refresh'
  $yellow = $refresh.Body | ConvertFrom-Json
  if ($yellow.light -ne 'yellow' -or $yellow.message -ne '待料') { Fail "andon yellow $($refresh.Body)" }

  $script:andonShared.body = '{"code":0,"data":{"status":"红","message":"设备故障"}}'
  $red = (Invoke-Api 'POST' '/api/measurement/andon/refresh' '{}').Body | ConvertFrom-Json
  if ($red.light -ne 'red' -or $red.message -ne '设备故障') { Fail "andon red $($red | ConvertTo-Json -Compress)" }

  $script:andonShared.body = '{"color":1}'
  $numeric = (Invoke-Api 'POST' '/api/measurement/andon/refresh' '{}').Body | ConvertFrom-Json
  if ($numeric.light -ne 'green') { Fail "andon numeric $($numeric | ConvertTo-Json -Compress)" }

  $script:andonShared.body = 'not json'
  $broken = (Invoke-Api 'POST' '/api/measurement/andon/refresh' '{}').Body | ConvertFrom-Json
  if ($broken.light -ne 'green' -or $broken.lastError -notmatch 'JSON') {
    Fail "andon broken $($broken | ConvertTo-Json -Compress)"
  }

  $script:andonShared.status = 500
  $failed = (Invoke-Api 'POST' '/api/measurement/andon/refresh' '{}').Body | ConvertFrom-Json
  if ($failed.lastError -notmatch '500') { Fail "andon http 500 $($failed | ConvertTo-Json -Compress)" }
  $script:andonShared.status = 200

  $off = Invoke-Api 'PUT' '/api/measurement/andon/config' '{"enabled":false}'
  Assert-Status $off 200 'andon disable'
  $offJson = $off.Body | ConvertFrom-Json
  if ($offJson.enabled -or $offJson.light -ne 'off') { Fail "andon disable body $($off.Body)" }

  $andonConfigFile = Join-Path (Split-Path -Parent $script:exe) 'config.json'
  if (-not (Test-Path $andonConfigFile)) { Fail 'config.json missing after andon save' }
  if ([IO.File]::ReadAllText($andonConfigFile) -notmatch '"andon"') { Fail 'andon config not persisted' }
  Write-Output 'OK andon polling'

  Write-Output 'CASE camera config'
  $cameraStatus = Invoke-Api 'GET' '/api/measurement/camera' $null
  Assert-Status $cameraStatus 200 'camera status'
  $cameraJson = $cameraStatus.Body | ConvertFrom-Json
  if ($null -eq $cameraJson.previewing) { Fail "camera status missing previewing $($cameraStatus.Body)" }
  if ($null -eq $cameraJson.config) { Fail "camera status missing config $($cameraStatus.Body)" }
  if ($cameraJson.PSObject.Properties.Name -notcontains 'devices') {
    Fail "camera status missing devices $($cameraStatus.Body)"
  }
  $badMode = Invoke-Api 'PUT' '/api/measurement/camera/config' '{"exposureMode":"sometimes"}'
  Assert-Code $badMode 400 'CAMERA_EXPOSURE_MODE_INVALID' 'camera bad exposure mode'
  $badExposure = Invoke-Api 'PUT' '/api/measurement/camera/config' '{"exposure":0}'
  Assert-Code $badExposure 400 'CAMERA_EXPOSURE_RANGE' 'camera bad exposure'
  $badFps = Invoke-Api 'PUT' '/api/measurement/camera/config' '{"fps":0}'
  Assert-Code $badFps 400 'CAMERA_FPS_RANGE' 'camera bad fps'
  $badSize = Invoke-Api 'PUT' '/api/measurement/camera/config' '{"width":1280}'
  Assert-Code $badSize 400 'CAMERA_MODE_INVALID' 'camera missing height'
  $badWb = Invoke-Api 'PUT' '/api/measurement/camera/config' '{"whiteBalance":100}'
  Assert-Code $badWb 400 'CAMERA_WB_RANGE' 'camera bad white balance'

  $cameraSaved = Invoke-Api 'PUT' '/api/measurement/camera/config' (@{
      enabled = $false
      device = ''
      width = 1280
      height = 960
      fps = 15
      exposureMode = 'auto'
      exposure = -6
      lockWhiteBalance = $false
      whiteBalance = 4600
    } | ConvertTo-Json -Compress)
  Assert-Status $cameraSaved 200 'camera save config'
  $savedJson = $cameraSaved.Body | ConvertFrom-Json
  if ($savedJson.config.width -ne 1280 -or $savedJson.config.height -ne 960) {
    Fail "camera config echo $($cameraSaved.Body)"
  }

  $cameraDisconnected = Invoke-Api 'POST' '/api/measurement/camera/capture' '{}'
  Assert-Code $cameraDisconnected 400 'CAMERA_CAPTURE_FAILED' 'camera capture while disabled'

  $cameraConfigFile = Join-Path (Split-Path -Parent $script:exe) 'config.json'
  if (-not (Test-Path $cameraConfigFile)) { Fail 'config.json missing after camera save' }
  if ([IO.File]::ReadAllText($cameraConfigFile) -notmatch '"camera"') { Fail 'camera config not persisted' }
  Write-Output 'OK camera config'

  Write-Output 'CASE barcode auto fill'
  Start-CallbackListener
  Start-Adapter -TimeoutSeconds 1800 -RetryMs 0 -Autotest $true
  $putBarcodeCallback = Invoke-Api 'PUT' '/api/measurement/callback' (@{ callbackUrl = $script:callbackUrl } | ConvertTo-Json -Compress)
  Assert-Status $putBarcodeCallback 200 'barcode callback'
  $barcodeStatus = Invoke-Api 'GET' '/api/measurement/barcode' $null
  Assert-Status $barcodeStatus 200 'barcode status'
  $barcodeJson = $barcodeStatus.Body | ConvertFrom-Json
  if (-not $barcodeJson.enabled -or $null -eq $barcodeJson.listening) { Fail "barcode defaults $($barcodeStatus.Body)" }
  if ($barcodeJson.PSObject.Properties.Name -notcontains 'devices') { Fail "barcode devices missing $($barcodeStatus.Body)" }

  $badSuffix = Invoke-Api 'PUT' '/api/measurement/barcode/config' '{"suffix":"space"}'
  Assert-Code $badSuffix 400 'BARCODE_SUFFIX_INVALID' 'barcode bad suffix'
  $badMin = Invoke-Api 'PUT' '/api/measurement/barcode/config' '{"minLength":0}'
  Assert-Code $badMin 400 'BARCODE_MIN_LENGTH_RANGE' 'barcode bad min length'
  $badMax = Invoke-Api 'PUT' '/api/measurement/barcode/config' '{"minLength":8,"maxLength":4}'
  Assert-Code $badMax 400 'BARCODE_MAX_LENGTH_RANGE' 'barcode max below min'
  $barcodeConfig = Invoke-Api 'PUT' '/api/measurement/barcode/config' '{"enabled":true,"suffix":"enter","minLength":1,"maxLength":64}'
  Assert-Status $barcodeConfig 200 'barcode config'
  if (($barcodeConfig.Body | ConvertFrom-Json).maxLength -ne 64) { Fail "barcode config echo $($barcodeConfig.Body)" }

  $barcodeAccept = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-barcode-1","deviceType":"barcode","params":[{"code":"barcode"}],"context":{"bizRef":"BC-1"}}'
  Assert-Status $barcodeAccept 200 'accept barcode task'
  $barcodeScan = Invoke-Api 'POST' '/api/measurement/test/barcode/scan' '{"text":"6901234567890"}'
  Assert-Status $barcodeScan 200 'barcode scan'
  $barcodeTask = Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-barcode-1' $null
  Assert-Status $barcodeTask 200 'barcode task after scan'
  $barcodeTaskJson = $barcodeTask.Body | ConvertFrom-Json
  $barcodeItem = @($barcodeTaskJson.items)[0]
  if (-not $barcodeItem.collected -or $barcodeItem.value -ne '6901234567890') {
    Fail "barcode not auto filled $($barcodeTask.Body)"
  }
  $secondScan = Invoke-Api 'POST' '/api/measurement/test/barcode/scan' '{"text":"ABC-123"}'
  Assert-Status $secondScan 200 'barcode rescan'
  $barcodeTask2 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-barcode-1' $null).Body | ConvertFrom-Json
  if (@($barcodeTask2.items)[0].value -ne 'ABC-123') { Fail "barcode rescan did not replace $($barcodeTask2 | ConvertTo-Json -Compress)" }

  $barcodeLogs = Invoke-Api 'GET' '/api/measurement/logs?limit=1000' $null
  Assert-Status $barcodeLogs 200 'logs after barcode'
  if ($barcodeLogs.Body -match '6901234567890' -or $barcodeLogs.Body -match 'ABC-123') {
    Fail "logs contain barcode value $($barcodeLogs.Body)"
  }

  Clear-Posts
  $barcodeSubmit = Invoke-Api 'POST' '/api/measurement/test/submit' '{"taskId":"task-barcode-1"}'
  Assert-Status $barcodeSubmit 200 'submit barcode task'
  if (-not (Wait-PostCount 1 5)) { Fail 'barcode callback missing' }
  $barcodeRaw = $null
  foreach ($post in @($script:shared.posts)) {
    $parsedPost = $post | ConvertFrom-Json
    if ($parsedPost.taskId -eq 'task-barcode-1') { $barcodeRaw = $post; break }
  }
  if (-not $barcodeRaw) { Fail 'barcode callback body missing' }
  $barcodeCallback = $barcodeRaw | ConvertFrom-Json
  if ($barcodeCallback.status -ne 'completed' -or $barcodeCallback.deviceType -ne 'barcode') {
    Fail "barcode callback $($barcodeRaw)"
  }
  if (@($barcodeCallback.results).Count -ne 1) { Fail "barcode results $($barcodeRaw)" }
  if ($barcodeCallback.results[0].code -ne 'barcode' -or $barcodeCallback.results[0].valueType -ne 'string') {
    Fail "barcode result fields $($barcodeRaw)"
  }
  if ($barcodeCallback.results[0].value -ne 'ABC-123') { Fail "barcode value $($barcodeRaw)" }

  $barcodeNoTask = Invoke-Api 'POST' '/api/measurement/test/barcode/scan' '{"text":"AFTER-SUBMIT"}'
  Assert-Status $barcodeNoTask 200 'barcode scan without task'
  if (($barcodeNoTask.Body | ConvertFrom-Json).lastMessage -notmatch '没有') {
    Fail "barcode no-task message $($barcodeNoTask.Body)"
  }

  $barcodeConfigFile = Join-Path (Split-Path -Parent $script:exe) 'config.json'
  if (-not (Test-Path $barcodeConfigFile)) { Fail 'config.json missing after barcode save' }
  if ([IO.File]::ReadAllText($barcodeConfigFile) -notmatch '"barcode"') { Fail 'barcode config not persisted' }
  Write-Output 'OK barcode auto fill'

  Write-Output 'CASE cmm device auto fill'
  Start-CallbackListener
  Start-Adapter -TimeoutSeconds 1800 -RetryMs 0 -Autotest $true
  $putCmmCallback = Invoke-Api 'PUT' '/api/measurement/callback' (@{ callbackUrl = $script:callbackUrl } | ConvertTo-Json -Compress)
  Assert-Status $putCmmCallback 200 'cmm callback'
  $cmmStatus = Invoke-Api 'GET' '/api/measurement/cmm' $null
  Assert-Status $cmmStatus 200 'cmm status'
  $cmmJson = $cmmStatus.Body | ConvertFrom-Json
  if ($cmmJson.enabled) { Fail "cmm should be disabled by default $($cmmStatus.Body)" }
  if ($null -eq $cmmJson.config) { Fail "cmm config missing $($cmmStatus.Body)" }
  if ($cmmJson.config.transport -ne 'tcp-server') { Fail "cmm default transport $($cmmStatus.Body)" }
  if ($null -eq $cmmJson.lastValues) { Fail "cmm lastValues missing $($cmmStatus.Body)" }

  $badCmm = @(
    @{ Body = '{"transport":"usb"}'; Code = 'CMM_TRANSPORT_INVALID'; Name = 'cmm bad transport' },
    @{ Body = '{"format":"xml"}'; Code = 'CMM_FORMAT_INVALID'; Name = 'cmm bad format' },
    @{ Body = '{"port":70000}'; Code = 'CMM_PORT_RANGE'; Name = 'cmm bad port' },
    @{ Body = '{"scale":0}'; Code = 'CMM_SCALE_RANGE'; Name = 'cmm bad scale' },
    @{ Body = '{"baud":100}'; Code = 'CMM_BAUD_RANGE'; Name = 'cmm bad baud' },
    @{ Body = '{"enabled":true,"transport":"serial","serialPort":""}'; Code = 'CMM_SERIAL_REQUIRED'; Name = 'cmm missing serial' },
    @{ Body = '{"enabled":true,"transport":"tcp-client","host":""}'; Code = 'CMM_HOST_REQUIRED'; Name = 'cmm missing host' },
    @{ Body = '{"enabled":true,"transport":"file","filePath":""}'; Code = 'CMM_FILE_REQUIRED'; Name = 'cmm missing file' },
    @{ Body = '{"mapping":"unknown_param=D"}'; Code = 'CMM_MAPPING_INVALID'; Name = 'cmm bad mapping' }
  )
  foreach ($case in $badCmm) {
    $resp = Invoke-Api 'PUT' '/api/measurement/cmm/config' $case.Body
    Assert-Code $resp 400 $case.Code $case.Name
  }

  $cmmSaved = Invoke-Api 'PUT' '/api/measurement/cmm/config' '{"enabled":false,"transport":"tcp-server","format":"keyvalue","mapping":"inner_diameter=D;roundness=R;cylindricity=C","scale":1,"autoAttach":true}'
  Assert-Status $cmmSaved 200 'cmm save config'
  if (($cmmSaved.Body | ConvertFrom-Json).config.mapping -ne 'inner_diameter=D;roundness=R;cylindricity=C') {
    Fail "cmm mapping echo $($cmmSaved.Body)"
  }

  $cmmTaskBody = '{"taskId":"task-cmm-driver-1","deviceType":"handheld_cmm","params":[{"code":"inner_diameter","requirement":{"nominal":50,"upper":0.02,"lower":-0.02}},{"code":"roundness","requirement":{"upper":0.015}},{"code":"cylindricity","requirement":{"upper":0.02}}],"context":{"bizRef":"CMM-DRV"}}'
  $cmmAccept = Invoke-Api 'POST' '/api/measurement/tasks' $cmmTaskBody
  Assert-Status $cmmAccept 200 'cmm driver task'

  $frame = Invoke-Api 'POST' '/api/measurement/test/cmm/frame' '{"line":"D=50.001 R=0.008 C=0.012"}'
  Assert-Status $frame 200 'cmm frame'
  if (-not ($frame.Body | ConvertFrom-Json).injected) { Fail "cmm frame not injected $($frame.Body)" }
  $cmmView = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-cmm-driver-1' $null).Body | ConvertFrom-Json
  $cmmItems = @($cmmView.items)
  if ($cmmItems.Count -ne 3) { Fail "cmm item count $($cmmView | ConvertTo-Json -Compress)" }
  foreach ($item in $cmmItems) { if (-not $item.collected) { Fail "cmm item not filled $($item.code)" } }
  if ([math]::Abs([double]$cmmItems[0].value - 50.001) -gt 0.000001) { Fail "cmm inner value $($cmmItems[0].value)" }
  if ([math]::Abs([double]$cmmItems[1].value - 0.008) -gt 0.000001) { Fail "cmm roundness value $($cmmItems[1].value)" }

  $frameReplace = Invoke-Api 'POST' '/api/measurement/test/cmm/frame' '{"line":"D=50.010 R=0.009 C=0.013"}'
  Assert-Status $frameReplace 200 'cmm frame replace'
  $cmmView2 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-cmm-driver-1' $null).Body | ConvertFrom-Json
  if ([math]::Abs([double](@($cmmView2.items)[0].value) - 50.010) -gt 0.000001) {
    Fail "cmm value not replaced $(@($cmmView2.items)[0].value)"
  }

  $garbage = Invoke-Api 'POST' '/api/measurement/test/cmm/frame' '{"line":"no measurement here"}'
  Assert-Code $garbage 400 'CMM_FRAME_INVALID' 'cmm garbage frame'
  $unmatched = Invoke-Api 'POST' '/api/measurement/test/cmm/frame' '{"line":"X=1 Y=2"}'
  Assert-Code $unmatched 400 'CMM_FRAME_INVALID' 'cmm unmatched frame'

  $csvSaved = Invoke-Api 'PUT' '/api/measurement/cmm/config' '{"format":"csv","scale":0.001,"mapping":"inner_diameter=D;roundness=R"}'
  Assert-Status $csvSaved 200 'cmm csv config'
  $csvHeader = Invoke-Api 'POST' '/api/measurement/test/cmm/frame' '{"line":"D,R"}'
  Assert-Status $csvHeader 200 'cmm csv header'
  $csvData = Invoke-Api 'POST' '/api/measurement/test/cmm/frame' '{"line":"50002,8"}'
  Assert-Status $csvData 200 'cmm csv data'
  $cmmView3 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-cmm-driver-1' $null).Body | ConvertFrom-Json
  if ([math]::Abs([double](@($cmmView3.items)[0].value) - 50.002) -gt 0.000001) {
    Fail "cmm csv scale $((@($cmmView3.items)[0].value))"
  }
  if ([math]::Abs([double](@($cmmView3.items)[1].value) - 0.008) -gt 0.000001) {
    Fail "cmm csv roundness $((@($cmmView3.items)[1].value))"
  }

  $jsonSaved = Invoke-Api 'PUT' '/api/measurement/cmm/config' '{"format":"json","scale":1,"mapping":"inner_diameter=data.diameter;cylindricity=shape.cyl"}'
  Assert-Status $jsonSaved 200 'cmm json config'
  $jsonFrame = '{"line":"{\"data\":{\"diameter\":50.003},\"shape\":{\"cyl\":0.015}}"}'
  $jsonInject = Invoke-Api 'POST' '/api/measurement/test/cmm/frame' $jsonFrame
  Assert-Status $jsonInject 200 'cmm json frame'
  $cmmView4 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-cmm-driver-1' $null).Body | ConvertFrom-Json
  if ([math]::Abs([double](@($cmmView4.items)[2].value) - 0.015) -gt 0.000001) {
    Fail "cmm json cylindricity $((@($cmmView4.items)[2].value))"
  }

  $probe = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, 0)
  $probe.Start()
  $cmmPort = $probe.LocalEndpoint.Port
  $probe.Stop()
  $tcpSaved = Invoke-Api 'PUT' '/api/measurement/cmm/config' (@{ enabled = $true; transport = 'tcp-server'; port = $cmmPort; format = 'keyvalue'; scale = 1; mapping = 'inner_diameter=D;roundness=R;cylindricity=C' } | ConvertTo-Json -Compress)
  Assert-Status $tcpSaved 200 'cmm tcp config'
  $cmmClient = $null
  $deadline = (Get-Date).AddSeconds(8)
  while ((Get-Date) -lt $deadline) {
    try {
      $cmmClient = New-Object System.Net.Sockets.TcpClient
      $cmmClient.Connect('127.0.0.1', $cmmPort)
      break
    } catch {
      if ($cmmClient) { $cmmClient.Close() }
      $cmmClient = $null
      Start-Sleep -Milliseconds 200
    }
  }
  if (-not $cmmClient) { Fail 'cmm tcp listener did not open' }
  $cmmStream = $cmmClient.GetStream()
  $lineBytes = [Text.Encoding]::ASCII.GetBytes("D=50.004 R=0.011 C=0.016`r`n")
  $cmmStream.Write($lineBytes, 0, $lineBytes.Length)
  $cmmStream.Flush()
  Start-Sleep -Milliseconds 900
  $cmmLive = (Invoke-Api 'GET' '/api/measurement/cmm' $null).Body | ConvertFrom-Json
  if (-not $cmmLive.connected) { Fail "cmm tcp not connected $($cmmLive | ConvertTo-Json -Compress)" }
  if ($cmmLive.frameCount -lt 1) { Fail "cmm frame count $($cmmLive.frameCount)" }
  $cmmView5 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-cmm-driver-1' $null).Body | ConvertFrom-Json
  if ([math]::Abs([double](@($cmmView5.items)[0].value) - 50.004) -gt 0.000001) {
    Fail "cmm tcp value $((@($cmmView5.items)[0].value))"
  }
  $cmmClient.Close()

  $cmmOff = Invoke-Api 'PUT' '/api/measurement/cmm/config' '{"enabled":false}'
  Assert-Status $cmmOff 200 'cmm disable'
  $cmmRefresh = Invoke-Api 'POST' '/api/measurement/cmm/refresh' '{}'
  Assert-Status $cmmRefresh 200 'cmm refresh'

  Clear-Posts
  $cmmSubmit = Invoke-Api 'POST' '/api/measurement/test/submit' '{"taskId":"task-cmm-driver-1"}'
  Assert-Status $cmmSubmit 200 'submit cmm driver task'
  if (-not (Wait-PostCount 1 5)) { Fail 'cmm callback missing' }
  $cmmRaw = $null
  foreach ($post in @($script:shared.posts)) {
    $parsedPost = $post | ConvertFrom-Json
    if ($parsedPost.taskId -eq 'task-cmm-driver-1') { $cmmRaw = $post; break }
  }
  if (-not $cmmRaw) { Fail 'cmm callback body missing' }
  $cmmCallback = $cmmRaw | ConvertFrom-Json
  if ($cmmCallback.status -ne 'completed' -or $cmmCallback.deviceType -ne 'handheld_cmm') {
    Fail "cmm callback $($cmmRaw)"
  }
  if (@($cmmCallback.results).Count -ne 3) { Fail "cmm results $($cmmRaw)" }
  if ([math]::Abs([double]$cmmCallback.results[0].value - 50.004) -gt 0.000001) { Fail "cmm callback inner $($cmmRaw)" }
  if ([math]::Abs([double]$cmmCallback.results[2].value - 0.016) -gt 0.000001) { Fail "cmm callback cyl $($cmmRaw)" }
  if ([math]::Abs([double]$cmmCallback.results[0].requirement.nominal - 50) -gt 0.000001) { Fail 'cmm nominal lost' }

  $cmmLogs = Invoke-Api 'GET' '/api/measurement/logs?limit=1000' $null
  Assert-Status $cmmLogs 200 'logs after cmm'
  if ($cmmLogs.Body -match '50\.004' -or $cmmLogs.Body -match '0\.016') {
    Fail "cmm logs contain measurement values $($cmmLogs.Body)"
  }
  $cmmConfigFile = Join-Path (Split-Path -Parent $script:exe) 'config.json'
  if (-not (Test-Path $cmmConfigFile)) { Fail 'config.json missing after cmm save' }
  if ([IO.File]::ReadAllText($cmmConfigFile) -notmatch '"cmm"') { Fail 'cmm config not persisted' }
  Write-Output 'OK cmm device auto fill'

  Write-Output 'CASE deflection modbus auto fill'
  Start-CallbackListener
  Start-Adapter -TimeoutSeconds 1800 -RetryMs 0 -Autotest $true
  $putDeflCallback = Invoke-Api 'PUT' '/api/measurement/callback' (@{ callbackUrl = $script:callbackUrl } | ConvertTo-Json -Compress)
  Assert-Status $putDeflCallback 200 'deflection callback'
  $deflStatus = Invoke-Api 'GET' '/api/measurement/deflection' $null
  Assert-Status $deflStatus 200 'deflection status'
  $deflJson = $deflStatus.Body | ConvertFrom-Json
  if ($deflJson.enabled) { Fail "deflection should be disabled by default $($deflStatus.Body)" }
  if ($null -eq $deflJson.config) { Fail "deflection config missing $($deflStatus.Body)" }
  if ($deflJson.config.port -ne 502) { Fail "deflection default port $($deflStatus.Body)" }
  if ($deflJson.config.function -ne 3) { Fail "deflection default function $($deflStatus.Body)" }
  if ($null -eq $deflJson.lastValues) { Fail "deflection lastValues missing $($deflStatus.Body)" }
  if ($deflJson.connected) { Fail "deflection should not be connected $($deflStatus.Body)" }

  $badDefl = @(
    @{ Body = '{"port":70000}'; Code = 'DEFLECTION_PORT_RANGE'; Name = 'deflection bad port' },
    @{ Body = '{"unitId":0}'; Code = 'DEFLECTION_UNIT_RANGE'; Name = 'deflection bad unit' },
    @{ Body = '{"unitId":248}'; Code = 'DEFLECTION_UNIT_RANGE'; Name = 'deflection unit too high' },
    @{ Body = '{"function":2}'; Code = 'DEFLECTION_FUNCTION_INVALID'; Name = 'deflection bad function' },
    @{ Body = '{"startRegister":-1}'; Code = 'DEFLECTION_START_RANGE'; Name = 'deflection bad start' },
    @{ Body = '{"registerCount":0}'; Code = 'DEFLECTION_COUNT_RANGE'; Name = 'deflection zero count' },
    @{ Body = '{"registerCount":126}'; Code = 'DEFLECTION_COUNT_RANGE'; Name = 'deflection count too high' },
    @{ Body = '{"dataType":"float64"}'; Code = 'DEFLECTION_DATA_TYPE_INVALID'; Name = 'deflection bad type' },
    @{ Body = '{"byteOrder":"XYZ"}'; Code = 'DEFLECTION_BYTE_ORDER_INVALID'; Name = 'deflection bad byte order' },
    @{ Body = '{"scale":0}'; Code = 'DEFLECTION_SCALE_RANGE'; Name = 'deflection bad scale' },
    @{ Body = '{"pollMs":50}'; Code = 'DEFLECTION_POLL_RANGE'; Name = 'deflection bad poll' },
    @{ Body = '{"timeoutMs":100}'; Code = 'DEFLECTION_TIMEOUT_RANGE'; Name = 'deflection bad timeout' },
    @{ Body = '{"enabled":true,"host":""}'; Code = 'DEFLECTION_HOST_REQUIRED'; Name = 'deflection missing host' },
    @{ Body = '{"mapping":"unknown=0"}'; Code = 'DEFLECTION_MAPPING_INVALID'; Name = 'deflection unknown param' },
    @{ Body = '{"mapping":"span=abc"}'; Code = 'DEFLECTION_MAPPING_INVALID'; Name = 'deflection bad offset' },
    @{ Body = '{"mapping":"span=9:float32"}'; Code = 'DEFLECTION_MAPPING_INVALID'; Name = 'deflection mapping out of range' },
    @{ Body = '{"mapping":"span=0:float64"}'; Code = 'DEFLECTION_MAPPING_INVALID'; Name = 'deflection bad mapping type' }
  )
  foreach ($case in $badDefl) {
    $resp = Invoke-Api 'PUT' '/api/measurement/deflection/config' $case.Body
    Assert-Code $resp 400 $case.Code $case.Name
  }

  $savedDefl = Invoke-Api 'PUT' '/api/measurement/deflection/config' '{"enabled":false,"host":"127.0.0.1","port":502,"unitId":1,"function":3,"startRegister":0,"registerCount":6,"dataType":"int16","byteOrder":"ABCD","mapping":"span=0;deflection=1;residual_deflection=2","scale":1,"pollMs":500,"timeoutMs":1000,"autoAttach":true}'
  Assert-Status $savedDefl 200 'deflection save config'
  $savedDeflJson = $savedDefl.Body | ConvertFrom-Json
  if ($savedDeflJson.config.mapping -ne 'span=0;deflection=1;residual_deflection=2') {
    Fail "deflection mapping echo $($savedDefl.Body)"
  }

  $deflTaskBody = '{"taskId":"task-defl-1","deviceType":"deflection_gauge","params":[{"code":"span","requirement":{"nominal":1200,"upper":1,"lower":-1}},{"code":"deflection"},{"code":"residual_deflection"}],"context":{"bizRef":"DEFLECT"}}'
  $deflAccept = Invoke-Api 'POST' '/api/measurement/tasks' $deflTaskBody
  Assert-Status $deflAccept 200 'deflection driver task'

  $inject = Invoke-Api 'POST' '/api/measurement/test/deflection/registers' '{"registers":[1200,25,3,0,0,0]}'
  Assert-Status $inject 200 'deflection inject registers'
  if (-not ($inject.Body | ConvertFrom-Json).injected) { Fail "deflection not injected $($inject.Body)" }
  $deflView = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-defl-1' $null).Body | ConvertFrom-Json
  $deflItems = @($deflView.items)
  if ($deflItems.Count -ne 3) { Fail "deflection item count $($deflView | ConvertTo-Json -Compress)" }
  foreach ($item in $deflItems) { if (-not $item.collected) { Fail "deflection item not filled $($item.code)" } }
  if ([double]$deflItems[0].value -ne 1200) { Fail "deflection span $($deflItems[0].value)" }
  if ([double]$deflItems[1].value -ne 25) { Fail "deflection value $($deflItems[1].value)" }
  if ([double]$deflItems[2].value -ne 3) { Fail "deflection residual $($deflItems[2].value)" }

  $injectReplace = Invoke-Api 'POST' '/api/measurement/test/deflection/registers' '{"registers":[1199,24,2,0,0,0]}'
  Assert-Status $injectReplace 200 'deflection inject replace'
  $deflView2 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-defl-1' $null).Body | ConvertFrom-Json
  if ([double](@($deflView2.items)[0].value) -ne 1199) { Fail "deflection value not replaced $(@($deflView2.items)[0].value)" }

  $scaleSaved = Invoke-Api 'PUT' '/api/measurement/deflection/config' '{"scale":0.001}'
  Assert-Status $scaleSaved 200 'deflection scale config'
  $injectScale = Invoke-Api 'POST' '/api/measurement/test/deflection/registers' '{"registers":[1200,2500,300,0,0,0]}'
  Assert-Status $injectScale 200 'deflection inject scale'
  $deflView3 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-defl-1' $null).Body | ConvertFrom-Json
  if ([math]::Abs([double](@($deflView3.items)[0].value) - 1.2) -gt 0.000001) { Fail "deflection scale span $((@($deflView3.items)[0].value))" }
  if ([math]::Abs([double](@($deflView3.items)[1].value) - 2.5) -gt 0.000001) { Fail "deflection scale value $((@($deflView3.items)[1].value))" }
  if ([math]::Abs([double](@($deflView3.items)[2].value) - 0.3) -gt 0.000001) { Fail "deflection scale residual $((@($deflView3.items)[2].value))" }

  $floatSaved = Invoke-Api 'PUT' '/api/measurement/deflection/config' '{"scale":1,"dataType":"int16","mapping":"span=0:float32;deflection=2:float32;residual_deflection=4:float32","byteOrder":"CDAB","registerCount":6}'
  Assert-Status $floatSaved 200 'deflection float config'
  $floatRegs = @(4096, 17558, 0, 16432, 0, 15872)
  $floatInject = Invoke-Api 'POST' '/api/measurement/test/deflection/registers' (@{ registers = $floatRegs } | ConvertTo-Json -Compress)
  Assert-Status $floatInject 200 'deflection inject float'
  $deflView4 = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-defl-1' $null).Body | ConvertFrom-Json
  if ([math]::Abs([double](@($deflView4.items)[0].value) - 1200.5) -gt 0.0001) { Fail "deflection float span $((@($deflView4.items)[0].value))" }
  if ([math]::Abs([double](@($deflView4.items)[1].value) - 2.75) -gt 0.0001) { Fail "deflection float value $((@($deflView4.items)[1].value))" }
  if ([math]::Abs([double](@($deflView4.items)[2].value) - 0.125) -gt 0.0001) { Fail "deflection float residual $((@($deflView4.items)[2].value))" }

  $liveRegs = @(Get-FloatRegisters ([single]1200.5)) + @(Get-FloatRegisters ([single]2.75)) + @(Get-FloatRegisters ([single]0.125))
  Start-ModbusServer $liveRegs
  $liveBody = @{
    enabled = $true; host = '127.0.0.1'; port = $script:modbusPort; unitId = 1; function = 3; startRegister = 0
    registerCount = 6; dataType = 'float32'; byteOrder = 'ABCD'
    mapping = 'span=0;deflection=2;residual_deflection=4'; scale = 1; pollMs = 200; timeoutMs = 1000; autoAttach = $true
  } | ConvertTo-Json -Compress
  $liveSaved = Invoke-Api 'PUT' '/api/measurement/deflection/config' $liveBody
  Assert-Status $liveSaved 200 'deflection live config'

  $liveSpan = $null
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 200
    $view = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-defl-1' $null).Body | ConvertFrom-Json
    $liveSpan = [double](@($view.items)[0].value)
    if ([math]::Abs($liveSpan - 1200.5) -lt 0.0001) { break }
  }
  if ([math]::Abs($liveSpan - 1200.5) -gt 0.0001) { Fail "deflection live span $liveSpan" }

  $liveStatus = (Invoke-Api 'GET' '/api/measurement/deflection' $null).Body | ConvertFrom-Json
  if (-not $liveStatus.connected) { Fail "deflection live not connected $($liveStatus | ConvertTo-Json -Compress)" }
  if ($liveStatus.endpoint -ne "127.0.0.1:$($script:modbusPort)") { Fail "deflection endpoint $($liveStatus.endpoint)" }
  if ([string]::IsNullOrEmpty($liveStatus.localAddress)) { Fail 'deflection localAddress missing' }
  if ([int]$liveStatus.frameCount -lt 1) { Fail "deflection frameCount $($liveStatus.frameCount)" }
  if (@($liveStatus.lastRegisters).Count -ne 6) { Fail "deflection lastRegisters $($liveStatus | ConvertTo-Json -Compress)" }
  if (@($liveStatus.history).Count -lt 1) { Fail 'deflection history missing' }
  if ([math]::Abs([double]$liveStatus.lastValues.deflection - 2.75) -gt 0.0001) { Fail "deflection lastValues $($liveStatus | ConvertTo-Json -Compress)" }

  $changedRegs = @(Get-FloatRegisters ([single]1199.25)) + @(Get-FloatRegisters ([single]2.75)) + @(Get-FloatRegisters ([single]0.125))
  for ($i = 0; $i -lt 6; $i++) { $script:modbusShared.registers[$i] = $changedRegs[$i] }
  $changedSpan = $null
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 200
    $view = (Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-defl-1' $null).Body | ConvertFrom-Json
    $changedSpan = [double](@($view.items)[0].value)
    if ([math]::Abs($changedSpan - 1199.25) -lt 0.0001) { break }
  }
  if ([math]::Abs($changedSpan - 1199.25) -gt 0.0001) { Fail "deflection changed span $changedSpan" }

  $readOnce = Invoke-Api 'POST' '/api/measurement/deflection/read' '{}'
  Assert-Status $readOnce 200 'deflection read once'
  if ([math]::Abs([double](($readOnce.Body | ConvertFrom-Json).lastValues.span) - 1199.25) -gt 0.0001) {
    Fail "deflection read once value $($readOnce.Body)"
  }

  $deflConfigFile = Join-Path (Split-Path -Parent $script:exe) 'config.json'
  if (-not (Test-Path $deflConfigFile)) { Fail 'config.json missing after deflection save' }
  if ([IO.File]::ReadAllText($deflConfigFile) -notmatch '"deflection"') { Fail 'deflection config not persisted' }

  $deflDisable = Invoke-Api 'PUT' '/api/measurement/deflection/config' '{"enabled":false}'
  Assert-Status $deflDisable 200 'deflection disable'
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 150
    $disabled = (Invoke-Api 'GET' '/api/measurement/deflection' $null).Body | ConvertFrom-Json
    if (-not $disabled.connected) { break }
  }
  if ($disabled.connected) { Fail 'deflection still connected after disable' }

  $deflRefresh = Invoke-Api 'POST' '/api/measurement/deflection/refresh' '{}'
  Assert-Status $deflRefresh 200 'deflection refresh'

  $deflSubmit = Invoke-Api 'POST' '/api/measurement/test/submit' '{"taskId":"task-defl-1"}'
  Assert-Status $deflSubmit 200 'submit deflection task'
  if (-not (Wait-PostCount 1 5)) { Fail 'deflection callback missing' }
  $deflRaw = $null
  foreach ($post in @($script:shared.posts)) {
    $parsedPost = $post | ConvertFrom-Json
    if ($parsedPost.taskId -eq 'task-defl-1') { $deflRaw = $post; break }
  }
  if (-not $deflRaw) { Fail 'deflection callback body missing' }
  $deflCallback = $deflRaw | ConvertFrom-Json
  if ($deflCallback.status -ne 'completed' -or $deflCallback.deviceType -ne 'deflection_gauge') {
    Fail "deflection callback $($deflRaw)"
  }
  if (@($deflCallback.results).Count -ne 3) { Fail "deflection results $($deflRaw)" }
  if ($deflCallback.results[0].code -ne 'span' -or $deflCallback.results[1].code -ne 'deflection' -or $deflCallback.results[2].code -ne 'residual_deflection') {
    Fail "deflection result order $($deflRaw)"
  }
  if ([math]::Abs([double]$deflCallback.results[0].value - 1199.25) -gt 0.0001) { Fail "deflection callback span $($deflRaw)" }
  if ([math]::Abs([double]$deflCallback.results[1].value - 2.75) -gt 0.0001) { Fail "deflection callback value $($deflRaw)" }
  if ([math]::Abs([double]$deflCallback.results[2].value - 0.125) -gt 0.0001) { Fail "deflection callback residual $($deflRaw)" }
  if ([math]::Abs([double]$deflCallback.results[0].requirement.nominal - 1200) -gt 0.0001) { Fail 'deflection nominal lost' }

  $deflLogs = Invoke-Api 'GET' '/api/measurement/logs?limit=1000' $null
  Assert-Status $deflLogs 200 'logs after deflection'
  if ($deflLogs.Body -match '1199\.25' -or $deflLogs.Body -match '2\.75') {
    Fail "deflection logs contain measurement values $($deflLogs.Body)"
  }
  Stop-ModbusServer
  Write-Output 'OK deflection modbus auto fill'

  Write-Output 'CASE overwrite mode'
  $ow1 = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-ow-1","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'
  Assert-Status $ow1 200 'overwrite first'
  $ow2 = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-ow-2","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'
  Assert-Status $ow2 200 'overwrite second'
  $owGone = Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-ow-1' $null
  Assert-Status $owGone 404 'overwrite dropped previous'
  $owKept = Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-ow-2' $null
  Assert-Status $owKept 200 'overwrite kept latest'
  $owOther = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-ow-3","deviceType":"digital_micrometer","params":[{"code":"outer_diameter"}]}'
  Assert-Status $owOther 200 'overwrite other device replaces'
  $owGone2 = Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-ow-2' $null
  Assert-Status $owGone2 404 'overwrite dropped other device task'
  $owDup = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-ow-3","deviceType":"digital_micrometer","params":[{"code":"outer_diameter"}]}'
  Assert-Code $owDup 409 'TASK_DUPLICATED' 'overwrite duplicate id'
  Write-Output 'OK overwrite'

  Write-Output 'CASE queue mode'
  Start-CallbackListener
  Start-Adapter -TimeoutSeconds 1800 -RetryMs 0 -Autotest $true -ProcessMode 'queue'
  $putQueue = Invoke-Api 'PUT' '/api/measurement/callback' (@{ callbackUrl = $script:callbackUrl } | ConvertTo-Json -Compress)
  Assert-Status $putQueue 200 'queue callback'
  $q1 = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-q-1","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'
  Assert-Status $q1 200 'queue first'
  $q2 = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-q-2","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'
  Assert-Status $q2 200 'queue same device'
  $q3 = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-q-3","deviceType":"digital_micrometer","params":[{"code":"outer_diameter"}]}'
  Assert-Status $q3 200 'queue other device'
  foreach ($id in @('task-q-1', 'task-q-2', 'task-q-3')) {
    $kept = Invoke-Api 'GET' "/api/measurement/test/task?taskId=$id" $null
    Assert-Status $kept 200 "queue kept $id"
  }
  $qDup = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-q-2","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'
  Assert-Code $qDup 409 'TASK_DUPLICATED' 'queue duplicate id'
  Write-Output 'OK queue'

  Write-Output 'CASE callback retries'
  Start-CallbackListener
  $script:shared.status = 500
  Start-Adapter -TimeoutSeconds 1800 -RetryMs 50 -Autotest $true
  $putRetry = Invoke-Api 'PUT' '/api/measurement/callback' (@{ callbackUrl = $script:callbackUrl } | ConvertTo-Json -Compress)
  Assert-Status $putRetry 200 'register failing callback'
  $retryAccept = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-retry","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'
  Assert-Status $retryAccept 200 'accept retry task'
  $retryCollect = Invoke-Api 'POST' '/api/measurement/test/collect' '{"taskId":"task-retry","code":"inner_diameter"}'
  Assert-Status $retryCollect 200 'collect inner_diameter'
  Clear-Posts
  $retrySubmit = Invoke-Api 'POST' '/api/measurement/test/submit' '{"taskId":"task-retry"}'
  Assert-Status $retrySubmit 200 'submit retry task'
  if (-not (Wait-PostCount 4 10)) { Fail "expected 4 callback attempts got $($script:shared.posts.Count)" }
  $retryPosts = @($script:shared.posts)
  if ($retryPosts.Count -lt 4) { Fail "retry count $($retryPosts.Count)" }
  if ($retryPosts[0] -ne $retryPosts[1] -or $retryPosts[0] -ne $retryPosts[2] -or $retryPosts[0] -ne $retryPosts[3]) {
    Fail 'retry bodies differ'
  }
  $retryKept = Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-retry' $null
  Assert-Status $retryKept 200 'retry task kept after delivery failure'
  $retryKeptJson = $retryKept.Body | ConvertFrom-Json
  $retryItem = $retryKeptJson.items
  if ($retryItem -is [System.Array]) { $retryItem = $retryItem[0] }
  if (-not $retryItem.collected) { Fail 'delivery failure cleared the measurement' }
  $retryLogs = (Invoke-Api 'GET' '/api/measurement/logs?limit=20' $null).Body | ConvertFrom-Json
  $sawCallbackFailed = $false
  foreach ($row in @($retryLogs.logs)) {
    if ($row.taskId -eq 'task-retry' -and $row.outcome -eq 'callback_failed') { $sawCallbackFailed = $true }
  }
  if (-not $sawCallbackFailed) { Fail 'missing callback_failed log' }
  $retryNext = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-retry-2","deviceType":"handheld_cmm","params":[{"code":"inner_diameter"}]}'
  Assert-Status $retryNext 200 'device free after callback failure'
  Write-Output 'OK callback retries'

  Write-Output 'CASE timeout'
  Start-CallbackListener
  $script:shared.status = 200
  Start-Adapter -TimeoutSeconds 1 -RetryMs 0 -Autotest $true
  $putTimeout = Invoke-Api 'PUT' '/api/measurement/callback' (@{ callbackUrl = $script:callbackUrl } | ConvertTo-Json -Compress)
  Assert-Status $putTimeout 200 'register timeout callback'
  Clear-Posts
  $timeoutAccept = Invoke-Api 'POST' '/api/measurement/tasks' '{"taskId":"task-timeout","deviceType":"deflection_gauge","params":[{"code":"deflection"}]}'
  Assert-Status $timeoutAccept 200 'accept timeout task'
  if (-not (Wait-PostCount 1 8)) { Fail 'timeout callback missing' }
  $timeoutRaw = $script:shared.posts[0]
  $timeoutJson = $timeoutRaw | ConvertFrom-Json
  if ($timeoutJson.status -ne 'failed' -or $timeoutJson.error.code -ne 'TIMEOUT') {
    Fail "timeout body $timeoutRaw"
  }
  if ($null -ne $timeoutJson.results) { Fail 'timeout results should be null' }
  Start-Sleep -Milliseconds 300
  $timeoutGone = Invoke-Api 'GET' '/api/measurement/test/task?taskId=task-timeout' $null
  Assert-Status $timeoutGone 404 'timeout task removed'
  Write-Output 'OK timeout'
  Write-Output 'ALL PASSED'
  exit 0
} finally {
  Stop-Adapter
  Stop-Callback
  Stop-AndonServer
  Stop-ModbusServer
}
