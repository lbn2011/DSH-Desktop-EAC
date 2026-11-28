; EAC Qt native Windows installer.
;
; This file is the version-controlled replacement for the hand-made installers (t75, t140):
; their sources lived in a build machine's temporary directory and were edited per build.
; Nothing here may name a path on the machine that compiles it. Every path that varies
; comes from `build.mjs`, which derives it from the staged tree's own stage-manifest.json
; (written by dsh-desktop/scripts/stage-windows-native.mjs) and refuses to run when the
; tree and the manifest disagree.
;
; Install layout is the staged tree itself: `$INSTDIR\node\node.exe` runs
; `$INSTDIR\dsh-desktop\scripts\desktop-launch.js`, which boots the bundled kernel and lets
; the Qt plugin pull the Qt binary. No Tauri shell, no sidecar, no dpx.
;
; Compile:  node dsh-desktop/installer/windows/build.mjs --payload <dir> --out <file>
; The defines below are the entire interface; missing one is a compile error on purpose.

Unicode true

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "StrFunc.nsh"

; StrFunc needs an explicit declaration per function, and the uninstaller needs its own
; copy ("Un" variant) because uninstall code runs in a separate process from the installer.
${Using:StrFunc} StrTrimNewLines
${Using:StrFunc} UnStrTrimNewLines

; ---------------------------------------------------------------------------
; Injected by build.mjs. None of these may be defaulted here: a default would be a path
; or a name that nobody verified against the staged tree.
; ---------------------------------------------------------------------------

!ifndef EAC_PAYLOAD
  !error "EAC_PAYLOAD is not defined: run installer/windows/build.mjs instead of calling makensis directly"
!endif
!ifndef EAC_OUTFILE
  !error "EAC_OUTFILE is not defined: run installer/windows/build.mjs instead of calling makensis directly"
!endif
!ifndef EAC_APP_VERSION
  !error "EAC_APP_VERSION is not defined: run installer/windows/build.mjs instead of calling makensis directly"
!endif
!ifndef EAC_STUB
  !error "EAC_STUB (the staged launcher stub, e.g. EAC-Qt.exe) is not defined"
!endif
!ifndef EAC_STUB_NODE
  !error "EAC_STUB_NODE (payload-relative node.exe used by the stub) is not defined"
!endif
!ifndef EAC_ENTRY_JS
  !error "EAC_ENTRY_JS (payload-relative desktop-launch.js) is not defined"
!endif
!ifndef EAC_QT_CACHE
  !error "EAC_QT_CACHE (payload-relative Qt runtime directory) is not defined"
!endif
!ifndef EAC_LICENSE_FILE
  !error "EAC_LICENSE_FILE (licence text for the MUI licence page) is not defined"
!endif
!ifndef EAC_FILES_MANIFEST
  !error "EAC_FILES_MANIFEST (generated ownership record) is not defined"
!endif

; Identity and presentation. These may be overridden but never vary per machine.
!ifndef EAC_APP_ID
  !define EAC_APP_ID "com.deepseek.dsh.desktop"
!endif
!ifndef EAC_APP_NAME
  !define EAC_APP_NAME "EAC Qt"
!endif
!ifndef EAC_APP_VERSION4
  !define EAC_APP_VERSION4 "${EAC_APP_VERSION}.0"
!endif
!ifndef EAC_PUBLISHER
  !define EAC_PUBLISHER "EAC"
!endif

; The record the uninstaller is allowed to delete from, written by this installer into the
; install directory. build.mjs generates its content from the payload it packaged.
!define EAC_OWNED ".eac-qt-owned.txt"

Name "${EAC_APP_NAME}"
OutFile "${EAC_OUTFILE}"

; The default install path contains a space on purpose: every path in this script and in
; the launcher stub must survive one, so the default exercises it on every install.
InstallDir "$PROGRAMFILES64\EAC Qt"
InstallDirRegKey HKLM "Software\${EAC_APP_ID}" "InstallDir"

RequestExecutionLevel admin
SetCompressor /SOLID lzma
SetCompressorDictSize 64
BrandingText "${EAC_APP_NAME} ${EAC_APP_VERSION}"

