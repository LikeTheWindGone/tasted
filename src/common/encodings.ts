import * as iconv from 'iconv-lite';

export interface EncodingDef {
  id: string;
  label: string;
}

/**
 * 与 MobaXterm 常用编码对齐的编码列表。
 * id 均使用 iconv-lite 明确支持的名称，避免别名兼容问题。
 */
export const ENCODINGS: EncodingDef[] = [
  { id: 'utf8', label: 'UTF-8' },
  { id: 'utf16le', label: 'UTF-16 LE' },
  { id: 'utf16be', label: 'UTF-16 BE' },
  { id: 'gbk', label: 'GBK / GB2312' },
  { id: 'gb18030', label: 'GB18030' },
  { id: 'big5', label: 'Big5' },
  { id: 'shiftjis', label: 'Shift_JIS' },
  { id: 'eucjp', label: 'EUC-JP' },
  { id: 'euckr', label: 'EUC-KR' },
  { id: 'latin1', label: 'ISO-8859-1' },
  { id: 'win1251', label: 'Windows-1251' },
  { id: 'win1252', label: 'Windows-1252' },
  { id: 'koi8r', label: 'KOI8-R' },
  { id: 'cp437', label: 'CP437' },
  { id: 'cp850', label: 'CP850' },
  { id: 'ascii', label: 'ASCII' },
];

export function encodingExists(id: string): boolean {
  try {
    return iconv.encodingExists(id);
  } catch {
    return false;
  }
}

export function encodingLabel(id: string): string {
  return ENCODINGS.find((encoding) => encoding.id === id)?.label ?? id;
}

/**
 * 有状态的流式编解码器。
 * iconv-lite 的 Decoder 会缓存跨数据块的半个多字节字符，
 * 因此 GBK/Big5/Shift_JIS 等多字节编码在串口分片数据下不会出现乱码边界。
 */
export class StreamCodec {
  private decoder: ReturnType<typeof iconv.getDecoder>;

  constructor(private encoding: string) {
    if (!encodingExists(encoding)) {
      throw new Error(`Unsupported encoding: ${encoding}`);
    }
    this.decoder = iconv.getDecoder(encoding);
  }

  decode(data: Buffer): string {
    return this.decoder.write(data);
  }

  flush(): string {
    return this.decoder.end() ?? '';
  }

  encode(text: string): Buffer {
    return iconv.encode(text, this.encoding);
  }

  reset(): void {
    this.decoder = iconv.getDecoder(this.encoding);
  }
}
