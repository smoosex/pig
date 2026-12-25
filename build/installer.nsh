; Custom NSIS hooks for Pig's Windows assisted installer.
; Fresh manual installs keep the full wizard (scope + directory selection).
; In-app updates launched with `/S --updated --force-run` run silently in the
; background and let NSIS's built-in silent `--force-run` hook relaunch Pig.
; The non-silent `customInstall` fallback below stays for older Pig versions
; that still invoke `--updated --force-run` without `/S`.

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

!macro customInstall
  ${if} ${isUpdated}
  ${andIf} ${isForceRun}
  ${andIfNot} ${Silent}
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
    !insertmacro quitSuccess
  ${endIf}
!macroend
