; Built by .github/workflows/windows.yml from the files staged in dist\stage.
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6F3B2C1A-9D4E-4B7A-A1C5-8E2F0D9B7A34}
AppName=Soundbound
AppVersion={#AppVersion}
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\Soundbound
DisableProgramGroupPage=yes
; [InstallDelete] below removes {app}\engine, so the folder must not be user-chosen.
DisableDirPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2
SolidCompression=yes
OutputDir=..\dist
OutputBaseFilename=Soundbound-Setup
SetupIconFile=..\gui\assets\icon.ico
UninstallDisplayIcon={app}\soundbound.exe

[InstallDelete]
; An upgrade must not keep files that a newer yt-dlp or mpv no longer ships.
Type: filesandordirs; Name: "{app}\engine"

[Files]
Source: "..\dist\stage\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Soundbound"; Filename: "{app}\soundbound.exe"
Name: "{autodesktop}\Soundbound"; Filename: "{app}\soundbound.exe"

[Run]
Filename: "{app}\soundbound.exe"; Description: "Launch Soundbound"; Flags: nowait postinstall skipifsilent
