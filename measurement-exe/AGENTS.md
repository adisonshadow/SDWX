# 测量适配程序

Win7 及以上的本机测量适配程序，监听 `3133`，按 IPS 设备测量接口接收任务并在右下角面板展示。任务只放内存。回调地址、处理模式、模拟采集和日志路径会记住，进程重启后仍在。

## 设置

托盘右键「设置」，以及主面板标题栏右侧的齿轮，打开的是同一个设置窗口。标题栏最左边是程序图标，接着是标题，右侧齿轮旁边是减号，用来隐藏面板。

设置窗口分「通用」「串口设备」「内窥镜」「相机」「条码」「三坐标仪」「挠度仪」「模拟采集任务」「安灯」九个选项卡，底部的「保存」「关闭」对所有选项卡生效。

通用选项卡：

- 回调地址。保存后写入程序旁边的 `callback.json`，立刻作为后续提交的回调地址。空着保存时不改原来的地址。
- 工位编号。例如 `OP02-1`；安灯轮询时自动作为 `workstation_code` 查询参数带上，保存到 `config.json` 顶层 `workstationCode`。
- 处理 API 的模式，二选一，默认覆盖模式。
- 启用开发模拟采集。默认关闭。关掉后，主面板不显示「模拟数据」，测试接口返回 `MOCK_DISABLED`。打开时，最下面同一行里「模拟数据」和「清除重测」靠左，「提交测量」靠右。按钮有圆角，宽度只比文字稍长。点「模拟数据」填入各项模拟值。每一项旁边不再单独放采集按钮。
- 开机自启动。写当前用户的 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，值名 `measurement-adapter`。这一项只在设置里，托盘菜单不再放。
- 日志文件地址。默认是程序旁边的 `measurement-adapter.log`。
- 定位到日志文件。没有文件时先创建，再用资源管理器选中它。

主面板最高是屏幕高度的 70%。标题栏和底部按钮固定，中间内容超出时可以滚动。面板顶部不再单独显示设备名和任务号，任务信息看「测量目标」：只按顺序显示「工卡」「零件」「检测项」，业务引用、部位、stationCode、workstationCode、workCardId 等字段不显示。零件显示「零件名称 - 零件型号」，例如 `机轮组件 - WH-3200`，不带分节序号和零件编码。最上面一行是「采集设备」：状态圆点（灰=未启用/未知，绿=已连接，红=已启用但没接上或出错）+ 设备类型 + 型号或名称（没连上显示「设备未接入」）；设备未启用时在末尾再显示灰色「未启用」，已启用不显示。这一行内容水平居中；内窥镜、相机、条码、三坐标等所有设备的任务都显示这一行。每一项的要求和采集结果在同一行，结果靠右；没有要求时左边留空，不再显示「无要求」占位；还没采集时右边显示「未采集」。测量目标和公称值、上偏差这些标签后面的内容，用浅灰底、轻微圆角的标签显示。

标准参数在程序旁边的 `standard-params.json`。设备、参数，以及测量目标、采集项需求的显示名称都在这个文件里。改完后重新启动即可，健康检查里的 `standardRevision` 用文件中的 `version`。编译时会把工程里的这份文件复制到程序旁边。

提交后如果测量结果没有送达，任务和已采集的数据都保留，面板显示「返回当前测量」。点回去可以继续看原来的数据并再次提交。超时失败的任务仍会移除。

点「保存」后，模式、模拟采集和日志路径写入程序旁边的 `config.json`，键为 `processMode`（`overwrite` 或 `queue`）、`mockCollect`、`logFile`。写入时保留文件里已有的 `alwaysOnTop`、`confirmTimeoutSeconds`。窗口是否置顶仍由托盘菜单切换，不放进这个设置窗口。

测试可以用环境变量 `MEASUREMENT_PROCESS_MODE=queue` 或 `overwrite` 覆盖已保存的模式，且不改 `config.json`；`MEASUREMENT_MOCK_COLLECT=1` 或 `0` 同样可以临时打开或关闭模拟采集，不写 `config.json`。

## 覆盖模式

默认。同一时间只保留一个待处理任务。新的测量请求只要任务号不同，就接受，并丢掉其余还没提交完的任务。被丢掉的任务不回调服务端。正在提交回调的任务不会被丢掉。

静默条码任务单独存放，不受这条替换规则影响，也不会挤掉面板上正在处理的任务。

同一个还在内存里的任务号仍然返回 `409 TASK_DUPLICATED`。不再因为「该设备已有任务」返回 `DEVICE_BUSY`。不同设备类型也不会同时留着。

## 队列模式

测量请求都会留下，包括同一设备类型的多个任务。新任务到来时，如果操作员已经手动切换过当前任务，面板不抢走当前正在处理的那条；否则显示最新一条。静默条码任务同样排队，但始终不出现在面板和切换列表里。

