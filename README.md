# Tasted

Tasted runs an **FTP or TFTP server** from your local machine directly inside VS Code, and includes a **multi-encoding serial terminal** with MobaXterm-class encoding, HEX, timestamp, and logging features.

Tasted is server-only: it does not include FTP/TFTP client views. Use any FTP client or TFTP utility on another device to connect to the server.

For a detailed Chinese developer guide aimed at C programmers, see the `DEVELOPMENT.md` file included with the extension.

## Features

### FTP server

- Start and stop the server from VS Code. Default endpoint: `0.0.0.0:21`.
- Configurable **root directory**, bind address, port, account, and access mode in VS Code Settings.
- Username/password login or optional `anonymous` login. The username and password are configured in VS Code Settings (machine scope).
- **Read-write** mode (default) allows uploads, deletes, and renames; **read-only** mode rejects all write commands.
- Supports **PASV/EPSV passive mode** and **PORT/EPRT active mode**.
- Supports common commands: `LIST`, `NLST`, `MLSD`, `RETR`, `STOR`, `APPE`, `DELE`, `RNFR/RNTO`, `MKD/RMD`, `SIZE`, `REST`, `CWD/PWD`, and more.
- Configurable passive-mode address, passive port range, connection limit, and idle/data timeouts.
- Every path is confined to the configured root; symlink escapes are rejected.
- Server events are written to the **Tasted Servers** Output panel.

> The FTP server is plain FTP, not FTPS/TLS. Use it only on trusted networks.
> `TYPE A` is transferred as binary; configure your client to use `TYPE I` for firmware and disk images.

### TFTP server

- Native UDP implementation supporting RRQ (clients download) and WRQ (clients upload).
- Configurable **root directory**, bind address, port, and access mode in VS Code Settings.
- **Read-only by default**; read-write mode and overwrite policy are configurable separately.
- RFC 2347/2348/2349 option negotiation: `blksize`, `timeout`, `tsize`.
- `octet` and `netascii` modes are supported for both downloads and uploads.
- Configurable maximum block size, timeout, retry count, and concurrent transfer limit.
- Uploads use a temporary file and rename on completion, so failed transfers do not leave a partial target file.
- Default port `69` for embedded devices. On Linux, binding port 69 requires privileges; use 1069/6969 or grant Node `CAP_NET_BIND_SERVICE`.
- Server events are written to the **Tasted Servers** Output panel.

> TFTP has no authentication, account, or directory listing. Keep it read-only unless you need device uploads, and use it only on trusted networks.

### Serial terminal

- **Multiple serial ports at once**: each port opens in its own editor tab, with independent encoding, HEX, timestamp, logging, and file-transfer state. Clicking a port that is already open focuses its tab.
- xterm.js terminal with ANSI colors, scrollback, copy/paste.
- Streaming encodings via iconv-lite, so multi-byte characters split across serial chunks are decoded correctly:
  UTF-8, UTF-16LE/BE, GBK/GB2312, GB18030, Big5, Shift_JIS, EUC-JP, EUC-KR, ISO-8859-1, Windows-1251/1252, KOI8-R, CP437/850, ASCII.
- Switch encoding/newline (CR/LF/CRLF/none) from the toolbar without disconnecting.
- Backspace sends DEL (0x7F) or BS (0x08, ^H), selectable from the toolbar; useful for bootloaders that reject DEL.
- HEX receive view, HEX send bar, millisecond timestamps, local echo, and log files.
- Baud rate, data bits, parity, stop bits, RTS/CTS, and XON/XOFF settings; send files over serial.

## Views

The **Tasted** activity bar container contains two views:

- **Serial Ports** — local serial devices.
- **Servers** — local FTP/TFTP servers. Expand a server to see its root, account, access mode, connections, and active transfers.

Right-click a server (or use the view title actions) to start, stop, configure, or open its root. The status bar shows whether the FTP/TFTP servers are running.

## Build and run

Requirements: Node.js 18+ and VS Code 1.85+.

```bash
cd /path/to/tasted
npm install
npm run build
```

`npm run build` runs:

1. `tsc --noEmit` for type checking;
2. generates the 128×128 tongue PNG icon in `media/icon.png`;
3. copies xterm assets into `media/vendor/`;
4. bundles the extension with esbuild into `dist/extension.js`.

