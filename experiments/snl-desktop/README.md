# Ciena SAOS Node Launchpad desktop

Ciena SAOS Node Launchpad uses a native Electron app on macOS ARM64, Linux x64 and Windows x64.
It runs the same generators as the standalone HTML and static site. Its only
device connection is the read-only **MultiCFG Agg** pull over SSH; it does not
send configuration to devices. Remote translator validation still requires internet.
The builds are unsigned; macOS builds are not notarized. Windows ARM64 is not built.

## Build and launch from a trusted source checkout

Use Node 24.12 or later and install each project's locked dependencies:

```sh
npm ci
npm ci --prefix experiments/snl-desktop
npm run typecheck
npm run typecheck --prefix experiments/snl-desktop
npm test --prefix experiments/snl-desktop
```

The desktop install applies a version-checked node-gyp compatibility patch for
tar 8. Do not skip install scripts; packaging verifies the patch before building.
Run `npm run test:build-dependencies --prefix experiments/snl-desktop` to check
both local and streamed node-gyp header extraction.

Build on the target operating system so native dependencies match:

```sh
# macOS ARM64
npm run package:mac --prefix experiments/snl-desktop
# Linux x64
npm run package:linux --prefix experiments/snl-desktop
# Windows x64
npm run package:win --prefix experiments/snl-desktop
```

Use the exact new output path printed by the packaging command, not an arbitrary
older directory under `release/`. macOS builds contain `Ciena SAOS Node Launchpad.app`
and `Ciena-SAOS-Node-Launchpad-<version>-mac-<arch>.dmg` with a `.dmg.sha256` sidecar;
Linux builds print their `snl-desktop` executable,
`Ciena-SAOS-Node-Launchpad-<version>-linux-<arch>.tar.gz` archive and SHA256 sidecar.
Windows builds print the unpacked `Ciena SAOS Node Launchpad.exe` and
`Ciena-SAOS-Node-Launchpad-<version>-win-x64-portable.exe` with a `.exe.sha256` sidecar.
Every output folder also gets a copy of `Install Instructions.txt`, which is
shown in the `.dmg` window and included in the Linux tar archive; CI uploads it
with each platform's artifacts. Keep it in step with the root README's
**Standalone App Install Instructions** section.
`<version>` is the SNL release version: the desktop app has no separate version
number. Bump it from the repository root with `npm version`, never in this folder.
Verify final artifact checksums before use.
Electron Builder's implicit publishing is disabled; only the release workflow
uploads verified assets. Local packaging does not publish or require repository
metadata to be auto-detected from a worktree's `.git` file.

The shared icon source is `src/assets/rocket.svg` at the repository root.
The desktop `build/icon.png`, `build/icon.icns` and `build/icon.ico` are
rasterized from that vector for Linux, macOS and Windows respectively; keep
them in sync when changing the icon. The PNG is also bundled for window icons.

### macOS first launch

Open the `.dmg` and drag **Ciena SAOS Node Launchpad** onto **Applications**, then eject
the disk image and open the app from Applications. The current CI builds Apple
silicon (`arm64`, M1 and later); local packaging also supports Intel (`x64`)
when run on an Intel Mac. Choose the image matching your Mac.
The installed app needs no separate Node.js installation.

The macOS build is unsigned and not notarized. Follow your organization's
software policy and contact your administrator if macOS blocks it.

`package:mac` verifies the disk image with `hdiutil verify` and writes its SHA-256
sidecar. CI uploads the `.dmg` and sidecar alongside the existing app ZIP, after
the packaged smoke checks pass. These are workflow artifacts, not automatic
GitHub Releases unless called by the release workflow; signing and notarization remain separate work.

### Windows first launch

The Windows build is a single portable `.exe`; there is no installer. Copy it
to a local folder and run it. It extracts the app to a temporary folder on each
launch and removes it on exit, so the first window can take a few seconds. It
needs no separate Node.js installation. Only x64 Windows is built.

The `.exe` is unsigned. Before the first launch, verify the downloaded file
against its `.sha256` sidecar, for example in PowerShell:

```powershell
Get-FileHash .\Ciena-SAOS-Node-Launchpad-<version>-win-x64-portable.exe -Algorithm SHA256
```

Windows may block the unsigned app. Follow your organization's software policy
and contact your administrator if it cannot be opened.

CI uploads the portable `.exe` and its sidecar after the packaged smoke checks
pass against both the unpacked app and the portable `.exe`.