面板在有多条任务时可以「切换任务」，选择先处理哪一条。队列模式下有「关闭任务」：只有一条时直接确认关闭，有多条时先点选要关的那一条。强制关闭只从本机队列移除，不回调服务端。正在提交的任务不能关。

## 串口设备检测

设置窗口的「串口设备」选项卡里有「打开设备检测」。它扫描本机已接入的 COM 口、USB 转串口，以及没有串口通道的 USB 设备。串口和 USB 转串口标记为允许采集，协议是 Modbus RTU，可以按原始字节收发。原生 USB 只列出，不允许采集，也不做寄存器解析和测量值换算。

## 内窥镜采集

设置窗口的「内窥镜」选项卡可以启用监听、检测/安装 ADB、自动下载新截图、自动填入内窥图像，并打开「内窥镜测试」窗口。设备用 USB 连接并开启 USB 调试。随程序附带 `platform-tools`，首次运行会复制到 `%LOCALAPPDATA%\SDWX\platform-tools`，之后优先从用户目录运行，避免升级安装包时文件被 ADB 服务占用。也可以点「安装 ADB」重新复制。ADB 查找顺序是 `config.json` 的 `endoscope.adbPath`、用户目录、随包 `platform-tools`、用户 SDK 目录、用户主目录、程序目录、PATH。随包只含 ADB 工具，不含设备厂商的 Windows USB 驱动；设备管理器里要能识别 ADB Interface，换新机器时先装厂商驱动。

Android platform-tools 35 起，`adb.exe` 需要 `KERNEL32!GetSystemTimePreciseAsFileTime`，这个 API 只在 Windows 8 及以上存在，Windows 7 上无法补装。所以安装包在 Windows 7 上改装 `platform-tools-win7`（ADB 34.0.4，并带 UCRT 运行库 `ucrtbase.dll` 和 `api-ms-win-crt-*.dll`），Windows 8 及以上仍装最新版；安装程序会按系统版本自动选择，并在 Windows 7 上提示已安装兼容组件。随包 ADB 的 `source.properties` 版本和用户目录副本不一致时，程序启动会先刷新用户目录；刷新失败（例如 ADB 正在运行）时改用随包副本，不会去跑用户目录里的旧版本。

内窥镜的采集项：

- `snapshot`（拍摄图片，`image`）：一次测量的全部照片，都放在 `value` 数组里，可以有多张。
- `report`（报告，`file`，可选）：设备测量时生成的报告。设备目录里出现 `.docx`（也兼容 `.doc`）时按「报告」事件处理，下载到 `endoscope\downloads` 并自动填入当前任务的 `report`（`value` 里带 `fileName`、`mimeType`、`contentBase64`）。设备没有生成报告时这一项不填，提交照样通过，回调里 `value` 为 `null`。
- `qualified`（是否合格，`boolean`）：由操作人员在面板上判定，点「合格」或「不合格」写入任务，再提交。

「是否合格」一行右侧是「合格 / 不合格」分段开关，默认合格，操作人员点一下即可切换。有报告时，报告文件名直接显示在原来「工艺说明」的位置（点文件名用系统默认程序打开），这一行右侧是「删除文档」；没有报告时恢复显示要求说明和「未采集」。删除报告会把这一项清空，任务仍可提交（报告是可选）。「拍摄图片」的每张缩略图右上角有红色 ×，点一下把这张图从任务里删掉，同时删除本机下载副本；设备上的原文件不动。删除图片/报告的日志只记事件。可选项（`optional: true`，目前只有报告）没采集也能提交；带 `default` 的参数（如 `qualified`）在任务接受时就填好默认值。

监听用设备自带的 `inotifyd`，不是轮询。默认监听外置 SD 根目录（拍照直接写在这里）及 `capture`、`freeze`、`measure`、`report`，再加内置存储的 `/sdcard/endoscope/...`（同样含 `report`）。启动监听前会先 `mkdir -p` 出 `report` 目录；设备后来才创建 `report` 目录时，看到目录出现会自动重新发现并重启监听，避免第一次出报告漏掉。`camera-YYYYMMDDHHMM-NNNN` 的 `.dat`、`.ply`、`_L.png` 合并为一条测量记录，单独的 `.png` 是拍照或冻结；`.docx` 单独作为一条「报告」事件，不和照片合并。事件去抖 1.6 秒并反复核对文件大小；截图和报告下载到程序旁 `endoscope\downloads`。断线自动重连，启动时不扫描旧文件。

