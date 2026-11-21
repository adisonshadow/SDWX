# Fullscreen Web

一个使用 **C++ / Win32 / WebView2** 编写的 Windows 10/11 绿色便携程序：输入一个网址，用 WebView2 打开它，并用浅色工具条提供 **全屏网页、变更地址、开机自启动**。

程序是单个 exe，**没有安装程序、无需管理员权限、不写入 Program Files**，双击即可运行。

![启动窗口](docs/01-start.png)

## 直接使用

运行 [`dist/FullscreenWeb.exe`](dist/FullscreenWeb.exe)（x64）。

- **首次使用 / 没有缓存时**：显示网址输入窗口，输入网址并点击 **打开**（或按 Enter）。
- **已有上次网址时**：启动后直接打开上次的网址，不再停留在输入窗口；需要换地址时点击工具条 **地址** 或按 `Ctrl+L`。

未填写协议时会自动补全：

- `example.com` → `https://example.com`
- `localhost:3000`、`127.0.0.1:8080` → 自动使用 `http://`

### 系统要求

- Windows 10（1607+）/ Windows 11，x64
- **Microsoft Edge WebView2 Runtime**（Evergreen）

Windows 11 和大多数保持更新的 Windows 10 已自带 WebView2 运行时。如果缺失，程序会明确提示并提供微软官方下载页面，不会静默退出。

> 本程序本身不需要安装，但它使用系统的 WebView2 内核显示网页，所以 WebView2 运行时是唯一的外部前提。
>
> 如果需要完全离线、不依赖系统运行时：把微软的 **WebView2 Fixed Version Runtime** 解压到 exe 同级的 `WebView2Runtime\` 目录（该目录下应有 `msedgewebview2.exe`），程序会优先使用它。

### 启动顺序

1. 命令行指定了 `--url <网址>`：打开该网址。
2. 否则，如果保存了上次网址：**直接打开上次网址**。
3. 否则：显示网址输入窗口。

命令行参数：

```text
FullscreenWeb.exe [--url <网址>] [--fullscreen] [--autostart] [--help]
```

## 功能

### 1. 全屏网页

![全屏](docs/03-fullscreen.png)

- 点击工具条 **全屏**，或按 `F11`。
- 无边框覆盖当前显示器，任务栏、标题栏、工具条全部隐藏。
- 进入后顶部会显示约 3 秒的 **退出全屏** 提示，然后自动消失，**不会常驻**。
- 提示隐藏后，把鼠标移到屏幕最上方可再次唤出；再次显示的提示约 2.5 秒后自动隐藏，鼠标悬停在提示上也不会延长。
- 按 `Esc` 或 `F11` 退出全屏。
- 页面内的 HTML 全屏（例如视频全屏）也会被正确处理。

### 2. 变更地址

![更改地址](docs/04-address.png)

- 点击工具条 **地址**、点击 URL 地址条，或按 `Ctrl+L`。
- 输入新网址后按 Enter 或点击 **前往**。
- 支持 `http` / `https`；自动补全协议并复用当前 WebView2 会话。

### 3. 开机自启动

- 点击工具条 **开机自启** 开启；开启后按钮变为浅绿色并带状态点。
- 只写入当前用户的 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，**不需要管理员权限**。
- 开机启动时使用 `--autostart` 参数；如果已有上次网址，会直接打开该网址。
- 普通双击启动也同样会直接打开上次网址（见上面的“直接使用”）。
- 再次点击按钮即可关闭（删除该注册表值）。
- 如果移动了 exe，原自启动路径会失效；重新点击开启即可写入新路径。

![开机自启已开启](docs/05-autostart.png)

## 工具条

![主窗口](docs/02-main.png)

| 控件 | 功能 |
| --- | --- |
| `←` / `→` | 后退 / 前进 |
| `↻` | 刷新 |
| 地址条 | 显示当前 URL，点击修改 |
| **全屏** | 进入/退出全屏（`F11`） |
| **地址** | 修改网址（`Ctrl+L`） |
| **开机自启** | 启用/关闭当前用户开机自启动 |

### 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `F11` | 切换全屏 |
| `Esc` | 退出全屏 / 关闭地址对话框 |
| `Ctrl+L` | 修改地址 |
| `Alt+←` / `Alt+→` | 后退 / 前进 |
| `Ctrl+R` | 刷新 |
| `Ctrl++` / `Ctrl+-` | 页面缩放 |

## 数据与注册表

程序不安装服务、不写系统目录，产生的数据都在当前用户下：

| 内容 | 位置 |
| --- | --- |
| 上次网址 | `HKCU\Software\FullscreenWeb` 的 `LastUrl` |
| 开机自启动 | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `FullscreenWeb` |
| WebView2 用户数据 | `%LOCALAPPDATA%\FullscreenWeb\WebView2` |

需要彻底清理时：先在界面关闭开机自启，然后删除上述注册表项和 `%LOCALAPPDATA%\FullscreenWeb` 目录。

## 构建

需要：

- Visual Studio 2022 Build Tools，安装 **Desktop development with C++**
- Windows 10/11 SDK
- CMake 3.21+
- PowerShell 7（`pwsh`）

仓库内已包含构建所需的 WebView2 SDK（`third_party/webview2`）。如果 SDK 缺失：

```powershell
pwsh -File scripts/fetch_webview2.ps1
```

然后构建：

```powershell
pwsh -File build.ps1 -Clean
```

产物：`dist\FullscreenWeb.exe`（x64，Release）。

构建配置要点：

- `/MT` 静态链接 C++ 运行库
- `WebView2LoaderStatic.lib` 静态链接，不依赖 `WebView2Loader.dll`
- 嵌入 Per-Monitor V2 DPI 感知清单和图标
- 链接后只依赖 Windows 系统 DLL

## 技术实现

- C++20，原生 Win32 窗口与消息循环
- WebView2 SDK（Evergreen / 可选 Fixed Version）
- GDI+ 自绘浅色界面与圆角 owner-draw 按钮
- Per-Monitor V2 高 DPI 适配
- `HKCU` 保存上次网址与开机自启动
- 单文件、无安装器、无后台服务

## 已知边界

- 仅提供 x64 版本。
- 单窗口浏览，不包含标签页、下载管理器、书签等完整浏览器功能。
- 对 `target="_blank"` / `window.open` 的链接，默认在当前窗口打开；非 http(s) 协议交给系统默认程序处理。
- “开机自启动”是登录后启动，不是 Windows 服务。
- 未对网页内容做任何修改或注入；网页运行在 WebView2 的浏览器沙箱内。
- 当前 exe 未做代码签名，首次运行时 Windows SmartScreen 可能提示“未知发布者”；选择“更多信息 → 仍要运行”即可。正式分发建议使用企业代码签名证书签名。

## 目录结构

```text
.
├─ src/                  C++ 源码
├─ resources/            图标、清单、版本资源
├─ scripts/              WebView2 SDK 获取、图标生成
├─ third_party/webview2/ WebView2 SDK
├─ docs/                 截图
├─ dist/                 FullscreenWeb.exe
├─ CMakeLists.txt
└─ build.ps1
```
