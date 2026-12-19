# FerroSSH

> Download installers and portable builds: [GitHub Releases](https://github.com/mzbzyc/FerroSSH/releases)

[简体中文](README.md) | **English**

An SSH client written in Rust (M0–M11: core capabilities + enhanced authentication + saved sessions and MobaXterm import + single instance / session editing and export / restart restore / SFTP file management + terminal directory following / SFTP double-click interaction + theme settings / SFTP efficiency enhancements / sidebar groups, drag sorting and color tags / double-click direct connect / CLI arguments + file-based configuration / command palette and keybindings / tabs and terminal enhancements / themes, workspaces and login tasks / notification center / draggable sidebar splitter + installers / portable build).

> The project was originally named `rustssh` and has been renamed to **FerroSSH**: the desktop executable is `ferrossh-desktop.exe`, the CLI is `ferrossh-cli`, the configuration directory is `~/.ferrossh` (env var `FERROSSH_HOME`, portable directory `ferrossh-data`), and the keychain service name is `FerroSSH`. Old `~/.rustssh` data and old keychain entries are intentionally not migrated (you may delete them manually). The repository contains:

- `crates/ssh-core`: SSH capability layer (`russh` 0.66 + `russh-sftp` 4.0), including `~/.ssh/config` parsing, authentication (password / private key / encrypted key passphrase / ssh-agent), interactive shell (streaming CLI API + split read/write GUI API), SFTP list / chunked streaming upload and download (with progress callbacks) / mkdir / rename / delete (file or empty dir) / recursive delete (returns entry count) / permission and mtime metadata, remote shell cwd watcher (Linux `/proc` / macOS `lsof`), TOFU host key verification (`known_hosts`), system keychain credential storage, port forwarding (local `-L` / remote `-R` / dynamic SOCKS5 `-D`), `ProxyJump` multi-hop bastions, saved session profiles (`~/.ferrossh/sessions.json`, storing auth references only, never plaintext passwords), MobaXterm session import and export (ssh config / MobaXterm, no passwords included).
- `crates/ssh-cli`: command-line demo validating `ssh-core` (including `sessions` subcommands to manage / import / export saved sessions).
- `apps/desktop`: Tauri 2 + React + TypeScript + xterm.js desktop app (single instance + CLI `[user@]host[:port]` / `ssh://` open, sidebar "My Sessions" with group tree / collapse / drag sorting / color tags / double-click connect + `~/.ssh/config` hosts, session import / export, session editing, restore tabs after restart, connect dialog, host key confirmation dialog, multi-tab terminal, split view, terminal search, broadcast input, snippets, port forwarding, SFTP panel (dual-pane local/remote, context menu, multi-select batch recursive delete, breadcrumbs, favorites, permission/time columns, hidden files, direct download directory, follow pause/resume, "cd here"), theme settings (dark / light / system + terminal color schemes)).
- `.github/workflows/ci.yml`: CI (fmt / clippy / test / frontend build / `cargo audit` / `cargo deny`).
- `deny.toml`: `cargo-deny` dependency policy (license allowlist, source restrictions, duplicate versions, security advisories).
- `docs/mvp-plan.md`: MVP module breakdown, dependency list, Tauri IPC design, milestones, test matrix.
- `docs/dev-review.md`: development review and improvement plan (code issues D1–D14, UI/UX suggestions U1–U31, feature roadmap and schedule; in Chinese).

## Quick Start

### 0. Local toolchain (installed on drive D in the original setup)

| Item | Path / Version |
|---|---|
| Rust | `rustc 1.100.1` / `cargo 1.100.1`, target `x86_64-pc-windows-gnu` |
| `RUSTUP_HOME` | `D:\rust\rustup` |
| `CARGO_HOME` | `D:\rust\cargo` (`config.toml` configured with the `rsproxy.cn` sparse index mirror) |
| C compiler | `D:\tools\mingw64\bin\gcc.exe` (MinGW-w64 UCRT 16.2.0, required by C dependencies such as `ring`) |

Run `source scripts/dev-env.sh` once in Git Bash (or set the same environment variables in PowerShell):

```powershell
$env:RUSTUP_HOME = "D:\rust\rustup"; $env:CARGO_HOME = "D:\rust\cargo"
$env:Path = "D:\rust\cargo\bin;D:\tools\mingw64\bin;" + $env:Path
```

> `russh` uses the `ring` crypto backend instead of the default `aws-lc-rs`, so only gcc is needed — no cmake / NASM / MSVC.
>
> Building on Linux additionally requires `pkg-config` and `libdbus-1-dev` (for `keyring`'s secret-service backend).

### 1. CLI (requires Rust 1.89+)

```bash
git clone https://github.com/mzbzyc/FerroSSH.git
cd FerroSSH

cargo test                # ssh-core: 41 unit tests (config 6 + known_hosts 4 + jump 5 + profiles 6 + import 4 + export 2 + sftp 2 + appconfig 12) + 9 end-to-end integration tests

cargo run -p ssh-cli -- list
cargo run -p ssh-cli -- exec <alias-or-host> -- "uname -a"
cargo run -p ssh-cli -- ls <alias-or-host> /var/log
cargo run -p ssh-cli -- get <alias-or-host> /var/log/syslog ./syslog   # SFTP download (chunked streaming + progress)
cargo run -p ssh-cli -- put <alias-or-host> ./app.tar.gz /tmp/app.tar.gz  # SFTP upload
cargo run -p ssh-cli -- shell <alias-or-host>

# Port forwarding: -L local / -R remote / -D dynamic SOCKS5; multiple rules allowed, Ctrl+C to stop
cargo run -p ssh-cli -- forward <alias-or-host> -L 8080:127.0.0.1:80 -D 1080
cargo run -p ssh-cli -- forward <alias-or-host> -R 127.0.0.1:9000:127.0.0.1:22

# Jump host: --jump overrides ssh config ProxyJump; comma-separated for multiple hops; ssh config aliases work too
cargo run -p ssh-cli -- --jump bastion exec <alias-or-host> -- "uname -a"

# Enhanced authentication: encrypted key passphrase / ssh-agent
cargo run -p ssh-cli -- -i ~/.ssh/id_ed25519 --passphrase '***' exec <alias-or-host> -- "id"
cargo run -p ssh-cli -- -i ~/.ssh/id_ed25519_encrypted shell <alias-or-host>   # prompts interactively (no echo, up to 3 attempts) when --passphrase is omitted
cargo run -p ssh-cli -- --agent exec <alias-or-host> -- "uname -a"              # auto-detects SSH_AUTH_SOCK / OpenSSH pipe / Pageant
cargo run -p ssh-cli -- --agent-sock '\\.\pipe\openssh-ssh-agent' exec <alias-or-host> -- "id"

# First connection prompts for the fingerprint; type y to write ~/.ferrossh/known_hosts
cargo run -p ssh-cli -- --save-password shell <alias-or-host>   # stores the password in the system keychain

# Session management (~/.ferrossh/sessions.json; --sessions-file overrides the path)
cargo run -p ssh-cli -- sessions import-mobaxterm D:/path/to/MobaXterm.ini
cargo run -p ssh-cli -- sessions list
cargo run -p ssh-cli -- sessions delete <id>
cargo run -p ssh-cli -- sessions export --format ssh-config --output ./ssh_config   # export ssh config (no passwords)
cargo run -p ssh-cli -- sessions export --format mobaxterm --output ./MobaXterm.ini # export MobaXterm bookmarks
```

Common options (accepted before or after the subcommand): `--user`, `--port` / `-p`, `--identity` / `-i`, `--password`, `--passphrase`, `--agent`, `--agent-sock`, `--save-password`, `--insecure` (skip host key verification, testing only), `--config`, `--jump`, `--sessions-file`.

> In Git Bash, passing remote absolute paths (e.g. `/etc`) to a native exe is rewritten by MSYS into Windows paths; prefix with `MSYS_NO_PATHCONV=1`, and write local paths in Windows form such as `D:/temp/x.bin`.

Authentication order: `--agent` / `--agent-sock` > `--identity` private key > first existing `IdentityFile` in ssh config > `--password` > password saved in keychain > interactive prompt.

Security note: `--passphrase` appears in the process command line; interactive input (no echo) is safer. Passwords and key passphrases are echoed as `*` in the terminal (falls back to plain read when raw mode is unavailable).

### 2. Desktop app (requires Rust + Node 20+; WebView2 on Windows)

```bash
cd FerroSSH/apps/desktop
npm install
npm run tauri dev        # dev mode (starts Vite on port 1420 + compiles the Rust shell)
npm run tauri build      # build installers (Windows: NSIS .exe installer + MSI)

# Compile the release executable only (no installer bundle), then build the portable zip
npm run tauri build -- --no-bundle
(cd ../.. && bash scripts/package-portable.sh)   # produces dist-portable/FerroSSH-<version>-windows-x64-portable.zip
```

> Frontend-only checks: `npm run build` (`tsc` type check + `vite build`), `npm test` (vitest). Regenerate icons: `node scripts/gen-icons.mjs`.
>
> Troubleshooting: `devUrl` and Vite both use `127.0.0.1:1420`. If you get a blank window (WebView2 renderer crash) in a restricted terminal / sandbox job, set `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--no-sandbox`; normal double-click launches do not need it.

## Features

### Host key verification (TOFU)

1. `ssh_connect` uses `HostKeyPolicy::Strict` by default: the russh handshake records the server public key's SHA256 fingerprint and compares it against `~/.ferrossh/known_hosts` **before any authentication data is sent**.
2. Unknown host → returns `ConnectError::HostKeyUnknown { host, port, fingerprint }`; the frontend shows `HostKeyDialog`.
3. Clicking "Trust and continue" retries with `trustHostKey: true`; the backend appends the entry with `HostKeyPolicy::TrustAndRecord` and continues authentication.
4. Fingerprint mismatch → returns `ConnectError::HostKeyMismatch { expected, actual }`, blocks immediately, and never sends the password.
5. CLI behaves consistently: prompts `[y/N]` on first connection.

known_hosts format (one entry per line): `<host>:<port> SHA256:<base64>` at `~/.ferrossh/known_hosts`.

### Credential storage

- The desktop connect dialog's "Save password to system keychain" stores credentials after successful authentication (Windows Credential Manager / macOS Keychain / Linux Secret Service) under `(service="FerroSSH", account="user@host:port")`.
- When the password field is left blank, saved passwords in the keychain are tried automatically.
- Passwords are wrapped in `zeroize::Zeroizing<String>` and cleared when they go out of scope.
- `ssh_forget_password(user, host, port)` removes a saved password.

### Private key passphrase and ssh-agent

**Encrypted private key passphrase**
- `Auth::PrivateKey { path, passphrase }` forwards the passphrase to `russh::keys::load_secret_key` (supports OpenSSH new format / PKCS#8 / PKCS#5 encrypted keys).
- Error distinction: `SshError::PrivateKeyEncrypted { path }` (passphrase needed but missing) / `SshError::PrivateKeyDecrypt { path, reason }` (wrong passphrase) / `SshError::Key` (other, e.g. missing file).
- `ssh_core::private_key_needs_passphrase(path)` probes before connecting; `ssh_core::unlock_private_key(path, passphrase)` validates locally without sending network packets.
- The desktop connect dialog has a "Key passphrase" field; the backend maps errors to clear messages.
- When the CLI is given an encrypted key without `--passphrase`, it prompts interactively (echoes `*` in raw mode) and allows up to 3 attempts after local unlock failures.

**ssh-agent**
- `Auth::Agent { sock: Option<PathBuf> }`: when `sock` is `None`, auto-detects — `SSH_AUTH_SOCK` on Unix; on Windows tries the named pipe from `SSH_AUTH_SOCK` → OpenSSH default pipe `\\.\pipe\openssh-ssh-agent` → PuTTY Pageant.
- Authentication flow: `request_identities()` lists agent identities → `authenticate_publickey_with` one by one (certificate identities use `authenticate_certificate_with`) signed by the agent; if the server or agent rejects an identity, tries the next; reports `SshError::Agent` / `SshError::Auth` when all fail.
- Private keys never leave the agent process; only signatures are returned.
- The desktop connect dialog has "Use ssh-agent authentication" (takes precedence over key and password), with an optional custom socket / named pipe field (blank = auto-detect); CLI uses `--agent` / `--agent-sock`.
- Note: PuTTY Pageant streams connect lazily, so connections appear to "succeed" until the first request fails with EOF when Pageant is not running — this is reported uniformly as "no usable ssh-agent found".

### SFTP file panel (desktop)

- The `SFTP` button on the right of the tab bar opens / collapses the panel for the current session; **click to select (Ctrl multi-select / Shift range-select), double-click a directory to enter, double-click a file to download, double-click `..` to go up**; the top shows clickable breadcrumbs.
- Columns: type icon (`DIR` / `FILE`), name, permissions (`rwxr-xr-x`), modified time (`MM-DD HH:mm`), size; hidden files (starting with `.`) are hidden by default and can be enabled in settings.
- Download: double-click a file or click the `↓` button. Settings choose "Ask every time (Save As)" or "Download directly to directory" (blank = system download directory); a notice shows the saved path. Right-click a directory → "Download directory" recursively downloads the whole tree (creates matching subdirectories under the download directory, keeps empty directories, max depth 16).
- Upload: "Upload" multi-selects local files, or **drag local files / folders into the window** to upload to the current directory; "Upload folder" multi-selects local folders and recursively creates remote directories and uploads every file (empty directories included, max depth 16 to guard against symlink loops); in dual-pane view, double-click a file in the local list or select and click "Upload" — selected directories are uploaded recursively too.
- Dual-pane view (enabled in settings): left "Local files" lists a local directory (defaults to the system download directory; enter subdirectories / go up / refresh / upload), right lists remote files.
- Context menus: directory "Open / cd to here in terminal / Download directory / Rename / Delete / Copy path / Favorite", file "Download / Rename / Delete / Copy path / Copy file name", blank area "New directory / Upload files here / Refresh / cd to here in terminal / Copy current path / Favorite current directory".
- Multi-select and batch delete: the toolbar shows "Delete selected (N)"; the confirmation dialog lists selected items and counts recursively deleted entries (e.g. "Will recursively delete 4 items (1 directory, 3 files)"); deleting a directory removes all contents; empty directory / single-file deletion also shows entry counts.
- Favorite directories: `☆/★` toggles the current directory; a "Favorites" dropdown jumps quickly (stored in `state.json.sftpFavorites`).
- New directory / rename: name validation rejects empty values, names containing `/`, and `.` / `..`; errors are localized (not found / permission denied / server rejected / unsupported / disconnected / timeout).
- Follow terminal directory: the "Follow" button (on by default, stored in `state.json.sftpFollow`) switches the SFTP directory when the terminal cwd changes, from three sources:
  1. Parsed `cd` commands (absolute / relative, `..`, `~`, no-arg home, `cd x && ...`);
  2. Shell-reported OSC 7 (`ESC ] 7 ; file://host/path`);
  3. Backend **shell cwd watcher**: runs one `exec` to locate the login shell process of the same connection via `SSH_CONNECTION`, polling `/proc/<pid>/cwd` (Linux) or `lsof` (macOS) every 0.4s — covers `pushd` / variables / globs / tab completion that cannot be parsed statically.
- **Manual navigation pauses following**: when double-clicking a directory, breadcrumbs, or favorites while following is enabled and the terminal cwd is known, following pauses automatically and the button turns amber ("Paused · Resume follow"); clicking resumes and returns to the terminal cwd. When following is off, SFTP keeps its own browsing position.
- **When the terminal cwd points to a deleted directory** (e.g. `rmdir $(pwd)`), SFTP load failure falls back to the parent directory and shows a notice.
- **Two-way sync**: "cd here" below the path bar sends `cd '<current directory>'` to the terminal and focuses it; the cwd watcher reports the new cwd and following resumes automatically.
- Progress: the bottom progress bar shows file name and percentage for uploads/downloads (backend emits `sftp://progress` every 512KB); transfers stream in 64KB chunks over a lazily opened, cached SFTP channel reusing the current SSH connection.
- Transfer center and conflict handling: all uploads / downloads (drag-and-drop, dual-pane upload, double-click download, recursive directory transfers) go through a serial queue at the bottom of the SFTP panel, with per-task progress and status. Running tasks can be cancelled (stops at the next 64KB chunk boundary, status "Cancelled", retryable); single-task retry / remove from queue / retry failed / clear finished are supported, and the status bar shows "Transferring N". Settings → SFTP offers the conflict policy "Ask every time / Overwrite / Skip / Rename"; when asking, a dialog lists conflicting files with one-click choices (Overwrite / Skip duplicates / Auto rename / Cancel). Auto rename generates `name (1).ext` (preserving the extension and avoiding existing names). Settings → SFTP also provides "Transfer rate limit" (KB/s, 0 = unlimited, average rate controlled by cumulative chunk bytes).

### Productivity features (M4)

**In-terminal search**
- Press `Ctrl+Shift+F` while the terminal is focused to open the search bar; input highlights and jumps immediately (`SearchAddon`).
- `Enter` next, `Shift+Enter` previous, `Esc` closes and returns focus to the terminal, `Aa` toggles case sensitivity.

**Split view**
- The `Split` button on the tab bar selects another open session; both terminals appear side by side with title bars.
- Click either pane (or its tab) to switch focus; the focused title bar highlights; closing the focused pane promotes the other to the main pane; "Cancel split" returns to a single pane.

**Broadcast input**
- The `Broadcast` toggle on the tab bar sends keyboard input to **all connected sessions** (the status bar shows `Broadcast: N sessions`).
- Useful for typing the same command on many machines; snippets also respect the broadcast toggle.

**Snippets**
- The `Snippets` button opens the snippets panel; clicking sends the command to the current session (or all targets when broadcasting).
- Built-in examples ("Disk usage / Memory and load / Listening ports"); add (name, command, whether to append Enter) and delete; stored in `snippets.json`.

**Port forwarding**
- The `Forward` button opens the management dialog with three kinds (reusing the current SSH session, no extra connection):
  - `-L` local forwarding: listen on local `bind_host:bind_port`, tunnel through SSH to a remote-reachable `target_host:target_port`;
  - `-R` remote forwarding: ask the server to listen on `bind_host:bind_port`, tunnel incoming connections to a local-reachable `target_host:target_port`;
  - `-D` dynamic forwarding: local SOCKS5 proxy (no auth, CONNECT only, remote DNS resolution), e.g. `socks5://127.0.0.1:1080`.
- Port `0` lets the system / server pick a port; the list shows the actual port; stop anytime to release it.
- When a session disconnects or a tab closes, all forwards belonging to that session are stopped automatically.

**Jump hosts (ProxyJump)**
- The connect dialog has a "Jump host ProxyJump" field: supports `[user@]host[:port]`, comma-separated multi-hop, and `~/.ssh/config` aliases (selecting a host in the sidebar pre-fills its config `ProxyJump`).
- Implemented by opening the next hop's SSH connection through the previous hop's `direct-tcpip` channel (`russh::client::connect_stream`); jump hosts also go through known_hosts verification (unknown fingerprints prompt with the jump host's `host:port`).
- Jump host credentials: prefer the jump host's `IdentityFile` from ssh config (if encrypted, fall back to auto-detected ssh-agent — there is no interactive passphrase prompt for jump hosts), otherwise the password saved in the system keychain (connect to the jump host once with save-password). CLI supports `--jump` and ssh config `ProxyJump` as well.

### Saved sessions and MobaXterm import (M5)

**Session model (`crates/ssh-core/src/profiles.rs`)**
- `SessionProfile { id, name, host, port, user, auth, group, colorTag, jump, source, passwordRequired, createdAt, lastUsedAt }`.
- `AuthRef` has only three variants: `Keychain { entry }` (password in the system keychain), `PrivateKey { path }` (passphrase never persisted), `Agent` — **there is no password field in the type**, guaranteeing plaintext passwords never reach config files.
- Stored in `~/.ferrossh/sessions.json` (`{ "version": 1, "profiles": [...] }`), written atomically via temp file + rename; corrupt files produce an error rather than being silently overwritten.
- `upsert` fills in id, `createdAt`, falls back to `user@host` for an empty name and `user@host:port` for an empty keychain entry name; updates by id preserve `createdAt` and `lastUsedAt`.
- `lastUsedAt` is updated by `ssh_connect` via `profileId`; saving a password to the keychain clears `passwordRequired`.

**MobaXterm import (`crates/ssh-core/src/import/mobaxterm.rs`)**
- Parses `[Bookmarks]`, `[Bookmarks_1]`, `[Bookmarks_2]`… sections of `MobaXterm.ini`: `SessionName`, `Host`, `Port`, `UserName`, `SubRep` (`\` becomes a group path such as `prod/web`), `PrivateKey` (`~` expanded), `RemoteCommand`, `ProxyJump`, and gateway fields `GatewayHost` / `GatewayUserName` / `GatewayPort` (combined into a jump host spec).
- Tolerant: ignores unknown keys (e.g. port forward rules), skips non-SSH bookmarks without `Host`, strips quotes and decodes `%XX`; supports UTF-8 (with BOM), UTF-16 LE/BE (with BOM) and ANSI (lenient decoding so Chinese session names stay intact).
- **Passwords are never imported**: `Pass` and similar fields (MobaXterm encrypted storage) are neither read nor written; imported password sessions are flagged `passwordRequired`.
- Deduplication: name + host + port + user (case-insensitive) skips existing sessions, so importing the same file twice creates no duplicates.
- Returns an import summary `{ source, total, imported, skipped, passwordRequired }`.

**Desktop**
- The sidebar has "My Sessions" and "SSH Config" sections sharing the top search box; "My Sessions" shows name, group, `user@host:port`, "password / passphrase required" hints, and edit / delete buttons.
- The "Import" button opens a file dialog for `MobaXterm.ini`, shows a summary (imported / skipped / password required) and refreshes the list.
- Clicking a saved session opens the connect dialog pre-filled with host / port / user / key / agent / jump host and a hint banner when needed.
- When creating a connection, "Save as session after connecting" generates a `Keychain` / `PrivateKey` / `Agent` reference without storing plaintext passwords or passphrases.

**CLI**
- `sessions list`, `sessions import-mobaxterm <path>`, `sessions delete <id>`.

### Session editing / export / restart restore and single instance (M6)

**Single instance**
- Uses `tauri-plugin-single-instance`: launching `ferrossh-desktop.exe` again does not open a second window; the new process exits immediately and the existing window is un-minimized, shown and focused.

**Session editing and sorting**
- "My Sessions" sorts by `lastUsedAt` descending (most recently connected first with a green "Recent" tag), then by name; search matches name / host / user / group.
- Clicking a session or the `✎` button opens the connect dialog titled "Edit or connect session", with a "Group" field and a "Save changes" button (saves config only, no connection).
- Saving preserves `source` / `colorTag` / `createdAt`; unchanged auth keeps `passwordRequired`, changed auth resets it to `false`; empty host / user is rejected.

**Export sessions**
- The sidebar "Export" button opens the export dialog with OpenSSH ssh config or MobaXterm format, saved via a Save As dialog.
- `crates/ssh-core/src/export.rs`: `export_ssh_config` (one `Host <alias>` block per session: `HostName` / `User` / non-22 `Port` / `IdentityFile` / `ProxyJump`; whitespace / `#` / `"` in aliases become `-`, duplicates get `-2`, `-3`; values with spaces are quoted) and `export_mobaxterm_ini` (`[Bookmarks]`, `[Bookmarks_1]`…, `SubRep`, `SessionName`, `Host`, `Port`, `UserName`, `PrivateKey`, `ProxyJump`, with `%`→`%25`, space→`%20`, Tab→`%09` encoding).
- **Neither format exports passwords / passphrases / keychain entries**, only auth references; exported MobaXterm files can be re-imported (round-trip unit test).

**Restart restore**
- Open tabs are persisted to `state.json` (replacing the old `localStorage` key `ferrossh.tabs.v1` since M9; old data migrates on first launch): only connection parameters are saved, **passwords, passphrases, save-password / save-session flags and one-time fields are cleared**; up to 20 tabs are restored.
- On restart, tabs appear as "disconnected" placeholders with pending styling, "Last session: <name>" and `user@host:port`, a note that passwords are not saved, and a "Reconnect" button; the status bar shows "Disconnected" and split / broadcast / snippets / forward / SFTP are disabled.
- Clicking "Reconnect" opens the pre-filled connect dialog (with a hint for saved sessions needing passwords); on success it **replaces** the placeholder tab; closing a placeholder does not call backend disconnect.

**SFTP file management**
- `crates/ssh-core/src/sftp.rs` adds `create_dir` / `remove_file` / `remove_dir` / `rename` / `delete(path, is_dir)` and maps SFTP status codes to friendly errors (not found / permission denied / server rejected / unsupported / disconnected / timeout).
- Tauri adds `sftp_mkdir` / `sftp_delete` / `sftp_rename`.
- `SftpPanel` has "New directory" at the top, and `✎` rename / `×` delete per row (with confirmation; directories warn that only empty directories can be deleted), refreshing after each operation.

**CLI**
- `sessions export --format ssh-config|mobaxterm [--output <path>]` (stdout when `--output` is omitted).

### Themes / sidebar enhancements / SFTP P0–P1 / CLI arguments (M8)

**Themes and settings (`settings.ts` + `SettingsDialog.tsx`)**
- Settings open from the sidebar; changes apply immediately and persist to `settings.json` (file-based since M9; the old `localStorage` key `ferrossh.settings.v1` migrates on first launch):
  - Theme: dark / light / system (`matchMedia("(prefers-color-scheme: light)")` reacts to system changes; effective value written to `document.documentElement.dataset.theme`, CSS variables switch the palette);
  - Terminal color scheme: follow app theme (dark → midnight blue, light → daylight) or fixed Solarized Dark / Solarized Light / Dracula / Monokai, applied directly via xterm `options.theme` (no terminal rebuild, no buffer loss);
  - Double-click file: ask every time (Save As) / download directly to directory; download directory can be typed, picked via system dialog, or filled with the system download directory;
  - SFTP: show hidden files (leading `.`), dual-pane view;
  - "Restore defaults" resets everything.
- Session color tags (`colors.ts`, 8 presets) are picked as colored circles in the connect dialog, saved to `SessionProfile.colorTag`, and shown as a dot before the session name in the sidebar.

**Sidebar enhancements (`SessionSidebar.tsx`)**
- Group tree: `group` segments split by `/` build a multi-level tree (e.g. `prod/web` → `prod` ▸ `web`), group headers show session counts, collapsible / expandable with persisted state (`ferrossh.groups.collapsed.v1`); search flattens matching results.
- Drag sorting: drag a session row before another; dragging across groups moves it into the target group; order persists (`ferrossh.profiles.order.v1`).
- Double-click direct connect: single click delays 230ms before opening the connect dialog; double-click skips the dialog and connects with saved credentials (falls back to the dialog with error / password hint when `passwordRequired` is true or connection fails); recently connected sessions show a "Recent" tag.

**SFTP P0 / P1** (see "SFTP file panel" above)
- Backend: `FileEntry` gains `mode` and `modified`; `delete_recursive` returns entry count; `watch_shell_cwd` real cwd watcher; Tauri adds `sftp_delete_recursive` / `local_list_dir` / `take_launch_target`, `ssh://cwd` event; `SftpEntryDto` gains `mode` / `modified`.
- Frontend: context menus, Ctrl/Shift multi-select and batch recursive delete, permission / time columns, hidden files toggle, clickable breadcrumbs, favorites, direct download directory, dual-pane local upload, manual navigation pauses following, fallback on deleted cwd, "cd here" two-way sync, copy path / file name.

**Single-instance CLI arguments**
- `ferrossh-desktop.exe [user@]host[:port]` or `ferrossh-desktop.exe ssh://[user@]host[:port]/` opens a pre-filled connect dialog on first launch; when an instance is already running, the new process forwards the argument to the primary instance (`cli://open` event) and exits.
- `parse_open_target` skips the executable path, `-` switches and arguments containing path separators; host / user / port are validated.

### File-based configuration / command palette / tabs and terminal / themes, workspaces and tasks (M9–M11)

**Config directory and portable mode**
- All user data lives in one config directory, resolved in order: env `FERROSSH_HOME` > portable mode (`ferrossh-data/` next to `ferrossh-desktop.exe`) > `~/.ferrossh`.
- Layout:

| File / Directory | Purpose |
|---|---|
| `settings.json` | User settings (JSONC with `//`, `/* */` comments and trailing commas; `$schema` points to `settings.schema.json`) |
| `settings.schema.json` | JSON Schema for editor completion / validation |
| `keybindings.json` | Custom keybindings array `[{ "key": "ctrl+alt+9", "command": "view.toggleTheme", "when": "!terminal" }]`; later entries override defaults |
| `snippets.json` | Snippets (migrated from localStorage) |
| `tasks.json` | Login tasks `{ "version": 1, "tasks": [{ "id", "name", "profiles": [], "commands": [], "delayMs": 500 }] }` |
| `themes/*.json` | Custom theme files (ships with an example `nord.json`) |
| `workspaces/*.json` | Workspaces (saved tab sets) |
| `state.json` | UI state: last tabs, session order, collapsed groups, SFTP favorites / follow, recent commands |
| `sessions.json` / `known_hosts` | Saved sessions and confirmed host fingerprints (since M2 / M5) |

- First launch generates all default files (with commented templates and an example theme) without overwriting existing files; old `localStorage` keys migrate to the corresponding files and are cleared.
- Writes are atomic (temp file + rename); saving `settings.json` merges with existing disk content (unknown fields preserved, comments lost); corrupt files / JSONC syntax errors fall back to defaults with a notification instead of blocking startup.
- Hot reload: a backend thread polls watched config files' `(mtime, size)` every 900ms and emits `config://changed` with changed file names; the frontend debounces 150ms, reloads and compares normalized JSON with the last snapshot, applying only real changes and notifying "Configuration reloaded from disk". Self-writes do not trigger reload loops.
- Settings dialog: config directory display (with "Portable" badge), search filter, "Edit in settings.json", open settings.json / keybindings.json / tasks.json / themes folder / workspaces folder / config directory, reload config; each setting has a per-item reset button.

**Custom themes (`themes/*.json`)**
- Format: `{ "name": "Nord", "base": "dark" | "light", "colors": { "bg", "panel", "panel2", "border", "text", "muted", "accent", "accentStrong", "danger", "ok", "warn", "terminalBg" }, "terminal": { "background", "foreground", "cursor", "selectionBackground", "black" … "brightWhite" } }` (`colors` / `terminal` may include only the fields you need).
- Applied by using `base` as the base theme and writing `colors` as inline CSS variables on `documentElement`; terminal colors = base scheme from settings overridden by the theme's `terminal` fields.
- Settings dialog "Custom theme" dropdown (built-in / custom), "Import theme…" via a JSON file dialog (validates `base` and string color fields; same-name overwrites, duplicates get `-2`), "Delete" removes the selected theme file; externally deleted files fall back to the built-in theme.
- Backend commands `config_save_theme` / `config_import_theme_file` / `config_delete_theme`.

**Command palette, quick open and keybindings (M10)**
- Command palette: `Ctrl+Shift+P` or `F1` (or the "Commands" tab bar button) lists all 38 commands by category (View / Session / SFTP / Terminal / Tab / Theme / Settings / Workspace / Task), fuzzy search (`fuzzy.ts` subsequence scoring), empty query sorted by recent use (`state.json.recentCommands`, up to 12), unavailable commands greyed out, Enter runs / Esc closes.
- Quick open: `Ctrl+K` (not in terminal / input) fuzzy-searches saved sessions and `~/.ssh/config` hosts, or type `[user@]host[:port]` to connect directly ("Direct" always ranks first and opens the pre-filled connect dialog).
- Keybindings (`keybindings.ts`): built-in default table, later entries in `keybindings.json` override earlier ones; `when` supports `terminal` / `input` / `sftp` / `sidebar` / `connected`, with `!` negation and `&&`; global capture-phase listener (disabled while dialogs / palette are open; terminal character combos default to `!terminal` so they never steal shell input). Defaults:

| Shortcut | Command |
|---|---|
| `Ctrl+Shift+P` / `F1` | Show all commands |
| `Ctrl+K` | Quick open sessions (`!terminal && !input`) |
| `Ctrl+,` | Open settings (`!terminal`) |
| `Ctrl+W` | Close current tab (`!terminal && !input`) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Switch tabs by recent use |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` / `Ctrl+Shift+F` | Terminal copy / paste / find |
| `Ctrl+=` (or `Ctrl+Shift+=`) / `Ctrl+-` / `Ctrl+0` | Terminal font zoom in / out / reset |

- Keyboard shortcuts dialog (palette "Keyboard Shortcuts…" or settings button): search filter, per-command shortcut and source (default / custom / unbound), click a shortcut cell to record (requires Ctrl / Alt / Meta or F1–F12; Esc cancels; keeps `when`), saving writes `keybindings.json`; detects conflicts in the same context and highlights them with one-click replace; shows default values; per-item reset; open keybindings.json.

**Tabs and terminal enhancements (M10)**
- Tabs: double-click to rename (updates `restore.label`, kept across reconnect / workspace restore); context menu (rename / pin / close / close others); pinned tabs sort first with `◆` ("Close others" keeps pinned tabs); drag to reorder; `Ctrl+Tab` by recent use; `▾` overflow button when there are too many tabs.
- Terminal context menu: copy (`Ctrl+Shift+C`) / paste (`Ctrl+Shift+V`) / select all / find (`Ctrl+Shift+F`) / clear / font zoom in / out / reset.
- Terminal font size: `8–32px`, stored in `settings.json.terminalFontSize`, adjustable via shortcuts, context menu, and command palette; applies to pending placeholder tabs too.

**Workspaces and login tasks (M11)**
- Workspaces (`workspaces/<name>.json`, `{ "name", "updatedAt", "tabs": [{ "id", "title", "restore" }] }`, no passwords / passphrases): palette "Workspace: Save current tabs as workspace…" saves all current tabs; "Workspace: Open workspace…" lists workspaces (tab count, updated time) with open / delete; opening replaces current tabs (disconnecting connected sessions), auto-connects saved sessions that need no password (no host key prompt; failures or prompts stay as pending tabs with a notification), and focuses the first tab.
- Launch argument `--workspace <name>`: cold start opens the matching workspace once config and workspace list are ready (accepts name, file name or `<name>.json`, case-insensitive); notifies "Workspace not found" when missing; a second instance forwards via `cli://workspace`.
- Login tasks (`tasks.json`): each task `{ id, name, profiles, commands, delayMs }`; empty / omitted `profiles` matches all sessions, otherwise matches session id, name, host, `user@host` or tab title; after the shell is ready, waits `delayMs`, sends each command 120ms apart, then notifies; runs once per session automatically, can be re-run from the palette ("Task: Run login tasks for current session"); `tasks.json` changes apply via hot reload.

**Draggable sidebar splitter**
- The vertical line between sidebar and workspace is draggable to resize the sidebar (`180–520px`, default `280px`, stored in `settings.json.sidebarWidth`); dragging highlights the splitter, blocks text selection / terminal capture, and terminals / SFTP refit automatically.
- Double-click the splitter or press `Home` to reset; when focused, `←` / `→` adjusts by `16px`; Settings → Appearance → Sidebar width provides a slider and per-item reset; search "sidebar" jumps there.

**Status bar and notification center (M11)**
- Status bar left: connection status, host `user@host:port`, current directory; right: theme and terminal scheme (opens settings), config (opens config directory; "Config (portable)" in portable mode), notification center.
- Notifications: `notify()` appends to the notification list (up to 50 entries with time and level styling) and shows a 4.5s auto-dismiss toast; the notification center button shows unread count "Notifications (N)", opens a popover for history and one-click clear (current session list only).

## Desktop Structure

```
apps/desktop/
├── package.json / vite.config.ts / tsconfig.json
├── index.html
├── scripts/gen-icons.mjs          # Pure Node PNG/ICO icon generator
├── src/
│   ├── main.tsx / App.tsx         # Tabs (restore placeholders / rename / pin / drag / overflow / Ctrl+Tab), session state, TOFU retry, split / broadcast / snippets / forward, session management, file-based config loading and hot reload, command registry (38 commands) and global shortcuts, workspaces and login tasks, notification center, sidebar width drag, CLI args (connect target / --workspace)
│   ├── api.ts                     # invoke / listen wrappers, base64 helpers, error normalization
│   ├── config.ts                  # Config file types (ThemeFile / Keybinding / TaskDef / Workspace* / UiState / ConfigSnapshot), config_* wrappers, legacy localStorage migration reads
│   ├── settings.ts                # Settings model / normalization, theme resolution, CSS variables and custom themes, terminal schemes, download and SFTP options
│   ├── keybindings.ts             # Default keybindings, combo normalization, when evaluation, context detection and matching, conflict helpers
│   ├── fuzzy.ts                   # Subsequence fuzzy scoring (command palette / quick open)
│   ├── colors.ts                  # Session color tag palette
│   ├── cwd.ts                     # Remote path normalization, `cd` parsing, OSC 7 parsing (pure)
│   ├── sftpSort.ts                # SFTP list sorting (name / size / time, directories first, pure)
│   ├── transferQueue.ts           # SFTP transfer queue pure model (task creation / next queued / summary / conflict planTransfers, uniqueTransferName)
│   ├── uploadTree.ts              # Recursive upload pure logic (local tree expansion, remote dir creation list, per-dir conflicts)
│   ├── downloadTree.ts            # Recursive download pure logic (remote tree expansion, local dir creation list, per-dir conflicts)
│   ├── appModel.ts                # App-level pure model (Tab / session restore / sorting / form sanitization / config normalization / clamping)
│   ├── sessionBus.ts              # Session event bus: single global listener for ssh://data / ssh://closed / ssh://cwd dispatched by sessionId
│   ├── *.test.ts                  # vitest unit tests (cwd / fuzzy / keybindings / settings / colors / appModel / sftpSort / transferQueue / uploadTree / downloadTree, 72 tests)
│   ├── types.ts                   # HostSummary / ConnectRequest / ConnectError / Sftp* / LocalListing / CwdEvent / OpenTarget / Forward* / Snippet / SessionProfile / AuthRef / ImportSummary / ExportFormat
│   ├── styles.css                 # Dark / light theme variables + all component styles
│   └── components/
│       ├── SessionSidebar.tsx     # "My Sessions" (group tree / collapse / drag sort / color dots / double-click connect / edit / delete) + ~/.ssh/config hosts + search + import / export + settings entry
│       ├── ConnectDialog.tsx      # Host / port / user / group / color tag / password / key / key passphrase / ssh-agent / jump host / save password / save as session / save changes
│       ├── ExportDialog.tsx       # Export sessions (ssh config / MobaXterm)
│       ├── HostKeyDialog.tsx      # First-connect fingerprint confirmation
│       ├── SettingsDialog.tsx     # Settings dialog (left category nav / cross-category search / appearance and custom theme import/delete / terminal font family and line height / SFTP conflict policy and rate limit / config links and reload / per-item reset)
│       ├── KeybindingsDialog.tsx  # Keyboard shortcuts (search / record / conflict highlight and one-click replace / show defaults / reset / open keybindings.json)
│       ├── CommandPalette.tsx     # Command palette (categories / fuzzy search / recent / disabled items)
│       ├── QuickOpen.tsx          # Quick open (sessions / ssh config hosts / user@host direct)
│       ├── WorkspaceDialog.tsx    # Workspace list (open / delete / save current tabs)
│       ├── PromptDialog.tsx       # Generic single-line prompt (workspace naming)
│       ├── Modal.tsx              # Shared modal container (Esc / backdrop close, focus trap and restore, role=dialog aria-modal)
│       ├── Menu.tsx               # Shared menu container (role=menu, focus first item, arrow / Home / End navigation, Esc close, focus restore)
│       ├── Icon.tsx               # Inline SVG icon set (close / chevron / edit / settings / arrows / download / reset / split / folder / file)
│       ├── ErrorBoundary.tsx      # Render error boundary (fallback + retry)
│       ├── TerminalPane.tsx       # xterm.js + Fit/WebLinks/Search/WebGL addons + search bar + context menu + multi-line paste confirm + broadcast input + typed cd / OSC 7 / ssh://cwd tracking
│       ├── ForwardDialog.tsx      # Port forwarding manager (-L / -R / -D start, list, stop)
│       └── SftpPanel.tsx          # Remote/local file panel (breadcrumbs + Ctrl+L path input / dual-pane local context menu and multi-select / batch recursive delete / recursive directory upload and download / favorites / type icons and column sorting / permission and time columns / hidden files / direct download / dual-pane / follow pause-resume / cd here / bottom transfer center: serial queue, progress summary, retry and clear, cancel and rate limit / conflict confirmation dialog and policies)
└── src-tauri/
    ├── tauri.conf.json            # Window 1280x800, CSP, icons
    ├── capabilities/default.json  # core:default + dialog:default
    ├── icons/                     # Generated
    └── src/{main,lib}.rs          # 42 commands + 7 events + pump_shell background pump + single-instance plugin (disable with FERROSSH_NO_SINGLE_INSTANCE) + config watcher thread + CLI argument parsing (connect target / --workspace)
```

### IPC Protocol

| Direction | Name | Description |
|---|---|---|
| command | `ssh_list_hosts` | Read `~/.ssh/config`, return alias list (with `proxyJump`) |
| command | `ssh_connect` | Connect + host key verification + auth, returns `sessionId` and fingerprint; supports `jump`, `passphrase`, `useAgent` / `agentSock`, `profileId` (updates last used time); rejects with `ConnectError` on failure |
| command | `ssh_start_shell` | Open PTY shell and start background pump; also starts the remote shell cwd watcher emitting `ssh://cwd` |
| command | `ssh_write` | base64 keyboard input |
| command | `ssh_resize` | Resize PTY |
| command | `ssh_disconnect` | Close channel, stop session forwards, disconnect |
| command | `ssh_forget_password` | Remove saved password from keychain |
| command | `sftp_list` | List remote directory, returns `{ path, entries: [{ name, isDir, size, mode, modified }] }` |
| command | `sftp_download` | Remote → local, chunked streaming, returns bytes; optional `transferId` (for cancel) and `rateLimit` (bytes/s, 0 = unlimited) |
| command | `sftp_upload` | Local → remote, chunked streaming, returns bytes; optional `transferId` and `rateLimit` |
| command | `sftp_cancel` | Set the cancel flag for `transferId`; transfer stops at the next chunk boundary with "transfer cancelled" |
| command | `sftp_mkdir` | Create a single remote directory |
| command | `sftp_delete` | Delete remote file or empty directory (`isDir`) |
| command | `sftp_rename` | Rename / move remote file or directory (`from`, `to`) |
| command | `sftp_delete_recursive` | Recursively delete remote file or directory (refuses `/`), returns total entry count |
| command | `local_list_dir` | List local directory (`path` null → system download directory or home), returns `{ path, parent, entries }` |
| command | `local_delete` | Delete local files / directories (recursive), returns total entry count |
| command | `local_mkdir` | Create a folder under a local directory, returns new path |
| command | `local_reveal` | Reveal a local file / directory in the system file manager (Explorer / Finder / xdg-open) |
| command | `take_launch_target` | Take the connect target `{ user, host, port }` from the first-launch CLI (once) |
| command | `forward_start` | Start a `-L` / `-R` / `-D` forward, returns `{ id, sessionId, kind, bindHost, bindPort, targetHost, targetPort }` |
| command | `forward_stop` | Stop a forward and release its listening port |
| command | `forward_list` | List running forwards |
| command | `session_profiles_list` | Read `~/.ferrossh/sessions.json`, return `SessionProfile[]` |
| command | `session_profile_save` | Create / update a saved session (auto id, `createdAt`, keychain entry normalization), returns saved session |
| command | `session_profile_delete` | Delete session by id (does not delete keychain password) |
| command | `session_import_mobaxterm` | Parse `MobaXterm.ini` and merge into sessions file, returns `{ source, total, imported, skipped, passwordRequired }` |
| command | `session_export_profiles` | Export all saved sessions to a path, `format` = `ssh-config` or `mobaxterm` (no passwords), returns exported count |
| command | `config_load` | Input `legacy` (old localStorage data, optional); ensures config directory and default files exist and returns `ConfigSnapshot` |
| command | `config_save_settings` | Merge unknown fields and atomically write `settings.json` (sorted keys, comment header, `$schema`) |
| command | `config_save_state` | Atomically write `state.json` |
| command | `config_save_snippets` / `config_save_keybindings` / `config_save_tasks` | Validate and atomically write the corresponding JSON files |
| command | `config_save_theme` | Save a custom theme (`themes/<id>.json`), returns theme list |
| command | `config_import_theme_file` | Import an external theme JSON file (validated; same name overwrites, duplicates get `-2`), returns theme list |
| command | `config_delete_theme` | Delete a custom theme file |
| command | `config_save_workspace` | Input `name` / `tabs` / `file?`, save to `workspaces/<name>.json`, returns `{ name, file, updatedAt, tabCount }` |
| command | `config_load_workspace` | Read a workspace file `{ name, updatedAt, tabs }` |
| command | `config_delete_workspace` | Delete a workspace file (rejects path traversal) |
| command | `config_open` | Input `kind` (settings / keybindings / snippets / tasks / schema / themes / workspaces / dir), open with the default app or file manager |
| command | `take_launch_workspace` | Take the `--workspace <name>` value from the first-launch CLI (once) |
| event | `ssh://data` | `{ sessionId, dataBase64 }` terminal output |
| event | `ssh://closed` | `{ sessionId, reason }` connection closed |
| event | `ssh://cwd` | `{ sessionId, path }` remote shell cwd change (backend watcher) |
| event | `cli://open` | `{ user, host, port }` forwarded to the primary instance on second launch with a connect target |
| event | `sftp://progress` | `{ sessionId, direction, name, done, total }` transfer progress |
| event | `config://changed` | `string[]` changed config file paths (900ms mtime / size polling) |
| event | `cli://workspace` | `string` forwarded to the primary instance on second launch with `--workspace <name>` |

## CI and Dependency Security Audit

`.github/workflows/ci.yml` contains four jobs:

| Job | Content |
|---|---|
| `rust` (ubuntu + windows matrix) | `cargo fmt --all -- --check` (ubuntu only), `cargo clippy -p ssh-core -p ssh-cli --all-targets -- -D warnings`, `cargo test -p ssh-core` (in-process server and ssh-agent e2e), `cargo check -p ssh-cli`, `cargo check -p ferrossh-desktop` (windows only; Linux needs webkit2gtk) |
| `frontend` | `npm ci` + `npm test` + `npm run build` (tsc + vite) |
| `audit` | Installs `cargo-audit` and runs `cargo audit`, failing on RUSTSEC vulnerabilities |
| `deny` | Installs `cargo-deny` and runs `cargo deny check` (license allowlist, sources, wildcard versions, advisories; `deny.toml` ignores 3 unmaintained advisories of Linux secret-service transitive dependencies) |

Local execution (when GitHub access is limited, use the advisory-db mirror on gitcode cloned to `D:/rust/advisory-db`):

```bash
bash scripts/audit.sh          # equivalent to cargo audit --db D:/rust/advisory-db --no-fetch --stale
```

Current audit result: **0 vulnerabilities**; 6 `unmaintained` warnings (3 advisories RUSTSEC-2026-0370/0371/0372 for `zbus_names` / `zvariant` / `zvariant_derive` 4.x and 5.x from `keyring`'s Linux `secret-service` backend; not compiled on Windows / macOS). `cargo audit` does not fail on warnings by default.

Dependency policy check: `bash scripts/deny.sh` (equivalent to `cargo deny check`, uses root `deny.toml`; falls back to the local `D:/rust/advisory-db` mirror with `--offline` when GitHub is unreachable). Local result (cargo-deny 0.22.3): `advisories ok, bans ok, licenses ok, sources ok`. All workspace crates set `publish = false` so `allow-wildcard-paths` applies to internal path dependencies.

## Packaging and Release

### Windows installers / portable build

- `npm run tauri build`: produces NSIS installer `target/release/bundle/nsis/FerroSSH_<version>_x64-setup.exe` and MSI `target/release/bundle/msi/FerroSSH_<version>_x64_en-US.msi` (the first build downloads `%LOCALAPPDATA%\tauri\NSIS-*` and `WixTools-*`).
- `npm run tauri build -- --no-bundle` compiles the release executable only; then `bash scripts/package-portable.sh` produces `dist-portable/FerroSSH-<version>-windows-x64-portable.zip` (unzip and run `ferrossh-desktop.exe`; requires the system WebView2 Runtime).
- The local toolchain uses `x86_64-pc-windows-gnu`; artifacts are under `target/release/` at the workspace root.

### Code signing (to be integrated; requires a certificate)

1. Prepare an Authenticode certificate (OV / EV, `.pfx` or imported into the current user certificate store).
2. Configure `tauri.conf.json` → `bundle.windows` with `certificateThumbprint`, `digestAlgorithm: "sha256"`, `timestampUrl: "http://timestamp.digicert.com"`; inject the certificate via CI secrets.
3. `npm run tauri build` signs the exe and installers automatically (`Get-AuthenticodeSignature` verifies the result).

### Auto-update (to be integrated; requires a release server)

1. Generate updater signing keys: `npm run tauri signer generate -- -w ~/.tauri/FerroSSH.key`, put the public key into `tauri.conf.json` → `plugins.updater.pubkey`.
2. Add `tauri-plugin-updater` (`.plugin(tauri_plugin_updater::Builder::new().build())`, add `updater:default` to capabilities) and configure `plugins.updater.endpoints: ["https://<release-host>/FerroSSH/latest.json"]`.
3. Set `TAURI_SIGNING_PRIVATE_KEY` (with `bundle.createUpdaterArtifacts: true`) during release to generate `.sig` and `latest.json` and upload them to the endpoints.
4. Do not enable `createUpdaterArtifacts` before a release server is configured, or builds will fail.

## Current Limitations

- Dynamic SOCKS5 supports no-auth only; BIND / UDP ASSOCIATE are not supported.
- Jump hosts cannot prompt for a key passphrase separately: encrypted jump host keys can only be signed via auto-detected ssh-agent.
- ssh-agent is used for public key / certificate authentication only; agent forwarding (`SSH_AUTH_SOCK` to remote) is not implemented.
- SFTP supports recursive delete, batch delete, recursive directory upload / download (creating target directories and transferring files, including empty directories) and conflict policies (ask / overwrite / skip / rename), but resume is not supported. Cancellation takes effect at the next 64KB chunk boundary and keeps partially transferred data (incomplete local file for downloads, truncated remote file for uploads), so retry to overwrite. Rate limiting controls the average rate by cumulative chunk bytes (`sftpRateLimitKB`, 0–102400 KB/s, 0 = unlimited).
- Terminal directory following combines parsed `cd` commands + shell OSC 7 + a backend cwd watcher: the watcher requires Linux (`/proc/<pid>/cwd`) or macOS (`lsof`); other platforms silently fall back to the first two (so `pushd` / variables / tab completion changes are not tracked). The watcher matches the login shell via `SSH_CONNECTION`; a nested shell started inside the terminal is not tracked.
- On Linux the keychain relies on Secret Service (DBus + gnome-keyring / KWallet), with 3 unmaintained warnings in transitive dependencies (see above).
- Overly permissive Unix private key permissions (`mode & 0o077 != 0`) only print a warning during CLI connections, not block them; Windows does no permission check.
- MobaXterm `Pass` (encrypted passwords / passphrases) is not imported; imported password sessions prompt for the password on first connection (can be saved to the keychain).
- Restart restore (`state.json`) only restores connection parameters as disconnected placeholder tabs (no auto-reconnect, no passwords / passphrases), up to 20 tabs; opening a workspace only auto-connects saved sessions that need no password.
- Keepalive: sends a keepalive after 10s without server data, disconnects after 3 unanswered keepalives (detects half-open connections in ~30s); connect and SSH handshake each time out after 10s; on disconnect a banner appears at the top of the terminal, and "Reconnect" opens the pre-filled connect dialog (password / passphrase required again) without auto-reconnect.
- Config hot reload polls every 900ms (not filesystem events), so manual edits apply within ~1s; saving `settings.json` from the UI preserves unknown fields but loses handwritten comments; `keybindings.json` / `tasks.json` also lose comments when rewritten (JSONC is accepted when reading).
- Keybinding recording requires Ctrl / Alt / Meta or F1–F12; plain letters / symbols cannot be recorded; `when` contexts are limited to `terminal` / `input` / `sftp` / `sidebar` / `connected` (with `!` and `&&`).
- Custom themes (`themes/*.json`) can only override predefined color fields (UI variables + 16 terminal colors); arbitrary CSS, background images or fonts are not supported; there is no visual theme editor — edit JSON or import a theme file.
- Login tasks run once automatically after the shell is ready (writes `commands` after `delayMs`, without waiting for completion), text commands only; `tasks.json` edits require hot reload before connecting.
- Notification center entries live in memory (up to 50), cleared on restart; toasts dismiss after 4.5s.
- Old localStorage data is migrated to config files and cleared on first launch (downgrading loses these settings).
- Auto-update (Tauri updater) and installer code signing (Authenticode) are not integrated yet: they require a release server and a code signing certificate (see `docs/mvp-plan.md`).

## Verification Status

- ✅ Frontend: `npm install` + `npm run build` (tsc + vite) pass locally (82 modules); `npm test` (vitest) 72 unit tests pass (cwd 8 + fuzzy 4 + keybindings 12 + settings 13 + colors 2 + appModel 15 + sftpSort 4 + transferQueue 6 + uploadTree 4 + downloadTree 4).
- ✅ Full Rust verification (with a temporary Rust 1.100.1 GNU toolchain and MinGW-w64 gcc 16.2.0 installed): `cargo test -p ssh-core` passes 41 unit tests + 9 end-to-end integration tests (including the new `transfer_control_tracks_cancel_flag`); `cargo clippy -p ssh-core -p ssh-cli --all-targets -- -D warnings` passes; `cargo fmt --all -- --check` passes; `cargo check -p ferrossh-desktop` and the release build pass.
- ✅ Rebuilt packages (`npm run tauri build`, `x86_64-pc-windows-gnu`): `target/release/ferrossh-desktop.exe` (34 MB), NSIS `FerroSSH_0.1.0_x64-setup.exe` (6.58 MiB), MSI `FerroSSH_0.1.0_x64_en-US.msi` (9.98 MiB), portable zip `dist-portable/FerroSSH-0.1.0-windows-x64-portable.zip` (9.7 MB).
- ✅ Icons: `node scripts/gen-icons.mjs` generated and checked.
- ✅ `ssh-core`: `cargo test` passes — 41 unit tests (config 6 + known_hosts 4 + jump 5 + profiles 6 + MobaXterm import 4 + export 2 + SFTP error mapping and transfer control 2 + appconfig 12) + 9 end-to-end integration tests (`crates/ssh-core/tests/e2e.rs`, in-process russh server covering TOFU unknown/trust/match/tamper rejection, wrong password rejection, exec, interactive shell, local forwarding `-L`, dynamic SOCKS5 `-D`, jump host with two-hop fingerprints, encrypted keys (missing / wrong / correct passphrase) and public key auth, in-process ssh-agent (Windows named pipe / Unix socket), empty and unreachable agent errors).
- ✅ Formatting and static checks: `cargo fmt --all -- --check` passes; `cargo clippy -p ssh-core -p ssh-cli --all-targets -- -D warnings` passes.
- ✅ Dependency audit: `cargo audit` (0.23.0, local advisory-db mirror) scanned 608 dependencies — 0 vulnerabilities, 6 `unmaintained` warnings; CI workflow committed to `.github/workflows/ci.yml` (not yet executed on GitHub).
- ✅ `ssh-cli`: `cargo build -p ssh-cli` passes; passphrase prompt flow verified via piped input.
- ✅ `ferrossh-desktop` backend: `cargo check` and `cargo build -p ferrossh-desktop` pass.
- ✅ Real host integration (`OpenSSH_9.6p1 Ubuntu 24.04`): TOFU fingerprint matches `ssh-keyscan`, exec output correct, SFTP ls / put / get sha256 identical, `--save-password` keychain reconnect works, `-L` / `-D` / `-R` forwarding verified, `--jump` and ssh config `ProxyJump` verified, encrypted key / agent auth verified.
- ✅ Desktop end-to-end (CDP-driven real WebView2) across M4–M11: connect dialog controls, encrypted key and agent errors, password connect, SFTP double-click interaction, terminal directory following (`cd`, OSC 7, backend watcher, manual pause/resume), themes and settings, sidebar groups / drag / color tags, dual-pane SFTP, recursive delete confirmation, direct download, local upload, "cd here", restart restore placeholders, single-instance CLI forwarding, custom themes, command palette (38 commands), quick open, keybinding recording and conflicts, tabs rename / pin / drag / overflow / Ctrl+Tab, workspaces, login tasks, notifications, draggable sidebar splitter — all passing with zero JS errors.
- ✅ Packaging (previous builds, `npm run tauri build`, `x86_64-pc-windows-gnu`): `target/release/ferrossh-desktop.exe` (~34.4 MB), NSIS `FerroSSH_0.1.0_x64-setup.exe` (~6.5 MiB), MSI `FerroSSH_0.1.0_x64_en-US.msi` (~9.9 MiB), portable zip `dist-portable/FerroSSH-0.1.0-windows-x64-portable.zip` (~10 MB).
- ✅ Dependency policy: `bash scripts/deny.sh` passes (`advisories ok, bans ok, licenses ok, sources ok`).
- ⚠️ Not done: installer double-click / silent install test (to avoid changing the local system); code signing and auto-update are not integrated (see "Packaging and Release").

## License

This project is licensed under the [MIT License](LICENSE).