On Windows, private files are protected by access control lists (ACLs) instead
of POSIX permissions. Credential files referenced by `inventory.json` must grant
access only to you, SYSTEM and Administrators, must be regular files and must
not be links; otherwise the file is refused.

Linux must launch with the normal sandbox. Do not use `--no-sandbox`.
On Ubuntu 23.10 and later, AppArmor's
`kernel.apparmor_restrict_unprivileged_userns=1` stops the extracted app with
*The SUID sandbox helper binary was found, but is not configured correctly*.
For a trusted copy, run `sudo chown root:root linux-unpacked/chrome-sandbox`
and `sudo chmod 4755 linux-unpacked/chrome-sandbox` on a filesystem that is not
mounted `nosuid`. CI checks this on Ubuntu 24.04: it launches the shipped
archive with the sandbox, then again after this fix, which must succeed.
Changing host policy or installing a privileged helper requires the appropriate
administrator approval. Never disable global restrictions.

## Use the app

The header's **Download HTML** saves a bundled, self-contained standalone
SNL generator through a native save dialog, even offline. It does not include
the desktop-only MultiCFG Agg pull. The GitHub button opens the public project
in your default browser and requires network access.

The CLI / XML outputs are the same as in the standalone HTML. The app does not
send them to devices; apply them with your own tools after review.

**MultiCFG Agg** (desktop only) pulls running configurations from up to 50 node
addresses or inventory devices over SSH on port 22, four at a time, and adds each
successful capture to the page's offline aggregation. It opens an interactive
shell and sends only `set session more off` and `show running config
excluding-bootstrap` (falling back to `show running config` when a release rejects
it), or `show running config with-defaults` when selected, answering `--More--`
pages with a space. A node that fails or times out is reported and excluded; the
others continue. Only one pull runs at a time, and **Cancel** stops it. Output is
capped at 16 MB per node and 100 MB per pull. The standalone HTML does not include
this capability.

Addresses pulled successfully are added to the page's **Node List** with any
hostname found in the configuration, never credentials, so they can be picked
again from **Add from Node List**.

An optional `inventory.json` and the `host-keys.json` file in the Electron user-data
directory are loaded at startup. Inventory devices appear in MultiCFG Agg by
label; their addresses and credentials (environment variables or a private
credential file) stay in the desktop process.
Each address needs a port-22 pin in `host-keys.json`; the pin is checked before
credentials are sent. Without a matching pin, the connection is refused. Obtain
each SHA-256 fingerprint through an independently trusted channel, then create
the file using this format, replacing the placeholder with the verified fingerprint:

```json
{
  "hosts": [
    { "host": "192.0.2.1", "port": 22, "fingerprints": ["SHA256:<verified fingerprint>"] }
  ]
}
```

Only use trusted files, and restart the app after changing them.
On macOS this directory is `~/Library/Application Support/SNL Interactive/`;
on Linux it is `~/.config/SNL Interactive/`; on Windows it is
`%APPDATA%\SNL Interactive\`. These legacy profile paths, the
`com.ciena.snl.interactive` application ID, the `snl://app` origin and browser-storage
keys are intentionally unchanged, so existing preferences and files need no migration.

Ask the device administrator for the port-22 SSH host-key fingerprints and verify
them through an independent trusted channel. To inspect the keys presented by a
device, OpenSSH users can run `ssh-keyscan -p 22 <HOST> | ssh-keygen -lf - -E sha256`
and compare the resulting `SHA256:` fingerprints with the administrator's records.
The scan alone does **not** authenticate the device. Add only independently verified
fingerprints to the JSON array; multiple verified keys may be listed for one host.
Use the exact address or hostname entered in MultiCFG.

The file must be a regular file, not a link. On macOS and Linux, it must be owned
by the current user and inaccessible to group and other users; for example, run
`chmod 600 "host-keys.json"` from the profile directory. On Windows, its ACL must
grant access only to the current user, SYSTEM and Administrators. Restart the app
after adding or editing the file. An invalid file prevents desktop startup.

## Checks

`npm test` runs the MultiCFG SSH, host-key, inventory and Windows ACL tests
against an in-process SSH server. `npx electron smoke.cjs` checks the built app
(`npm run build` first). Use `test:packaged` against an exact packaged
executable. The Windows portable `.exe` does not pass DevTools pipes to the app
it launches, so run `test:packaged` against it with `--devtools-port`.