Press `F5` to launch the Extension Development Host. If `.vscode/launch.json` is missing, create it:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Run Extension",
      "type": "extensionHost",
      "request": "launch",
      "args": ["--extensionDevelopmentPath=${workspaceFolder}"],
      "outFiles": ["${workspaceFolder}/dist/**/*.js"],
      "preLaunchTask": "npm: build"
    }
  ]
}
```

`.vscode/tasks.json`:

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "type": "npm",
      "script": "build",
      "label": "npm: build",
      "group": { "kind": "build", "isDefault": true }
    }
  ]
}
```

### Package a VSIX

```bash
npx @vscode/vsce package
# or: npm run package
code --install-extension tasted-0.1.1.vsix
```

## Configure the servers

Server settings can be edited in **Settings** or `settings.json`; they are machine-scoped, so a workspace cannot silently override them. The **Configure FTP Server** and **Configure TFTP Server** commands provide guided prompts and write the same settings. Use **Tasted Servers: Open Server Settings** to jump to them. Changes to a running server take effect after it is stopped and started again.

The master switch for privileged ports is `tasted.servers.privilegedPorts`. You can also run **Tasted Servers: Grant Privileged Port Access** from the Servers view title. On Linux this asks for administrator authorization through `pkexec`; see [Port permissions](#port-permissions).

### Server-wide settings

| Setting | Default | Description |
| --- | --- | --- |
| `tasted.servers.privilegedPorts` | `false` | Allow `pkexec`-assisted binding of privileged ports such as FTP `21` and TFTP `69` |

### FTP server settings

| Setting | Default | Description |
| --- | --- | --- |
| `tasted.servers.ftp.host` | `0.0.0.0` | Bind address; use `127.0.0.1` for localhost only |
| `tasted.servers.ftp.port` | `21` | Control port (privileged; see [Port permissions](#port-permissions)) |
| `tasted.servers.ftp.rootDir` | `${workspaceFolder}` | Root directory; all paths are confined to it |
| `tasted.servers.ftp.userName` | `tasted` | Account username |
| `tasted.servers.ftp.userPassword` | empty | Account password (plain text in settings; shown right below the username) |
| `tasted.servers.ftp.allowAnonymous` | `false` | Allow anonymous login |
| `tasted.servers.ftp.mode` | `read-write` | `read-write` or `read-only` |
| `tasted.servers.ftp.pasvHost` | empty | IPv4 address advertised in passive mode; empty = auto-detect |
| `tasted.servers.ftp.pasvMin` / `pasvMax` | `0` / `0` | Passive port range; both `0` = random ports |
| `tasted.servers.ftp.maxConnections` | `20` | Maximum simultaneous control connections |
| `tasted.servers.ftp.idleTimeoutSeconds` | `300` | Close idle sessions after this many seconds |
| `tasted.servers.ftp.dataTimeoutSeconds` | `120` | Data connection timeout in seconds |
| `tasted.servers.ftp.passiveTimeoutSeconds` | `30` | Wait time for a client to connect after PASV/EPSV |

The account username and password are stored in VS Code settings (`tasted.servers.ftp.userName` and `tasted.servers.ftp.userPassword`, machine scope). Edit them directly in Settings, or set them together with **Tasted Servers: Configure FTP Server** (also available by right-clicking the FTP Server node); leaving the password prompt empty keeps the current password. The password is stored in plain text in `settings.json`; leave it empty to disallow username/password login unless anonymous login is enabled.

### TFTP server settings

| Setting | Default | Description |
| --- | --- | --- |
| `tasted.servers.tftp.host` | `0.0.0.0` | Bind address |
| `tasted.servers.tftp.port` | `69` | UDP port (use 1069/6969 if binding 69 is not permitted) |
| `tasted.servers.tftp.rootDir` | `${workspaceFolder}` | Root directory; all paths are confined to it |
| `tasted.servers.tftp.mode` | `read-only` | `read-only` or `read-write` |
| `tasted.servers.tftp.allowOverwrite` | `true` | Allow uploads to replace existing files (read-write only) |
| `tasted.servers.tftp.blockSize` | `1468` | Maximum accepted `blksize` |
| `tasted.servers.tftp.timeoutMs` | `3000` | Retransmission timeout |
| `tasted.servers.tftp.retries` | `5` | Retransmissions before failing |
| `tasted.servers.tftp.maxTransfers` | `16` | Maximum concurrent transfers |

TFTP has no account or password by protocol design; restrict access by binding to `127.0.0.1` or by using a firewall.

### Start and connect

1. Adjust the settings above, then right-click **FTP Server** or **TFTP Server** → **Start**.
2. Connect from another device. For FTP:

   ```bash
   ftp <host-ip>
   # User: tasted (or anonymous if enabled)
   ```

   For TFTP:

   ```bash
   tftp -g -r firmware.bin <host-ip>
   tftp -p -l log.txt <host-ip>
   ```

### Port permissions

FTP now defaults to **21**, and TFTP defaults to **69**. Both are privileged ports, so binding them needs administrator authorization. VS Code does not allow an extension to elevate its own extension host, so Tasted provides a scoped switch instead:

1. Set `tasted.servers.privilegedPorts` to `true`, or run **Tasted Servers: Grant Privileged Port Access**.
2. On Linux, Tasted invokes `pkexec` when a server start fails with `EACCES`. Authenticate in the polkit dialog; Tasted then lowers `net.ipv4.ip_unprivileged_port_start` to the port being started (the **Grant Privileged Port Access** command uses the lowest privileged port in your configuration, for example `21`) and retries. This affects the whole machine until the next reboot.
3. On Windows and macOS, start VS Code as administrator, or use a port above `1024`.

To undo the Linux change immediately:

```bash
sudo sysctl -w net.ipv4.ip_unprivileged_port_start=1024
```

Alternatively, change the FTP/TFTP port to `2121`/`1069` and configure the client or device accordingly. On startup failure, the **Tasted Servers** Output panel reports the exact `EACCES` / `EADDRINUSE` reason.

## Configuration and storage

- Serial settings and all FTP/TFTP server settings are regular VS Code configuration entries. Server settings are machine-scoped; serial settings use normal user/workspace scope.
- The FTP username and password are stored in VS Code settings (machine scope) in plain text.
- Server logs go to the Output panel; serial logs can be written to files.

### Serial settings

| Setting | Default | Description |
| --- | --- | --- |
| `tasted.serial.defaultBaudRate` | `115200` | Default baud rate |
| `tasted.serial.defaultEncoding` | `utf8` | Default encoding (iconv-lite name, e.g. `gbk`) |
| `tasted.serial.defaultNewline` | `cr` | Newline sent by Enter |
| `tasted.serial.backspace` | `del` | Backspace sequence: `del` (0x7F) or `bs` (0x08, ^H) |
| `tasted.serial.dataBits` / `stopBits` / `parity` | `8` / `1` / `none` | Serial frame format |
| `tasted.serial.rtscts` / `xonxoff` | `false` | Flow control |
| `tasted.serial.dtr` / `rts` | `true` | Raise DTR/RTS on open |
| `tasted.serial.localEcho` / `showTimestamps` | `false` | Local echo / timestamps |
| `tasted.serial.fontSize` / `scrollback` | `13` / `10000` | Terminal appearance |
| `tasted.serial.sendFileDelayMs` | `20` | Delay between serial file chunks |
| `tasted.serial.logDirectory` | empty | Log directory; empty uses global storage `logs/` |

Some bootloader shells expect a plain BS (0x08) instead of DEL (0x7F). If Backspace does not work at a prompt, switch **Bksp** in the serial toolbar to **BS (^H)**, or press `Ctrl+H` (which always sends 0x08).

## Security notes

- FTP/TFTP server paths are resolved inside the configured root; symlink escapes are rejected.
- The FTP server is a **plaintext protocol**; credentials are not encrypted in transit. Use it only on trusted networks.
- Allowing `anonymous` FTP logins or TFTP writes exposes file access to the LAN. Enable only when needed.
- Use FTP `read-only` or TFTP `read-only` mode to prevent remote modification.
- Server settings are machine-scoped to prevent an untrusted workspace from changing the bind address or root directory.
- `tasted.servers.privilegedPorts` lowers the kernel's unprivileged-port boundary system-wide on Linux until reboot. Enable it only when you need port 21/69, and restore the sysctl value afterwards if the machine is shared.
- Uploads are written to a temporary file and renamed on success; failures clean up the temporary file.

## Known limitations

- The servers do not support FTPS/TLS.
- The FTP server transfers `TYPE A` as binary without newline conversion.
- TFTP does not support authentication, accounts, or directory listings (protocol limitations).
- Serial file sending transfers raw bytes; no XMODEM/YMODEM/ZMODEM framing.
- `serialport` is a native module. For cross-platform distribution, rebuild on each target platform with `npm install && npm run package`.

## License

MIT
