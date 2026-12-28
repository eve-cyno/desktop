; EVE-Cyno's NSIS include (electron-builder `nsis.include`): the installer's folder guard and the uninstaller's data page.
; The folder guard (installer build only). With allowToChangeInstallationDirectory, electron-builder's
; instFilesPre (assistedInstaller.nsh) appends ${APP_FILENAME} to the chosen folder only when that name is nowhere in the path (StrCmp
; ignores case), so D:\EVE-Cyno, D:\Tools\eve-cyno stuff or any folder under C:\Users\EVE-Cyno-fan\ is used as it is. An update runs the
; old uninstaller with --updated, which moves every file of the install folder away and deletes it (atomicRMDir, RMDir /r), and a plain
; uninstall deletes it as well. So .onVerifyInstDir works out the same final folder and refuses it (Abort: Next stays disabled) when it
; holds anything and is not an earlier EVE-Cyno install (neither "Uninstall ${PRODUCT_FILENAME}.exe" nor both the app's exe and
; resources\app.asar in it: a partial install has no uninstaller). A new folder, an empty one and the folder of an earlier,
; possibly partial, install pass; the default per-user folder passes unless it holds other leftovers. It writes nothing (NSIS calls it
; on every change of the path) and cannot tell whether the user may write there: NSIS has no check that does not write; a folder that
; needs admin rights still fails at the first file.
; The uninstaller's data page:
; - Uninstalling keeps the user's data, so a reinstall finds characters and settings again. The page after the welcome page offers
;   "Also delete my EVE-Cyno data (characters, settings, plugins)", unchecked by default; only the user checks it.
; - Only when it is checked, and the uninstall is neither silent (${Silent}) nor an update (${isUpdated}: an update or a reinstall runs the
;   old uninstaller with /S --updated), the data goes: first the bundled sidecar deletes the keychain credentials its vault index lists
;   (`cynod.exe vault purge --service eve-cyno-desktop`), then the Electron profile and cynod's data folder. Both are the app's own:
;   <AppData>\eve-cyno-desktop\electron and <AppData>\eve-cyno-desktop\cynod (host/src/paths.ts productUserData and productCynodData of
;   app.getPath('appData'), the current user's roaming AppData, which is NSIS's $APPDATA for the current user). Their parent goes only
;   when it is empty (RMDir without /r).
; - Nothing here aborts the uninstall: a failure is a DetailPrint line, and the uninstall goes on.
; - Everything is in macros electron-builder inserts into the uninstaller build only, so the installer build carries none of it.
; - The product's installer only. The test package sets `include: null` (electron-builder.test.cjs), and the !if below defines nothing for
;   any other appId: a test build keeps its own profile and keychain service (host/src/paths.ts profileFor), so a test uninstaller must
;   never offer to delete the product's.
; - If the purge does not exit 0 (a credential the keychain refused, an index it cannot read, a time-out, no sidecar), cynod's folder stays:
;   it holds the vault index, the only list of what is left in Credential Manager. Its esi-cache folder goes either way (it holds
;   up to 256 MiB of answers to signed-in ESI requests; the purge reads only characters.json), so what stays is
;   characters.json and any set-aside .unreadable-* copy of it. One message box says that some sign-ins may still be in Credential Manager
;   and that the cynod folder with characters.json stays; it promises no later try, since the index itself may be what failed.
; - cynod's data folder also holds cynod.lock (the instance lock, an empty file; the lock itself is held by the OS only while a cynod runs). It may
;   stay or go with the folder; nothing here reads or needs it, and the purge takes no lock.
; Checked on Windows 2026-10-27 with the product installer (docs/platform-notes.md). Static checks: host/src/selftest-packaging.ts PK-nsis, PK-nsis-delete-gated.

