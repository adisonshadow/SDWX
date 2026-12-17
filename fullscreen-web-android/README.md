# Fullscreen Web（Android）

Windows 版 [`fullscreen-web-exe`](../fullscreen-web-exe) 的 Android 对应版本：输入一个网址，用系统 WebView 打开它，并用浅色工具条提供 **全屏网页、变更地址、开机自启动**。

单个 APK，**没有安装向导、无需 root、不写入系统分区**，拷贝到手机点击安装即可。

## 直接使用

运行 [`dist/FullscreenWeb.apk`](dist/FullscreenWeb.apk)，或：

```powershell
adb install -r dist\FullscreenWeb.apk
```

- **首次使用 / 没有缓存时**：显示网址输入页，输入网址并点击 **打开**（或按键盘 Enter）。
- **已有上次网址时**：启动后直接打开上次的网址，不再停留在输入页；需要换地址时点击工具条 **地址条** 或按 `Ctrl+L`。
- 如果系统询问用什么应用打开网页链接，本应用会出现在候选中（等价于 Windows 的 `--url`）。

未填写协议时会自动补全，规则与 Windows 版完全一致：

- `example.com` → `https://example.com`
- `localhost:3000`、`127.0.0.1:8080`、`[::1]:5173`、`0.0.0.0:5000` → 自动使用 `http://`

### 系统要求

- Android 7.0（API 24）及以上
- 系统自带的 **Android System WebView**（或 Chrome 提供的 WebView）。它随系统/应用商店更新，相当于 Windows 端的 WebView2 Runtime。

## 功能

### 1. 全屏网页

- 点击工具条 **全屏**，或按外接键盘 `F11`。
- 隐藏状态栏、导航栏和工具条，网页铺满屏幕（刘海屏也铺满）。
- 进入后顶部显示约 3 秒的 **退出全屏 / 返回** 提示条，然后自动消失，**不会常驻**。
- 提示条隐藏后，触摸屏幕最上方（约 32dp）可再次唤出，约 2.5 秒后自动隐藏。
- 点击提示条、按系统 **返回** 键/手势，或外接键盘 `Esc` 退出全屏。
- 网页内的 HTML 全屏（例如视频全屏）也会进入同样的沉浸状态；退出视频全屏后，如果之前不是全屏则恢复工具条。

### 2. 变更地址

- 点击工具条中的 **地址条**（显示当前 URL），或按 `Ctrl+L`。
- 输入新网址后按 Enter 或点击 **前往**；输入有误时错误信息保留在对话框中。
- 支持 `http` / `https`；自动补全协议，并复用当前 WebView 会话。

### 3. 开机自启动

- 点击工具条 **开机自启** 开启；开启后图标变为绿色、按钮变为浅绿色底。
- 再次点击即可关闭（禁用 `BootReceiver` 并清除开关状态）。
- 开机启动时打开上次访问的网址；如果还没有上次网址，则显示网址输入页。

> **Android 的限制（与 Windows 不同）**
>
> Android 10 及以上默认禁止后台应用启动界面。开启“开机自启”后，系统会提示允许本应用 **“显示在其他应用上层”**（悬浮窗权限）：
>
> - 授予该权限：开机时直接打开网页。
> - 不授予：开机后发送一条通知，点击通知打开网页（Android 13+ 需要授予通知权限）。
>
> 部分厂商系统（MIUI / ColorOS / EMUI / OriginOS 等）还有“自启动”“关联启动”“后台弹出界面”等额外开关，需要在系统设置里手动允许。应用被“强行停止”或从最近任务中划掉后，部分系统不会再收到开机广播，直到手动打开一次应用。

### 4. 其他浏览行为

- 工具条 `←` / `→` / `↻` 后退、前进、刷新，状态随历史记录自动更新。
- 页面内 `<input type="file">` 支持选择文件（调用系统文件选择器）。
- 页面触发下载时交给系统 `DownloadManager` 保存：Android 10+ 保存到系统“下载”目录；Android 7–9 保存到应用专属下载目录。
- 非 `http(s)` 协议（如 `mailto:` / `tel:` / `intent://`）交给系统默认应用处理。
- `target="_blank"` / `window.open` 与 Windows 版一致，在当前窗口打开。
- 不注入任何脚本，不修改网页内容；网页运行在 WebView 的浏览器沙箱内。

## 工具条与快捷键

| 控件 | 功能 |
| --- | --- |
| `←` / `→` | 后退 / 前进 |
| `↻` | 刷新 |
| 地址条 | 显示当前 URL，点击修改 |
| **全屏** | 进入/退出全屏（`F11`） |
| **开机自启** | 启用/关闭开机自启动 |

外接键盘快捷键（与 Windows 版对应）：

| 快捷键 | 功能 |
| --- | --- |
| `F11` | 切换全屏 |
| `Esc` / 系统返回键 | 退出全屏 / 视频全屏 |
| `Ctrl+L` | 修改地址 |
| `Alt+←` / `Alt+→` | 后退 / 前进 |
| `Ctrl+R` | 刷新 |
| `Ctrl++` / `Ctrl+-` | 页面缩放 |

