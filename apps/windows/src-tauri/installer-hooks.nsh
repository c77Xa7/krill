; The app was called Klang (decision 198), and before that installed for one Windows user, into
; %LOCALAPPDATA%\Klang. Remove such a copy first, or there would be two. Removing it
; ends "Start with Windows", so that is carried over
; (--minimised is AUTOSTART_ARG in lib.rs).
!macro REMOVE_KLANG ROOT
  ReadRegStr $R0 ${ROOT} "${WINDOWSUNINSTKEY}\Klang" "InstallLocation"
  StrCpy $R0 $R0 -1 1 ; it is saved in quotes
  ${If} $R0 != ""
  ${AndIf} ${FileExists} "$R0\uninstall.exe"
    ; "_?=" (last, unquoted) runs it in place, so ExecWait waits; it then cannot delete itself.
    ExecWait '"$R0\uninstall.exe" /S _?=$R0'
    Delete "$R0\uninstall.exe"
    RMDir "$R0"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  Push $R0
  Push $R1
  ReadRegStr $R1 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Klang"
  !insertmacro REMOVE_KLANG HKCU
  !insertmacro REMOVE_KLANG HKLM
  ${If} $R1 != ""
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Klang"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" '"$INSTDIR\${MAINBINARYNAME}.exe" --minimised'
  ${EndIf}
  Pop $R1
  Pop $R0
!macroend
