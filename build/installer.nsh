!ifndef BUILD_UNINSTALLER
  !macro customWelcomePage
    !include nsDialogs.nsh
    !include LogicLib.nsh

    Var MaintDialog
    Var RadioUpdate
    Var RadioRepair
    Var RadioUninstall

    Page custom MaintenancePage MaintenancePageLeave

    Function MaintenancePage
      IfFileExists "$PROGRAMFILES64\HawazinTime\HawazinTime.exe" +2 0
        Abort

      !insertmacro MUI_HEADER_TEXT "HawazinTime Setup" "HawazinTime is already installed on your computer."
      nsDialogs::Create 1018
      Pop $MaintDialog
      ${If} $MaintDialog == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0 4u 100% 18u "Please select the action you would like to perform:"
      Pop $0

      ${NSD_CreateRadioButton} 8u 28u 92% 14u "Update - Update HawazinTime to the latest version (keeps your data)"
      Pop $RadioUpdate
      ${NSD_Check} $RadioUpdate

      ${NSD_CreateRadioButton} 8u 52u 92% 14u "Repair - Reinstall and repair HawazinTime files"
      Pop $RadioRepair

      ${NSD_CreateRadioButton} 8u 76u 92% 14u "Uninstall - Remove HawazinTime from this computer"
      Pop $RadioUninstall

      nsDialogs::Show
    FunctionEnd

    Function MaintenancePageLeave
      ${NSD_GetState} $RadioUninstall $0
      ${If} $0 == ${BST_CHECKED}
        IfFileExists "$PROGRAMFILES64\HawazinTime\Uninstall HawazinTime.exe" 0 +3
          Exec '"$PROGRAMFILES64\HawazinTime\Uninstall HawazinTime.exe"'
          Quit
      ${EndIf}
    FunctionEnd
  !macroend
!endif
