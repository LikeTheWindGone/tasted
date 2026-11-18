# 从 C 语言到 Tasted：VS Code 扩展开发完整教程

> 读者：会 C 语言，但没有或很少有 JavaScript / TypeScript / Node.js / VS Code 扩展经验。
>
> 目标：读完之后，你不仅能看懂这个仓库，还能从零写出一个类似的 VS Code 扩展：串口终端、本地 FTP/TFTP 服务器、Webview 前端、配置系统、打包发布。
>
> 教材：本仓库 **Tasted**。所有示例都以仓库中的真实代码为准。

---

## 目录

1. [先看全貌](#1-先看全貌)
2. [C 程序员的 TypeScript / JavaScript 速成](#2-c-程序员的-typescript--javascript-速成)
3. [Node.js 必备知识](#3-nodejs-必备知识)
4. [VS Code 扩展模型](#4-vs-code-扩展模型)
5. [Tasted 代码地图](#5-tasted-代码地图)
6. [串口终端：从字节到屏幕](#6-串口终端从字节到屏幕)
7. [FTP 服务器：TCP 状态机与数据通道](#7-ftp-服务器tcp-状态机与数据通道)
8. [TFTP 服务器：UDP 上的可靠传输](#8-tftp-服务器udp-上的可靠传输)
9. [特权端口与管理员权限](#9-特权端口与管理员权限)
10. [构建、调试、打包、安装](#10-构建调试打包安装)
11. [学习路线与练习](#11-学习路线与练习)
12. [常见坑与排查方法](#12-常见坑与排查方法)
13. [术语表](#13-术语表)
14. [参考资料](#14-参考资料)

---

## 1. 先看全貌

### 1.1 Tasted 是什么

Tasted 是一个 VS Code 扩展，包含三块能力：

1. **串口终端**
   - 打开 `/dev/ttyUSB0`、`COM3` 等串口。
   - 支持波特率、数据位、校验、停止位、RTS/CTS、XON/XOFF。
   - 支持 UTF-8、GBK、GB18030、Big5、Shift_JIS 等多字节编码的流式解码。
   - 支持 HEX 显示/发送、时间戳、本地回显、日志记录、文件发送。
   - 支持 Backspace 发送 `DEL (0x7F)` 或 `BS (0x08, ^H)`。

2. **FTP 服务器**
   - 本机作为 FTP 服务端，不是客户端。
   - 支持 PASV/EPSV 被动模式和 PORT/EPRT 主动模式。
   - 支持登录、匿名登录、目录列表、上传、下载、改名、删除、建目录、删目录、断点续传。
   - 根目录限制与符号链接逃逸检查。
   - 可配置只读/读写模式。

3. **TFTP 服务器**
   - 本机作为 TFTP 服务端。
   - 支持 RRQ 下载、WRQ 上传、`blksize`/`timeout`/`tsize` 选项协商。
   - 支持 `octet` 和 `netascii` 模式。
   - 上传完成前写临时文件，完成后原子改名。

### 1.2 总体架构

```text
┌─────────────────────────────────────────────────────────────┐
│ VS Code 窗口                                                │
│                                                             │
│  Activity Bar: Tasted                                       │
│   ├─ Serial Ports 视图      → 扫描 /dev/tty*、COM*          │
│   ├─ Servers 视图           → FTP/TFTP 状态、启停、配置      │
│   └─ Serial Webview         → xterm.js 终端                  │
│                                                             │
│  Command Palette / 菜单 / 状态栏 / Output 面板               │
└───────────────────────────┬─────────────────────────────────┘
                            │ VS Code Extension API
                            ▼
┌─────────────────────────────────────────────────────────────┐
│ Extension Host（独立的 Node.js 进程）                       │
│                                                             │
│  src/extension.ts                                           │
│   ├─ SerialService → serialport → 串口设备                  │
│   ├─ SerialPanel   → Webview HTML / postMessage             │
│   ├─ FtpServerService → node:net 的 net.Server              │
│   ├─ TftpServerService → node:dgram 的 UDP socket           │
│   ├─ ServerStore  → VS Code 配置 + SecretStorage            │
│   └─ 命令、树视图、状态栏、OutputChannel                     │
└─────────────────────────────────────────────────────────────┘
```

重要事实：

- **扩展代码不在网页里运行**，而是在 Extension Host（Node.js）里运行。
- **串口终端界面在 Webview 里运行**，使用浏览器技术（HTML/CSS/JS/xterm.js）。
- Extension Host 和 Webview 通过 `postMessage` 通信。
- VS Code 扩展进程通常是普通用户权限，**不能自己 sudo**。第 9 节详细解释。

### 1.3 技术栈

| 层 | 技术 | 作用 |
| --- | --- | --- |
| 语言 | TypeScript 5.x | 带静态类型的 JavaScript |
| 运行时 | Node.js 18+ / VS Code 内置 Node | 文件、网络、串口、进程 |
| 扩展 API | `vscode` 模块 | 命令、视图、配置、Webview、秘密存储 |
| 串口 | `serialport` | 打开串口、读写、控制 DTR/RTS |
| 编码 | `iconv-lite` | GBK、Big5、Shift_JIS 等编码转换 |
| 终端前端 | `xterm.js` | 浏览器里的 ANSI 终端 |
| 打包 | esbuild | 把 TypeScript 打成 `dist/extension.js` |
| 打包 VSIX | `@vscode/vsce` | 生成 `.vsix` 安装包 |

### 1.4 仓库地图

```text
.
├── package.json              # 扩展清单：命令、视图、设置、依赖、脚本
├── tsconfig.json             # TypeScript 编译配置
├── esbuild.mjs               # 打包脚本
├── src/
│   ├── extension.ts          # 入口：activate()、命令注册、对象装配
│   ├── common/               # 通用工具：路径、编码、HEX、UI、错误、提权
│   ├── serial/               # 串口：服务、会话、Webview、端口树
│   └── servers/              # FTP/TFTP 服务端、配置、树视图、动作
├── media/
│   ├── terminal.html?        # 实际由 panelHtml.ts 生成
│   ├── terminal.js           # Webview 前端脚本
│   ├── terminal.css          # Webview 样式
│   ├── icon.svg              # Activity Bar 图标
│   ├── icon.png              # 扩展列表图标（128×128）
│   └── vendor/               # 构建时从 node_modules 复制的 xterm 资源
├── scripts/
│   ├── copy-assets.mjs       # 复制 xterm 资源
│   └── make-icon.mjs         # 生成 128×128 舌头 PNG
├── dist/                     # esbuild 输出（不提交）
├── README.md                 # 用户文档
└── DEVELOPMENT.md            # 本文档
```

---

## 2. C 程序员的 TypeScript / JavaScript 速成

### 2.1 最重要的心智转换

| C | TypeScript / JavaScript |
| --- | --- |
| `struct` | `interface` / 对象字面量 |
| `enum` | `enum` 或字符串联合类型 |
| `union` | 联合类型 `A \| B` |
| 指针 | 对象引用（没有指针运算） |
| `malloc/free` | 垃圾回收，不需要手动释放内存 |
| 函数指针 | 回调函数、闭包、`EventEmitter` |
| `.h` + `.c` | 一个 `.ts` 文件里 `export` / `import` |
| `errno` | 抛异常、`Error` 对象、Promise reject |
| 线程 + 锁 | 单线程事件循环 + 异步 I/O |
| `read()` 阻塞 | `await fs.promises.readFile()` |
| `select/poll` | 事件回调、`EventEmitter`、`Promise` |
| `char *buf` | `Buffer` 或 `Uint8Array` |
| `strlen` | `buf.length` / `str.length` |

TypeScript 的类型只在编译期存在。运行时执行的是 JavaScript。类型写错会在 `tsc` 阶段报错，但运行时仍然要检查外部输入（文件、网络、串口数据）。

### 2.2 一个 C 结构体如何变成 TypeScript 接口

C：

```c
typedef struct {
    char host[64];
    int port;
    int read_only;
} server_config_t;
```

TypeScript（见 [`src/servers/serverTypes.ts`](src/servers/serverTypes.ts)）：

```ts
export type ServerAccessMode = 'read-write' | 'read-only';

export interface FtpServerConfig {
  host: string;
  port: number;
  rootDir: string;
  user: string;
  allowAnonymous: boolean;
  mode: ServerAccessMode;
  pasvHost: string;
  pasvMin: number;
  pasvMax: number;
  maxConnections: number;
  idleTimeoutSeconds: number;
  dataTimeoutSeconds: number;
  passiveTimeoutSeconds: number;
}
```

区别：

- `string` 不需要预先分配固定长度。
- `read-write | read-only` 是“字符串枚举”，比 C 的 `enum` 更安全，因为非法字符串会在编译期被拒绝。
- 没有 `typedef` 和头文件；`export` 让其他文件可以 `import`。

### 2.3 变量、对象、数组

```ts
const port: number = 21;       // 常量绑定
let count = 0;                 // 可重新赋值
const names: string[] = [];    // 数组
names.push('tasted');

const config = {
  host: '0.0.0.0',
  port: 21,
  mode: 'read-write' as const,
};

console.log(config.host);
```

注意：

- `const` 限制的是“变量不能重新赋值”，不是对象内容不可变。
- `undefined` 表示“没有值”，`null` 通常表示“显式空值”。本项目大量使用 `undefined` 表示可选。
- `?.` 是可选链：`obj?.user`，`obj` 为 `undefined` 时不会崩。
- `??` 是空值合并：`value ?? fallback`，只在 `null/undefined` 时使用 fallback。

### 2.4 函数、闭包、回调

C 的函数指针：

```c
void (*on_data)(const uint8_t *buf, size_t len);
```

TypeScript 的回调：

```ts
type OnData = (data: Buffer) => void;

function install(onData: OnData): void {
  onData(Buffer.from('hello'));
}

install((data) => {
  console.log(data.length);
});
```

闭包可以捕获外部变量：

```ts
function makeCounter(): () => number {
  let value = 0;
  return () => {
    value += 1;
    return value;
  };
}
```

本项目中的 `EventEmitter` 本质上就是“注册回调”：

```ts
session.on('data', (text: string) => {
  this.postData(text);
});
```

### 2.5 模块

```ts
// math.ts
export function add(a: number, b: number): number {
  return a + b;
}

// main.ts
import { add } from './math';
console.log(add(1, 2));
```

本项目使用相对路径导入：

```ts
import { SerialPort } from 'serialport';
import { resolveLocalDir } from '../common/paths';
import { ServerStore } from './serverStore';
```

- `serialport` 是 npm 包，从 `node_modules` 解析。
- `../common/paths` 是项目内文件，省略 `.ts` 后缀。

### 2.6 错误处理

C 习惯返回错误码：

```c
int rc = open_port(&port);
if (rc < 0) { ... }
```

TypeScript 习惯抛异常：

```ts
try {
  await port.open();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  vscode.window.showErrorMessage(`打开串口失败：${message}`);
}
```

异步函数的错误会变成 Promise 的 reject：

```ts
async function start(): Promise<void> {
  await something();
}

start().catch((error) => {
  // 处理错误
});
```

⚠️ 不要写“只调用 async 函数但不处理 Promise”的代码。本项目常用：

```ts
void handler().catch((error) => {
  void vscode.window.showErrorMessage(String(error));
});
```

`void` 表示“我知道这是 Promise，但我故意不 await”。

### 2.7 async / await

C 的阻塞 I/O：

```c
read(fd, buf, size);   // 当前线程停在这里
```

Node 的非阻塞 I/O：

```ts
const data = await fs.promises.readFile(path);
```

`await` 的意思是：把当前 async 函数暂停，让出事件循环；I/O 完成后继续执行。它看起来像同步代码，但不会阻塞整个进程。

并发执行：

```ts
const [ftp, tftp] = await Promise.all([
  loadFtpConfig(),
  loadTftpConfig(),
]);
```

本项目里：

```ts
await Promise.allSettled(transfers.map((transfer) => transfer.done));
```

`Promise.allSettled` 会等所有任务结束，不管成功还是失败。

⚠️ 事件循环是单线程的。不要在主流程里做 `while (true)`、长时间 `sleep`、同步读取大文件，否则整个扩展会卡死。CPU 密集任务要拆分或放到 worker/子进程。

### 2.8 EventEmitter

Node 的 `EventEmitter` 类似“回调函数数组 + 触发”：

```ts
import { EventEmitter } from 'node:events';

class SerialService extends EventEmitter {
  private emitData(data: string): void {
    this.emit('data', data);
  }
}

const service = new SerialService();
service.on('data', (data) => console.log(data));
```

本项目的用法：

- `FtpServerService` 在连接数/登录数变化时 `emit('change')`，扩展主入口刷新树视图和状态栏。
- `SerialSession` 在收到串口数据时 `emit('data', text)`。
- `SerialService` 再把 session 的事件转发给 panel/webview。

记住：`on` 注册的回调不会自动清理。对象销毁时要 `removeListener` 或把注册项放进 `context.subscriptions`。

### 2.9 Buffer、字符串、编码

串口和网络收到的是字节，不是字符串。

```ts
const buf = Buffer.from([0x48, 0x69]); // "Hi"
console.log(buf.length);               // 2
console.log(buf.toString('utf8'));     // "Hi"
console.log(buf.toString('hex'));      // "4869"
```

`Buffer` 是 `Uint8Array` 的子类，可以理解为“带常用转换方法的 char 数组”。

编码陷阱：

- UTF-8 的一个汉字可能占 3 个字节。
- 串口一次 `data` 事件可能只收到半个汉字。
- 不能对每个 chunk 直接 `toString('utf8')` 后丢弃解码器状态，否则会出现乱码。

本项目的解决方式见 [`src/common/encodings.ts`](src/common/encodings.ts)：

```ts
const decoder = iconv.getDecoder(encoding);
const text = decoder.write(chunk);
// 结束时把 decoder.end() 的剩余内容也取出来
```

`StreamCodec` 封装了 `iconv-lite` 的流式解码/编码。

### 2.10 Stream 与背压

Node 的流适合处理大文件：

```ts
const stream = fs.createReadStream(file);
for await (const chunk of stream) {
  await writeToSerial(chunk);
}
```

本项目的串口文件发送在 [`src/serial/session.ts`](src/serial/session.ts) 的 `sendFile()` 中：

- 以 1KB 为一块读取文件。
- 每块写入串口。
- 可配置块间延迟 `tasted.serial.sendFileDelayMs`，防止设备接收不过来。
- 支持 `CancellationToken` 取消。

如果写入速度大于设备读取速度，`port.write()` 会排队；生产级代码还应监听 `drain` 事件。本项目的文件发送用延迟和 await 写入来降低风险。

### 2.11 npm、package.json、tsconfig

`package.json` 既是 npm 配置，也是 VS Code 扩展清单。

本项目的关键字段：

```json
{
  "name": "tasted",
  "publisher": "tasted",
  "main": "./dist/extension.js",
  "icon": "media/icon.png",
  "engines": { "vscode": "^1.85.0" },
  "scripts": {
    "build": "npm run check && npm run icon && npm run assets && node esbuild.mjs",
    "check": "tsc --noEmit",
    "icon": "node scripts/make-icon.mjs",
    "assets": "node scripts/copy-assets.mjs"
  },
  "contributes": {
    "commands": [],
    "views": {},
    "configuration": {}
  }
}
```

- `main` 指向打包后的入口。
- `engines.vscode` 指定最低 VS Code 版本。
- `contributes` 是扩展对 VS Code 的“声明”：命令、视图、菜单、配置项。
- `scripts` 是 npm 命令；`npm run build` 会按顺序执行。

`tsconfig.json` 的关键点：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "moduleResolution": "node",
    "strict": true,
    "rootDir": "src",
    "outDir": "dist",
    "esModuleInterop": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```

`strict: true` 会打开严格类型检查，包括：

- 不允许隐式 `any`。
- 不允许 `null/undefined` 随意使用。
- 类属性必须初始化。

`esbuild.mjs` 负责把 `src/extension.ts` 打包成 `dist/extension.js`：

```js
const options = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'dist/extension.js',
  external: ['vscode', 'serialport', '@serialport/*', 'iconv-lite'],
};
```

- `external` 表示这些模块不打包，运行时从 `node_modules` 加载。
- `vscode` 模块由 VS Code 提供，不能打包。
- `serialport` 含原生二进制，不能简单打进 bundle。

---

## 3. Node.js 必备知识

### 3.1 文件系统

```ts
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';

// 异步读
const data = await fsp.readFile(path, 'utf8');

// 创建目录
await fsp.mkdir(dir, { recursive: true });

// 判断/遍历
const stats = await fsp.stat(path);
const entries = await fsp.readdir(dir, { withFileTypes: true });
```

本项目用 `fs.promises` 处理 FTP/TFTP 文件。

### 3.2 路径

```ts
import * as path from 'node:path';

path.join('/srv/ftp', 'a.txt');   // /srv/ftp/a.txt
path.resolve(root, userPath);     // 转绝对路径
path.posix.normalize(ftpPath);    // FTP 协议使用 / 分隔
```

安全关键：不能把用户输入的 `../../etc/passwd` 直接 `path.join` 后使用。见第 7 节。

### 3.3 TCP：FTP 控制连接

```ts
import * as net from 'node:net';

const server = net.createServer((socket) => {
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    console.log(chunk);
    socket.write('220 ready\r\n');
  });
});

server.listen(21, '0.0.0.0');
```

FTP 是文本行协议，行尾 `\r\n`。

### 3.4 UDP：TFTP

```ts
import * as dgram from 'node:dgram';

const socket = dgram.createSocket('udp4');
socket.on('message', (msg, rinfo) => {
  console.log(rinfo.address, rinfo.port, msg);
});
socket.bind(69, '0.0.0.0');
```

UDP 不保证送达、不保证顺序，所以 TFTP 自己在应用层做 ACK、超时、重传。

### 3.5 child_process

`child_process` 用来启动外部命令：

```ts
import { execFile } from 'node:child_process';

execFile('pkexec', ['sysctl', '-w', 'net.ipv4.ip_unprivileged_port_start=21'], (error) => {
  if (error) {
    console.error(error);
  }
});
```

第 9 节的提权功能用它调用 `pkexec`。

### 3.6 crypto / UUID

```ts
import { randomUUID } from 'node:crypto';
const name = `.tasted-upload-${randomUUID()}.part`;
```

上传临时文件名不能可预测，避免并发冲突和竞争。

### 3.7 os

```ts
import * as os from 'node:os';

os.homedir();            // 用户主目录
os.networkInterfaces();  // 网卡地址
```

FTP 被动模式需要选择一个客户端能访问的 IPv4 地址。

---

## 4. VS Code 扩展模型

### 4.1 扩展的生命周期

VS Code 启动扩展时：

```ts
export function activate(context: vscode.ExtensionContext): void {
  // 初始化对象
  // 注册命令
  // 注册视图
  // 把 Disposable 放进 context.subscriptions
}

export function deactivate(): void {
  // 可选：全局清理
}
```

`context.subscriptions` 里的对象会在扩展停用/窗口关闭时自动 `dispose()`。本项目把：

- 树视图注册器
- 配置监听器
- OutputChannel
- StatusBarItem
- 命令注册器
- 服务器停止回调
- 串口服务

都放进去。

### 4.2 package.json 的 contributes

VS Code 不会凭空知道你的命令。你必须声明：

```json
"contributes": {
  "commands": [
    {
      "command": "tasted.serial.openTerminal",
      "title": "Open Serial Terminal",
      "category": "Tasted Serial",
      "icon": "$(plug)"
    }
  ],
  "views": {
    "tasted": [
      { "id": "tasted.serialPorts", "name": "Serial Ports" },
      { "id": "tasted.servers", "name": "Servers" }
    ]
  },
  "menus": {
    "view/title": [
      {
        "command": "tasted.serial.openTerminal",
        "when": "view == tasted.serialPorts",
        "group": "navigation@1"
      }
    ]
  }
}
```

然后在 `extension.ts` 注册同名命令：

```ts
vscode.commands.registerCommand('tasted.serial.openTerminal', handler);
```

**命令 ID 必须完全一致**。常见错误是包清单写了一个 ID，代码注册另一个 ID，结果命令面板里能看到但点击无反应。

### 4.3 配置

包清单声明：

```json
"configuration": {
  "title": "Tasted",
  "properties": {
    "tasted.serial.defaultBaudRate": {
      "type": "number",
      "default": 115200,
      "description": "Default baud rate."
    }
  }
}
```

代码读取：

```ts
const config = vscode.workspace.getConfiguration('tasted.serial');
const baud = config.get<number>('defaultBaudRate', 115200);
```

代码写入：

```ts
await vscode.workspace
  .getConfiguration('tasted.servers.ftp')
  .update('port', 21, vscode.ConfigurationTarget.Global);
```

本项目对服务器配置使用 `"scope": "machine"`：

- 机器级设置不能被工作区设置覆盖。
- 防止不受信任的仓库把 FTP 根目录/绑定地址改掉。
- 代价是这些设置只能写在用户设置里。

串口设置是普通的用户/工作区设置。

### 4.4 SecretStorage

密码不能放在 `settings.json`：

```ts
await context.secrets.store('tasted.ftpserver.password', password);
const password = await context.secrets.get('tasted.ftpserver.password');
await context.secrets.delete('tasted.ftpserver.password');
```

本项目的 FTP 密码就是这样保存的。`SecretStorage` 由 VS Code 管理，不会出现在普通配置文件里。

### 4.5 TreeDataProvider

树视图需要三件事：

```ts
class MyTree implements vscode.TreeDataProvider<MyItem> {
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  getTreeItem(element: MyItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: MyItem): MyItem[] {
    return [];
  }

  refresh(): void {
    this.emitter.fire();
  }
}
```

本项目的两个树：

- [`src/serial/portsTree.ts`](src/serial/portsTree.ts)：列出串口。
- [`src/servers/serversTree.ts`](src/servers/serversTree.ts)：列出 FTP/TFTP 服务器和详情。

### 4.6 Webview

串口终端不是普通编辑器，而是 Webview：

```ts
const panel = vscode.window.createWebviewPanel(
  'tasted.serialTerminal',
  'Serial Terminal',
  vscode.ViewColumn.Active,
  {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
  },
);

panel.webview.html = getTerminalHtml(panel.webview, context.extensionUri);
```

Webview 的限制：

- 默认不能执行脚本，必须 `enableScripts`。
- 只能加载 `localResourceRoots` 里的本地资源。
- 有 CSP（内容安全策略），本项目的 `default-src 'none'` 只允许指定资源。
- Extension Host 与 Webview 通过 `postMessage` 双向通信。

Extension → Webview：

```ts
panel.webview.postMessage({ type: 'data', data: 'hello' });
```

Webview → Extension：

```ts
vscode.postMessage({ type: 'input', data: 'abc' });
```

接收：

```ts
panel.webview.onDidReceiveMessage((message) => {
  switch (message.type) {
    case 'input':
      // ...
      break;
  }
});
```

### 4.7 OutputChannel 与状态栏

```ts
const output = vscode.window.createOutputChannel('Tasted Servers');
output.appendLine('FTP server started');

const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
status.text = '$(server) FTP:21 · TFTP off';
status.show();
```

OutputChannel 适合放日志；状态栏适合显示“运行/停止”。

### 4.8 扩展不能做什么

- 不能直接修改 VS Code 编辑器 UI 的任意部分；只能通过 API。
- Webview 里不能直接 `require('fs')`；文件/串口操作必须通过 Extension Host。
- 扩展不能自行提权到 root。
- 扩展不能保证自己的进程一直运行；窗口关闭/扩展停用时要清理资源。
- 不能把密码写进普通设置或日志。

---

## 5. Tasted 代码地图

### 5.1 入口

[`src/extension.ts`](src/extension.ts) 做四件事：

1. 创建对象：`SerialService`、`ServerStore`、`FtpServerService`、`TftpServerService`、树、OutputChannel、StatusBar。
2. 把树视图和事件连接到 `context.subscriptions`。
3. 注册所有命令。
4. 把服务器状态变化连接到树刷新和状态栏。

重点函数：

- `openSerial()`：如果没有指定端口，列出串口并让用户选择。
- `activate()`：扩展入口。
- `register()`：统一注册命令。
- `guarded()`：把 async 异常转成 VS Code 错误提示。

### 5.2 串口目录

| 文件 | 作用 |
| --- | --- |
| `serial/serialService.ts` | 按端口路径管理多个 `SerialSession`，转发状态 |
| `serial/session.ts` | 真正的串口打开、读写、编码、日志、文件发送 |
| `serial/panel.ts` | 每个串口一个 Webview 标签页，处理消息、工具栏、日志、发送文件 |
| `serial/panelHtml.ts` | 生成 Webview HTML，包含工具栏和 CSP |
| `serial/portsTree.ts` | 串口设备树 |
| `common/encodings.ts` | 编码列表、流式编码/解码 |
| `common/hex.ts` | HEX 格式化、颜色 |
| `common/paths.ts` | 目录展开、日志目录、格式化字节 |
| `common/ui.ts` | 输入框、快速选择、确认框 |
| `common/errors.ts` | 错误消息、用户取消判断 |

### 5.3 服务端目录

| 文件 | 作用 |
| --- | --- |
| `servers/serverTypes.ts` | FTP/TFTP 配置类型和默认值 |
| `servers/serverStore.ts` | 读写 VS Code 配置、FTP 密码、提权开关 |
| `servers/securePath.ts` | 根目录限制、符号链接检查 |
| `servers/ftpServer.ts` | FTP 协议实现 |
| `servers/tftpServer.ts` | TFTP 协议实现 |
| `servers/serverActions.ts` | 启动/停止/配置/打开根目录/提权命令 |
| `servers/serversTree.ts` | Servers 树和详情 |
| `common/privileges.ts` | Linux `pkexec` 提权辅助 |

### 5.4 构建目录

| 文件 | 作用 |
| --- | --- |
| `esbuild.mjs` | 打包 Extension Host 代码 |
| `scripts/copy-assets.mjs` | 复制 xterm.js / addon-fit / CSS |
| `scripts/make-icon.mjs` | 生成扩展列表 PNG 图标 |
| `tsconfig.json` | TypeScript 检查配置 |
| `package.json` | 清单、依赖、脚本、贡献点 |

---

## 6. 串口终端：从字节到屏幕

### 6.1 打开串口的完整链路

```text
用户点击 Serial Ports 里的端口
  → openSerial()
  → defaultSerialOptions(path) 读取 tasted.serial.* 设置
  → SerialPanel.open(context, service, options)   // 每个端口一个标签页
  → SerialPanel.connect(options)
  → service.getSession(path).open(options)
  → new SerialPort({ path, baudRate, dataBits, ... })
  → port.open()
  → port.set({ dtr, rts })
  → emit('state')
  → Webview 收到 state 并更新工具栏
```

关键代码在 [`src/serial/serialService.ts`](src/serial/serialService.ts) 和 [`src/serial/session.ts`](src/serial/session.ts)。

### 6.2 输入链路

```text
xterm.js term.onData(data)
  → postMessage({ type: 'input', data })
  → SerialPanel.handleMessage()
  → session.writeText(data)
  → codec.encode(text)
  → port.write(buffer)
```

`term.onData` 收到的不是“按键名”，而是终端要发送的字符序列：

- 普通字母：`"a"`、`"b"`。
- 回车：`"\r"`（本项目单独走 `enter` 消息，按设置的 newline 发送）。
- Backspace：`"\x7f"`（DEL）。
- Ctrl+H：`"\x08"`（BS）。
- 方向键：`"\x1b[A"` 等 ANSI 序列。

### 6.3 输出链路

```text
serialport 'data' 事件（Buffer）
  → session.onData()
  → codec.decode()（流式，处理半个汉字）
  → 可选时间戳
  → 可选 HEX 模式
  → emit('data', text)
  → panel.postData()
  → webview.postMessage({ type: 'data', data })
  → term.write(data)
```

### 6.4 为什么串口编码不能简单 toString

假设 GBK 汉字“中”是 2 个字节，串口一次只收到第 1 个字节：

```text
chunk1: D6        ← 半个“中”
chunk2: D0        ← 另一半
```

如果每块单独解码：

```ts
chunk1.toString('gbk') // 乱码/替换字符
chunk2.toString('gbk') // 乱码
```

正确做法是保留解码器状态：

```ts
const decoder = iconv.getDecoder('gbk');
decoder.write(chunk1); // 先缓存
decoder.write(chunk2); // 组合成“中”
```

本项目的 `StreamCodec` 就是这么做的，见 [`src/common/encodings.ts`](src/common/encodings.ts)。

### 6.5 Backspace：一个真实案例

这是串口开发中最容易踩的坑之一。

事实：

| 键 | xterm.js 默认发送 |
| --- | --- |
| Backspace | DEL `0x7F` |
| Ctrl+H | BS `0x08` |
| Ctrl+? | DEL `0x7F`（很多终端） |

不同设备的行编辑器对“退格”的约定不同：

- U-Boot / 部分 bootloader：接受 DEL `0x7F`。
- 某些 C 解释器 / 简化 shell：只接受 BS `0x08`。
- 还有一些只接受 `BS + SPACE + BS (08 20 08)`。

本仓库实际诊断过的现象：

```text
BCM#  → Backspace 正常（接受 0x7F）
CRRC> → Backspace 显示 ?，输入缓冲里留下 \x7f
        Ctrl+H 正常（0x08）
```

用 pyserial/minicom 在原始串口上验证：

```text
发送 abc + 7F + X
回显：abc?X
回车：C interp: token '\x7f' not recognized.

发送 abc + 08 + X
回显：abc\x08 \x08X
回车后的实际 token：abX
```

结论：

- `?` 是 CRRC 对 DEL 的回显，不是乱码。
- CRRC 的 erase 字符是 `0x08`。
- 要让 Backspace 键发送 `0x08`，必须在终端层做映射。

Tasted 的实现：

1. `SerialOpenOptions.backspace` 取 `'del'` 或 `'bs'`。
2. 工具栏 **Bksp** 下拉框通过 `setOptions` 修改当前会话。
3. `session.writeText()`：

```ts
const wireText = this.options.backspace === 'bs'
  ? text.replace(/\x7f/g, '\x08')
  : text;
```

4. 默认仍是 `'del'`，避免破坏 `BCM#`。
5. 工具栏切换后立即生效，不需要重连。
6. `Ctrl+H` 永远发送 `0x08`，不受设置影响。

这个案例的学习价值：**协议字节 != 按键语义**。做串口工具时，不要把“终端默认行为”当成“设备一定接受”。

更进一步的方案是 **Auto 模式**：监听接收到的提示符，检测到 `CRRC>` 自动切 `bs`，检测到 `BCM#` 自动切 `del`。这需要维护接收尾部缓冲，并处理提示符跨 chunk 的情况。

### 6.6 回车、换行、本地回显

串口设备的换行约定也不同：

- CR `\r`
- LF `\n`
- CRLF `\r\n`
- 无

Tasted 用 `tasted.serial.defaultNewline` 或工具栏 Newline 选择。Enter 键走单独的 `enter` 消息，避免与普通字符混淆。

本地回显选项 `localEcho` 会在扩展侧把发送的文本再写回终端。注意：

- 如果设备已经回显，开启本地回显会重复显示。
- 退格时需要发送 `\b \b` 才能在屏幕上擦掉一个字符，本项目在 local echo 时做了这个处理。

### 6.7 HEX 模式与日志

HEX 模式做两件事：

- 接收：每 16 字节格式化成一行，带偏移。
- 发送：用户输入 `01 03 00 0A` 或 `0103000A`，解析成 Buffer 后直接写串口。

日志：

- 以追加方式写文件。
- 文件头记录端口、波特率、帧格式、编码、开始时间。
- 记录接收文本；HEX 模式下记录 `[HEX] ...`。

### 6.8 serialport 的帧格式与波特率

serialport 12 的 `port.update()` 只支持 `baudRate`。修改数据位、校验、停止位、流控时，本项目会：

1. 关闭串口。
2. 用新参数重新打开。
3. 失败时尝试用旧参数恢复。

对应代码在 `SerialSession.updatePortSettings()`。

### 6.9 串口权限

Linux 下普通用户访问 `/dev/ttyUSB*` 通常需要加入 `uucp`、`dialout` 或 `tty` 组：

```bash
sudo usermod -aG uucp "$USER"
# 重新登录后生效
```

Manjaro/Arch 常见组是 `uucp`。可以用 `ls -l /dev/ttyUSB1` 查看设备所属组。

---

## 7. FTP 服务器：TCP 状态机与数据通道

### 7.1 FTP 的基本模型

FTP 同时使用两个 TCP 连接：

```text
控制连接（通常端口 21）    客户端 ⇄ 服务器   文本命令 + 响应
数据连接（临时端口）        客户端 ⇄ 服务器   文件/目录内容
```

控制连接是行协议：

```text
客户端: USER tasted\r\n
服务器: 331 Password required\r\n
客户端: PASS secret\r\n
服务器: 230 Login successful\r\n
```

响应码：

- `220` 服务就绪
- `331` 需要密码
- `230` 登录成功
- `150` 准备传输
- `226` 传输完成
- `425` 无法建立数据连接
- `550` 文件不可用/权限问题

### 7.2 服务启动

[`src/servers/ftpServer.ts`](src/servers/ftpServer.ts) 的 `FtpServerService.start()`：

1. 展开根目录 `resolveLocalDir(config.rootDir)`。
2. `mkdir -p` 创建根目录。
3. `realpath` 得到真实路径。
4. 选择被动模式对外地址 `choosePasvHost()`。
5. `net.createServer()` 监听控制端口。
6. 每个连接创建一个 `FtpSession`。

配置来自 [`src/servers/serverStore.ts`](src/servers/serverStore.ts)，最终来自 VS Code 设置 `tasted.servers.ftp.*`。

### 7.3 认证

`USER` 记录用户名，`PASS` 校验：

```ts
const anonymous = config.allowAnonymous && username.toLowerCase() === 'anonymous';
const passwordMatches = Boolean(password) && password === this.opts.password;
const authorized = anonymous || (username === config.user && passwordMatches);
```

注意：命名账号的密码为空时不能登录，避免“匿名关闭后空密码反而变成后门”。

### 7.4 命令队列

串口/网络数据可能一次包含多条命令。`FtpSession` 使用 Promise 链串行处理：

```ts
this.commandQueue = this.commandQueue
  .then(() => this.handleCommand(line))
  .catch((error) => { ... });
```

为什么需要队列？

- 一个 `RETR` 命令包含多次 await。
- 如果下一条命令在文件传输完成前并发执行，可能错误地复用数据连接。
- 串行化让每个命令看到稳定的会话状态。

### 7.5 被动模式 PASV/EPSV

被动模式流程：

1. 客户端发 `PASV`。
2. 服务器创建一个临时 `net.Server` 监听随机端口或配置范围。
3. 服务器回复 `227 Entering Passive Mode (h1,h2,h3,h4,p1,p2)`。
4. 客户端连接该地址+端口。
5. 服务器接受连接，执行 `LIST`/`RETR`/`STOR`。
6. 传输完成后关闭数据监听器。

关键点：

- 对外地址不能简单用 `0.0.0.0`；客户端无法连接 `0.0.0.0`。
- 本项目在回环连接时返回 `127.0.0.1`；否则使用 `pasvHost`、绑定地址或检测到的 LAN IPv4。
- 如果 NAT/多网卡，需要配置 `tasted.servers.ftp.pasvHost`。

一个真实踩坑：`closePassive()` 不能 `await server.close()` 后继续等待已接受的 data socket。已接受的 socket 会让 `server.close()` 的回调延迟，形成死锁。本项目直接调用 `server.close()`，不等待回调，然后显式销毁数据 socket。

### 7.6 主动模式 PORT/EPRT

主动模式下客户端告诉服务器“你连我”：

```text
PORT 192,168,1,10,195,80
EPRT |1|192.168.1.10|50000|
```

安全校验：

- 客户端声明的地址必须与控制连接对端地址一致。
- 否则恶意客户端可以让服务器连接内网其他主机（FTP bounce 攻击）。

本项目的 `isControlPeer()` 做了这个检查。

### 7.7 路径安全

用户输入的 FTP 路径是 `/a/b/../../etc/passwd` 这种形式，绝不能直接拼接。

[`src/servers/securePath.ts`](src/servers/securePath.ts) 做两层检查：

1. `resolveInsideRoot(root, ftpPath)`：
   - 把反斜杠转成 `/`。
   - 用 `path.posix.normalize` 消掉 `..`。
   - 得到本地绝对路径。
   - 确认结果仍在 root 下。

2. `realPathInside(root, candidate)`：
   - 对路径做 `realpath`。
   - 检查符号链接目标是否仍在 root 下。
   - 防止 `root/link -> /etc` 逃逸。

上传/改名/建目录前还要检查父目录：

```ts
if (!(await realPathInside(root, path.dirname(target)))) {
  return false;
}
```

安全原则：**先规范化，再 realpath，再检查前缀，最后才执行文件操作**。

### 7.8 目录列表

`LIST` / `NLST` / `MLSD` 都通过数据连接返回文本：

- `LIST`：Unix `ls -l` 风格。
- `NLST`：只有文件名。
- `MLSD`：机器可读的 `type=file;size=...;modify=...; name`。

本项目用 `fs.promises.readdir(..., { withFileTypes: true })` 和 `lstat`。

### 7.9 上传与原子改名

`STOR`：

1. 解析路径并检查父目录。
2. 创建随机临时文件 `.tasted-upload-<uuid>.part`。
3. 数据连接写入临时文件。
4. 写完后 `rename(temp, target)`。
5. 失败时删除临时文件。

为什么要临时文件？

- 传输中断不会留下半个“看起来完整”的目标文件。
- 原子改名让客户端看到的是完整文件。

Windows 不允许 `rename` 覆盖已有文件，本项目先 `unlink` 再 `rename`，并处理竞态。

`APPE` 则是追加写，不用临时文件。

### 7.10 断点续传 REST

客户端发 `REST 1234`，服务器记住偏移；下一次 `RETR` 从该偏移开始：

```ts
const stream = fs.createReadStream(local, { start });
```

`REST` 只对 `RETR` 有意义；传输完成后要清零。

### 7.11 访问模式

`tasted.servers.ftp.mode`：

- `read-write`：允许上传、删除、改名、建/删目录。
- `read-only`：拒绝 `STOR/APPE/DELE/RNFR/RNTO/MKD/RMD`。

实现：

```ts
if (config.mode === 'read-only' && WRITE_COMMANDS.has(command)) {
  reply(550, 'Server is in read-only mode');
  return;
}
```

### 7.12 测试 FTP

```bash
# 本机测试，先启动服务器
ftp 127.0.0.1 21

# 或 curl
curl ftp://127.0.0.1/ --user tasted:password
curl -T local.bin ftp://127.0.0.1/remote.bin --user tasted:password
curl -O ftp://127.0.0.1/remote.bin --user tasted:password
```

建议测试：

- 登录成功/失败。
- 匿名登录开关。
- `LIST`、`MLSD`。
- 上传/下载大文件。
- `REST` 断点续传。
- 只读模式。
- `../` 路径逃逸。
- 符号链接逃逸。
- NAT 下的 `pasvHost`。

---

## 8. TFTP 服务器：UDP 上的可靠传输

### 8.1 为什么 TFTP 要自己实现可靠性

UDP 只负责发出去，不保证：

- 数据到达。
- 顺序。
- 不重复。
- 对方还在。

TFTP 在应用层实现：

```text
客户端 → RRQ(读请求) 或 WRQ(写请求)
服务器 → DATA 或 ACK
每一块都要 ACK，超时重传
```

### 8.2 五种包

| opcode | 名称 | 作用 |
| --- | --- | --- |
| 1 | RRQ | 读请求（客户端下载） |
| 2 | WRQ | 写请求（客户端上传） |
| 3 | DATA | 数据块 |
| 4 | ACK | 确认 |
| 5 | ERROR | 错误 |
| 6 | OACK | 选项确认 |

### 8.3 TID 与每个传输一个 socket

TFTP 服务器在主端口 69 接收 RRQ/WRQ，但每个传输使用 **新的临时 UDP socket**（新的 TID）。客户端的源端口也是 TID。

为什么要这样？

- 避免不同客户端的包混在一起。
- 每个传输可以独立超时/重传/关闭。

`ServerChannel` 封装了一个 UDP socket 和等待队列。`TftpServerTransfer` 负责单个文件传输。

### 8.4 选项协商 OACK

客户端可以在 RRQ/WRQ 里带：

```text
blksize=1468
timeout=5
tsize=12345
```

服务器回复 OACK：

```text
OACK blksize=1468, timeout=5, tsize=12345
```

然后客户端 ACK 0，开始传输。

本项目只接受自己支持且合法范围内的选项，避免客户端请求荒谬的块大小。

### 8.5 netascii 模式

TFTP 的 `netascii` 是文本模式：

- `\n` → `\r\n`
- `\r` → `\r\0`

本项目：

- 下载时 `encodeNetascii()`
- 上传时 `NetasciiDecoder` 流式还原

### 8.6 超时、重传、dally

- 发送 DATA/OACK 后等待 ACK。
- 超时后重发，最多 `config.retries` 次。
- 收到重复 DATA 时重发 ACK。
- 最后一个 ACK 后要 `dally` 一小段时间，防止最后一个 ACK 丢失导致客户端重传。

### 8.7 并发限制与只读

- `maxTransfers` 限制同时传输数量。
- 只读模式下拒绝 WRQ。
- `allowOverwrite` 控制是否允许覆盖已有文件。
- 上传同样使用临时文件 + rename。

### 8.8 测试 TFTP

```bash
# 下载
tftp -g -r firmware.bin 127.0.0.1

# 上传
tftp -p -l log.txt 127.0.0.1
```

也可以使用 `curl tftp://127.0.0.1/file`。

---

## 9. 特权端口与管理员权限

### 9.1 为什么 21/69 端口需要权限

Linux 默认端口 < 1024 只有 root（或带 `CAP_NET_BIND_SERVICE` 的进程）能绑定。

VS Code 扩展运行在 Extension Host 中，通常是普通用户。**扩展不能自己调用 `sudo` 提权**，也不应该用 root 重启整个 VS Code。

### 9.2 Tasted 的方案

设置：

```json
"tasted.servers.privilegedPorts": true
```

命令：

```text
Tasted Servers: Grant Privileged Port Access
```

Linux 实现：

```ts
execFile('pkexec', ['sysctl', '-w', `net.ipv4.ip_unprivileged_port_start=${port}`]);
```

效果：

- `pkexec` 弹出系统认证框。
- 把内核的“非特权端口下界”降到 FTP/TFTP 端口。
- 当前扩展进程可以立即绑定 21/69。
- 修改是系统级、重启后恢复。

例如配置 FTP 21、TFTP 69，选择较小的 21：

```text
net.ipv4.ip_unprivileged_port_start = 21
```

这意味着 21–65535 端口都可被普通进程绑定。安全性低于默认的 1024，所以：

- 默认关闭。
- 只有用户明确打开/执行命令才触发。
- README 给出恢复命令：

```bash
sudo sysctl -w net.ipv4.ip_unprivileged_port_start=1024
```

### 9.3 Windows / macOS

VS Code 扩展 API 没有提权接口：

- Windows：以管理员身份启动 VS Code。
- macOS：以 root/管理员启动 VS Code（不推荐）。
- 或者使用高于 1024 的端口。

### 9.4 其他方案

- 给 Node/VS Code 可执行文件设置 `cap_net_bind_service`：

  ```bash
  sudo setcap cap_net_bind_service=+ep /path/to/node
  ```

  缺点：影响所有使用该 Node 的进程；VS Code 更新后可能失效。

- 用 root 运行一个专门的 helper 进程，只负责绑定端口/转发。复杂度高，但比 root 整个 VS Code 安全。

- 使用 systemd socket activation / iptables 重定向。对普通用户配置复杂。

---

## 10. 构建、调试、打包、安装

### 10.1 环境

- Node.js 18+
- VS Code 1.85+
- Linux/macOS/Windows
- 串口需要相应驱动和权限

### 10.2 安装依赖

```bash
cd /path/to/tasted
npm install
```

`serialport` 含原生模块。如果 npm 的 install script 被拦截，可能出现：

- esbuild 二进制缺失
- serialport prebuild 未安装

本项目验证过 Linux x64 的 prebuild 存在。如果运行时报 native binding 错误：

```bash
npm install-scripts approve esbuild
npm install-scripts approve @serialport/bindings-cpp
npm rebuild esbuild @serialport/bindings-cpp
```

### 10.3 构建

```bash
npm run check    # 只做 TypeScript 类型检查
npm run icon     # 生成 media/icon.png
npm run assets   # 复制 xterm 资源到 media/vendor
npm run build    # check + icon + assets + esbuild
```

输出：

```text
dist/extension.js
dist/extension.js.map
media/vendor/xterm.js
media/vendor/xterm.css
media/vendor/addon-fit.js
media/icon.png
```

### 10.4 调试扩展

`.vscode/launch.json`：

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

`.vscode/tasks.json`：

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

按 F5 启动 Extension Development Host。可以在 TS 源码里下断点，`outFiles` 和 sourcemap 会把断点映射到打包后的 JS。

调试 Webview：

```text
Command Palette → Developer: Open Webview Developer Tools
```

调试服务器：

- Output 面板选择 **Tasted Servers**。
- 看 `FTP server started`、`FTP RETR ...`、`TFTP RRQ ...`。
- 串口日志可写到文件，路径由 `tasted.serial.logDirectory` 控制。

### 10.5 打包 VSIX

```bash
npx @vscode/vsce package
# 或
npm run package
```

生成：

```text
tasted-0.1.1.vsix
```

安装：

```bash
code --install-extension tasted-0.1.1.vsix
```

如果 publisher 改了，扩展 ID 会变：

- 旧：`vpt.tasted`
- 新：`tasted.tasted`

安装新包前建议先卸载旧 ID，否则会同时存在两个扩展。

### 10.6 扩展图标

两套图标不同：

1. Activity Bar 图标：`contributes.viewsContainers.activitybar[0].icon` → `media/icon.svg`。
2. 已安装扩展列表图标：`package.json` 顶层 `"icon": "media/icon.png"`。

后者必须是 **PNG，建议 128×128**。本项目用 `scripts/make-icon.mjs` 生成，不依赖外部工具。

### 10.7 常见构建错误

| 错误 | 原因 | 处理 |
| --- | --- | --- |
| `TS2565: Property used before assigned` | 构造函数里异步闭包使用了未确定赋值的字段 | 把异步逻辑移到独立方法，使用参数 |
| `Thenable` 不能赋给 `Promise` | VS Code 的 `SecretStorage.get()` 返回 `Thenable` | 方法声明为 `async`，让它包装成 Promise |
| `secure: 'control'` 类型错误 | basic-ftp 版本类型不同 | 本项目已移除客户端 |
| `port.update()` 只接受 baudRate | serialport 12 限制 | 帧格式/流控变更时重开串口 |
| 找不到 `media/vendor/xterm.js` | 没跑 `npm run assets` | 先 `npm install`，再 `npm run build` |
| VSIX 里没有图标 | 没运行 `npm run icon` 或 icon 不是 PNG | 检查 `media/icon.png` 和顶层 `icon` |

---

## 11. 学习路线与练习

### 11.1 前置知识（1–2 周）

1. JavaScript 基础：
   - 变量、函数、对象、数组。
   - `map/filter/find/some/every`。
   - 解构、模板字符串、可选链。
2. TypeScript：
   - 接口、联合类型、泛型基础。
   - `strict` 模式和 `undefined`。
3. Node：
   - `fs/promises`。
   - `path`。
   - `EventEmitter`。
   - `Buffer`。
   - `async/await`。
4. VS Code：
   - `activate`。
   - 命令注册。
   - 配置读取。
   - TreeDataProvider。

### 11.2 第一个小扩展（1 周）

目标：命令面板输入 `Hello: Show`，弹出消息。

步骤：

1. `npm init -y`。
2. 安装 `@types/vscode`、`typescript`。
3. `package.json` 增加 `main`、`engines`、`contributes.commands`。
4. `src/extension.ts`：

```ts
import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext): void {
  const disposable = vscode.commands.registerCommand('hello.show', () => {
    void vscode.window.showInformationMessage('Hello from my extension');
  });
  context.subscriptions.push(disposable);
}

export function deactivate(): void {}
```

5. 按 F5 调试。

### 11.3 第二个小扩展：串口列表树（1 周）

目标：左侧树显示串口，点击打开终端输出端口名。

涉及：

- `serialport` 的 `SerialPort.list()`。
- `TreeDataProvider`。
- `view/title` 菜单。
- `refresh` 事件。

### 11.4 第三个小扩展：Webview 终端（1–2 周）

目标：在 Webview 里运行 xterm.js，把键盘输入 postMessage 回 Extension Host 并打印。

涉及：

- `createWebviewPanel`。
- CSP。
- `localResourceRoots`。
- `postMessage` 双向通信。
- xterm.js 初始化。

### 11.5 第四个小扩展：TCP echo 服务器（1 周）

目标：`net.createServer()`，客户端发送一行，服务器回显。

涉及：

- TCP。
- 行缓冲。
- `socket.on('data')`。
- `socket.write`。
- 错误/关闭事件。

### 11.6 第五个小扩展：TFTP RRQ 客户端（1–2 周）

目标：向 TFTP 服务器发送 RRQ，接收 DATA，回 ACK，写文件。

涉及：

- UDP socket。
- Buffer 读写（`readUInt16BE` / `writeUInt16BE`）。
- 超时重传。
- 文件流。

### 11.7 读 Tasted 的顺序

建议按以下顺序阅读源码：

1. `src/extension.ts`：知道扩展如何装配。
2. `src/common/ui.ts`、`paths.ts`、`errors.ts`：基础工具。
3. `src/serial/serialService.ts` → `session.ts` → `panel.ts` → `panelHtml.ts`：串口链路。
4. `src/servers/serverTypes.ts` → `serverStore.ts` → `serverActions.ts` → `serversTree.ts`：配置和 UI。
5. `src/servers/securePath.ts`：安全基础。
6. `src/servers/ftpServer.ts`：TCP 协议。
7. `src/servers/tftpServer.ts`：UDP 协议。
8. `src/common/privileges.ts`：提权。
9. `scripts/*`、`esbuild.mjs`、`package.json`：构建发布。

### 11.8 练习

1. **给串口工具栏加一个“发送 Ctrl+C”按钮**。
2. **给 Backspace 加 Auto 模式**：检测到 `CRRC>` 自动 BS，检测到 `BCM#` 自动 DEL。
3. **给 FTP 加多用户**：`user -> password` 映射，而不是单账号。
4. **给 FTP 加 `MLST` 单文件信息**。
5. **给 TFTP 加 `windowsize` 选项**（RFC 7440）。
6. **给串口加 XMODEM 发送**：从 C 的 XMODEM 实现迁移到 TS。
7. **写一个虚拟串口测试**：用 `socat` 创建一对 PTY，做自动回归测试。
8. **给服务器加连接白名单**：FTP/TFTP 限制来源 IP。
9. **写单元测试**：测试 `resolveInsideRoot`、`buildAck`、netascii 编解码。
10. **把 Webview 前端拆成正式构建**：用 esbuild 打包 `media/terminal.js`。

---

## 12. 常见坑与排查方法

### 12.1 串口相关

| 现象 | 排查 |
| --- | --- |
| 打不开串口 | 设备是否存在、权限组、是否被其他程序占用 |
| 乱码 | 波特率、数据位、校验、停止位、编码 |
| 中文半个字 | 是否使用流式解码 |
| Backspace 显示 `?` | 设备可能只接受 BS；切 Bksp 或按 Ctrl+H |
| 发送文件失败 | 设备接收缓冲区小；增大 `sendFileDelayMs` |
| 一打开设备就复位 | DTR/RTS 电平变化；检查 `tasted.serial.dtr/rts` |

### 12.2 FTP 相关

| 现象 | 排查 |
| --- | --- |
| 客户端能登录但不能列目录 | PASV 地址/端口不可达；配置 `pasvHost` |
| 主动模式失败 | 客户端防火墙、PORT 地址校验 |
| 上传后文件不完整 | 检查临时文件、rename 错误、磁盘权限 |
| 路径被拒绝 | 根目录限制/符号链接检查 |
| 端口 21 绑定失败 | 需要提权；开启 `privilegedPorts` 或换端口 |

### 12.3 TFTP 相关

| 现象 | 排查 |
| --- | --- |
| 只能传小文件 | `blksize`、MTU、超时 |
| 上传被拒绝 | `mode=read-only` 或 `allowOverwrite=false` |
| 传输超时 | 防火墙 UDP、TID 地址、重传次数 |
| 文件内容换行变化 | 客户端用了 netascii，改用 octet |

### 12.4 VS Code 相关

| 现象 | 排查 |
| --- | --- |
| 命令面板找不到命令 | `contributes.commands` 是否声明 |
| 点击命令无反应 | 代码注册的 ID 与清单是否一致 |
| 视图空白 | `registerTreeDataProvider` 的 ID 是否匹配 |
| Webview 白屏 | CSP、脚本路径、`enableScripts`、Developer Tools |
| 设置不生效 | 命名空间、scope、是否重新读取 |
| 扩展列表没图标 | 顶层 `icon` 是否为 128×128 PNG |

---

## 13. 术语表

| 术语 | 含义 |
| --- | --- |
| Extension Host | 运行扩展代码的 Node.js 进程 |
| Webview | VS Code 内嵌的浏览器页面 |
| Activation | 扩展被加载并执行 `activate()` |
| Disposable | 可释放资源，放进 `context.subscriptions` |
| TreeDataProvider | 树视图数据源接口 |
| Contribution Point | package.json 中向 VS Code 声明功能的字段 |
| SecretStorage | VS Code 提供的密码安全存储 |
| Promise | 表示未来结果的异步对象 |
| EventEmitter | Node 的事件发布/订阅机制 |
| Buffer | Node 的二进制字节数组 |
| Stream | 分块处理数据的抽象 |
| PASV/EPSV | FTP 被动模式 |
| PORT/EPRT | FTP 主动模式 |
| TID | TFTP 传输标识（通常是 UDP 端口） |
| OACK | TFTP 选项确认包 |
| RRQ/WRQ | TFTP 读/写请求 |
| CAP_NET_BIND_SERVICE | Linux 允许绑定低端口的 capability |
| pkexec | polkit 提供的图形化提权命令 |
| VSIX | VS Code 扩展安装包格式 |

---

## 14. 参考资料

### VS Code

- Extension API: <https://code.visualstudio.com/api>
- Extension Manifest: <https://code.visualstudio.com/api/references/extension-manifest>
- Contribution Points: <https://code.visualstudio.com/api/references/contribution-points>
- Webview: <https://code.visualstudio.com/api/extension-guides/webview>
- Tree View: <https://code.visualstudio.com/api/extension-guides/tree-view>
- Configuration: <https://code.visualstudio.com/api/references/contribution-points#contributes.configuration>
- SecretStorage: <https://code.visualstudio.com/api/references/vscode-api#SecretStorage>
- Packaging: <https://code.visualstudio.com/api/working-with-extensions/publishing-extension>

### TypeScript / Node.js

- TypeScript Handbook: <https://www.typescriptlang.org/docs/handbook/>
- Node.js API: <https://nodejs.org/api/>
- Node.js Streams: <https://nodejs.org/api/stream.html>
- Node.js Buffer: <https://nodejs.org/api/buffer.html>
- Node.js net: <https://nodejs.org/api/net.html>
- Node.js dgram: <https://nodejs.org/api/dgram.html>

### 串口 / 终端

- serialport: <https://serialport.io/docs/>
- xterm.js: <https://xtermjs.org/>
- xterm.js API: <https://xtermjs.org/docs/api/terminal/classes/terminal/>

### 协议

- RFC 959 (FTP): <https://www.rfc-editor.org/rfc/rfc959>
- RFC 1350 (TFTP): <https://www.rfc-editor.org/rfc/rfc1350>
- RFC 2347 (TFTP Option Extension): <https://www.rfc-editor.org/rfc/rfc2347>
- RFC 2348 (TFTP Blocksize): <https://www.rfc-editor.org/rfc/rfc2348>
- RFC 2349 (TFTP Timeout/Size): <https://www.rfc-editor.org/rfc/rfc2349>

### 安全 / 提权

- Linux capabilities: <https://man7.org/linux/man-pages/man7/capabilities.7.html>
- pkexec: <https://man7.org/linux/man-pages/man1/pkexec.1.html>
- sysctl: <https://man7.org/linux/man-pages/man8/sysctl.8.html>

---

## 结语

从 C 到 VS Code 扩展，真正需要跨过的不是语法，而是四个模型：

1. **类型和内存**：从手动管理到 GC + TypeScript 类型。
2. **并发模型**：从线程/阻塞 I/O 到单线程事件循环 + Promise。
3. **宿主模型**：扩展运行在 Extension Host，界面运行在 Webview。
4. **协议模型**：FTP 是 TCP 状态机，TFTP 是 UDP 上的自制可靠传输。

把本仓库按“入口 → 串口 → 配置 → FTP → TFTP → 构建”的顺序读一遍，再完成第 11 节的练习，你就具备独立开发同类插件的能力。
