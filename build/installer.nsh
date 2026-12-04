!macro customInit
  StrCpy $0 "0"
  SetShellVarContext current
  IfFileExists "$DOCUMENTS\HawazinTime\*.*" 0 +2
    StrCpy $0 "1"
  SetShellVarContext all
  IfFileExists "$PROGRAMFILES64\HawazinTime\HawazinTime.exe" 0 +2
    StrCpy $0 "1"
  IfFileExists "$INSTDIR\HawazinTime.exe" 0 +2
    StrCpy $0 "1"
  StrCmp $0 "1" is_installed not_installed
  is_installed:
    SetSilent silent
    Delete "$TEMP\hawazin_upd_done"
    FileOpen $8 "$TEMP\hawazin_upd_ui.ps1" w
    FileWrite $8 'Add-Type -AssemblyName System.Windows.Forms$\r$\n'
    FileWrite $8 'Add-Type -AssemblyName System.Drawing$\r$\n'
    FileWrite $8 '[System.Windows.Forms.Application]::EnableVisualStyles()$\r$\n'
    FileWrite $8 '$$flag = Join-Path $$env:TEMP "hawazin_upd_done"$\r$\n'
    FileWrite $8 '$$f = New-Object System.Windows.Forms.Form$\r$\n'
    FileWrite $8 '$$f.Text = "HawazinTime Setup"$\r$\n'
    FileWrite $8 '$$f.Size = New-Object System.Drawing.Size(430, 175)$\r$\n'
    FileWrite $8 '$$f.StartPosition = "CenterScreen"$\r$\n'
    FileWrite $8 '$$f.FormBorderStyle = "FixedDialog"$\r$\n'
    FileWrite $8 '$$f.MaximizeBox = $$false$\r$\n'
    FileWrite $8 '$$f.MinimizeBox = $$false$\r$\n'
    FileWrite $8 '$$f.TopMost = $$true$\r$\n'
    FileWrite $8 '$$f.BackColor = [System.Drawing.Color]::FromArgb(249, 249, 249)$\r$\n'
    FileWrite $8 '$$exe = Join-Path $$env:ProgramFiles "HawazinTime\HawazinTime.exe"$\r$\n'
    FileWrite $8 'if (Test-Path $$exe) { try { $$ic = [System.Drawing.Icon]::ExtractAssociatedIcon($$exe); $$f.Icon = $$ic; $$pic = New-Object System.Windows.Forms.PictureBox; $$pic.Image = $$ic.ToBitmap(); $$pic.SizeMode = "StretchImage"; $$pic.Location = New-Object System.Drawing.Point(20, 22); $$pic.Size = New-Object System.Drawing.Size(42, 42); $$f.Controls.Add($$pic) } catch {} }$\r$\n'
    FileWrite $8 '$$l1 = New-Object System.Windows.Forms.Label$\r$\n'
    FileWrite $8 '$$l1.Text = "Installing, please wait..."$\r$\n'
    FileWrite $8 '$$l1.Location = New-Object System.Drawing.Point(78, 30)$\r$\n'
    FileWrite $8 '$$l1.AutoSize = $$true$\r$\n'
    FileWrite $8 '$$l1.Font = New-Object System.Drawing.Font("Segoe UI", 10.5)$\r$\n'
    FileWrite $8 '$$pb = New-Object System.Windows.Forms.ProgressBar$\r$\n'
    FileWrite $8 '$$pb.Location = New-Object System.Drawing.Point(18, 96)$\r$\n'
    FileWrite $8 '$$pb.Size = New-Object System.Drawing.Size(378, 22)$\r$\n'
    FileWrite $8 '$$pb.Style = "Marquee"$\r$\n'
    FileWrite $8 '$$pb.MarqueeAnimationSpeed = 24$\r$\n'
    FileWrite $8 '$$f.Controls.AddRange(@($$l1, $$pb))$\r$\n'
    FileWrite $8 '$$t = New-Object System.Windows.Forms.Timer$\r$\n'
    FileWrite $8 '$$t.Interval = 250$\r$\n'
    FileWrite $8 '$$script:n = 0$\r$\n'
    FileWrite $8 '$$t.Add_Tick({ $$script:n++; if ((Test-Path $$flag) -or $$script:n -gt 240) { $$f.Close() } })$\r$\n'
    FileWrite $8 '$$t.Start()$\r$\n'
    FileWrite $8 '[void]$$f.ShowDialog()$\r$\n'
    FileClose $8
    Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\hawazin_upd_ui.ps1"'
  not_installed:
!macroend

!macro customInstall
  IfSilent 0 +5
    FileOpen $9 "$TEMP\hawazin_upd_done" w
    FileWrite $9 "1"
    FileClose $9
    Exec '"$INSTDIR\HawazinTime.exe"'
!macroend
