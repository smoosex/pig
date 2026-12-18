; Custom NSIS hooks for Pig's Windows assisted installer.
; Fresh manual installs keep the full wizard (scope + directory selection).
; In-app updates launched with `--updated --force-run` skip all wizard pages,
; display the compact modern progress banner while replacing files, and
; automatically relaunch Pig once extraction completes.

!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} ${isUpdated}
      ${if} $hasPerMachineInstallation == "1"
      ${andIf} $hasPerUserInstallation == "0"
        StrCpy $isForceMachineInstall "1"
      ${else}
        StrCpy $isForceCurrentInstall "1"
      ${endIf}
    ${endIf}
  !endif
!macroend

!macro customPageAfterChangeDir
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW onPigInstFilesShow
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Function onPigInstFilesShow
      ${if} ${isUpdated}
      ${andIfNot} ${Silent}
        InitPluginsDir
        !ifdef MUI_ICON
          File /oname=$PLUGINSDIR\updateIcon.ico "${MUI_ICON}"
          SpiderBanner::Show /MODERN /ICON "$PLUGINSDIR\updateIcon.ico"
        !else
          SpiderBanner::Show /MODERN
        !endif

        FindWindow $0 "#32770" "" $hwndparent
        FindWindow $0 "#32770" "" $hwndparent $0
        GetDlgItem $0 $0 1000
        SendMessage $0 ${WM_SETTEXT} 0 "STR:$(installing)"

        StrCpy $1 $hwndparent
        System::Call 'user32::ShutdownBlockReasonCreate(pr1, w "$(installing)")'
      ${endIf}
    FunctionEnd
  !endif
!macroend

!macro customInstall
  ${if} ${isUpdated}
  ${andIf} ${isForceRun}
  ${andIfNot} ${Silent}
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
    !insertmacro quitSuccess
  ${endIf}
!macroend