面板在没有任务时只显示「等待测量任务」，不显示监听状态和最近事件。内窥镜任务不显示内窥镜测试块；「内窥镜测试」窗口只在设置「内窥镜」选项卡里打开。自动填入开启且任务请求了 `snapshot` 时，新截图会直接追加到任务。新事件会在屏幕右上角弹一条采集通知（深色小卡片，标题 + 文件名/大小/说明，5 秒后自动消失，点一下可立即关闭，最多同时叠 3 条）并提示音；不再使用任务栏气泡。

已经填入任务的图片直接排在「拍摄图片」这一项的标题下面（缩略图，文件名做标题），有图片时这一项不再显示要求和结果文字。点缩略图打开独立的大图窗口：滚轮缩放、按住左键拖动平移、双击恢复适应窗口、Esc 关闭；窗口标题和底部状态行给出文件名、原图尺寸和当前缩放比例。

记录写到程序旁 `endoscope\logs`：

- `events_YYYYMMDD.csv`：可直接用 Excel 打开，UTF-8 带 BOM。
- `events_YYYYMMDD.jsonl`：每行一条 JSON，不含图片 Base64，便于接入其他程序。
- `watch.log`：简短文本流水。

`config.json` 里的 `endoscope` 对象保存这些配置：`enabled`、`autoPull`、`autoAttach`、`watchExternal`、`watchInternal`、`debounceMs`、`adbPath`、`serial`、`storageRoot`、`downloadDir`、`logDir`。一般用设置窗口即可；`storageRoot` 可手工填 `/storage/XXXX-XXXX` 固定某张 SD 卡。

接口：

- `GET /api/measurement/endoscope`：ADB、设备、监听目录、最近事件和下载/日志目录。
- `GET /api/measurement/endoscope/events?limit=`：最近事件，`1` 到 `1000`。
- `POST /api/measurement/endoscope/refresh`：重新检测 ADB 和设备并重启监听。
- `POST /api/measurement/endoscope/install`：把随包 ADB 安装到 `%LOCALAPPDATA%\SDWX\platform-tools`。
- `POST /api/measurement/test/endoscope/event`：只在 `MEASUREMENT_AUTOTEST=1` 时开放，注入一条测试事件（图片或 docx 报告），用于没有设备时验证自动填入和回调。
- `POST /api/measurement/test/task/bool`：只在 `MEASUREMENT_AUTOTEST=1` 时开放，给任务的布尔采集项（如 `qualified`）赋值，用于没有界面操作时验证判定和提交。

环境变量 `MEASUREMENT_ENDOSCOPE=0` 临时关闭监听，自动化测试用它隔离真实设备；`MEASUREMENT_ENDOSCOPE_DEBOUNCE_MS` 可覆盖去抖时间。

## 三坐标仪采集

设置窗口的「三坐标仪」选项卡接入三坐标测量仪。现场是基恩士（KEYENCE）XM 系列手持式探针三坐标，控制器 XM-1500 带 RS-232C 和 LAN；三坐标软件每次测完把结果按行发过来，程序按「字段映射」解析成内径、圆度、圆柱度等采集项，自动填入当前的 `handheld_cmm` 任务。设备品牌、接口和调试步骤见 `docs\三坐标仪接入说明.md`。

- 连接方式四种：`tcp-server`（本机监听端口，三坐标软件发过来，默认）、`tcp-client`（本机连到设备地址）、`serial`（RS-232C 或 USB 转串口）、`file`（监视三坐标软件自动保存的 CSV/文本，只取启动之后新追加的内容）。
- 每条结果以回车或换行结尾；程序按行解析，不会把半截数据当结果。断线自动重连。
- 数据格式：`keyvalue`（`D=50.001`、`D:50.001`、`D 50.001` 都认）、`csv`（逗号、分号或制表符；第一行没有数字时当表头）、`json`（字段可以写 `data.diameter` 这种路径）。
- 字段映射写法 `采集项=报文字段`，多条用 `;` 或 `,` 分开，例如 `inner_diameter=D;roundness=R;cylindricity=C`。字段写纯数字表示第几个数值（从 1 开始）；留空时按采集项 code 直接匹配报文里的字段名。
- 单位换算：报文是 µm 时填 `0.001`，inch 填 `25.4`，默认 `1`。
- 触发指令：连接成功后先发给设备的一条指令，换行写 `\r\n`；设备自己推送结果时留空。
- 「收到结果后自动填入当前三坐标任务」默认开启。没有任务时结果留在内存里，之后收到的新测量会填入新任务；面板不再显示手动补填按钮。
- 同一个任务再收到一帧就用新值覆盖旧值，以最后一次测量为准。日志只记事件，不记测量值。
- 「重新检测」刷新本机串口列表；「保存」后按新参数重新连接。

