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
${Using:StrFunc} StrLoc
${Using:StrFunc} UnStrLoc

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

; ---------------------------------------------------------------------------
; ---------------------------------------------------------------------------
; Uninstaller: the record is data, so it is validated before anything is deleted.
; ---------------------------------------------------------------------------

; One record line's path is untrusted input: the record is a plain file inside $INSTDIR, so
; the user (or anything else) can edit it. This refuses anything that is not a plain relative
; path staying inside $INSTDIR: absolute paths, `..` components, wildcards, drive/stream
; colons, POSIX separators (the record only ever uses backslashes), characters Windows
; forbids, over-long paths, and names Windows would silently strip a trailing dot or space
; from.
; The check works on whole path components, so a legal Windows name that merely contains two
; dots (release..notes.txt) is accepted, while a `..` component is refused. build.mjs writes
; records with exactly this contract, so it never produces a record this function rejects.
; $R4 = "" when the path is acceptable, otherwise the reason.
Function un.eac_check_path
  StrCpy $R4 ""
  StrCmp $3 "" 0 eac_check_len
    StrCpy $R4 "路径为空"
    Return
  eac_check_len:
  StrLen $4 $3
  ${If} $4 > 240
    StrCpy $R4 "路径超过 240 个字符"
    Return
  ${EndIf}
  StrCpy $5 $3 1
  ${If} $5 == "\"
    StrCpy $R4 "路径是绝对路径"
    Return
  ${EndIf}
  ${If} $5 == "/"
    StrCpy $R4 "路径是绝对路径"
    Return
  ${EndIf}
  ${UnStrLoc} $6 "$3" "*" ">"
  ${If} $6 != ""
    StrCpy $R4 "路径含通配符 *"
    Return
  ${EndIf}
  ${UnStrLoc} $6 "$3" "?" ">"
  ${If} $6 != ""
    StrCpy $R4 "路径含通配符 ?"
    Return
  ${EndIf}
  ${UnStrLoc} $6 "$3" ":" ">"
  ${If} $6 != ""
    StrCpy $R4 "路径含盘符或数据流冒号"
    Return
  ${EndIf}
  ${UnStrLoc} $6 "$3" "/" ">"
  ${If} $6 != ""
    StrCpy $R4 "路径含 POSIX 分隔符 /"
    Return
  ${EndIf}
  ${UnStrLoc} $6 "$3" "|" ">"
  ${If} $6 != ""
    StrCpy $R4 "路径含非法字符 |"
    Return
  ${EndIf}
  ${UnStrLoc} $6 "$3" "<" ">"
  ${If} $6 != ""
    StrCpy $R4 "路径含非法字符 <"
    Return
  ${EndIf}
  ${UnStrLoc} $6 "$3" ">" ">"
  ${If} $6 != ""
    StrCpy $R4 "路径含非法字符 >"
    Return
  ${EndIf}
  ${UnStrLoc} $6 "$3" "$\"" ">"
  ${If} $6 != ""
    StrCpy $R4 "路径含非法字符 $\""
    Return
  ${EndIf}
  ; Component-wise checks: "." and ".." are directory references only as whole components.
  StrCpy $5 "$3"
  eac_check_component:
    ${If} $5 == ""
      Return
    ${EndIf}
    ${UnStrLoc} $8 "$5" "\" ">"
    ${If} $8 == ""
      StrCpy $6 "$5"
      StrCpy $5 ""
    ${Else}
      StrCpy $6 $5 $8
      StrLen $R7 $5
      IntOp $R7 $R7 - $8
      IntOp $R7 $R7 - 1
      IntOp $8 $8 + 1
      StrCpy $5 $5 $R7 $8
    ${EndIf}
    ${If} $6 == ""
      StrCpy $R4 "路径含空分量（重复的分隔符）"
      Return
    ${EndIf}
    ${If} $6 == ".."
      StrCpy $R4 "路径含 .. 父目录引用"
      Return
    ${EndIf}
    ${If} $6 == "."
      StrCpy $R4 "路径含 . 当前目录分量"
      Return
    ${EndIf}
    StrCpy $4 $6 1 -1
    ${If} $4 == " "
    ${OrIf} $4 == "."
      StrCpy $R4 "路径以空格或点结尾（Windows 会静默去掉，指向别的文件）"
      Return
    ${EndIf}
    StrCpy $4 $6 1
    ${If} $4 == " "
      StrCpy $R4 "路径中有以空格结尾的目录名"
      Return
    ${EndIf}
    Goto eac_check_component
