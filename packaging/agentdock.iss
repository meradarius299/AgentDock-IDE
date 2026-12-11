#ifndef AppVersion
  #error AppVersion must be passed with /DAppVersion
#endif

[Setup]
AppId={{4957A185-E147-4DF7-970A-D353E73C84F9}
AppName=AgentDock IDE
AppVersion={#AppVersion}
AppPublisher=meradarius299
AppPublisherURL=https://github.com/meradarius299/AgentDock-IDE
DefaultDirName={localappdata}\Programs\AgentDock IDE
DefaultGroupName=AgentDock IDE
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
SetupIconFile=agentdock.ico
UninstallDisplayIcon={app}\agentdock.ico
OutputBaseFilename=AgentDock-windows-x64-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Files]
Source: "..\backend\target\release\agentdock.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "agentdock.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\AgentDock IDE"; Filename: "{app}\agentdock.exe"; Parameters: "--open"; IconFilename: "{app}\agentdock.ico"

[Run]
Filename: "{app}\agentdock.exe"; Parameters: "--open"; Description: "Open AgentDock IDE"; Flags: nowait postinstall skipifsilent
