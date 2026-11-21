Android SDK Platform-Tools 34.0.4 (Windows 7 兼容版)
adb 35 起需要 KERNEL32!GetSystemTimePreciseAsFileTime，该 API 只在 Windows 8 及以上存在，
Windows 7 无法补装，所以安装包在 Windows 7 上改装这套 34.0.4。
目录内同时带了 Windows SDK 的 UCRT 本地部署文件（ucrtbase.dll 和 api-ms-win-*.dll），
Windows 7 没有安装 KB2999226 时 adb 也能启动。
仅用于 Windows 7 / Server 2008 R2；Windows 8 及以上仍使用 platform-tools 下的最新版。
