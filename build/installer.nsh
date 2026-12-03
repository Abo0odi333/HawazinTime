!macro customInit
  IfFileExists "$INSTDIR\HawazinTime.exe" 0 +2
    SetSilent silent
!macroend

!macro customInstall
  IfSilent 0 +2
    Exec '"$INSTDIR\HawazinTime.exe"'
!macroend
