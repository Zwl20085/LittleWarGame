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
  File "${BIN}/${EXE}"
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
FunctionEnd

; The program cannot be replaced while it runs: wait up to 10 s, then ask.
!macro FreeExe un
Function ${un}FreeExe
  again:
  ${For} $0 1 40
    ${IfNot} ${FileExists} "$INSTDIR\${EXE}"
      Return
    ${EndIf}
    ClearErrors
    FileOpen $1 "$INSTDIR\${EXE}" a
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
; are; its downloaded game bundles (each as large as the game) do not.
Function RemoveOld
  ReadRegStr $0 HKCU "${OLD_UNINST}" "UninstallString"
  ReadRegStr $1 HKCU "Software\${OLD_ID}" "InstallLocation"
  StrCpy $2 "$1\Uninstall ${NAME}.exe"
  ${If} $0 != ""
  ${AndIf} $1 != ""
  ${AndIf} ${FileExists} $2
    DetailPrint "$(removesOld)"
    InitPluginsDir
    CopyFiles /SILENT $2 "$PLUGINSDIR\old.exe"
    ExecWait '"$PLUGINSDIR\old.exe" /S /KEEP_APP_DATA /currentuser --updated _?=$1'
  ${EndIf}
  RMDir /r "$APPDATA\little-war-game\bundles"
  RMDir /r "$LOCALAPPDATA\little-war-game-updater" ; (a copy of its installer)
FunctionEnd

Section
  Call FreeExe
  Call RemoveOld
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
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\${WEBVIEW}" "pv"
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
