import * as vscode from 'vscode';

export function getTerminalHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const media = (file: string, ...parts: string[]): vscode.Uri =>
    webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', ...parts, file));

  const xtermJs = media('xterm.js', 'vendor');
  const xtermCss = media('xterm.css', 'vendor');
  const fitJs = media('addon-fit.js', 'vendor');
  const terminalCss = media('terminal.css');
  const terminalJs = media('terminal.js');

  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `img-src ${webview.cspSource} data:`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${xtermCss}" />
  <link rel="stylesheet" href="${terminalCss}" />
  <title>Serial Terminal</title>
</head>
<body>
  <div id="toolbar">
    <span id="statusDot" class="dot offline" title="Connection status"></span>
    <span id="portLabel">Not connected</span>
    <span class="divider"></span>
    <span class="label">Encoding</span>
    <select id="encoding" title="Receive and send encoding"></select>
    <span class="label">Newline</span>
    <select id="newline" title="Newline sequence sent when Enter is pressed">
      <option value="cr">CR (\\r)</option>
      <option value="lf">LF (\\n)</option>
      <option value="crlf">CRLF (\\r\\n)</option>
      <option value="none">None</option>
    </select>
    <span class="label">Bksp</span>
    <select id="backspace" title="Backspace key sequence: DEL (0x7F) or BS (0x08, ^H)">
      <option value="del">DEL</option>
      <option value="bs">BS (^H)</option>
    </select>
    <button id="btnHex" title="Toggle HEX display and open the HEX send bar">HEX</button>
    <button id="btnTs" title="Prefix each line with a timestamp">Timestamp</button>
    <button id="btnEcho" title="Local echo">Echo</button>
    <button id="btnLog" title="Write received data to a log file">Record</button>
    <button id="btnSendFile" title="Send a file over the serial port">Send File</button>
    <button id="btnConfigure" title="Data bits, parity, stop bits, flow control">Settings</button>
    <button id="btnReconnect" title="Close and reopen the serial port">Reconnect</button>
    <button id="btnClear" title="Clear the terminal">Clear</button>
    <span class="spacer"></span>
    <button id="btnClose" class="danger" title="Disconnect and close this panel">Close</button>
  </div>

  <div id="terminal"></div>

  <div id="hexbar" class="hidden">
    <span class="label">Send HEX</span>
    <input id="hexInput" spellcheck="false" placeholder="e.g. 01 03 00 0A or 0103000A" />
    <button id="hexSend">Send</button>
    <button id="hexHide" title="Leave HEX mode">Hide</button>
  </div>

  <div id="footer">
    <span id="footerState">Not connected</span>
    <span id="footerHint">Right-click to paste · Ctrl+Shift+V to paste · Ctrl+Shift+C to copy</span>
  </div>

  <script src="${xtermJs}"></script>
  <script src="${fitJs}"></script>
  <script src="${terminalJs}"></script>
</body>
</html>`;
}
