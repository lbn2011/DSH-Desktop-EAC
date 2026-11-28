; EAC Qt launcher stub — the single executable a shortcut points at.
;
; It exists so the desktop shortcut has a real .exe target that can set up the Qt
; environment before the Node entry starts. It runs, in order:
;   * the bundled node.exe from the payload,
;   * dsh-desktop\scripts\desktop-launch.js with --node pointing at that same node.exe,
;   * with QT_PLUGIN_PATH / QML_IMPORT_PATH / QML2_IMPORT_PATH aimed at the payload's
;     app-local Qt deployment, so no system Qt installation is needed.
;
; Default (no flags) is the Qt entry; --web remains the only Web fallback and is not wired
; into this stub, matching the reviewed launcher that t75/t140 shipped.
;
; Compile: node dsh-desktop/installer/windows/build.mjs --payload <dir> --out <file> --stub-only
; The result is a fixed input: the assembler pins its size and sha256 in the inputs lock.

Unicode true

!ifndef EAC_STUB_OUT
  !error "EAC_STUB_OUT is not defined: run installer/windows/build.mjs --stub-only"
!endif
!ifndef EAC_STUB_NODE
  !error "EAC_STUB_NODE (payload-relative node.exe) is not defined"
!endif
!ifndef EAC_ENTRY_JS
  !error "EAC_ENTRY_JS (payload-relative desktop-launch.js) is not defined"
!endif
!ifndef EAC_QT_CACHE
  !error "EAC_QT_CACHE (payload-relative Qt runtime directory) is not defined"
!endif

!ifndef EAC_APP_NAME
  !define EAC_APP_NAME "EAC Qt"
!endif
!ifndef EAC_APP_VERSION4
  !define EAC_APP_VERSION4 "0.0.0.0"
!endif

Name "${EAC_APP_NAME} Launcher"
OutFile "${EAC_STUB_OUT}"
SilentInstall silent
RequestExecutionLevel user
SetCompressor /SOLID lzma

!ifdef EAC_ICON
  Icon "${EAC_ICON}"
!endif

VIProductVersion "${EAC_APP_VERSION4}"
VIAddVersionKey "ProductName" "${EAC_APP_NAME} Launcher"
VIAddVersionKey "FileDescription" "Starts the EAC Node to Qt desktop entry"
VIAddVersionKey "FileVersion" "${EAC_APP_VERSION4}"
VIAddVersionKey "LegalCopyright" "EAC"

Section
  ; Qt is deployed app-local under the payload, so point its search paths at the bundled
  ; tree. This must happen before the Qt process starts, hence the stub.
  System::Call 'Kernel32::SetEnvironmentVariable(t "QT_PLUGIN_PATH", t "$EXEDIR\${EAC_QT_CACHE}\app\plugins")'
  System::Call 'Kernel32::SetEnvironmentVariable(t "QML_IMPORT_PATH", t "$EXEDIR\${EAC_QT_CACHE}\app\qml")'
  System::Call 'Kernel32::SetEnvironmentVariable(t "QML2_IMPORT_PATH", t "$EXEDIR\${EAC_QT_CACHE}\app\qml")'

  ; Fail loudly instead of exec'ing a missing binary: exit 3 is what desktop-launch.js also
  ; uses for an incomplete payload, and it is what the launcher message below explains.
  IfFileExists "$EXEDIR\${EAC_STUB_NODE}" eac_node_present
    MessageBox MB_ICONSTOP|MB_OK "${EAC_APP_NAME} 启动失败：缺少 $EXEDIR\${EAC_STUB_NODE}。$\r$\n$\r$\n安装不完整，请重新安装。"
    SetErrorLevel 3
    Quit
  eac_node_present:
  IfFileExists "$EXEDIR\${EAC_ENTRY_JS}" eac_entry_present
    MessageBox MB_ICONSTOP|MB_OK "${EAC_APP_NAME} 启动失败：缺少 $EXEDIR\${EAC_ENTRY_JS}。$\r$\n$\r$\n安装不完整，请重新安装。"
    SetErrorLevel 3
    Quit
  eac_entry_present:

  nsExec::Exec '"$EXEDIR\${EAC_STUB_NODE}" "$EXEDIR\${EAC_ENTRY_JS}" --node "$EXEDIR\${EAC_STUB_NODE}"'
  Pop $0
  StrCmp $0 "0" eac_done
  MessageBox MB_ICONSTOP|MB_OK "${EAC_APP_NAME} 启动失败（退出码 $0）。$\r$\n$\r$\n若退出码为 3：Qt 工件缺失或损坏，请重新安装；缺件时不会自动打开 Web。$\r$\n其他退出码：请检查 %USERPROFILE%\.dsh 下的日志，或运行安装目录中的 vc_redist.x64.exe。"
  SetErrorLevel 1
  eac_done:
SectionEnd
