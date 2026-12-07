#ifndef MyAppVersion
  #define MyAppVersion "2.0.0"
#endif

[Setup]
AppId={{com.hawazintime.app}
AppName=HawazinTime
AppVersion={#MyAppVersion}
AppPublisher=HawazinTime
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DefaultDirName={autopf}\HawazinTime
DefaultGroupName=HawazinTime
PrivilegesRequired=admin
OutputDir=..\release-assets
OutputBaseFilename=HawazinTime-Setup
SetupIconFile=..\assets\icon.ico
UninstallDisplayIcon={app}\HawazinTime.exe
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional icons:"

[InstallDelete]
Type: filesandordirs; Name: "{app}\resources"
Type: filesandordirs; Name: "{app}\locales"
Type: files; Name: "{app}\*.pak"
Type: files; Name: "{app}\*.bin"
Type: files; Name: "{app}\icudtl.dat"
Type: files; Name: "{app}\ffmpeg.dll"
Type: files; Name: "{app}\d3dcompiler_47.dll"
Type: files; Name: "{app}\libEGL.dll"
Type: files; Name: "{app}\libGLESv2.dll"
Type: files; Name: "{app}\vk_swiftshader.dll"
Type: files; Name: "{app}\vk_swiftshader_icd.json"
Type: files; Name: "{app}\vulkan-1.dll"
Type: files; Name: "{app}\LICENSE.electron.txt"
Type: files; Name: "{app}\LICENSES.chromium.html"

[Files]
Source: "..\src-tauri\target\release\hawazintime.exe"; DestDir: "{app}"; DestName: "HawazinTime.exe"; Flags: ignoreversion

[Icons]
Name: "{group}\HawazinTime"; Filename: "{app}\HawazinTime.exe"
Name: "{autodesktop}\HawazinTime"; Filename: "{app}\HawazinTime.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\HawazinTime.exe"; Description: "Launch HawazinTime"; Flags: nowait postinstall skipifsilent runasoriginaluser
