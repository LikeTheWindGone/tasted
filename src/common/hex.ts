/** 把最多 16 字节格式化为一行经典 hex dump。 */
export function formatHexLine(bytes: Buffer, offset: number): string {
  let hexPart = '';
  let asciiPart = '';

  for (let index = 0; index < 16; index += 1) {
    if (index < bytes.length) {
      hexPart += bytes[index].toString(16).padStart(2, '0').toUpperCase();
      const value = bytes[index];
      asciiPart += value >= 0x20 && value <= 0x7e ? String.fromCharCode(value) : '.';
    } else {
      hexPart += '  ';
      asciiPart += ' ';
    }
    hexPart += index === 7 ? '  ' : ' ';
  }

  return `${offset.toString(16).toUpperCase().padStart(8, '0')}  ${hexPart} |${asciiPart}|`;
}

/**
 * 解析用户输入的 HEX 字符串。
 * 支持 "01 03 00 0A"、"01,03,00,0A"、"0x01 0x03"、"0103000A"。
 */
export function parseHexInput(input: string): Buffer {
  const tokens = input.trim().split(/[\s,;:]+/).filter(Boolean);
  if (!tokens.length) {
    throw new Error('No valid HEX data entered');
  }

  const output: number[] = [];
  for (let token of tokens) {
    token = token.replace(/^0x/i, '');
    if (!token) {
      continue;
    }
    if (!/^[0-9a-fA-F]+$/.test(token)) {
      throw new Error(`Invalid HEX token: ${token}`);
    }
    if (token.length === 1) {
      output.push(parseInt(token, 16));
      continue;
    }
    if (token.length % 2 !== 0) {
      throw new Error(`HEX token must have an even number of digits: ${token}`);
    }
    for (let index = 0; index < token.length; index += 2) {
      output.push(parseInt(token.slice(index, index + 2), 16));
    }
  }

  if (!output.length) {
    throw new Error('No valid HEX data entered');
  }
  return Buffer.from(output);
}

export function dim(text: string): string {
  return `\x1b[90m${text}\x1b[0m`;
}

export function red(text: string): string {
  return `\x1b[31m${text}\x1b[0m`;
}
