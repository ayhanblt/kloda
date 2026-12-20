; Kloda Desktop Windows 11 Installer (Inno Setup 6)
#define MyAppName "Kloda"
#define MyAppVersion "1.0.5"
#define MyAppPublisher "Ayhan Bulut (Kloda Project)"
#define MyAppURL "https://github.com/ayhanblt/kloda"
#define MyAppDocsURL "https://github.com/ayhanblt/kloda/blob/main/docs/DOCUMENTATION.md"
#define MyAppExeName "Kloda.exe"
#define SourceDir "..\dist\release\win32\Kloda"

[Setup]
AppId={{8F9B3C72-4E19-4E3B-9C51-7A2D4F9B8C01}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppDocsURL}
AppUpdatesURL={#MyAppURL}/releases
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
AllowNoIcons=yes
LicenseFile=win-license.txt
OutputDir=..\dist\release\win32
OutputBaseFilename=Kloda-{#MyAppVersion}-windows-x64-setup
SetupIconFile=icon.ico
WizardStyle=modern
DisableWelcomePage=no
WizardImageFile=win-wizard-banner.bmp
WizardSmallImageFile=win-wizard-small.bmp
WizardImageStretch=yes
Compression=lzma2/max
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
UninstallDisplayIcon={app}\icon.ico
CloseApplications=force
CloseApplicationsFilter=*.exe,*.dll,*.node
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "turkish"; MessagesFile: "compiler:Languages\Turkish.isl"
Name: "german"; MessagesFile: "compiler:Languages\German.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\icon.ico"
Name: "{group}\Documentation"; Filename: "{#MyAppDocsURL}"
Name: "{group}\{cm:UninstallProgram,{#MyAppName}}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\icon.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[Code]
procedure StopRunningKloda;
var
  ResultCode: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM Kloda.exe /T', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(500);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopRunningKloda;
  Result := '';
end;

function InitializeUninstall(): Boolean;
begin
  StopRunningKloda;
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    RegDeleteValue(
      HKEY_CURRENT_USER,
      'Software\Microsoft\Windows\CurrentVersion\Run',
      'com.kloda.desktop'
    );
  end;
end;