`config.json` 的 `cmm` 对象保存配置：`enabled`、`transport`、`host`、`port`、`serialPort`、`baud`、`format`、`mapping`、`csvHeader`、`scale`、`trigger`、`autoAttach`、`filePath`。

接口：

- `GET /api/measurement/cmm`：配置、连接状态、最近收到的原始报文和解析结果、帧数和错误。
- `PUT /api/measurement/cmm/config`：修改上面这些配置，可以只传要改的字段；非法值返回 `CMM_*` 错误码。
- `POST /api/measurement/cmm/refresh`：按当前配置重新连接。
- `POST /api/measurement/test/cmm/frame`：只在 `MEASUREMENT_AUTOTEST=1` 时开放，把一行原始报文送进解析和填入流程，用于没有设备时验证字段映射。

环境变量 `MEASUREMENT_CMM=0` 临时关闭三坐标采集，自动化测试用它避免占用真实串口。

## 挠度仪采集

设置窗口的「挠度仪」选项卡接入厂商的 20 笔历史挠度仪（默认 `192.168.1.88:502`，Unit ID 1，功能码 04）。程序定时读摘要和最新一笔历史记录，解析七点最大值/最小值，填入当前 `deflection_gauge` 任务。

- 摘要区 256 起 32 字：256–260 是标识/版本/倍率/每笔字数/容量，261 是有效历史数，266–267 是 uint32 历史发布代次，268 是状态位（bit0 更新中、bit2 历史发布错误），269 低字节当前错误、高字节历史错误，274–275 最新记录号，276–277 最旧记录号。
- 当前/上一笔在 288 起 112 字；历史第 n 笔基址 `400+112×(n−1)`，n=1 最新，n=1–20。每笔一条请求读 112 字（协议单次上限 125 字，不能一次读 20 笔）。
- 读取顺序：读摘要取数量 N 和代次 G，确认 G 非 0 且为偶数、未在更新、无历史错误 → 读指定的一笔 → 校验记录状态=2、记录代次=G → 再读摘要确认数量和代次没变；最多重试 3 次，持续更新则提示稍后再试。当前测量模式读 288 起 112 字。
- 每笔 112 字字段：状态、总结果、七点有效位、时间标志、记录号、参数修订、上下限、开始/结束秒、探头失败次数、发布代次、产品/人员 ASCII、七点最大/最小/极差/采样数/结果、首异常、当前点号、饱和位图；偏移见 `docs\挠度仪接入说明.md`。
- 数值：每个寄存器高字节在前，32 位高字在前，有符号按补码；除以 1000 得 mm（0.001 mm），不再二次换算。
- 时间：2000-01-01 本地零点起的秒数，按 +3 的时间标志位判断开始/结束是否有效，0 秒不当有效日期。
- 默认取值：挠度 = 七点最大值的最大值；残余挠度 = 七点最小值的最大值；可指定第 1–7 点（取该点最大/最小值）。测量跨距设备不提供，用设置里的固定值（默认 500 mm，0 = 不填）。
- 轮询 200 到 60000 毫秒（默认 1000），应答超时 200 到 10000 毫秒（默认 1500）；断线自动重连。同一笔记录重复读到且任务值没变时不重复写日志。
- 「测试连接」用页面上还没保存的地址、从站和读取内容试读摘要+一笔，结果写在窗口底部状态行。
- 「打开挠度仪测试…」显示摘要、记录号、七点表、计算值和 TX/RX 十六进制日志；按钮有「立即读取」「模拟一帧」「重新连接」「清空记录」「关闭」。
- 「模拟发送数据」（设置页）和测试窗口的「模拟一帧」不连设备，造一笔 112 字模拟历史记录（记录号递增、数值微变）并填入当前任务，用于没有设备时验证界面、面板和提交。

`config.json` 的 `deflection` 对象保存配置：`enabled`、`host`、`port`、`unitId`、`source`（`history` 最新历史 / `current` 当前测量）、`historyIndex`（1–20，1 最新）、`pointIndex`（0 = 全部取最不利，1–7 = 指定测点）、`spanMm`、`pollMs`、`timeoutMs`、`autoAttach`。

接口：

- `GET /api/measurement/deflection`：配置、连接状态、摘要（`lastSummary`）、最近一笔（`lastRecord`，含七点）、计算值、帧数、最近错误和测试记录。
- `PUT /api/measurement/deflection/config`：修改上面这些配置，可以只传要改的字段；非法值返回 `DEFLECTION_*` 错误码。
- `POST /api/measurement/deflection/refresh`：按当前配置重新连接。
- `POST /api/measurement/deflection/read`：立即读一笔并解析；已连接时复用现有连接，未连接时临时连一次。失败返回 400。
- `POST /api/measurement/test/deflection/registers`：只在 `MEASUREMENT_AUTOTEST=1` 时开放，把一笔 112 字历史记录（0 到 65535 的整数数组）送进解析和填入流程。
- `POST /api/measurement/test/deflection/simulate`：只在 `MEASUREMENT_AUTOTEST=1` 时开放，模拟一笔历史记录并填入当前任务。