; What the macros use, included here rather than trusted to come with electron-builder's templates (nsDialogs arrives there only with the
; install-mode page). Each header has its own guard as well; these make a second include a no-op either way.
!ifndef LOGICLIB
!include LogicLib.nsh
!endif
!ifndef NSDIALOGS_INCLUDED
!include nsDialogs.nsh
!endif

!if "${APP_ID}" == "dev.evecyno.desktop"

!ifndef BUILD_UNINSTALLER
  ; Above the directory page's folder box (MUI_PAGE_DIRECTORY reads it).
  !define MUI_DIRECTORYPAGE_TEXT_TOP "Setup will install ${PRODUCT_NAME} in the folder below. Pick a new or empty folder, or keep the suggested one: Next stays disabled for a folder that already holds other files."

  Var EveCynoDirRefused

  Function .onVerifyInstDir
    StrCpy $EveCynoDirRefused "0"
    Push $R6
    Push $R7
    Push $R8
    Push $R9
    ; The folder the install will use, as instFilesPre works it out: $INSTDIR when it contains ${APP_FILENAME} anywhere (== is StrCmp,
    ; which ignores case, as StrContains does there), else $INSTDIR\${APP_FILENAME}. Without the directory page instFilesPre does not run.
    StrCpy $R9 "$INSTDIR"
    !ifdef allowToChangeInstallationDirectory
      StrCpy $R9 "$INSTDIR\${APP_FILENAME}"
      StrLen $R8 "${APP_FILENAME}"
      StrCpy $R7 0
      ${Do}
        StrCpy $R6 "$INSTDIR" $R8 $R7
        ${If} $R6 == "${APP_FILENAME}"
          StrCpy $R9 "$INSTDIR"
          ${Break}
        ${EndIf}
        IntOp $R7 $R7 + 1
      ${LoopUntil} $R6 == ""
    !endif
    ; An earlier EVE-Cyno install passes: a reinstall or an update replaces it. That is its uninstaller, or both the app's exe and
    ; resources\app.asar: electron-builder copies the uninstaller last, so a first install cancelled at the "cannot be closed"
    ; Retry/Cancel box, or an uninstall whose RMDir /r left a locked file, has none. ${PRODUCT_FILENAME}.exe is common.nsh's
    ; APP_EXECUTABLE_FILENAME, which is not defined yet here (electron-builder includes this file first). Anything else with an entry
    ; other than . and .. is refused, hidden files such as desktop.ini included. A folder that does not exist yet finds nothing and passes.
    StrCpy $R8 "0"
    ${If} ${FileExists} "$R9\Uninstall ${PRODUCT_FILENAME}.exe"
      StrCpy $R8 "1"
    ${EndIf}
    ${If} ${FileExists} "$R9\${PRODUCT_FILENAME}.exe"
    ${AndIf} ${FileExists} "$R9\resources\app.asar"
      StrCpy $R8 "1"
    ${EndIf}
    ${If} $R8 == "0"
      ClearErrors
      FindFirst $R7 $R6 "$R9\*.*"
      ${DoWhile} $R6 != ""
        ${If} $R6 != "."
        ${AndIf} $R6 != ".."
          StrCpy $EveCynoDirRefused "1"
          ${Break}
        ${EndIf}
        FindNext $R7 $R6
      ${Loop}
      ${If} $R7 != ""
        FindClose $R7
      ${EndIf}
      ClearErrors
    ${EndIf}
    Pop $R9
    Pop $R8
    Pop $R7
    Pop $R6
    ${If} $EveCynoDirRefused == "1"
      Abort
    ${EndIf}
  FunctionEnd
!endif

!macro customUnInit
  StrCpy $EveCynoDeleteData "0"
!macroend