## 命令行 / Intent

与 Windows 版的 `--url` / `--fullscreen` 对应：

```powershell
# 打开指定网址
adb shell am start -a android.intent.action.VIEW -d "https://example.com" -n com.fullscreenweb.app/.MainActivity

# 打开指定网址并直接进入全屏
adb shell am start -a android.intent.action.VIEW -d "https://example.com" --ez fullscreen true -n com.fullscreenweb.app/.MainActivity
```

## 数据与权限

程序不安装服务、不写系统目录：

| 内容 | 位置 |
| --- | --- |
| 上次网址、开机自启开关 | 应用私有 `SharedPreferences`：`fullscreenweb` |
| 开机广播接收器 | `BootReceiver`（开关自启动时启用/禁用） |
| WebView 缓存 / Cookie / 表单数据 | 应用私有数据目录 |

声明的权限：

| 权限 | 用途 |
| --- | --- |
| `INTERNET`、`ACCESS_NETWORK_STATE` | 加载网页 |
| `RECEIVE_BOOT_COMPLETED` | 开机自启动 |
| `SYSTEM_ALERT_WINDOW` | 可选；授予后 Android 10+ 才能开机直接打开界面 |
| `POST_NOTIFICATIONS` | 可选；未授予悬浮窗权限时开机通知兜底 |

需要彻底清理时：先在界面关闭开机自启，然后“清除应用数据”或卸载应用。

## 构建

需要：

- JDK 17
- Android SDK（Platform 35、Build-Tools 35；`ANDROID_HOME` 或 `local.properties` 指向 SDK）
- PowerShell 5.1+（Windows PowerShell 或 PowerShell 7 均可）
- Gradle 8.9（优先使用 `GRADLE_HOME` / 本机已安装的 Gradle 8.9；否则使用仓库自带 Gradle Wrapper，首次构建会下载）

构建：

```powershell
powershell -File build.ps1            # Release，运行 URL 单元测试并生成 APK
powershell -File build.ps1 -Clean     # 先清理再构建
powershell -File build.ps1 -DebugApk  # 只构建 debug APK
```

产物：`dist\FullscreenWeb.apk`，并在 `dist\SHA256SUMS.txt` 写入校验值。

构建配置要点：

- `minSdk 24`、`targetSdk 35`、Kotlin 2.0.21、AGP 8.7.3
- 无第三方 UI 库，仅依赖 AndroidX AppCompat / Core / Activity
- `usesCleartextTraffic=true`，允许内网/本机 `http://` 地址（与 Windows 版行为一致）
- 未提供 `keystore.properties` 时，release 包使用本机 debug 密钥签名，便于直接 sideload；正式分发请放入自己的签名配置：

```properties
# keystore.properties（不要提交到仓库）
storeFile=keystore/release.jks
storePassword=******
keyAlias=fullscreenweb
keyPassword=******
```

> 更换签名后需先卸载旧版本再安装（Android 要求同一应用签名一致）。当前 APK 未做企业代码签名，首次安装时系统可能提示“未知来源”；在设置中允许该来源安装即可。

## 与 Windows 版的差异

- 退出全屏用 Android 的 **返回** 键/手势（外接键盘仍支持 `Esc`）；进入全屏也可点按钮或 `F11`。
- 全屏提示条内容为“退出全屏 / 返回”，触摸屏幕顶部触发唤出（对应 Windows 的鼠标移到顶部）。
- 开机自启受 Android 后台启动限制，需要悬浮窗权限或通知兜底（见上文）。
- 下载交由系统 `DownloadManager`；Android 7–9 的文件位于应用专属下载目录。
- 数据存放在应用私有目录的 `SharedPreferences`，而不是 Windows 注册表。
- WebView 内核由系统提供并自动更新，无需额外运行时。

## 已知边界

- 手机竖屏下工具条按钮较多，地址条会比较窄；横屏或平板更接近桌面体验。
- 单窗口浏览，不包含标签页、下载管理器、书签等完整浏览器功能。
- `file://` 不能作为起始地址（仅支持 `http` / `https`，与 Windows 版一致）；`file://` 页面内的跳转仍由 WebView 自身处理。
- 未做代码签名（默认 debug 签名）；正式分发建议使用企业签名证书。

## 目录结构

```text
.
├─ app/
│  ├─ src/main/java/com/fullscreenweb/app/   Kotlin 源码（MainActivity / UrlNormalizer / 自启动）
│  ├─ src/main/res/                          布局、图标、主题、颜色、字符串
│  └─ src/test/java/...                      URL 规则单元测试
├─ gradle/wrapper/                           Gradle Wrapper
├─ scripts/make_icons.py                     生成传统 mipmap 图标
├─ dist/                                     FullscreenWeb.apk
├─ build.ps1
├─ build.gradle.kts / settings.gradle.kts
└─ README.md
```