环境变量 `MEASUREMENT_DEFLECTION=0` 临时关闭挠度仪采集，自动化测试用它避免占用真实网络设备。

## CCD 相机预览

USB 接入的 UVC 摄像头（例如 `C2CMOS05100KPA`，5MP）走 Windows 自带的 `usbvideo` 驱动，不需要厂商 SDK。设置窗口「相机」选项卡里配置预览和拍照；拍照任务（`deviceType` 为 `camera`）的拍照、标注和填入见下面「拍照测量任务」。

- 启用 CCD 相机。关掉后打不开预览，也不能拍照。
- 设备下拉里列出本机所有 UVC 摄像头，按友好名选；「重新检测」立刻重新枚举。
- 分辨率：`2592×1944`、`1280×960`、`640×480`，默认 `1280×960`。所选分辨率设备不支持时自动退到相机默认分辨率，并在状态里提示。
- 帧率：1 到 30，默认 15。实际帧率显示在预览窗口状态行。
- 曝光：自动或手动。手动时曝光值取 `-11` 到 `-2`，越小越暗；自动时不使用相机自带的自动曝光，而是程序按画面平均亮度自己调曝光值，调进 96–170 就不动了，所以不会一亮一暗；相机不支持手动曝光时，状态行给出提示。
- 白平衡：不勾选「固定色温」时程序按画面 R/B 自己调色温（约 1.2 秒一步），R/B 进 0.92–1.08 就停住；勾选后固定用右边的色温值（2800 到 6500 K）。
- 「打开相机预览」打开独立窗口，实时显示画面，标题栏下面的状态行给出设备、分辨率、实际帧率、当前曝光值和画面亮度、最近一次截图和错误。窗口可以拉大，画面按比例缩放并留黑边。场景亮度变了点预览窗口的「重新测光」，曝光和白平衡会重新测一遍再锁定。

预览窗口底部五个按钮：「拍照」「重新测光」「打开截图目录」「全屏」「关闭」。「拍照」把当前画面存成 JPEG（用相机最大分辨率，例如 `2592×1944`）；「重新测光」重新跑一遍曝光和白平衡测光；「打开截图目录」打开 `camera\captures`；「全屏」铺满当前显示器，再点一次或按 Esc 退出。截图文件名是 `ccd-YYYYMMDD-HHMMSS.jpg`，默认 92% 画质。拍照全部由操作员手动点，任务到达不自动拍。

曝光和白平衡通过采集设备的 `IAMCameraControl`、`IAMVideoProcAmp` 设置（不用相机自带的自动曝光和自动白平衡，因为这台相机在自动模式下回报的曝光值不可信、白平衡也会一直漂）。保存后重开预览（或重启程序）生效；其余参数保存立即生效。

相机只输出 MJPG 时，程序会依次尝试三条路：先按系统版本启用视频处理（Windows 7 用 `MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING`，Windows 8 及以上用高级视频处理）把 MJPG 转成 RGB；拿不到 RGB 就重新打开设备、不启用视频处理，直接取 MJPG 原始帧，由程序用 WIC 自己解码；如果 Media Foundation 根本取不到帧（Windows 7 上常见），自动切到 **DirectShow** 采集：用 `ICaptureGraphBuilder2` + `SampleGrabber` 搭链路，相机输出 MJPG，由 DirectShow 自带的解码器转成 RGB24，程序按需取帧。DirectShow 方式下曝光和白平衡交给相机自己（不做软件测光），`GET /api/measurement/camera` 的 `pipeline` 字段会显示当前走的是哪条路（`Media Foundation/RGB`、`Media Foundation/MJPG` 或 `DirectShow`）。

相机每次打开、切换、取帧失败和拍照结果都会写进程序旁的 `camera\camera.log`（UTF-8 带 BOM），排查 Win7 这类环境问题先看这个文件。

环境变量：`MEASUREMENT_CAMERA_MJPEG=1` 强制走 MJPG 自解码；`MEASUREMENT_CAMERA_DSHOW=1` 强制走 DirectShow；`MEASUREMENT_CAMERA_MF=1` 禁止自动切到 DirectShow，便于单独排查 Media Foundation。

`config.json` 里的 `camera` 对象保存配置：`enabled`、`device`、`width`、`height`、`fps`、`exposureMode`（`auto` 或 `manual`）、`exposure`、`lockWhiteBalance`、`whiteBalance`。

接口：

