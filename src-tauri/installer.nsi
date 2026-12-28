; The Windows packages (scripts/release/win.mjs calls makensis): the setup, and with -DPORTABLE a program that
; unpacks the game to a temporary folder, plays it, and clears up.
; Defines: VERSION, BIN (the folder with LittleWar.exe), OUT, ICON, KB (installed size), LOADER (WebView2Loader.dll, if the build needs it).
Unicode true
!include LogicLib.nsh
!include FileFunc.nsh

!define NAME "Little War"
!define EXE "LittleWar.exe"
!define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\LittleWar"
; What electron-builder called the shells up to 6.3 (made from the app's id).
!define OLD_ID "263dca67-d5f0-547e-acf9-02af74fe3bca"
!define OLD_UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\${OLD_ID}"
; Microsoft's id of the WebView2 runtime, which shows the game. It is part of Windows 11 and of an up to date Windows 10.
!define WEBVIEW "Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define WEBVIEW_PAGE "https://developer.microsoft.com/microsoft-edge/webview2/"

Name "${NAME}"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
VIProductVersion "${VERSION}.0"
VIFileVersion "${VERSION}.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME} ${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey LegalCopyright "WentaoZhang"

!macro Files
  File "${BIN}\${EXE}"
  !ifdef LOADER
    File "${LOADER}"
  !endif
!macroend

!ifdef PORTABLE
; ---------------------------------------------------------------- portable
SetCompress off ; (it is unpacked at every start)
SilentInstall silent

Section
  StrCpy $INSTDIR "$TEMP\LittleWar-${VERSION}"
  SetOutPath $INSTDIR
  SetOverwrite try ; (a second start, while the first is played: the game shows its window)
  !insertmacro Files
  ExecWait '"$INSTDIR\${EXE}"'
  SetOutPath $TEMP
  Delete "$INSTDIR\${EXE}"
  Delete "$INSTDIR\WebView2Loader.dll"
  RMDir $INSTDIR
SectionEnd

!else
; ---------------------------------------------------------------- setup
!include MUI2.nsh
SetCompressor /SOLID lzma
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
InstallDirRegKey HKCU "${UNINST}" "InstallLocation"

; /UPDATE: started by the game (src-tauri/src/update.rs). No questions: install, and play on.
Var Update
Function Skip
  ${If} $Update == 1
    Abort
  ${EndIf}
FunctionEnd

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
!include "installer-text.nsh"

Function .onInit
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  ${IfNot} ${Errors}
    StrCpy $Update 1
    SetAutoClose true
  ${EndIf}
  ; Where the Electron game was, unless this one has a place already or /D names one.
  ReadRegStr $0 HKCU "${UNINST}" "InstallLocation"
  ReadRegStr $1 HKCU "Software\${OLD_ID}" "InstallLocation"
  ${If} $0 == ""
  ${AndIf} $1 != ""
  ${AndIf} $INSTDIR == "$LOCALAPPDATA\Programs\${NAME}"
    StrCpy $INSTDIR $1
  ${EndIf}
FunctionEnd

; The program $R0 cannot be replaced while it runs: wait up to 10 s, then ask.
!macro FreeExe un
Function ${un}FreeExe
  again:
  ${For} $0 1 40
    ${IfNot} ${FileExists} $R0
      Return
    ${EndIf}
    ClearErrors
    FileOpen $1 $R0 a
    ${IfNot} ${Errors}
      FileClose $1
      Return
    ${EndIf}
    Sleep 250
  ${Next}
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(stillRuns)" /SD IDCANCEL IDRETRY again
  Abort
FunctionEnd
!macroend
!insertmacro FreeExe ""
!insertmacro FreeExe "un."

; The Electron game goes, as its own uninstaller does it for a newer version of itself. Its settings stay where they
; are; its downloaded game bundles and installers (each as large as the game) do not.
Function RemoveOld
  ReadRegStr $R1 HKCU "Software\${OLD_ID}" "InstallLocation"
  ${If} $R1 != ""
  ${AndIf} ${FileExists} "$R1\Uninstall ${NAME}.exe"
    StrCpy $R0 "$R1\${NAME}.exe" ; (its uninstaller would end a running game without a word)
    Call FreeExe
    DetailPrint "$(removesOld)"
    InitPluginsDir
    CopyFiles /SILENT "$R1\Uninstall ${NAME}.exe" "$PLUGINSDIR\old.exe"
    ExecWait '"$PLUGINSDIR\old.exe" /S /KEEP_APP_DATA /currentuser --updated _?=$R1'
  ${EndIf}
  RMDir /r "$APPDATA\little-war-game\bundles"
  RMDir /r "$LOCALAPPDATA\little-war-game-updater"
  ; Still there, or installed for all users, which only an administrator can undo: the player is told.
  SetRegView 64
  ReadRegStr $0 HKLM "${OLD_UNINST}" "UninstallString"
  SetRegView lastused
  ReadRegStr $1 HKCU "${OLD_UNINST}" "UninstallString"
  ${If} "$0$1" != ""
    MessageBox MB_OK|MB_ICONINFORMATION "$(oldStays)" /SD IDOK
  ${EndIf}
FunctionEnd

; A copy that this setup put into another folder before.
Function RemoveMoved
  ReadRegStr $0 HKCU "${UNINST}" "InstallLocation"
  ${If} $0 != ""
  ${AndIf} $0 != $INSTDIR
    StrCpy $R0 "$0\${EXE}"
    Push $0
    Call FreeExe
    Pop $0
    Delete "$0\${EXE}"
    Delete "$0\WebView2Loader.dll"
    Delete "$0\uninstall.exe"
    RMDir $0
  ${EndIf}
FunctionEnd

Section
  StrCpy $R0 "$INSTDIR\${EXE}"
  Call FreeExe
  Call RemoveOld
  Call RemoveMoved
  SetOutPath $INSTDIR
  !insertmacro Files
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${EXE}"
  ${If} $Update != 1
    CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\${EXE}"
  ${EndIf}
  WriteRegStr HKCU "${UNINST}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNINST}" "Publisher" "WentaoZhang"
  WriteRegStr HKCU "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "${UNINST}" "EstimatedSize" ${KB}
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1
  ReadRegStr $0 HKLM "SOFTWARE\${WEBVIEW}" "pv"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "Software\${WEBVIEW}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "$(needWebView)" /SD IDNO IDNO +2
    ExecShell open "${WEBVIEW_PAGE}"
  ${EndIf}
SectionEnd

Function .onInstSuccess
  ${If} $Update == 1
    Exec '"$INSTDIR\${EXE}"'
  ${EndIf}
FunctionEnd

; An update that could not be made: the game that is there is played on.
Function .onInstFailed
  ${If} $Update == 1
    Exec '"$INSTDIR\${EXE}"'
  ${EndIf}
FunctionEnd

Section Uninstall
  StrCpy $R0 "$INSTDIR\${EXE}"
  Call un.FreeExe
  Delete "$INSTDIR\${EXE}"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\uninstall.exe"
  RMDir $INSTDIR
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  DeleteRegKey HKCU "${UNINST}"
  RMDir /r "$LOCALAPPDATA\io.github.zwl20085.littlewar\updates"
  MessageBox MB_YESNO "$(alsoSettings)" /SD IDNO IDNO +2
  RMDir /r "$LOCALAPPDATA\io.github.zwl20085.littlewar"
SectionEnd
!endif