; Inserted in place of the uninstaller's welcome page (assistedInstaller.nsh), before its install-mode and progress pages: the choice is
; made before the uninstall section runs.
!macro customUnWelcomePage
  !insertmacro MUI_UNPAGE_WELCOME
  Var EveCynoDataBox
  Var EveCynoDeleteData
  UninstPage custom un.EveCynoDataPage un.EveCynoDataPageLeave

  Function un.EveCynoDataPage
    StrCpy $EveCynoDeleteData "0"
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "Your EVE-Cyno data" "Characters, settings and plugins"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 40u "Uninstalling keeps your characters, settings and plugins, so installing EVE-Cyno again brings them back. Check the box to delete them too, including the sign-ins and AI keys EVE-Cyno keeps in Windows Credential Manager."
    Pop $0
    ${NSD_CreateCheckbox} 0 52u 100% 12u "Also delete my EVE-Cyno data (characters, settings, plugins)"
    Pop $EveCynoDataBox
    ${NSD_Uncheck} $EveCynoDataBox
    nsDialogs::Show
  FunctionEnd

  Function un.EveCynoDataPageLeave
    ${NSD_GetState} $EveCynoDataBox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $EveCynoDeleteData "1"
    ${Else}
      StrCpy $EveCynoDeleteData "0"
    ${EndIf}
  FunctionEnd

  ; The removal itself; called only from customUnInstall below.
  Function un.EveCynoDeleteData
    Push $R0
    Push $R1
    Push $R2
    ; The app's data is per user whatever the install mode.
    SetShellVarContext current
    StrCpy $R0 "$APPDATA"
    ; A usable base only: not empty, and absolute (X:\... or \\server\...). Anything else deletes nothing.
    StrCpy $R1 $R0 1 1
    ${If} $R0 == ""
    ${OrIf} $R1 != ":"
      StrCpy $R1 $R0 2
      ${If} $R1 != "\\"
        DetailPrint "EVE-Cyno data: the AppData folder is unknown; nothing deleted"
        Goto evecyno_done
      ${EndIf}
    ${EndIf}
    ${IfNot} ${FileExists} "$R0\*.*"
      DetailPrint "EVE-Cyno data: the AppData folder is missing; nothing deleted"
      Goto evecyno_done
    ${EndIf}
    ; 1. The credentials, while the sidecar is still installed: it reads the vault index of the app's own data folder.
    StrCpy $R1 "missing"
    ${If} ${FileExists} "$INSTDIR\resources\cynod\cynod.exe"
      System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("CYNOD_DATA_DIR", "$R0\eve-cyno-desktop\cynod").R2'
      nsExec::Exec /TIMEOUT=60000 '"$INSTDIR\resources\cynod\cynod.exe" vault purge --service eve-cyno-desktop'
      Pop $R1
    ${EndIf}
    DetailPrint "EVE-Cyno data: credentials purge $R1"
    ; 2. The ESI cache whatever the purge said (it holds ESI answers to signed-in requests; the purge needs only characters.json), the
    ;    Electron profile; cynod's folder only when every sign-in went (else its vault index is kept: it may be damaged, so the box
    ;    promises no later try); then their parent, only when it is empty.
    RMDir /r "$R0\eve-cyno-desktop\cynod\esi-cache"
    RMDir /r "$R0\eve-cyno-desktop\electron"
    ${If} $R1 == "0"
      RMDir /r "$R0\eve-cyno-desktop\cynod"
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "EVE-Cyno could not remove all of its sign-ins and AI keys. Some may still be in Windows Credential Manager, where you can delete them yourself. The cynod folder in AppData, under eve-cyno-desktop, stays: it holds characters.json, the list of your characters. Delete that folder yourself once those sign-ins are gone." /SD IDOK
    ${EndIf}
    RMDir "$R0\eve-cyno-desktop"
    evecyno_done:
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
    Pop $R2
    Pop $R1
    Pop $R0
  FunctionEnd
!macroend

; In the uninstall section, before the installed files go (cynod.exe is still there).
!macro customUnInstall
  ${If} $EveCynoDeleteData == "1"
  ${AndIfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
    Call un.EveCynoDeleteData
  ${EndIf}
!macroend

!endif