- `GET /api/measurement/camera`：配置、预览状态、帧数、最近截图、错误和本机摄像头列表。
- `PUT /api/measurement/camera/config`：修改上面这些配置，可以只传要改的字段；非法值返回 `CAMERA_*` 错误码。
- `POST /api/measurement/camera/refresh`：重新枚举摄像头，预览在跑时一并重启。
- `POST /api/measurement/camera/capture`：拍一张存到 `camera\captures`，返回文件路径；预览没在跑时临时打开相机拍。

环境变量 `MEASUREMENT_CAMERA=0` 临时禁用相机，自动化测试用它避免占用真实设备。

### 拍照测量任务

相机设备只有一项采集项：`photo`（照片，图片类型，可多张）。任务 `deviceType` 是 `camera` 时，面板只显示一个「打开相机窗口」按钮和已拍照片的缩略图，**没有拍照按钮**，也不显示「拍照取证」之类的标题和状态文字。

- 拍照只在相机窗口里：点「拍照」按相机最大分辨率拍一张，成功后直接弹出「照片标注」窗口。
- 标注窗口：按住鼠标在照片上拖动，画红色空心椭圆标出问题位置，可以画多个；「撤销」「重做」按次回退，Ctrl+Z / Ctrl+Y 也可以；「还原原图」清掉所有标注。
- 照片下面有一个「描述」多行输入框，可以填写这处问题的说明；保存后会跟着这张照片一起提交。
- 「删除照片」会二次确认，然后把这张照片从任务里移除并删掉文件；「保存」渲染标注图、填入任务、关闭窗口，照片以缩略图显示在面板里，点缩略图可以再次打开继续标注。
- 原始照片一直保留，标注图是另一个文件：`camera\shots\<任务号>\shot-年月日-时分秒-毫秒.jpg` 是原图，`.mark.jpg` 是标注图，`.json` 存标注坐标和描述。提交时把标注图（没有标注就是原图）转成 base64 放进 `photo` 项，图片对象里同时带 `description`。
- 同一张照片重新编辑保存时按文件名就地更新，不会重复添加；每项最多 30 张。任务提交、关闭或被覆盖后，对应的拍照记录从面板移除，文件留在磁盘上备查。

## 条码扫描枪

条码扫描枪按 USB HID 键盘方式接入（设备管理器里是 HID Keyboard Device），不需要串口或厂商驱动。程序用 Raw Input 只接收选定键盘的按键，拼成一个条码后自动写进当前条码采集任务，不经过剪贴板，也不要求输入框有焦点。

- 条码采集任务的 `deviceType` 是 `barcode`，只有一项 `barcode`（字符串）。任务到达后顶部「采集设备」显示「条码扫描枪」；操作员扫一次条码，值自动写入该项，再点「提交测量」。
- 静默模式：`POST /api/measurement/tasks` 的报文里带 `"silent": true`，目前只支持 `barcode`。任务不出现在主面板，不唤醒面板，也不改变面板上原来显示的内容；扫码枪识别到内容后直接回调，不需要操作员点「提交测量」。同时有静默和普通条码任务时，扫码先给静默任务。接受响应里带 `silent` 字段，`test/task` 也能看到。覆盖模式下新的静默任务只替换上一个待处理静默任务，不影响面板上的任务；普通任务到来也不会丢掉静默任务。`silent` 不是布尔值返回 `400 SILENT_INVALID`，用在条码以外的设备返回 `400 SILENT_UNSUPPORTED`。回调未送达时静默任务留在内存里，下一次扫码用新条码再试；等待超时仍按失败回调，只是面板不显示。
- 默认自动选择唯一的 USB HID 键盘。机器上接了多个 HID 键盘时，在设置「条码」选项卡里从下拉框选条码枪，点「重新检测」重新枚举。
- 结束符默认是回车（Enter）。条码枪不发结束符也能用：停止输入 0.25 秒后自动完成。最短、最长长度默认 1 和 128 个字符，太短的扫描会被忽略，状态行给出原因。
- 只解析 ASCII 可打印字符（数字、字母和常见符号），中文输入法或非 ASCII 字符不进入条码。
- 扫描内容仍会按普通键盘输入进入当前焦点窗口；扫描时建议让本程序窗口保持在前台，避免把条码打进别的输入框。
- 最近一次条码、时间和结果在设置「条码」选项卡的状态行显示，`GET /api/measurement/barcode` 也能读到。

`config.json` 里的 `barcode` 对象保存配置：`enabled`、`device`（`VID_xxxx&PID_xxxx`，空着自动选）、`suffix`（`enter`、`tab` 或 `none`）、`minLength`、`maxLength`。

接口：

