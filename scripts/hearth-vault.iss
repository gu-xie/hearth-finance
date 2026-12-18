; Hearth Vault — Per-User Windows Installer (Inno Setup)
; Installs to %LOCALAPPDATA%\Hearth Vault so no admin UAC elevation is required
; and in-app / remote Ed25519 self-updates can replace hearth-vault.exe cleanly.
;
; Build via:
;   iscc /DAppVersion=0.7.0 /DBinaryPath=dist-vault-stage\hearth-vault.exe /DIconPath=crates\vault-agent\assets\hearth-vault.ico /DOutputDir=dist-vault scripts\hearth-vault.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef BinaryPath
  #define BinaryPath "dist-vault-stage\hearth-vault.exe"
#endif
#ifndef IconPath
  #define IconPath "crates\vault-agent\assets\hearth-vault.ico"
#endif
#ifndef OutputDir
  #define OutputDir "dist-vault"
#endif

[Setup]
AppId={{8E2D7A41-6B9C-4A2F-9F1E-5B4C3D2E1F0A}
AppName=Hearth Vault
AppVersion={#AppVersion}
AppPublisher=Hearth Money
AppPublisherURL=https://hearthmoney.app
AppSupportURL=https://github.com/gu-xie/hearth-money
DefaultDirName={localappdata}\Hearth Vault
DefaultGroupName=Hearth Vault
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupIconFile={#IconPath}
UninstallDisplayIcon={app}\hearth-vault.exe
OutputDir={#OutputDir}
OutputBaseFilename=Hearth-Vault-{#AppVersion}-x64-setup
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked
Name: "startup"; Description: "Launch Hearth Vault at &Windows sign-in"; GroupDescription: "Startup:"

[Files]
Source: "{#BinaryPath}"; DestDir: "{app}"; DestName: "hearth-vault.exe"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Hearth Vault"; Filename: "{app}\hearth-vault.exe"; Parameters: "--gui"
Name: "{autodesktop}\Hearth Vault"; Filename: "{app}\hearth-vault.exe"; Parameters: "--gui"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "HearthVault"; ValueData: """{app}\hearth-vault.exe"" --gui"; Flags: uninsdeletevalue; Tasks: startup

[Run]
Filename: "{app}\hearth-vault.exe"; Parameters: "--gui"; Description: "Launch Hearth Vault"; Flags: nowait postinstall skipifsilent
