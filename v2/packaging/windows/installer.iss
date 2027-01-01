; Built by scripts/package-windows.mjs --installer, which passes Version, Arch, Source, Icon and Output.
; It installs for the current user only, so Windows never asks for an administrator.
#define Name "HQ 2 Preview"
#define Exe Name + ".exe"

[Setup]
; Never change AppId: Windows uses it to recognize an earlier version.
AppId={{6B0C1A5E-2D0F-4B0B-9C55-7E1C0F8A2D41}
AppName={#Name}
AppVersion={#Version}
AppVerName={#Name}
AppPublisher=HQ Bot
AppPublisherURL=https://gethqapp.com
VersionInfoVersion={#Version}
VersionInfoProductVersion={#Version}
VersionInfoProductTextVersion={#Version}
DefaultDirName={localappdata}\Programs\{#Name}
PrivilegesRequired=lowest
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
#if Arch == "arm64"
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
#else
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
#endif
MinVersion=10.0.17763
OutputDir={#Output}
OutputBaseFilename=HQ-2-Preview-{#Version}-{#Arch}-setup
SetupIconFile={#Icon}
UninstallDisplayIcon={app}\{#Exe}
UninstallDisplayName={#Name}
WizardStyle=modern dynamic
Compression=lzma2/max
SolidCompression=yes
; HQ keeps running near the clock without a window, which Windows can't close. PrepareToInstall ends it instead.
CloseApplications=no
RestartApplications=no
#ifdef Sign
SignTool=hq
SignedUninstaller=yes
#endif

[Messages]
FinishedLabel=HQ 2 Preview is installed. You can also open it from the Start menu.

[InstallDelete]
; Files a newer version no longer has would otherwise stay behind.
Type: filesandordirs; Name: "{app}\resources"
Type: filesandordirs; Name: "{app}\locales"

[Files]
Source: "{#Source}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; The app checks this shortcut on launch. Alerts and taskbar pins need the same id as electron/windowsDesktop.ts.
Name: "{userprograms}\{#Name}"; Filename: "{app}\{#Exe}"; AppUserModelID: "com.hqbot.preview2.windows"; Comment: "{#Name}"

[Run]
Filename: "{app}\{#Exe}"; Description: "Open {#Name}"; Flags: nowait postinstall skipifsilent
Filename: "{app}\{#Exe}"; Flags: nowait; Check: Reopen

[Code]
function Reopen: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/REOPEN') = 0 then
      Result := True;
end;

function Running: Boolean;
var
  Code: Integer;
begin
  Result := Exec(ExpandConstant('{cmd}'), '/C tasklist /FI "IMAGENAME eq {#Exe}" | find /I "{#Exe}"', '', SW_HIDE,
    ewWaitUntilTerminated, Code) and (Code = 0);
end;

{ HQ runs near the clock without a window, so installing and uninstalling have to end it first.
  Not its children too: when HQ updates itself, this installer is one of them. }
procedure EndApp;
var
  Code: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM "{#Exe}"', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Sleep(1000);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  I: Integer;
begin
  { An update starts while HQ is still quitting. Let it finish saving. }
  if WizardSilent then
    for I := 1 to 20 do
      if Running then Sleep(500) else Break;
  if Running then
    EndApp;
  Result := '';
end;

function InitializeUninstall: Boolean;
begin
  EndApp;
  Result := True;
end;

{ Give up hermes:// links only when they still open this copy. Chats and settings stay for a later install. }
procedure CurUninstallStepChanged(Step: TUninstallStep);
var
  Command: String;
begin
  if (Step = usPostUninstall) and
     RegQueryStringValue(HKCU, 'Software\Classes\hermes\shell\open\command', '', Command) and
     (Pos(Lowercase(ExpandConstant('{app}\{#Exe}')), Lowercase(Command)) > 0) then
    RegDeleteKeyIncludingSubkeys(HKCU, 'Software\Classes\hermes');
  { Remove only this installation's optional login command, never another copy's. }
  if (Step = usPostUninstall) and
     RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'com.hqbot.preview2.windows', Command) and
     (Pos(Lowercase(ExpandConstant('{app}\{#Exe}')), Lowercase(Command)) > 0) and
     (Pos('--hq-bots-at-login', Command) > 0) then
  begin
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'com.hqbot.preview2.windows');
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', 'com.hqbot.preview2.windows');
  end;
end;