- `GET /api/measurement/barcode`：监听状态、当前设备、最近条码、时间和本机 USB HID 键盘列表。
- `PUT /api/measurement/barcode/config`：修改上面这些配置，可以只传要改的字段；非法值返回 `BARCODE_*` 错误码。
- `POST /api/measurement/barcode/refresh`：重新枚举 USB HID 键盘。

环境变量 `MEASUREMENT_BARCODE=0` 临时关闭监听；`MEASUREMENT_BARCODE_ALLOW_INJECTED=1` 只在自动化测试里接受 `SendInput` 合成的按键，真实设备扫描不受影响。

标准参数文件里新增了 `barcode` 设备；服务端下发条码任务时带 `deviceType: "barcode"` 和 `params: [{"code": "barcode"}]` 即可。

## 模拟采集任务

设置窗口的「模拟采集任务」选项卡排在「安灯」前面，用来在没有服务端下发时直接在本机造一条采集任务，检查面板布局和采集控件。点按钮立即创建，不需要先配置回调地址。

- 内窥镜：`snapshot`、`report`、`qualified`。
- 三坐标测量仪：`inner_diameter`、`roundness`、`cylindricity`，带公称值和上下偏差。
- 挠度测量仪：`span`、`deflection`、`residual_deflection`。
- 相机：`photo`。
- 条码：`barcode`。

任务号以 `SIM-` 开头，`context` 里带「模拟采集任务」和对应设备名。任务按当前处理模式加入：覆盖模式会替换尚未提交的任务，队列模式会保留多条。模拟任务不校验回调地址，但提交时仍按当前回调地址发送；没有回调地址时提交会失败并保留数据。

## 安灯信息通讯

设置窗口「安灯」选项卡配置。程序定时用 GET 查询本机的安灯状态地址，把返回的 JSON 解析成灯色，并联动绿、黄、红灯。

本项目的服务器约定（web BFF `/api/andon/status`）：本工位还有未接受（`sent`）的呼叫时返回 `red` / `yellow`；呼叫都已接受（`accepted`）返回 `green`；全部完成/取消返回 `off`，三个通道全断、灯灭。程序端不用为这个状态机做特殊处理，`off` 走的就是全灭。

- 启用安灯信息通讯。默认关闭。启用后即使 API 地址暂时为空也会保存，只是不发起轮询；补全地址后自动开始查询。
- 安灯查询 API 地址。必须以 `http://` 或 `https://` 开头；轮询时会自动追加 `workstation_code=<工位编号>`（地址已有 query 时用 `&`）。默认填本机 BFF 的 `http://127.0.0.1:5180/api/andon/status`，方便联调；以后要换正式地址在设置里改。
- 工位编号在「通用」选项卡里填写，保存在 `config.json` 顶层 `workstationCode`；安灯配置里不重复存。
- 轮询间隔，2 到 3600 秒，默认 5 秒。
- 「当前状态」显示灯色、消息、最后成功时间和最近错误；「立即查询」只查询一次，不改变轮询节奏。
- 「安灯设备」显示 CP210x 驱动是否安装、设备是否已连接（带串口号）以及本机串口；「重新检测」立即重新探测。设备就绪后，「测试绿灯 / 测试黄灯 / 测试红灯 / 熄灭」会直接控制继电器，用来确认接线和通道对应关系。
- 开启安灯后，轮询到的灯色会自动驱动继电器：先断开设定的三个通道，再闭合对应颜色的通道。查询失败时保留上一次灯色，不改变现场灯。

返回的 JSON 可以平铺，也可以放在 `data` 对象里：

```json
{
  "status": "green",
  "message": "运行中",
  "taskId": "T-1001",
  "updatedAt": "2026-11-19T16:30:00+08:00"
}
```

`status` 也接受字段名 `color`、`light`、`state`、`level`。取值：

- 字符串：`green`、`yellow`、`red`、`off`，也接受 `ok`、`warn`、`error`、`绿`、`黄`、`红`、`灭`、`正常`、`待料`、`故障` 等常见写法。
- 整数：`0` 灭、`1` 绿、`2` 黄、`3` 红。

查询超时、无法连接、HTTP 非 2xx、返回不是 JSON、缺少 `status` 或状态无法识别时，保留上一次灯色，并把原因写进「最近错误」。服务器返回 JSON 错误时优先显示其中的 `message`（例如 `缺少 workstation_code（工位编号）`）；HTTP 错误没有 `message` 时显示 HTTP 状态和响应片段；连不上时显示网络原因和主机端口。`message`、`taskId`、`updatedAt` 都可以省略。

配置写在 `config.json` 的 `andon` 对象：`enabled`、`apiUrl`、`pollSeconds`；工位编号在顶层 `workstationCode`（通用设置里填写）。

接口：

