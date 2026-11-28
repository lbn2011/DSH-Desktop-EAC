# Qt-native Windows installer recipe

The version-controlled replacement for the two hand-made installers (t75, t140). Those were
built from NSIS sources that lived in a build machine's temporary directory, with the payload
path, the output name and the version edited by hand for each build, and with an uninstaller
that ran `RMDir /r "$INSTDIR"`. Nothing in the repository could reproduce them.

This directory holds the whole recipe:

| file | role |
| --- | --- |
| `build.mjs` | driver: validates the staged tree, derives every path, generates the ownership record, runs `makensis` |
| `installer.nsi` | the installer: pages, payload copy, shortcuts, registry, uninstaller |
| `launcher.nsi` | the launcher stub `EAC-Qt.exe` that the desktop shortcut points at |

There are no absolute paths, no build machine names and no `--define` defaults in either NSIS
source. Both scripts refuse to compile (`!error`) when a define is missing, so a compile that
did not go through `build.mjs` cannot silently produce an installer with a wrong payload.

## Build

```sh
node dsh-desktop/installer/windows/build.mjs \
  --payload <staged tree> \
  --out <path to Setup.exe> \
  [--version 6.1.0] [--work <dir>] [--makensis makensis] [--stub-only] [--dry-run]
```

`--payload` is a tree written by `dsh-desktop/scripts/stage-windows-native.mjs` (t159/t161).
The driver reads that tree's own `stage-manifest.json` and takes every path from it, so the
installer cannot disagree with the assembler:

| what | where it comes from in `stage-manifest.json` |
| --- | --- |
| desktop shortcut target | `installerStub` — the staged launcher stub, required to be an `.exe` |
| node the stub runs | `stubNode` (`node/node.exe`) |
| node bundled for the app | `bundledNode` (`dsh-desktop/vendor/node/node.exe`) |
| entry script | `launcher` (`dsh-desktop/scripts/desktop-launch.js`) |
| Qt runtime directory | `qt.cache` (`dsh-desktop/vendor/qt/windows-x64`) |
| licence page | `fixedInputs[role=license]`, else the first `.txt`/`.md`/`.rtf` in `licenses/` |
| version | `--version`, else `dsh-desktop/package.json` in the payload |

The driver refuses (exit 1) when the manifest is not a `windows-native-stage` for
`windows-x64`, when a path it promises is not in the tree, when `qt` is absent, when
`installerStub` is not an `.exe` (the launcher JS is named in the error, because putting it on
the desktop shortcut is the mistake this check exists for), when `--out` already exists, when
`--out` would be written inside the payload, and when the payload contains anything other than
regular files and directories. Usage errors exit 2.

Nothing is downloaded, installed or copied out of the repository: `makensis` is the only
external tool, and the build is offline once the staged tree exists. Linux is the supported
build host (that is how t75 and t140 were produced, and `makensis` is architecture-independent
for NSIS output); Windows works the same way when `makensis` is on `PATH`.

## Shortcuts, working directory, arguments

The desktop and Start menu shortcuts point at `"$INSTDIR\${EAC_STUB}"`, i.e. the staged stub in
the install directory. They are created while `SetOutPath "$INSTDIR"` is in effect, because
NSIS takes a shortcut's working directory from `$OUTDIR` — a shortcut that starts in
`$PROGRAMFILES64` instead would make the stub resolve its payload from the wrong place. The
default install directory is `$PROGRAMFILES64\EAC Qt`, which contains a space on purpose: the
payload root and the output path are quoted everywhere so a spaced path is the normal case, not
an edge case.

The stub sets `QT_PLUGIN_PATH`, `QML_IMPORT_PATH` and `QML2_IMPORT_PATH` from the manifest's Qt
directory and then runs

```
"$EXEDIR\node\node.exe" "$EXEDIR\dsh-desktop\scripts\desktop-launch.js" --node "$EXEDIR\node\node.exe"
```

which is the same entry point and the same `--node` argument the existing verification flow
(`scripts/desktop-launch.ts`, exit code 3 = incomplete payload) uses. It stays silent on
success and shows a message on failure; a missing node or entry script exits 3 before anything
is started.

## What the uninstaller may delete

`build.mjs` walks the payload it is about to package and writes the ownership record
`.eac-qt-owned.txt` next to the payload inside the installer:

```
F <relative path>   a file this installer wrote
D <relative path>   a directory this installer created (deepest first)
```

The uninstaller deletes exactly those entries, then the record itself, `Uninstall.exe`, the
shortcuts it created and its two registry keys, and finally `RMDir "$INSTDIR"` without `/r`.
It never runs `RMDir /r` on the install directory and never touches `%USERPROFILE%\.dsh`,
`$APPDATA`, `$LOCALAPPDATA` or `$DOCUMENTS`: the DSH home, profiles and plugins live outside
the installer's ownership and are reported as kept at the end of the uninstall.

Two protections back that up. The uninstaller reads `InstallDir` from
`HKLM\Software\<app id>` and stops if it does not match `$INSTDIR` (the registry says one thing,
the file on disk says another — do nothing), and if the ownership record is missing it only
removes its own shortcuts and tells the user where the rest is. Install and uninstall share one
identity, `com.deepseek.dsh.desktop`, defined once as `EAC_APP_ID` in `installer.nsi`.

## Tests

`dsh-desktop/tests/windows-native-installer.test.mjs` builds a KB-scale fixture payload, runs
the driver for real against `makensis`, and inspects the result with `7z l -slt` / `7z x`:
payload files at their staged paths with unchanged sizes, the pinned inputs extracted and
compared by SHA-256, spaces and a non-ASCII name surviving, and the ownership record matching
the payload. The suite skips the compile cases (with a stated reason) when `makensis` or `7z`
is unavailable.

What a Linux cross-compile cannot show — the shortcut actually launching, the uninstaller
running, the installer's own pages — is asserted statically on the NSIS sources and marked as
such in the test names and comments. A Windows run remains the acceptance step for those.
