; 测量适配程序安装脚本。用 Inno Setup 编译，安装包要求 Windows 7 SP1 及以上、能运行 64 位程序的系统。

#define MyAppName "SD厂N车间数字化测量采集"
#define MyAppVersion "1.3.0"
#define MyAppPublisher "SDWX"
#define MyAppExeName "measurement-adapter.exe"
#define MyFirewallRule "测量适配程序 3133"

[Setup]
AppId={{8F4C2A19-6B7E-4D35-9A10-C3E5F7B21D84}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
VersionInfoVersion=1.3.0.0
VersionInfoProductName={#MyAppName}
DefaultDirName={autopf}\SDWX\测量适配程序
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
OutputDir=..\dist
OutputBaseFilename=MeasurementAdapter-1.3.0-setup
SetupIconFile=..\app.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=6.1sp1
PrivilegesRequired=admin
CloseApplications=no
RestartApplications=no
ShowLanguageDialog=no

[Languages]
Name: "chinesesimp"; MessagesFile: "ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加选项:"; Flags: checkedonce

[Files]
Source: "..\build\Release\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion
; 标准参数清单随程序更新：内容有变化时先备份旧文件再覆盖，见 InstallStandardParams。
Source: "..\standard-params.json"; DestDir: "{app}"; Flags: dontcopy
; Windows 8 及以上用最新版 platform-tools；Windows 7 上用 34.0.4，并带 UCRT 运行库。
Source: "..\third_party\platform-tools\*"; DestDir: "{app}\platform-tools"; Flags: ignoreversion recursesubdirs createallsubdirs; Check: not IsWindows7
Source: "..\third_party\platform-tools-win7\*"; DestDir: "{app}\platform-tools"; Flags: ignoreversion recursesubdirs createallsubdirs; Check: IsWindows7

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#MyFirewallRule}"""; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""{#MyFirewallRule}"" dir=in action=allow protocol=TCP localport=3133 profile=any program=""{app}\{#MyAppExeName}"""; Flags: runhidden; StatusMsg: "正在允许端口 3133 接收入站连接..."
Filename: "{app}\{#MyAppExeName}"; Description: "启动测量采集"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#MyFirewallRule}"""; Flags: runhidden; RunOnceId: "RemoveFirewall"

[Code]
function IsWindows7: Boolean;
var
  Version: TWindowsVersion;
begin
  GetWindowsVersionEx(Version);
  Result := (Version.Major = 6) and (Version.Minor = 1);
end;

procedure InstallStandardParams;
var
  existingPath, incomingPath: String;
begin
  existingPath := ExpandConstant('{app}\standard-params.json');
  ExtractTemporaryFile('standard-params.json');
  incomingPath := ExpandConstant('{tmp}\standard-params.json');
  if not FileExists(existingPath) then
  begin
    CopyFile(incomingPath, existingPath, False);
    Exit;
  end;
  if GetSHA256OfFile(existingPath) = GetSHA256OfFile(incomingPath) then Exit;
  CopyFile(existingPath, existingPath + '.bak', False);
  CopyFile(incomingPath, existingPath, False);
  Log('standard-params.json 有更新，旧文件备份为 standard-params.json.bak');
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    InstallStandardParams;
    if IsWindows7 then
    begin
      if not FileExists(ExpandConstant('{app}\platform-tools\adb.exe')) then
        MsgBox('没有找到随包的 ADB，内窥镜功能可能不可用。', mbError, MB_OK)
      else if not FileExists(ExpandConstant('{app}\platform-tools\ucrtbase.dll')) then
        MsgBox('Windows 7 兼容 ADB 缺少 UCRT 运行库，内窥镜功能可能不可用。', mbError, MB_OK)
      else
      begin
        Log('Windows 7：已安装兼容版 ADB 34.0.4 和 UCRT 运行库');
        if not WizardSilent then
          MsgBox('检测到 Windows 7：已自动安装兼容版 ADB（34.0.4）和 UCRT 运行库，无需再单独安装其他组件。',
                 mbInformation, MB_OK);
      end;
    end;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Exec(ExpandConstant('{cmd}'), '/C taskkill /F /IM {#MyAppExeName} >nul 2>nul & exit /b 0', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Result := '';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  ResultCode: Integer;
begin
  if CurUninstallStep = usUninstall then
    Exec(ExpandConstant('{cmd}'), '/C taskkill /F /IM {#MyAppExeName} >nul 2>nul & exit /b 0', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;