VIProductVersion "${EAC_APP_VERSION4}"
VIAddVersionKey "ProductName" "${EAC_APP_NAME}"
VIAddVersionKey "FileDescription" "${EAC_APP_NAME} desktop installer"
VIAddVersionKey "FileVersion" "${EAC_APP_VERSION4}"
VIAddVersionKey "ProductVersion" "${EAC_APP_VERSION}"
VIAddVersionKey "LegalCopyright" "${EAC_PUBLISHER}"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "${EAC_APP_NAME} 桌面（Windows x64）"
!define MUI_WELCOMEPAGE_TEXT "本安装包安装 EAC 的 Node→Qt 启动器、Qt 运行库、Node.js 与桌面依赖。$\r$\n$\r$\n首次启动默认进入 Qt；Qt 工件缺失时提示而不会自动打开 Web。$\r$\n$\r$\n仅支持 Windows 10/11 x64。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EAC_STUB}"
!define MUI_FINISHPAGE_RUN_TEXT "运行 ${EAC_APP_NAME}（默认 Qt 入口）"
!define MUI_FINISHPAGE_TEXT "安装完成。快捷方式已创建在桌面和开始菜单。$\r$\n$\r$\n首次启动会在 %USERPROFILE%\.dsh 建立用户配置。卸载会保留该目录。"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${EAC_LICENSE_FILE}"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "Install"
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP|MB_OK "本安装包需要 64 位 Windows。"
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP|MB_OK "本安装包要求 Windows 10 或更高版本。"
    Abort
  ${EndIf}

  SetShellVarContext all

  SetOutPath "$INSTDIR"
  File /r "${EAC_PAYLOAD}/*.*"

  ; The ownership record travels with the install: it is the only list the uninstaller may
  ; delete from, so a user file that lands in $INSTDIR later is never removed.
  SetOutPath "$INSTDIR"
  File /oname=${EAC_OWNED} "${EAC_FILES_MANIFEST}"

  ; Refuse to leave a half-installed tree: the stub and its node are what the shortcut runs.
  IfFileExists "$INSTDIR\${EAC_STUB}" eac_stub_present
    MessageBox MB_ICONSTOP|MB_OK "安装载荷缺少启动器 $INSTDIR\${EAC_STUB}。$\r$\n$\r$\n安装已中止，未创建快捷方式。请用完整的载荷重新构建安装包。"
    Abort
  eac_stub_present:
  IfFileExists "$INSTDIR\${EAC_STUB_NODE}" eac_node_present
    MessageBox MB_ICONSTOP|MB_OK "安装载荷缺少 $INSTDIR\${EAC_STUB_NODE}。$\r$\n$\r$\n安装已中止，未创建快捷方式。"
    Abort
  eac_node_present:

  ; VC++ 2015-2022 x64 runtime (official redistributable, silent). Non-fatal: a machine
  ; that already has it returns 1638/3010 and the Qt build links against it anyway.
  DetailPrint "安装 Microsoft VC++ 2015-2022 x64 运行库..."
  nsExec::ExecToLog '"$INSTDIR\vc_redist.x64.exe" /install /quiet /norestart'
  Pop $R0
  ${If} $R0 == 0
    DetailPrint "VC++ 运行库安装成功。"
  ${ElseIf} $R0 == 1638
    DetailPrint "已安装同版本或更高版本 VC++ 运行库（1638）。"
  ${ElseIf} $R0 == 3010
    DetailPrint "VC++ 运行库安装成功，需要重启（3010）。"
    SetRebootFlag true
  ${ElseIf} $R0 == 5100
    DetailPrint "VC++ 运行库安装器返回 5100（已有更高版本或被策略阻止）。"
  ${Else}
    MessageBox MB_ICONEXCLAMATION|MB_OK "VC++ 运行库安装返回 $R0。$\r$\n$\r$\n安装将继续；若 ${EAC_APP_NAME} 无法启动，请手动运行：$\r$\n$INSTDIR\vc_redist.x64.exe"
  ${EndIf}

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; One identity for both halves: the uninstaller refuses to touch a directory the
  ; registry does not point at, so a copied Uninstall.exe cannot delete someone else's tree.
  WriteRegStr HKLM "Software\${EAC_APP_ID}" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\${EAC_APP_ID}" "Version" "${EAC_APP_VERSION}"
  WriteRegStr HKLM "Software\${EAC_APP_ID}" "OwnedRecord" "${EAC_OWNED}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}" "DisplayName" "${EAC_APP_NAME}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}" "DisplayVersion" "${EAC_APP_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}" "Publisher" "${EAC_PUBLISHER}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}" "DisplayIcon" "$INSTDIR\${EAC_STUB}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}" "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}" "NoRepair" 1

  ; The shortcut target is the staged launcher stub, never a .js file: the stub is the
  ; fixed input the assembler verified byte for byte, and it is what sets QT_PLUGIN_PATH
  ; and runs `node desktop-launch.js --node ...` for the Qt entry.
  ; NSIS takes a shortcut's working directory from $OUTDIR, so it is set to $INSTDIR first.
  SetOutPath "$INSTDIR"
  CreateShortCut "$DESKTOP\${EAC_APP_NAME}.lnk" "$INSTDIR\${EAC_STUB}" "" "$INSTDIR\${EAC_STUB}" 0
  CreateDirectory "$SMPROGRAMS\${EAC_APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${EAC_APP_NAME}\${EAC_APP_NAME}.lnk" "$INSTDIR\${EAC_STUB}" "" "$INSTDIR\${EAC_STUB}" 0
  CreateShortCut "$SMPROGRAMS\${EAC_APP_NAME}\卸载 ${EAC_APP_NAME}.lnk" "$INSTDIR\Uninstall.exe"
