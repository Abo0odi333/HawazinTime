#ifndef MyAppVersion
  #define MyAppVersion "1.0.53"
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
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no

[Messages]
SetupWindowTitle=HawazinTime
StatusExtractFiles=Extracting package...

[Files]
Source: "..\dist\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Run]
Filename: "{app}\HawazinTime.exe"; Flags: nowait runasoriginaluser

[Code]
procedure InitializeWizard();
begin
  WizardForm.BorderStyle := bsSingle;
  WizardForm.BorderIcons := [biSystemMenu, biMinimize];
  WizardForm.Color := clWhite;
  WizardForm.ClientWidth := ScaleX(430);
  WizardForm.ClientHeight := ScaleY(126);
  WizardForm.Position := poScreenCenter;

  WizardForm.MainPanel.Visible := False;
  WizardForm.Bevel1.Visible := False;
  WizardForm.Bevel.Visible := False;
  WizardForm.BackButton.Visible := False;
  WizardForm.NextButton.Visible := False;

  WizardForm.OuterNotebook.SetBounds(0, 0, WizardForm.ClientWidth, WizardForm.ClientHeight);
  WizardForm.InnerNotebook.SetBounds(0, 0, WizardForm.ClientWidth, WizardForm.ClientHeight);
  WizardForm.InnerPage.Color := clWhite;
  WizardForm.InstallingPage.Color := clWhite;

  with TNewStaticText.Create(WizardForm) do begin
    Parent := WizardForm.InstallingPage;
    Caption := 'Updating HawazinTime...';
    Left := ScaleX(18);
    Top := ScaleY(16);
    AutoSize := True;
    Font.Name := 'Segoe UI';
    Font.Size := 10;
    Font.Color := clBlack;
  end;

  WizardForm.ProgressGauge.Parent := WizardForm.InstallingPage;
  WizardForm.ProgressGauge.SetBounds(ScaleX(18), ScaleY(46), ScaleX(394), ScaleY(22));

  WizardForm.StatusLabel.Parent := WizardForm.InstallingPage;
  WizardForm.StatusLabel.Left := ScaleX(18);
  WizardForm.StatusLabel.Top := ScaleY(84);
  WizardForm.StatusLabel.Width := ScaleX(295);
  WizardForm.StatusLabel.Font.Name := 'Segoe UI';
  WizardForm.StatusLabel.Font.Size := 9;
  WizardForm.StatusLabel.Font.Color := $444444;

  WizardForm.FilenameLabel.Visible := False;

  WizardForm.CancelButton.Parent := WizardForm.InstallingPage;
  WizardForm.CancelButton.SetBounds(ScaleX(324), ScaleY(78), ScaleX(88), ScaleY(28));
end;
