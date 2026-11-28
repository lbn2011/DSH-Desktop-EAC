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
| Qt application files | `qt.app` — the assembler's array of deployed files, resolved under `qt.cache/app` |
| Qt addon | `qt.addon` — the one `.node` prebuild, resolved under `qt.cache/addon` |
| Qt plugin | `qt.plugin` — the one `.tgz` npm tarball, resolved under `qt.cache/plugin` |
| licence page | `fixedInputs[role=license]`, else the first `.txt`/`.md`/`.rtf` in `licenses/` |
| version | `--version`, else `dsh-desktop/package.json` in the payload |

The three Qt shapes are read as the assembler writes them: `qt.app` is a list, `qt.addon` and
`qt.plugin` are single package names. A string-typed `qt.app` never comes out of the real
assembler, so it is refused rather than accepted — accepting it is what let an earlier revision
of this recipe pass its own tests while rejecting every real payload.

The driver refuses (exit 1) when the manifest is not a `windows-native-stage` for
`windows-x64`; when `qt` is absent; when `qt.app` is not a non-empty list; when any listed app
file, the addon or the plugin is missing or is not a regular file; when the app list has no
executable, no DLL or no `qt.conf`; when `qt.addon` is not a `.node` or `qt.plugin` is not a
`.tgz`; when `installerStub` is not an `.exe` (the launcher JS is named in the error, because
putting it on the desktop shortcut is the mistake this check exists for); when any other
promised path is not in the tree; when `--out` already exists; when `--out` would be written
inside the payload; and when the payload contains anything other than regular files and
directories. Every one of those refusals happens **before** `makensis` is started, so a broken
tree cannot leave a half-built installer behind. Usage errors exit 2.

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

## The ownership record

`build.mjs` walks the payload it is about to package and writes `.eac-qt-owned.txt`, which is
shipped inside the installer next to the payload:

```
# <five comment lines, including the encoding>
F dsh-desktop\vendor\node\node.exe     a file this installer wrote
D dsh-desktop\assets                   a directory this installer created (deepest first)
# end
```

The encoding is UTF-16LE with a BOM and CRLF line ends, and the uninstaller reads it with
`FileReadUTF16LE`. That pairing is not cosmetic: `FileRead` decodes with the system ANSI code
page even under `Unicode true`, so a UTF-8 record could not reproduce a path with a non-ASCII
character, and the uninstaller would delete the wrong file or nothing at all. Separators are
backslashes; `# end` marks a complete record, so a record that was truncated (a crash, a
half-written copy, an editor that dropped the tail) is detected instead of being acted on.

## What the uninstaller may delete

The record is a plain file inside the install directory, so the uninstaller treats it as
untrusted input and works in two passes.

**Pass 1 validates and deletes nothing.** Every line must be blank, a `#` comment, or start
with `F ` or `D `; the record must end with `# end` and must not be empty. Each path is
re-read with an explicit length (`StrLen` + `IntOp … - 2` + `StrCpy $3 $1 $4 2`) so that
stripping the two-character prefix cannot touch the last character of the name — the failure
mode that turned `EAC-Qt.exe` into `EAC-Qt.ex`. Each path is then refused if it is empty,
longer than 240 characters, absolute (leading `\` or `/`), contains `..`, a wildcard, a colon,
a POSIX separator, a character Windows forbids, or a trailing space or dot, or a component that
ends with a space. Anything rejected stops the uninstall before a single file is removed, with
the reason and the line number on screen, and the record and registry entries are left in place
so the user can fix the record and retry.

**Pass 2 deletes, from the validated record only.** Directories are removed deepest first, as
written. Before removing a directory the uninstaller asks `GetFileAttributes` and skips it if
`FILE_ATTRIBUTE_REPARSE_POINT` (`0x400`) is set: a junction or symlink planted inside the
install directory would otherwise make `RMDir` reach into a user location. Skips and failures
are counted and reported; if anything could not be removed, the record and registry keys are
kept so a second run can continue.

Only after every recorded entry is gone does it remove the record, `Uninstall.exe`, the three
shortcuts, the Start menu folder and the two registry keys, and then `RMDir "$INSTDIR"`
without `/r`. If anything of the user's is still in the directory, it stays. It never runs
`RMDir /r` on the install directory and never addresses `%USERPROFILE%\.dsh`, a custom
`DSH_HOME`, `%APPDATA%\Deepseek Harness EAC`, `$APPDATA`, `$LOCALAPPDATA` or `$DOCUMENTS`; the
closing message names the DSH home and `%APPDATA%\Deepseek Harness EAC` as kept.

Two further guards: the uninstaller reads `InstallDir` from `HKLM\Software\<app id>` and stops
if it does not match `$INSTDIR` (the registry and the directory disagree — do nothing), and if
the record is missing it removes only its own shortcuts and tells the user where the rest is.

The app identity is a single value: `build.mjs` passes `EAC_APP_ID`
(`com.deepseek.dsh.desktop`) to `makensis`, and the installer, the uninstaller and both
registry keys use that one define. Changing it means changing `build.mjs`; it is not a
per-build flag.

## Tests

`dsh-desktop/tests/windows-native-installer.test.mjs` runs the **real assembler** on a
KB-scale fixture and feeds the manifest it writes straight into `build.mjs`, then builds for
real with `makensis` and inspects the result with `7z l -slt` / `7z x`: every payload file at
its staged path with an unchanged size, sampled files extracted and compared byte for byte,
spaces, a name without an extension and non-ASCII names surviving, the shipped ownership record
identical to the generated one, and a missing-piece matrix (app executable, DLL, addon, plugin,
a non-regular entry, an app list without an executable or a DLL, a wrong package kind, a
missing node, entry or redistributable, an `.exe`-less stub) each refused before `makensis` is
called. The suite skips the compile cases (with a stated reason) when `makensis` or `7z` is
unavailable.

What a Linux cross-compile cannot show — the shortcut actually launching, the uninstaller
running, the installer's own pages — is asserted statically on the NSIS sources and marked as
such in the test names and comments. This host has neither Windows nor wine, so the uninstaller
has never been executed: every statement above about its behaviour is a reading of
`installer.nsi` and of the JavaScript that writes the record. A Windows run remains the
acceptance step for those.
