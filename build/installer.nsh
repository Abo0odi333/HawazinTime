!ifndef BUILD_UNINSTALLER
  !macro customFinishPage
    Function StartAppNow
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    Function FinishPagePre
      ${if} ${isUpdated}
        Call StartAppNow
        Abort
      ${endif}
    FunctionEnd

    !define MUI_PAGE_CUSTOMFUNCTION_PRE FinishPagePre
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartAppNow"
    !insertmacro MUI_PAGE_FINISH
  !macroend
!endif
