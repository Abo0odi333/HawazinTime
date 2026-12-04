#ifndef MyAppVersion
  #define MyAppVersion "1.0.51"
#endif

[Setup]
AppId={{com.hawazintime.app}
AppName=HawazinTime
AppVersion={#MyAppVersion}
AppPublisher=HawazinTime
DefaultDirName={autopf}\HawazinTime
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
PrivilegesRequired=admin
OutputDir=..\release-assets
OutputBaseFilename=HawazinTime-Update
SetupIconFile=..\assets\icon.ico
Uninstallable=no
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no

[Files]
Source: "..\dist\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Run]
Filename: "{app}\HawazinTime.exe"; Flags: nowait runasoriginaluser
