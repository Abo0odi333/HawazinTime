#ifndef MyAppVersion
  #define MyAppVersion "1.0.55"
#endif

[Setup]
AppId={{com.hawazintime.app}
AppName=HawazinTime
AppVersion={#MyAppVersion}
AppPublisher=HawazinTime
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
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
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no

[Messages]
SetupWindowTitle=HawazinTime Update

[Files]
Source: "..\assets\updater-icon.bmp"; Flags: dontcopy
; shortcut: packages app.asar only (~3-5MB); switch back to ..\dist\win-unpacked\* if electronVersion in package.json changes
Source: "..\dist\win-unpacked\resources\app.asar*"; DestDir: "{app}\resources"; Flags: ignoreversion recursesubdirs createallsubdirs

[Run]
Filename: "{app}\HawazinTime.exe"; Flags: nowait runasoriginaluser

[Code]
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
  H := ScaleY(128);
  M := ScaleX(18);
  WizardForm.ClientWidth := W;
  WizardForm.ClientHeight := H;
  WizardForm.Position := poScreenCenter;

  WizardForm.MainPanel.Visible := False;
  WizardForm.Bevel1.Visible := False;
  WizardForm.Bevel.Visible := False;
  WizardForm.BackButton.Visible := False;
  WizardForm.NextButton.Visible := False;
  WizardForm.CancelButton.Visible := False;
  WizardForm.StatusLabel.Visible := False;
  WizardForm.FilenameLabel.Visible := False;

  WizardForm.OuterNotebook.SetBounds(0, 0, W, H);
  WizardForm.InnerNotebook.SetBounds(0, 0, W, H);
  WizardForm.InnerPage.Color := clWhite;
  WizardForm.InstallingPage.Color := clWhite;

  LogoImg := TBitmapImage.Create(WizardForm);
  LogoImg.Parent := WizardForm.InstallingPage;
  LogoImg.SetBounds(M, ScaleY(20), ScaleX(44), ScaleY(44));
  LogoImg.Stretch := True;
  LogoImg.Bitmap.LoadFromFile(ExpandConstant('{tmp}\updater-icon.bmp'));

  TitleLbl := TNewStaticText.Create(WizardForm);
  TitleLbl.Parent := WizardForm.InstallingPage;
  TitleLbl.Caption := 'Updating, please wait...';
  TitleLbl.Left := M + ScaleX(56);
  TitleLbl.Top := ScaleY(33);
  TitleLbl.AutoSize := True;
  TitleLbl.Font.Name := 'Segoe UI';
  TitleLbl.Font.Size := 10;
  TitleLbl.Font.Color := clBlack;

  WizardForm.ProgressGauge.Parent := WizardForm.InstallingPage;
  WizardForm.ProgressGauge.SetBounds(M, H - ScaleY(38), W - (M * 2), ScaleY(20));
end;