- `GET /api/measurement/andon`：当前配置和最近一次查询状态。
- `PUT /api/measurement/andon/config`：修改 `enabled`、`apiUrl`、`pollSeconds`、`workstationCode`，可以只传要改的字段。
- `POST /api/measurement/andon/refresh`：立即查询一次并返回最新状态。

安灯硬件是 TD-39 系列 RS-485 开关量输入输出模块（Modbus RTU，默认 9600、8N1、地址 1），输出通道可以用线圈或 40501 起的保持寄存器控制。接本机时经过 USB 转串口；如果是 CP2102，要先装 Silicon Labs CP210x 驱动，设备管理器里没有 COM 口时设备检测也看不到它。驱动压缩包放在 `third_party\CP210x_Universal_Windows_Driver.zip`，安装步骤见下一节。

`config.json` 的 `andon.device` 保存设备参数：

- `port`：留空时自动找 CP210x 的串口，也可以固定写 `COM3`。
- `baud`：默认 9600，可选 1200 到 115200。
- `slave`：默认 1，范围 1 到 247。
- `greenChannel`、`yellowChannel`、`redChannel`：默认 0、1、2，对应 TD-39 的输出通道。
- `invert`：默认 false；继电器逻辑相反（闭合反而灭灯）时设为 true。

控制优先写线圈 `00033+通道`，失败时依次尝试输出指令寄存器 `40501+通道`（0x0003 闭合、0x0004 断开）、输出状态寄存器 `40333+通道` 和线圈 `0+通道`，成功后记住这种方式。设备没接或驱动没装时，状态里的 `deviceError` 会给出原因，灯色仍照常查询。

环境变量 `MEASUREMENT_ANDON_DEVICE=0` 临时关闭继电器输出，自动化测试用它避免真的点灯。这种情况下「安灯设备」后面会显示「输出已被环境变量禁用」，测试按钮也会变灰，接口里的 `deviceOutputEnabled` 为 `false`。

## CP210x 驱动

安灯设备通过 CP2102N USB 转串口接入本机，Windows 需要 Silicon Labs CP210x VCP 驱动才会生成 `COM` 口。官方原始压缩包放在 `third_party\CP210x_Universal_Windows_Driver.zip`，来源是 `C:\Users\10973\Downloads\CP210x_Universal_Windows_Driver.zip`。

- 包大小约 285 KB，是 Silicon Labs CP210x Universal Windows Driver 11.6.0（INF 里的 `DriverVer` 为 2026-08-14, 11.6.0.420）。
- 压缩包内含 `silabser.inf`、`silabser.cat`、`x86/x64/arm/arm64` 四个架构的 `silabser.sys`，以及发布说明、许可证和可选的 `UpdateParam.bat` / `UpdateParameters.reg`。
- 适用于 Windows 10 1803 及以上和 Windows 11；Windows 7 需要更旧的 CP210x 驱动。

安装：

1. 把压缩包解压到任意目录。
2. 设备管理器里找到 `CP2102N USB to UART Bridge Controller`（没装驱动时可能带黄色感叹号，问题代码 28），右键「更新驱动程序」→「浏览我的电脑」→ 选择解压目录。
3. 或者用管理员命令：`pnputil /add-driver silabser.inf /install`。
4. 重新插拔 USB。

装好后打开程序「设置 → 安灯 → 重新检测」，应显示 `CP210x 驱动：已安装`，设备显示 `已连接（COMx）`。程序只检测驱动和设备状态，不会自动安装驱动；当前安装包也不带这个压缩包。

## 日志文件

`GET /api/measurement/logs` 仍是内存里最近 1000 条，不含测量值，也不写条码内容。同一条短日志会追加到日志文件，同样不写测量值和图片。

## 安装包

`installer/setup.iss` 用 Inno Setup 编译，产物是 `dist/MeasurementAdapter-1.2.0-setup.exe`。安装包要求 Windows 7 SP1 及以上、能运行 64 位程序的系统。安装到 `Program Files\SDWX\测量适配程序`，带开始菜单快捷方式，并放行 TCP 3133 入站。不默认开机自启动。再次安装会更新程序；`callback.json`、`config.json` 和日志不会被覆盖或删除。`standard-params.json` 在内容有变化时更新，旧文件备份成程序旁的 `standard-params.json.bak`，内容相同时不动。

安装包会把 `third_party\platform-tools` 一并放到 `{app}\platform-tools`。Windows 7 上改放 `third_party\platform-tools-win7`（ADB 34.0.4 + UCRT 运行库），安装完成后提示已自动安装兼容组件；Windows 8 及以上仍是最新版。程序首次运行再复制到用户目录，优先从用户目录运行 ADB，升级时不会因为 ADB 服务占用文件而失败。卸载不会删除 `%LOCALAPPDATA%\SDWX\platform-tools` 和程序旁的 `endoscope` 日志。