FunctionEnd

; Every entry is reached through a chain of directories inside $INSTDIR. Any one of them can
; be replaced by a junction or symlink that points into a user location (%APPDATA%, the DSH
; home, anywhere else), and then a delete of a plain child would land on the user's data. So
; the whole chain, and the install root itself, is probed for FILE_ATTRIBUTE_REPARSE_POINT
; before every single delete; the caller skips the entry (and therefore its whole subtree,
; because children are listed before their parent) when this reports a reason.
; $3 = the validated relative path. $R4 = "" when the chain is plain, otherwise the reason.
Function un.eac_guard_chain
  StrCpy $R4 ""
  System::Call 'kernel32::GetFileAttributes(t "$INSTDIR") i .r7'
  ${If} $7 != -1
    IntOp $7 $7 & 0x400
    ${If} $7 != 0
      StrCpy $R4 "安装根 $INSTDIR 是重解析点（junction/symlink）"
      Return
    ${EndIf}
  ${EndIf}
  StrCpy $R0 "$INSTDIR"
  StrCpy $5 "$3"
  eac_guard_loop:
    ${If} $5 == ""
      Return
    ${EndIf}
    ${UnStrLoc} $8 "$5" "\" ">"
    ${If} $8 == ""
      ; The last component is the entry itself; the caller probes that one separately.
      Return
    ${EndIf}
    StrCpy $6 $5 $8
    StrLen $R7 $5
    IntOp $R7 $R7 - $8
    IntOp $R7 $R7 - 1
    IntOp $8 $8 + 1
    StrCpy $5 $5 $R7 $8
    StrCpy $R0 "$R0\$6"
    System::Call 'kernel32::GetFileAttributes(t "$R0") i .r7'
    ${If} $7 != -1
      IntOp $7 $7 & 0x400
      ${If} $7 != 0
        StrCpy $R4 "父目录 $6 是重解析点（junction/symlink）"
        Return
      ${EndIf}
    ${EndIf}
    Goto eac_guard_loop
FunctionEnd

