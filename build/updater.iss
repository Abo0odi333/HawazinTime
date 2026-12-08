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
DefaultDirName={localappdata}\Programs\HawazinTime
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
PrivilegesRequired=lowest
OutputDir=..\release-assets
OutputBaseFilename=HawazinTime-Update
SetupIconFile=..\assets\icon.ico
Uninstallable=no
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no

[Messages]
SetupWindowTitle=HawazinTime Update

[InstallDelete]
; Clean up legacy Electron runtime files when upgrading from v1.x to Rust v2.x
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
Source: "..\assets\updater-icon.bmp"; Flags: dontcopy
Source: "..\src-tauri\target\release\hawazintime.exe"; DestDir: "{app}"; DestName: "HawazinTime.exe"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\HawazinTime\HawazinTime"; Filename: "{app}\HawazinTime.exe"
Name: "{userdesktop}\HawazinTime"; Filename: "{app}\HawazinTime.exe"

[Run]
Filename: "{app}\HawazinTime.exe"; Flags: nowait

[Code]
var
  ProgBar: TNewProgressBar;

procedure InitializeWizard();
var
  LogoImg: TBitmapImage;
  TitleLbl: TNewStaticText;
  W, H, M: Integer;
begin
  ExtractTemporaryFile('updater-icon.bmp');

  WizardForm.BorderStyle := bsDialog;
  WizardForm.BorderIcons := [biSystemMenu];
  WizardForm.Color := clWhite;
  W := ScaleX(380);
  H := ScaleY(130);
  M := ScaleX(20);
  WizardForm.ClientWidth := W;
  WizardForm.ClientHeight := H;
  WizardForm.Position := poScreenCenter;

  WizardForm.OuterNotebook.Visible := False;
  WizardForm.Bevel.Visible := False;
  WizardForm.BackButton.Visible := False;
  WizardForm.NextButton.Visible := False;
  WizardForm.CancelButton.Visible := False;
  WizardForm.CancelButton.SetBounds(-500, -500, 0, 0);

  LogoImg := TBitmapImage.Create(WizardForm);
  LogoImg.Parent := WizardForm;
  LogoImg.SetBounds(M, ScaleY(20), ScaleX(46), ScaleY(46));
  LogoImg.Stretch := True;
  LogoImg.Bitmap.LoadFromFile(ExpandConstant('{tmp}\updater-icon.bmp'));

  TitleLbl := TNewStaticText.Create(WizardForm);
  TitleLbl.Parent := WizardForm;
  TitleLbl.Caption := 'Updating, please wait...';
  TitleLbl.Left := M + ScaleX(58);
  TitleLbl.Top := ScaleY(34);
  TitleLbl.AutoSize := True;
  TitleLbl.Font.Name := 'Segoe UI';
  TitleLbl.Font.Size := 10;
  TitleLbl.Font.Color := clBlack;

  ProgBar := TNewProgressBar.Create(WizardForm);
  ProgBar.Parent := WizardForm;
  ProgBar.SetBounds(M, ScaleY(88), W - (M * 2), ScaleY(20));
  ProgBar.Min := 0;
  ProgBar.Max := 100;
  ProgBar.Position := 10;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  I: Integer;
begin
  if CurStep = ssInstall then begin
    WizardForm.CancelButton.Visible := False;
    WizardForm.CancelButton.SetBounds(-500, -500, 0, 0);
    ProgBar.Position := 25;
    WizardForm.Update;
    Sleep(220);
  end else if CurStep = ssPostInstall then begin
    for I := 30 to 100 do begin
      ProgBar.Position := I;
      ProgBar.Update;
      Sleep(20);
    end;
    Sleep(180);
  end;
end;
