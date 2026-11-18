(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  const terminalElement = document.getElementById('terminal');
  const encodingSelect = document.getElementById('encoding');
  const newlineSelect = document.getElementById('newline');
  const backspaceSelect = document.getElementById('backspace');
  const hexBar = document.getElementById('hexbar');
  const hexInput = document.getElementById('hexInput');
  const statusDot = document.getElementById('statusDot');
  const portLabel = document.getElementById('portLabel');
  const footerState = document.getElementById('footerState');
  const btnHex = document.getElementById('btnHex');
  const btnTs = document.getElementById('btnTs');
  const btnEcho = document.getElementById('btnEcho');
  const btnLog = document.getElementById('btnLog');
  const btnSendFile = document.getElementById('btnSendFile');
  const hexSend = document.getElementById('hexSend');

  let state = null;
  let lastScrollback = 0;
  let encodingKey = '';

  function terminalTheme() {
    const styles = getComputedStyle(document.body);
    const dark =
      document.body.classList.contains('vscode-dark') ||
      document.body.classList.contains('vscode-high-contrast');
    const background =
      styles.getPropertyValue('--vscode-editor-background').trim() || (dark ? '#1e1e1e' : '#ffffff');
    const foreground =
      styles.getPropertyValue('--vscode-editor-foreground').trim() || (dark ? '#cccccc' : '#333333');
    return {
      background: background,
      foreground: foreground,
      cursor: foreground,
      cursorAccent: background,
      selectionBackground: dark ? '#264f78' : '#add6ff',
    };
  }

  const editorFont =
    getComputedStyle(document.body).getPropertyValue('--vscode-editor-font-family').trim() ||
    'monospace';

  const term = new Terminal({
    cursorBlink: true,
    convertEol: true,
    scrollback: 10000,
    fontFamily:
      editorFont +
      ", 'Cascadia Mono', 'Fira Code', 'Consolas', 'Noto Sans Mono CJK SC', monospace",
    fontSize: 13,
    theme: terminalTheme(),
    rightClickSelectsWord: false,
  });

  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(terminalElement);

  function fit() {
    try {
      fitAddon.fit();
    } catch (error) {
      /* 面板尚未完成布局时忽略 */
    }
  }

  function post(type, extra) {
    vscode.postMessage(Object.assign({ type: type }, extra || {}));
  }

  function focusTerminal() {
    term.focus();
  }

  function toggleOption(name, value) {
    const options = {};
    options[name] = value;
    post('setOptions', { options: options });
    focusTerminal();
  }

  term.onData(function (data) {
    if (data === '\r') {
      post('enter');
    } else {
      post('input', { data: data });
    }
  });

  term.attachCustomKeyEventHandler(function (event) {
    if (event.type !== 'keydown') {
      return true;
    }
    if (event.ctrlKey && event.shiftKey && event.code === 'KeyC') {
      const selection = term.getSelection();
      if (selection) {
        post('copy', { text: selection });
        term.clearSelection();
        return false;
      }
      return true;
    }
    if (event.ctrlKey && event.shiftKey && event.code === 'KeyV') {
      post('requestPaste');
      return false;
    }
    return true;
  });

  terminalElement.addEventListener('contextmenu', function (event) {
    event.preventDefault();
    const selection = term.getSelection();
    if (selection) {
      post('copy', { text: selection });
      term.clearSelection();
    } else {
      post('requestPaste');
    }
    focusTerminal();
  });

  document.getElementById('btnClear').addEventListener('click', function () {
    post('clear');
    focusTerminal();
  });

  document.getElementById('btnReconnect').addEventListener('click', function () {
    post('reconnect');
    focusTerminal();
  });

  document.getElementById('btnConfigure').addEventListener('click', function () {
    post('configure');
  });

  btnSendFile.addEventListener('click', function () {
    post('sendFile');
  });

  document.getElementById('btnClose').addEventListener('click', function () {
    post('disconnect');
  });

  btnHex.addEventListener('click', function () {
    if (state) {
      toggleOption('hexMode', !state.hexMode);
    }
  });

  btnTs.addEventListener('click', function () {
    if (state) {
      toggleOption('timestamps', !state.timestamps);
    }
  });

  btnEcho.addEventListener('click', function () {
    if (state) {
      toggleOption('localEcho', !state.localEcho);
    }
  });

  btnLog.addEventListener('click', function () {
    post('toggleLog');
    focusTerminal();
  });

  encodingSelect.addEventListener('change', function () {
    post('setOptions', { options: { encoding: encodingSelect.value } });
    focusTerminal();
  });

  newlineSelect.addEventListener('change', function () {
    post('setOptions', { options: { newline: newlineSelect.value } });
    focusTerminal();
  });

  backspaceSelect.addEventListener('change', function () {
    post('setOptions', { options: { backspace: backspaceSelect.value } });
    focusTerminal();
  });

  function submitHex() {
    const value = hexInput.value.trim();
    if (!value) {
      return;
    }
    post('sendHex', { hex: value });
    hexInput.value = '';
    focusTerminal();
  }

  hexSend.addEventListener('click', submitHex);
  hexInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitHex();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      toggleOption('hexMode', false);
    }
  });

  document.getElementById('hexHide').addEventListener('click', function () {
    toggleOption('hexMode', false);
  });

  function parityLetter(parity) {
    switch (parity) {
      case 'even':
        return 'E';
      case 'odd':
        return 'O';
      case 'mark':
        return 'M';
      case 'space':
        return 'S';
      default:
        return 'N';
    }
  }

  function flowLabel(flow) {
    if (flow === 'rtscts') {
      return 'RTS/CTS';
    }
    if (flow === 'xonxoff') {
      return 'XON/XOFF';
    }
    return 'No flow control';
  }

  function applyState(next) {
    state = next;

    statusDot.className = 'dot ' + (next.connected ? 'online' : 'offline');
    portLabel.textContent = next.connected ? next.path + ' @ ' + next.baudRate : 'Not connected';

    const nextEncodingKey = next.encodings
      .map(function (encoding) {
        return encoding.id;
      })
      .join('|');
    if (encodingKey !== nextEncodingKey) {
      encodingSelect.innerHTML = '';
      for (const encoding of next.encodings) {
        const option = document.createElement('option');
        option.value = encoding.id;
        option.textContent = encoding.label;
        encodingSelect.appendChild(option);
      }
      encodingKey = nextEncodingKey;
    }
    if (
      !Array.prototype.some.call(encodingSelect.options, function (option) {
        return option.value === next.encoding;
      })
    ) {
      const customOption = document.createElement('option');
      customOption.value = next.encoding;
      customOption.textContent = next.encoding;
      encodingSelect.appendChild(customOption);
    }
    encodingSelect.value = next.encoding;
    newlineSelect.value = next.newline;
    backspaceSelect.value = next.backspace;

    btnHex.classList.toggle('active', next.hexMode);
    btnTs.classList.toggle('active', next.timestamps);
    btnEcho.classList.toggle('active', next.localEcho);
    btnLog.classList.toggle('recording', next.logging);
    btnLog.textContent = next.logging ? 'Recording' : 'Record';
    btnLog.title = next.logPath ? 'Log file: ' + next.logPath : 'Write received data to a log file';

    hexBar.classList.toggle('hidden', !next.hexMode);
    hexInput.disabled = !next.connected;
    hexSend.disabled = !next.connected;
    btnSendFile.disabled = !next.connected;

    if (next.scrollback && next.scrollback !== lastScrollback) {
      term.options.scrollback = next.scrollback;
      lastScrollback = next.scrollback;
    }
    if (next.fontSize && term.options.fontSize !== next.fontSize) {
      term.options.fontSize = next.fontSize;
      fit();
    }

    const encodingLabel =
      (next.encodings.find(function (encoding) {
        return encoding.id === next.encoding;
      }) || {}).label || next.encoding;

    footerState.textContent = next.connected
      ? next.path +
        ' · ' +
        next.baudRate +
        ' baud · ' +
        next.dataBits +
        parityLetter(next.parity) +
        next.stopBits +
        ' · ' +
        flowLabel(next.flowControl) +
        ' · ' +
        encodingLabel
      : 'Not connected · ' + encodingLabel;
  }

  window.addEventListener('message', function (event) {
    const message = event.data;
    switch (message.type) {
      case 'data':
        term.write(message.data);
        break;
      case 'clear':
        term.clear();
        break;
      case 'state':
        applyState(message.state);
        break;
      case 'focus':
        term.focus();
        break;
      default:
        break;
    }
  });

  window.addEventListener('resize', fit);
  if (window.ResizeObserver) {
    new ResizeObserver(function () {
      window.requestAnimationFrame(fit);
    }).observe(terminalElement);
  }

  new MutationObserver(function () {
    term.options.theme = terminalTheme();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(fit);
  }

  window.requestAnimationFrame(function () {
    fit();
    term.focus();
    post('ready');
  });
})();