SectionEnd

Section "Uninstall"
  SetShellVarContext all

  ; Delete only what this installer wrote, from the record it wrote. Everything else in
  ; $INSTDIR belongs to the user: the DSH home (%USERPROFILE%\.dsh), profiles, plugins and
  ; any file the user put there are never touched, and $INSTDIR is removed only if empty.
  IfFileExists "$INSTDIR\${EAC_OWNED}" eac_owned_record eac_no_record
  eac_owned_record:
    ReadRegStr $0 HKLM "Software\${EAC_APP_ID}" "InstallDir"
    StrCmp $0 "$INSTDIR" 0 eac_foreign_dir
    FileOpen $9 "$INSTDIR\${EAC_OWNED}" r
    IfErrors eac_no_record
    eac_uninstall_loop:
      ClearErrors
      FileRead $9 $1
      IfErrors eac_uninstall_done
      ${UnStrTrimNewLines} $1 $1
      StrCmp $1 "" eac_uninstall_loop
      StrCpy $2 $1 2
      StrCpy $3 $1 -1 2
      StrCmp $2 "F " 0 eac_uninstall_dir
        Delete "$INSTDIR\$3"
        Goto eac_uninstall_loop
      eac_uninstall_dir:
      StrCmp $2 "D " 0 eac_uninstall_loop
        RMDir "$INSTDIR\$3"
        Goto eac_uninstall_loop
    eac_uninstall_done:
    FileClose $9
    Delete "$INSTDIR\${EAC_OWNED}"
    Delete "$INSTDIR\Uninstall.exe"
    Delete "$DESKTOP\${EAC_APP_NAME}.lnk"
    Delete "$SMPROGRAMS\${EAC_APP_NAME}\${EAC_APP_NAME}.lnk"
    Delete "$SMPROGRAMS\${EAC_APP_NAME}\卸载 ${EAC_APP_NAME}.lnk"
    RMDir "$SMPROGRAMS\${EAC_APP_NAME}"
    DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${EAC_APP_ID}"
    DeleteRegKey HKLM "Software\${EAC_APP_ID}"
    ; Non-recursive on purpose: if anything of the user's is still in there, it stays.
    RMDir "$INSTDIR"
    MessageBox MB_ICONINFORMATION|MB_OK "${EAC_APP_NAME} 已卸载。$\r$\n$\r$\n用户配置与数据保留在 %USERPROFILE%\.dsh，如需彻底清理请手动删除。"
    Goto eac_uninstall_end

  eac_foreign_dir:
    MessageBox MB_ICONSTOP|MB_OK "安装记录指向 $0，与当前目录 $INSTDIR 不一致。$\r$\n$\r$\n为保护用户数据，未删除任何文件。"
    Goto eac_uninstall_end

  eac_no_record:
    MessageBox MB_ICONSTOP|MB_OK "未找到安装记录 ${EAC_OWNED}，无法确认这些文件由本安装程序创建。$\r$\n$\r$\n为保护用户数据，未删除任何文件；仅移除本程序创建的快捷方式。如需彻底删除，请手动删除安装目录。"
    Delete "$DESKTOP\${EAC_APP_NAME}.lnk"
    Delete "$SMPROGRAMS\${EAC_APP_NAME}\${EAC_APP_NAME}.lnk"
    Delete "$SMPROGRAMS\${EAC_APP_NAME}\卸载 ${EAC_APP_NAME}.lnk"
    RMDir "$SMPROGRAMS\${EAC_APP_NAME}"

  eac_uninstall_end:
SectionEnd
