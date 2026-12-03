!macro customInit
  IfFileExists "$INSTDIR\HawazinTime.exe" is_installed 0
  IfFileExists "$PROGRAMFILES64\HawazinTime\HawazinTime.exe" is_installed 0
  IfFileExists "$LOCALAPPDATA\Programs\HawazinTime\HawazinTime.exe" is_installed not_installed
  is_installed:
    SetSilent silent
  not_installed:
!macroend

!macro customInstall
  IfSilent 0 +2
    Exec '"$INSTDIR\HawazinTime.exe"'
!macroend