Section "Uninstall"
  SetShellVarContext all

  ; Delete only what this installer wrote, from the record it wrote. Everything else in
  ; $INSTDIR belongs to the user: the DSH home (%USERPROFILE%\.dsh), a custom DSH_HOME,
  ; %APPDATA%\Deepseek Harness EAC, profiles, plugins and any file the user put there are
  ; never touched, and $INSTDIR is removed only when the record says it is empty.
  IfFileExists "$INSTDIR\${EAC_OWNED}" eac_owned_record eac_no_record
  eac_owned_record:
    ReadRegStr $0 HKLM "Software\${EAC_APP_ID}" "InstallDir"
    StrCmp $0 "$INSTDIR" 0 eac_foreign_dir

    ; ---- pass 1: validate the whole record. Nothing is deleted here, so a record that is
    ; malformed, truncated or hand-edited leaves the install exactly as it was.
    ; The handle stays open after this pass: the deleting pass reads the same open file, so a
    ; record swapped on disk after validation is not what gets acted on, and every line is
    ; re-validated there anyway.
    StrCpy $R1 0        ; lines read
    StrCpy $R2 0        ; "# end" trailer seen
    StrCpy $R3 ""       ; first problem
    StrCpy $R8 0        ; fixed header seen
    StrCpy $R9 0        ; entries (F/D lines) seen
    FileOpen $9 "$INSTDIR\${EAC_OWNED}" r
    IfErrors eac_no_record
    FileSeek $9 2 SET   ; skip the UTF-16LE BOM the record is written with
    eac_validate_loop:
      ClearErrors
      FileReadUTF16LE $9 $1
      IfErrors eac_validate_done
      ${UnStrTrimNewLines} $1 $1
      IntOp $R1 $R1 + 1
      ${If} $1 == ""
        Goto eac_validate_loop
      ${EndIf}
      StrCpy $2 $1 1
      ${If} $2 == "#"
        ; The header line is a comment too, so it has to be recognised *here*: this branch runs
        ; before everything else and jumps straight back to the loop, so a header check placed
        ; after it never sees the line at all. That is exactly how a record written by
        ; build.mjs used to be refused as "missing its header" while the record was fine.
        ${If} $1 == "# end"
          StrCpy $R2 1
          Goto eac_validate_loop
        ${EndIf}
        ${If} $R2 == 1
          ${If} $R3 == ""
            StrCpy $R3 "第 $R1 行：记录在结束标记之后还有内容"
          ${EndIf}
          Goto eac_validate_loop
        ${EndIf}
        ; The header has to come before the first F/D entry, so that a file which merely
        ; mentions the header further down is not mistaken for a complete record.
        ${If} $R8 == 0
        ${AndIf} $R9 == 0
          ${UnStrLoc} $6 "$1" "# EAC Qt installer ownership record" ">"
          ${If} $6 == 0
            StrCpy $R8 1
          ${EndIf}
        ${EndIf}
        Goto eac_validate_loop
      ${EndIf}
      ${If} $R2 == 1
        ${If} $R3 == ""
          StrCpy $R3 "第 $R1 行：记录在结束标记之后还有内容"
        ${EndIf}
        Goto eac_validate_loop
      ${EndIf}
      StrCpy $2 $1 2
      ${If} $2 != "F "
      ${AndIf} $2 != "D "
        ${If} $R3 == ""
          StrCpy $R3 "第 $R1 行：既不是 F 也不是 D 开头"
        ${EndIf}
        Goto eac_validate_loop
      ${EndIf}
      IntOp $R9 $R9 + 1
      ; The path, with its last character intact: an explicit length, never a negative one
      ; (a negative maxlen counts back from the end and silently eats the extension).
      StrLen $4 $1
      IntOp $4 $4 - 2
      StrCpy $3 $1 $4 2
      Call un.eac_check_path
      ${If} $R4 != ""
        ${If} $R3 == ""
          StrCpy $R3 "第 $R1 行：$R4"
        ${EndIf}
      ${EndIf}
      Goto eac_validate_loop
    eac_validate_done:
    ${If} $R2 != 1
      ${If} $R3 == ""
        StrCpy $R3 "记录没有 "# end" 结束标记（文件被截断）"
      ${EndIf}
    ${EndIf}
    ${If} $R8 != 1
      ${If} $R3 == ""
        StrCpy $R3 "记录缺少固定头（不是本安装程序写出的记录）"
      ${EndIf}
    ${EndIf}
    ${If} $R9 == 0
      ${If} $R3 == ""
        StrCpy $R3 "记录里没有任何 F/D 条目"
      ${EndIf}
    ${EndIf}
    ${If} $R3 != ""
      FileClose $9
      MessageBox MB_ICONSTOP|MB_OK "安装记录 $INSTDIR\${EAC_OWNED} 校验失败：$R3。$\r$\n$\r$\n为保护用户数据，未删除任何文件。安装记录与注册表项均已保留，修正或恢复记录后可重新运行卸载程序。"
      Goto eac_uninstall_end
    ${EndIf}

    ; ---- pass 2: delete, from the very same open handle, re-validating every line.
    StrCpy $R5 0        ; entries skipped because the chain is (or leads through) a reparse point
    StrCpy $R6 0        ; entries that could not be deleted
    StrCpy $R1 0
    StrCpy $R2 0
    StrCpy $R3 ""
    FileSeek $9 2 SET
    eac_delete_loop:
      ClearErrors
      FileReadUTF16LE $9 $1
      IfErrors eac_delete_done
      ${UnStrTrimNewLines} $1 $1
      IntOp $R1 $R1 + 1
      ${If} $1 == ""
        Goto eac_delete_loop
      ${EndIf}
      StrCpy $2 $1 1
      ${If} $2 == "#"
        ${If} $1 == "# end"
          StrCpy $R2 1
        ${EndIf}
        Goto eac_delete_loop
      ${EndIf}
      ${If} $R2 == 1
        StrCpy $R3 "第 $R1 行：记录在结束标记之后还有内容"
        Goto eac_delete_abort
      ${EndIf}
      StrCpy $2 $1 2
      ${If} $2 != "F "
      ${AndIf} $2 != "D "
        StrCpy $R3 "第 $R1 行：既不是 F 也不是 D 开头"
        Goto eac_delete_abort
      ${EndIf}
      StrLen $4 $1
      IntOp $4 $4 - 2
      StrCpy $3 $1 $4 2
      Call un.eac_check_path
      ${If} $R4 != ""
        StrCpy $R3 "第 $R1 行：$R4"
        Goto eac_delete_abort
      ${EndIf}
      ; The parent chain of a file matters as much as that of a directory: if `assets` is
      ; now a junction into a user location, the file under it has to be skipped too.
      Call un.eac_guard_chain
      ${If} $R4 != ""
        IntOp $R5 $R5 + 1
        Goto eac_delete_loop
      ${EndIf}
      ; The entry itself: never remove a junction or symlink, it is not a file we wrote.
      System::Call 'kernel32::GetFileAttributes(t "$INSTDIR\$3") i .r7'
      ${If} $7 != -1
        IntOp $7 $7 & 0x400
        ${If} $7 != 0
          IntOp $R5 $R5 + 1
          Goto eac_delete_loop
        ${EndIf}
      ${EndIf}
      ${If} $2 == "D "
        ClearErrors
        RMDir "$INSTDIR\$3"
        IfErrors 0 eac_delete_loop
          IntOp $R6 $R6 + 1
          Goto eac_delete_loop
      ${EndIf}
      ClearErrors
      Delete "$INSTDIR\$3"
      IfErrors 0 eac_delete_loop
        IntOp $R6 $R6 + 1
        Goto eac_delete_loop
    eac_delete_abort:
      FileClose $9
      MessageBox MB_ICONSTOP|MB_OK "安装记录在通过校验之后发生了变化（$R3）。$\r$\n$\r$\n已停止删除，安装记录与注册表项均已保留；请检查安装目录后重新运行卸载程序。"
      Goto eac_uninstall_end
    eac_delete_done:
    FileClose $9
    ${If} $R2 != 1
      MessageBox MB_ICONSTOP|MB_OK "安装记录在通过校验之后被截断（没有 "# end" 结束标记）。$\r$\n$\r$\n已停止删除，安装记录与注册表项均已保留。"
      Goto eac_uninstall_end
    ${EndIf}

    ; A skipped entry means part of the install tree was not ours to remove. Report it and
    ; keep the record and the registry entry, so the user can inspect and retry instead of
    ; losing the only list of what this installer owns.
    ${If} $R5 != 0
      MessageBox MB_ICONSTOP|MB_OK "跳过 $R5 个重解析点（junction/symlink），未跟随删除。$\r$\n$\r$\n这些条目及其子项未被删除，以免写入用户数据位置。安装记录与注册表项均已保留，未删除任何文件以外的用户数据。"
      DetailPrint "跳过 $R5 个重解析点（junction/symlink），未跟随删除。"
      Goto eac_uninstall_end
    ${EndIf}
    ${If} $R6 != 0
      MessageBox MB_ICONSTOP|MB_OK "有 $R6 项未能删除（可能正在被占用）。$\r$\n$\r$\n安装记录 $INSTDIR\${EAC_OWNED} 与注册表项已保留：关闭 ${EAC_APP_NAME} 后重新运行卸载程序即可继续，也可按记录手工清理。"
      Goto eac_uninstall_end
    ${EndIf}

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
    MessageBox MB_ICONINFORMATION|MB_OK "${EAC_APP_NAME} 已卸载。$\r$\n$\r$\n用户配置与数据保留在 %USERPROFILE%\.dsh（或自定义的 DSH_HOME）与 %APPDATA%\Deepseek Harness EAC，如需彻底清理请手动删除。"
    Goto eac_uninstall_end

  eac_foreign_dir:
    MessageBox MB_ICONSTOP|MB_OK "安装记录指向 $0，与当前目录 $INSTDIR 不一致。$\r$\n$\r$\n为保护用户数据，未删除任何文件；安装记录与注册表项均已保留。"
    Goto eac_uninstall_end

  eac_no_record:
    MessageBox MB_ICONSTOP|MB_OK "未找到安装记录 ${EAC_OWNED}，无法确认这些文件由本安装程序创建。$\r$\n$\r$\n为保护用户数据，未删除任何文件；仅移除本程序创建的快捷方式。如需彻底删除，请手动删除安装目录。"
    Delete "$DESKTOP\${EAC_APP_NAME}.lnk"
    Delete "$SMPROGRAMS\${EAC_APP_NAME}\${EAC_APP_NAME}.lnk"
    Delete "$SMPROGRAMS\${EAC_APP_NAME}\卸载 ${EAC_APP_NAME}.lnk"
    RMDir "$SMPROGRAMS\${EAC_APP_NAME}"

  eac_uninstall_end:
SectionEnd
