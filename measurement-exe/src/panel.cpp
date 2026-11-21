#include "device_probe.h"
#include "barcode.h"
#include "camera.h"
#include "cmm.h"
#include "deflection.h"
#include "endoscope.h"
#include "andon.h"
#include "andon_device.h"
#include "panel.h"
#include "shot.h"

#include "resource.h"

#include "json.hpp"
#include "tasks.h"
#include "util.h"

#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <objidl.h>
#include <gdiplus.h>
#include <shellapi.h>
#include <shlobj.h>
#include <winreg.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <thread>
#include <vector>

namespace {

constexpr UINT WM_APP_REFRESH = WM_APP + 1;
constexpr UINT WM_TRAY = WM_APP + 2;
constexpr UINT WM_APP_WARN = WM_APP + 3;
constexpr UINT WM_APP_ENDO_MESSAGE = WM_APP + 4;
constexpr UINT WM_APP_ANDON_REFRESH = WM_APP + 5;
constexpr UINT WM_APP_ANDON_TEST = WM_APP + 6;
constexpr UINT WM_APP_CAMERA_MESSAGE = WM_APP + 7;
constexpr UINT WM_APP_TOAST = WM_APP + 9;
constexpr UINT WM_APP_DEFLECTION_MESSAGE = WM_APP + 10;
constexpr UINT WM_APP_DEFLECTION_TEST = WM_APP + 11;
constexpr int kToastWidth = 340;
constexpr int kToastHeight = 84;
constexpr UINT kToastLifeMs = 5000;
constexpr UINT ID_TRAY_SHOW = 1;
constexpr UINT ID_TRAY_EXIT = 2;
constexpr UINT ID_TRAY_SETTINGS = 3;
constexpr UINT ID_TRAY_TOPMOST = 4;
constexpr UINT ID_TRAY_VERSION = 5;
constexpr UINT ID_SWITCH_BASE = 4000;
constexpr int IDC_SET_URL = 1101;
constexpr int IDC_SET_OVERWRITE = 1102;
constexpr int IDC_SET_QUEUE = 1103;
constexpr int IDC_SET_MOCK = 1104;
constexpr int IDC_SET_STARTUP = 1105;
constexpr int IDC_SET_LOG = 1106;
constexpr int IDC_SET_LOCATE = 1107;
constexpr int IDC_SET_SAVE = 1108;
constexpr int IDC_SET_CLOSE = 1109;
constexpr int IDC_SET_STATUS = 1110;
constexpr int IDC_SET_DEVICE = 1111;
constexpr int IDC_SET_TAB = 1112;
constexpr int IDC_SET_ENDO_ENABLE = 1120;
constexpr int IDC_SET_ENDO_STATUS = 1121;
constexpr int IDC_SET_ENDO_DETECT = 1122;
constexpr int IDC_SET_ENDO_INSTALL = 1123;
constexpr int IDC_SET_ENDO_AUTOPULL = 1124;
constexpr int IDC_SET_ENDO_AUTOATTACH = 1125;
constexpr int IDC_SET_ENDO_TEST = 1126;
constexpr int IDC_SET_ENDO_OPEN = 1127;
constexpr int IDC_SET_ANDON_ENABLE = 1130;
constexpr int IDC_SET_ANDON_URL = 1131;
constexpr int IDC_SET_ANDON_POLL = 1132;
constexpr int IDC_SET_ANDON_NOW = 1133;
constexpr int IDC_SET_ANDON_SWATCH = 1134;
constexpr int IDC_SET_ANDON_STATE = 1135;
constexpr int IDC_SET_ANDON_DEVICE = 1136;
constexpr int IDC_SET_ANDON_DETECT = 1137;
constexpr int IDC_SET_ANDON_GREEN = 1138;
constexpr int IDC_SET_ANDON_YELLOW = 1139;
constexpr int IDC_SET_ANDON_RED = 1140;
constexpr int IDC_SET_ANDON_OFF = 1141;
constexpr int IDC_SET_CAMERA_ENABLE = 1150;
constexpr int IDC_SET_CAMERA_DEVICE = 1151;
constexpr int IDC_SET_CAMERA_MODE = 1152;
constexpr int IDC_SET_CAMERA_FPS = 1153;
constexpr int IDC_SET_CAMERA_EXPOSURE_MODE = 1154;
constexpr int IDC_SET_CAMERA_EXPOSURE = 1155;
constexpr int IDC_SET_CAMERA_WB_LOCK = 1156;
constexpr int IDC_SET_CAMERA_WB = 1157;
constexpr int IDC_SET_CAMERA_PREVIEW = 1158;
constexpr int IDC_SET_CAMERA_DETECT = 1159;
constexpr int IDC_SET_CAMERA_STATUS = 1160;
constexpr int IDC_SET_BARCODE_ENABLE = 1170;
constexpr int IDC_SET_BARCODE_DEVICE = 1171;
constexpr int IDC_SET_BARCODE_DETECT = 1172;
constexpr int IDC_SET_BARCODE_SUFFIX = 1173;
constexpr int IDC_SET_BARCODE_MIN = 1174;
constexpr int IDC_SET_BARCODE_MAX = 1175;
constexpr int IDC_SET_BARCODE_STATUS = 1176;
constexpr int IDC_SET_SIM_ENDO = 1190;
constexpr int IDC_SET_SIM_CMM = 1191;
constexpr int IDC_SET_SIM_DEFLECTION = 1192;
constexpr int IDC_SET_SIM_CAMERA = 1193;
constexpr int IDC_SET_SIM_BARCODE = 1194;
constexpr int IDC_SET_SIM_STATUS = 1195;
constexpr int IDC_SET_CMM_ENABLE = 1180;
constexpr int IDC_SET_CMM_TRANSPORT = 1181;
constexpr int IDC_SET_CMM_SERIAL = 1182;
constexpr int IDC_SET_CMM_BAUD = 1183;
constexpr int IDC_SET_CMM_HOST = 1184;
constexpr int IDC_SET_CMM_PORT = 1185;
constexpr int IDC_SET_CMM_FORMAT = 1186;
constexpr int IDC_SET_CMM_MAPPING = 1187;
constexpr int IDC_SET_CMM_SCALE = 1188;
constexpr int IDC_SET_CMM_TRIGGER = 1189;
constexpr int IDC_SET_CMM_FILE = 1196;
constexpr int IDC_SET_CMM_AUTOATTACH = 1197;
constexpr int IDC_SET_CMM_DETECT = 1198;
constexpr int IDC_SET_CMM_STATUS = 1199;
constexpr int IDC_SET_CMM_LAST = 1200;
constexpr int IDC_SET_DEFLECTION_ENABLE = 1210;
constexpr int IDC_SET_DEFLECTION_HOST = 1211;
constexpr int IDC_SET_DEFLECTION_PORT = 1212;
constexpr int IDC_SET_DEFLECTION_UNIT = 1213;
constexpr int IDC_SET_DEFLECTION_FUNCTION = 1214;
constexpr int IDC_SET_DEFLECTION_START = 1215;
constexpr int IDC_SET_DEFLECTION_COUNT = 1216;
constexpr int IDC_SET_DEFLECTION_DATATYPE = 1217;
constexpr int IDC_SET_DEFLECTION_BYTEORDER = 1218;
constexpr int IDC_SET_DEFLECTION_SCALE = 1219;
constexpr int IDC_SET_DEFLECTION_MAPPING = 1220;
constexpr int IDC_SET_DEFLECTION_POLL = 1221;
constexpr int IDC_SET_DEFLECTION_TIMEOUT = 1222;
constexpr int IDC_SET_DEFLECTION_AUTOATTACH = 1223;
constexpr int IDC_SET_DEFLECTION_STATUS = 1224;
constexpr int IDC_SET_DEFLECTION_LAST = 1225;
constexpr int IDC_SET_DEFLECTION_TEST_CONNECT = 1226;
constexpr int IDC_SET_DEFLECTION_TEST_WINDOW = 1227;
constexpr int IDC_DEFL_SUMMARY = 1230;
constexpr int IDC_DEFL_REGISTERS = 1231;
constexpr int IDC_DEFL_LOG = 1232;
constexpr int IDC_DEFL_READ = 1233;
constexpr int IDC_DEFL_RECONNECT = 1234;
constexpr int IDC_DEFL_CLEAR = 1235;
constexpr int IDC_DEFL_CLOSE = 1236;
constexpr int IDC_CAM_STATUS = 1301;
constexpr int IDC_CAM_SHOOT = 1302;
constexpr int IDC_CAM_OPEN = 1303;
constexpr int IDC_CAM_CLOSE = 1304;
constexpr int IDC_CAM_RELOCK = 1305;
constexpr int IDC_CAM_FULLSCREEN = 1306;
constexpr int IDC_SHOT_UNDO = 2001;
constexpr int IDC_SHOT_REDO = 2002;
constexpr int IDC_SHOT_RESET = 2003;
constexpr int IDC_SHOT_DELETE = 2004;
constexpr int IDC_SHOT_SAVE = 2005;
constexpr int IDC_SHOT_CLOSE = 2006;
constexpr UINT WM_APP_SHOT_CAPTURED = WM_APP + 8;
constexpr int kCameraModes[3][2] = {{2592, 1944}, {1280, 960}, {640, 480}};
constexpr int IDC_ENDO_SUMMARY = 1201;
constexpr int IDC_ENDO_LOG = 1202;
constexpr int IDC_ENDO_REFRESH = 1203;
constexpr int IDC_ENDO_START = 1204;
constexpr int IDC_ENDO_STOP = 1205;
constexpr int IDC_ENDO_OPEN = 1206;
constexpr int IDC_ENDO_PULL = 1207;
constexpr int IDC_ENDO_USE = 1208;
constexpr int IDC_ENDO_CLOSE = 1209;
constexpr wchar_t kAppVersion[] = L"1.1.3";
constexpr wchar_t kHeaderTitle[] = L"SD厂N车间数字化测量采集";
constexpr wchar_t kRunKey[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
constexpr wchar_t kRunValueName[] = L"measurement-adapter";

enum class HitAction {
  Hide,
  Switch,
  Collect,
  Clear,
  Submit,
  Settings,
  Close,
  MockFill,
  Back,
  EndoscopeTest,
  UseLatest,
  EndoImage,
  EndoImageDelete,
  OpenReport,
  DeleteReport,
  QualifiedPass,
  QualifiedFail,
  CameraOpen,
  CameraShot,
  CmmUseLast,
  DeflectionUseLast
};

struct Hit {
  RECT rc{};
  HitAction action = HitAction::Hide;
  int row = -1;
  bool enabled = true;
  bool busy = false;
  bool body = false;
  bool segment = false;
  bool plain = false;
  bool active = false;
  COLORREF activeColor = RGB(0, 140, 60);
  std::wstring label;
};

struct TextRun {
  RECT rc{};
  std::wstring text;
  COLORREF color = RGB(32, 32, 32);
  bool bold = false;
  bool warning = false;
  bool right = false;
  bool single = false;
  bool body = false;
  bool tag = false;
};

struct ThumbRun {
  RECT rc{};
  HBITMAP bmp = nullptr;
  int index = -1;
  int imageWidth = 0;
  int imageHeight = 0;
  bool deleteBadge = false;
  std::wstring caption;
};

struct ShotThumb {
  std::string path;
  HBITMAP bmp = nullptr;
  int width = 0;
  int height = 0;
};

TaskService* g_tasks = nullptr;
EndoscopeService* g_endoscope = nullptr;
AndonService* g_andon = nullptr;
CameraService* g_camera = nullptr;
BarcodeService* g_barcode = nullptr;
CmmService* g_cmm = nullptr;
DeflectionService* g_deflection = nullptr;
HWND g_hwnd = nullptr;
HINSTANCE g_inst = nullptr;
HFONT g_font = nullptr;
HFONT g_fontBold = nullptr;
NOTIFYICONDATAW g_nid{};
std::wstring g_shownId;
bool g_followLatest = true;
std::vector<Hit> g_hits;
std::vector<TextRun> g_lines;
std::vector<ThumbRun> g_thumbs;
std::vector<std::string> g_endoImages;  // 面板上内窥图缩略图对应的本机路径
std::vector<std::string> g_endoImageNames;  // 与 g_endoImages 对应的任务内文件名
std::vector<CameraShot> g_shots;
std::vector<ShotThumb> g_shotThumbs;
std::wstring g_shotNotice;
ULONGLONG g_shotNoticeUntil = 0;
bool g_capturingShot = false;

HWND g_shotEditor = nullptr;
CameraShot g_editShot;
int g_editIndex = -1;
std::vector<ShotEllipse> g_editMarks;
std::vector<std::vector<ShotEllipse>> g_editHistory;
int g_editHistoryPos = 0;
Gdiplus::Bitmap* g_editImage = nullptr;
int g_editImageW = 0;
int g_editImageH = 0;
RECT g_editCanvasRect{};
double g_editScale = 1.0;
int g_editOffsetX = 0;
int g_editOffsetY = 0;
bool g_editDragging = false;
double g_editStartX = 0;
double g_editStartY = 0;
ShotEllipse g_editPending;
bool g_editHasPending = false;
HDC g_editCanvasDc = nullptr;
HBITMAP g_editCanvasBmp = nullptr;
HGDIOBJ g_editCanvasOld = nullptr;
int g_editCanvasWidth = 0;
int g_editCanvasHeight = 0;
bool g_camFullscreen = false;

HWND g_imageViewer = nullptr;
HBITMAP g_viewerBmp = nullptr;
int g_viewerW = 0;
int g_viewerH = 0;
std::wstring g_viewerName;
double g_viewerZoom = 1.0;
bool g_viewerFit = true;
int g_viewerPanX = 0;
int g_viewerPanY = 0;
bool g_viewerDragging = false;
POINT g_viewerDragPoint{};
int g_viewerDragPanX = 0;
int g_viewerDragPanY = 0;

struct ToastRequest {
  std::wstring title;
  std::wstring text;
  bool warning = false;
};

struct ToastCard {
  HWND hwnd = nullptr;
  std::wstring title;
  std::wstring text;
  bool warning = false;
};

std::vector<ToastCard*> g_toasts;
void showToast(const std::wstring& title, const std::wstring& text, bool warning);
void layoutToasts();
RECT g_camSavedRect{};
LONG g_camSavedStyle = 0;
LONG g_camSavedExStyle = 0;
CameraShot g_pendingShot;
HBITMAP g_editViewBmp = nullptr;
constexpr int IDC_SHOT_HINT = 2007;
constexpr int IDC_SHOT_DESC = 2008;
constexpr int IDC_SHOT_DESC_LABEL = 2009;
std::vector<std::string> g_switchIds;
int g_pressed = -1;
int g_width = 440;
int g_height = 140;
int g_dpi = 96;
int g_titleH = 36;
int g_scroll = 0;
int g_bodyHeight = 0;
int g_viewTop = 0;
int g_viewHeight = 0;
int g_footerTop = 0;
bool g_dragThumb = false;
int g_dragY = 0;
int g_dragScroll = 0;
bool g_thumbVisible = false;
RECT g_thumb{};
RECT g_track{};
std::wstring g_scrollTask;
bool g_alwaysOnTop = true;
bool g_submitting = false;
bool g_undelivered = false;
std::wstring g_notice;
UINT g_taskbarCreated = 0;
HWND g_settings = nullptr;
HWND g_settingsTab = nullptr;
HWND g_settingsPages[9]{};
COLORREF g_andonColor = RGB(96, 96, 96);
HWND g_endoTest = nullptr;
std::wstring g_endoTestLogText;
HWND g_deflTest = nullptr;
std::wstring g_deflTestLogText;
std::wstring g_deflTestNotice;
HWND g_camPreview = nullptr;
RECT g_camViewRect{};
std::vector<unsigned char> g_camFrame;
int g_camFrameW = 0;
int g_camFrameH = 0;
bool g_camFrameBottomUp = false;
long long g_camFrameSeq = 0;
bool g_camCapturing = false;
HDC g_camCanvas = nullptr;
HBITMAP g_camCanvasBmp = nullptr;
HGDIOBJ g_camCanvasOld = nullptr;
int g_camCanvasW = 0;
int g_camCanvasH = 0;
HICON g_iconBig = nullptr;
HICON g_iconSmall = nullptr;
HBITMAP g_settingsBmp = nullptr;
HBITMAP g_hideBmp = nullptr;
int g_settingsBmpW = 0;
int g_settingsBmpH = 0;
int g_hideBmpW = 0;
int g_hideBmpH = 0;
ULONG_PTR g_gdiplus = 0;

std::wstring cameraShotHint(const TaskView& view);
ShotThumb* ensureShotThumb(int index, int maxWidth, int maxHeight);
ShotThumb* ensureImageThumb(const std::string& path, int maxWidth, int maxHeight);
void openImageViewer(const std::string& path);
void clearShotThumbs();

HFONT makeFont(int dpi, int weight) {  return CreateFontW(-MulDiv(9, dpi, 72), 0, 0, 0, weight, FALSE, FALSE, FALSE, DEFAULT_CHARSET,
                      OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_DONTCARE,
                      L"Microsoft YaHei");
}

void addText(int x, int y, int w, int h, const std::wstring& text, COLORREF color, bool bold = false, bool body = false,
             bool right = false, bool single = false, bool tag = false) {
  TextRun run;
  run.rc = RECT{x, y, x + w, y + h};
  run.text = text;
  run.color = color;
  run.bold = bold;
  run.body = body;
  run.right = right;
  run.single = single;
  run.tag = tag;
  g_lines.push_back(run);
}

void addButton(int x, int y, int w, int h, const std::wstring& label, HitAction action, int row, bool enabled, bool busy = false,
               bool body = false) {
  Hit hit;
  hit.rc = RECT{x, y, x + w, y + h};
  hit.action = action;
  hit.row = row;
  hit.enabled = enabled;
  hit.busy = busy;
  hit.body = body;
  hit.label = label;
  g_hits.push_back(hit);
}

int dp(int value) { return MulDiv(value, g_dpi <= 0 ? 96 : g_dpi, 96); }

int textHeight(HFONT font, const std::wstring& text, int width, int maxHeight, bool single = false) {
  if (!g_hwnd || width < 1) return dp(20);
  HDC dc = GetDC(g_hwnd);
  HGDIOBJ old = SelectObject(dc, font ? font : g_font);
  RECT rc{0, 0, std::max(1, width), 0};
  UINT flags = DT_LEFT | DT_CALCRECT | DT_NOPREFIX | (single ? DT_SINGLELINE : DT_WORDBREAK);
  DrawTextW(dc, text.empty() ? L" " : text.c_str(), -1, &rc, flags);
  SelectObject(dc, old);
  ReleaseDC(g_hwnd, dc);
  int height = rc.bottom - rc.top;
  if (height < dp(18)) height = dp(18);
  if (maxHeight > 0 && height > maxHeight) height = maxHeight;
  return height;
}

int textWidth(HFONT font, const std::wstring& text) {
  if (!g_hwnd || text.empty()) return 0;
  HDC dc = GetDC(g_hwnd);
  HGDIOBJ old = SelectObject(dc, font ? font : g_font);
  SIZE sz{};
  GetTextExtentPoint32W(dc, text.c_str(), static_cast<int>(text.size()), &sz);
  SelectObject(dc, old);
  ReleaseDC(g_hwnd, dc);
  return sz.cx;
}

void clampScroll() {
  int maxScroll = std::max(0, g_bodyHeight - g_viewHeight);
  if (g_scroll < 0) g_scroll = 0;
  if (g_scroll > maxScroll) g_scroll = maxScroll;
}

void updateThumb() {
  g_thumbVisible = g_viewHeight > 0 && g_bodyHeight > g_viewHeight;
  if (!g_thumbVisible) {
    g_thumb = RECT{};
    g_track = RECT{};
    return;
  }
  int barW = dp(8);
  int trackTop = g_viewTop + dp(4);
  int trackBottom = g_viewTop + g_viewHeight - dp(4);
  int trackH = std::max(1, trackBottom - trackTop);
  int thumbH = std::max(dp(28), MulDiv(trackH, g_viewHeight, std::max(1, g_bodyHeight)));
  if (thumbH > trackH) thumbH = trackH;
  int maxScroll = std::max(1, g_bodyHeight - g_viewHeight);
  int travel = std::max(0, trackH - thumbH);
  int thumbY = trackTop + (travel * g_scroll) / maxScroll;
  g_thumb = RECT{g_width - dp(4) - barW, thumbY, g_width - dp(4), thumbY + thumbH};
  g_track = RECT{g_thumb.left, trackTop, g_thumb.right, trackBottom};
}

void addWarning(int x, int y, int w, int h, const std::wstring& text) {
  TextRun run;
  run.rc = RECT{x, y, x + w, y + h};
  run.text = text;
  run.color = RGB(128, 48, 0);
  run.warning = true;
  g_lines.push_back(run);
}

void placeWindow() {
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int x = work.right - g_width - dp(16);
  int yPos = work.bottom - g_height - dp(16);
  if (yPos < work.top) yPos = work.top;
  SetWindowPos(g_hwnd, g_alwaysOnTop ? HWND_TOPMOST : HWND_NOTOPMOST, x, yPos, g_width, g_height, SWP_NOACTIVATE);
  InvalidateRect(g_hwnd, nullptr, FALSE);
}

// 采集设备行的状态：灰=未启用/未知，绿=已连接，红=已启用但没接上或出错。
struct DeviceBadge {
  COLORREF dot = RGB(150, 150, 150);
  std::wstring type;
  std::wstring model = L"设备未接入";
};

DeviceBadge describeDevice(const TaskView& view) {
  DeviceBadge badge;
  badge.type = utf8ToWide(view.deviceName);
  if (view.deviceType == "endoscope" && g_endoscope) {
    EndoscopeStatus status = g_endoscope->status();
    if (!g_endoscope->config().enabled) {
      badge.dot = RGB(150, 150, 150);
    } else if (status.deviceConnected && status.watching) {
      badge.dot = RGB(0, 150, 70);
      std::string model = status.deviceModel.empty() ? status.deviceSerial : status.deviceModel;
      badge.model = model.empty() ? L"已连接" : utf8ToWide(model);
    } else {
      badge.dot = RGB(205, 40, 40);
    }
  } else if (view.deviceType == "camera" && g_camera) {
    CameraConfig config = g_camera->config();
    CameraStatus status = g_camera->status();
    std::string name = status.device.empty() ? config.device : status.device;
    if (name.empty()) {
      static std::vector<CameraDeviceInfo> cachedDevices;
      static ULONGLONG cachedAt = 0;
      ULONGLONG now = GetTickCount64();
      if (cachedAt == 0 || now - cachedAt > 30000) {
        cachedDevices = g_camera->devices();
        cachedAt = now;
      }
      if (!cachedDevices.empty()) name = cachedDevices.front().name;
    }
    if (!config.enabled) {
      badge.dot = RGB(150, 150, 150);
    } else if (!name.empty() || status.deviceConnected) {
      badge.dot = RGB(0, 150, 70);
      badge.model = name.empty() ? L"默认摄像头" : utf8ToWide(name);
    } else {
      badge.dot = RGB(205, 40, 40);
    }
  } else if (view.deviceType == "barcode" && g_barcode) {
    nlohmann::json status = g_barcode->statusJson();
    bool enabled = status.value("enabled", false);
    bool listening = status.value("listening", false);
    bool connected = status.value("connected", false);
    std::string name = status.value("deviceName", std::string());
    if (!enabled) {
      badge.dot = RGB(150, 150, 150);
    } else if (!listening || !connected) {
      badge.dot = RGB(205, 40, 40);
    } else {
      badge.dot = RGB(0, 150, 70);
      badge.model = name.empty() ? L"已连接" : utf8ToWide(name);
    }
  } else if (view.deviceType == "handheld_cmm" && g_cmm) {
    nlohmann::json status = g_cmm->statusJson();
    bool enabled = status.value("enabled", false);
    bool connected = status.value("connected", false);
    std::string endpoint = status.value("endpoint", std::string());
    if (!enabled) {
      badge.dot = RGB(150, 150, 150);
    } else if (!connected) {
      badge.dot = RGB(205, 40, 40);
    } else {
      badge.dot = RGB(0, 150, 70);
      badge.model = endpoint.empty() ? L"已连接" : utf8ToWide(endpoint);
    }
  } else if (view.deviceType == "deflection_gauge" && g_deflection) {
    nlohmann::json status = g_deflection->statusJson(0);
    bool enabled = status.value("enabled", false);
    bool connected = status.value("connected", false);
    std::string endpoint = status.value("endpoint", std::string());
    if (!enabled) {
      badge.dot = RGB(150, 150, 150);
    } else if (!connected) {
      badge.dot = RGB(205, 40, 40);
    } else {
      badge.dot = RGB(0, 150, 70);
      badge.model = endpoint.empty() ? L"已连接" : utf8ToWide(endpoint);
    }
  }
  return badge;
}


void layoutPanel() {
  if (!g_hwnd || !g_tasks) return;
  auto views = g_tasks->views();
  g_lines.clear();
  g_hits.clear();
  g_thumbs.clear();
  g_endoImages.clear();
  g_endoImageNames.clear();
  g_switchIds.clear();

  const int margin = dp(14);
  const int gap = dp(8);
  int titleLabelW = dp(160);
  {
    HDC dc = GetDC(g_hwnd);
    HGDIOBJ old = SelectObject(dc, g_fontBold);
    SIZE sz{};
    GetTextExtentPoint32W(dc, kHeaderTitle, static_cast<int>(wcslen(kHeaderTitle)), &sz);
    if (sz.cx > 0) titleLabelW = sz.cx;
    SelectObject(dc, old);
    ReleaseDC(g_hwnd, dc);
  }
  const int icon = dp(20);
  const int iconGap = dp(8);
  const int iconPad = dp(10);
  int titleLeft = iconPad + icon + iconGap;
  int width = titleLeft + titleLabelW + dp(12) + icon * 2 + iconGap + iconPad;
  if (width < dp(520)) width = dp(520);
  g_titleH = dp(36);
  const TaskView* shown = nullptr;

  // 任务提交、关闭或被覆盖后，把对应的拍照记录一起清掉。
  bool prunedShots = false;
  for (size_t i = 0; i < g_shots.size();) {
    bool exists = false;
    for (const auto& view : views) {
      if (view.taskId == g_shots[i].taskId) {
        exists = true;
        break;
      }
    }
    if (exists) {
      ++i;
    } else {
      g_shots.erase(g_shots.begin() + static_cast<ptrdiff_t>(i));
      prunedShots = true;
    }
  }
  if (prunedShots) clearShotThumbs();

  if (!views.empty()) {
    bool stillThere = false;
    for (const auto& view : views) {
      if (utf8ToWide(view.taskId) == g_shownId) stillThere = true;
    }
    if (g_followLatest || g_shownId.empty() || !stillThere) g_shownId = utf8ToWide(views.front().taskId);
    for (const auto& view : views) {
      if (utf8ToWide(view.taskId) == g_shownId) shown = &view;
    }
    if (!shown) shown = &views.front();
  } else {
    g_shownId.clear();
  }

  if (g_scrollTask != g_shownId) {
    g_scroll = 0;
    g_scrollTask = g_shownId;
  }

  int contentW = width - margin * 2;
  int y = dp(12);
  auto layoutBody = [&]() {
    y = dp(12);
    if (!shown) {
      int h = textHeight(g_font, L"等待测量任务", contentW, 0);
      addText(margin, y, contentW, h, L"等待测量任务", RGB(90, 90, 90), false, true);
      y += h;
      return;
    }
    if (g_undelivered) {
      std::wstring title = L"测量结果未送达";
      int titleH = textHeight(g_fontBold, title, contentW, dp(28));
      addText(margin, y, contentW, titleH, title, RGB(128, 48, 0), true, true);
      y += titleH + gap;
      std::wstring detail = g_notice.empty() ? L"测量结果未送达，已保留本次采集数据。" : g_notice;
      int detailH = textHeight(g_font, detail, contentW, dp(160));
      addText(margin, y, contentW, detailH, detail, RGB(90, 50, 20), false, true);
      y += detailH + gap;
      return;
    }
    {
      // 采集设备：状态圆点 + 设备类型 + 型号/名称，内容水平居中。
      int rowH = textHeight(g_font, L"国", dp(40), 0, true) + dp(4);
      std::wstring label = L"采集设备";
      int labelW = textWidth(g_font, label);
      addText(margin, y, labelW, rowH, label, RGB(120, 124, 132), false, true, false, true);

      DeviceBadge badge = describeDevice(*shown);
      std::wstring dot = L"●";
      int dotW = textWidth(g_font, dot) + dp(2);
      int gap1 = dp(6);
      int gap2 = dp(8);
      int typeW = textWidth(g_fontBold, badge.type);
      int maxModelW = std::max(dp(40), contentW - dp(170) - dotW - gap1 - typeW - gap2);
      int modelW = badge.model.empty() ? 0 : std::min(textWidth(g_font, badge.model), maxModelW);
      int total = dotW + gap1 + typeW + (modelW > 0 ? gap2 + modelW : 0);
      int startX = margin + (contentW - total) / 2;
      int minX = margin + labelW + dp(12);
      if (startX < minX) startX = minX;
      if (startX + total > margin + contentW) startX = std::max(margin, margin + contentW - total);
      addText(startX, y, dotW, rowH, dot, badge.dot, false, true, false, true);
      addText(startX + dotW + gap1, y, typeW, rowH, badge.type, RGB(48, 52, 58), true, true, false, true);
      if (modelW > 0) {
        addText(startX + dotW + gap1 + typeW + gap2, y, modelW, rowH, badge.model, RGB(120, 124, 132), false, true,
                false, true);
      }
      y += rowH + dp(10);
    }

    bool queue = g_tasks->processMode() == TaskService::ProcessMode::Queue;
    int closeW = queue ? dp(88) : 0;
    int switchW = views.size() > 1 ? dp(84) : 0;
    int xRight = margin + contentW;
    if (closeW) {
      xRight -= closeW;
      addButton(xRight, y, closeW, dp(28), L"关闭任务", HitAction::Close, -1, shown->pending && !g_submitting, false, true);
      xRight -= gap;
    }
    if (switchW) {
      xRight -= switchW;
      addButton(xRight, y, switchW, dp(28), L"切换任务", HitAction::Switch, -1, !g_submitting, false, true);
      xRight -= gap;
      for (const auto& view : views) g_switchIds.push_back(view.taskId);
    }
    if (closeW || switchW) y += dp(28) + gap;

    int tagPadX = dp(8);
    int tagTextH = textHeight(g_font, L"国", dp(40), 0, true);
    int tagH = tagTextH + dp(4);
    auto addLabel = [&](int x, int yPos, const std::wstring& label) {
      int w = textWidth(g_font, label);
      addText(x, yPos, w, tagH, label, RGB(120, 124, 132), false, true, false, true);
      return w;
    };
    auto addTag = [&](int x, int yPos, int maxW, const std::wstring& text) {
      int w = textWidth(g_font, text) + tagPadX * 2;
      if (maxW > dp(28) && w > maxW) w = maxW;
      if (w < dp(28)) w = dp(28);
      addText(x, yPos, w, tagH, text, RGB(48, 52, 58), false, true, false, true, true);
      return w;
    };

    if (queue && views.size() > 1) {      std::wstring hint = L"队列中有 " + std::to_wstring(views.size()) + L" 个任务，可切换当前要处理的任务";
      int hintH = textHeight(g_font, hint, contentW, dp(40));
      addText(margin, y, contentW, hintH, hint, RGB(36, 99, 168), false, true);
      y += hintH + dp(4);
    }

    if (shown->camera && g_camera) {
      int blockW = contentW;
      int openW = textWidth(g_font, L"打开相机窗口") + dp(36);
      addButton(margin, y, openW, dp(30), L"打开相机窗口", HitAction::CameraOpen, -1, true, false, true);
      y += dp(30) + dp(8);

      std::vector<int> shotIndices;
      for (size_t i = 0; i < g_shots.size(); ++i) {
        if (g_shots[i].taskId == shown->taskId) shotIndices.push_back(static_cast<int>(i));
      }
      if (!shotIndices.empty()) {
        int tileW = dp(104);
        int tileH = dp(84);
        int tileGap = dp(8);
        int x = margin;
        for (int shotIndex : shotIndices) {
          if (x > margin && x + tileW > margin + blockW) {
            x = margin;
            y += tileH + dp(6);
          }
          ShotThumb* thumb = ensureShotThumb(shotIndex, tileW - dp(8), tileH - dp(22));
          ThumbRun run;
          run.rc = {x, y, x + tileW, y + tileH};
          run.index = shotIndex;
          run.bmp = thumb ? thumb->bmp : nullptr;
          run.imageWidth = thumb ? thumb->width : 0;
          run.imageHeight = thumb ? thumb->height : 0;
          run.caption = g_shots[static_cast<size_t>(shotIndex)].marked ? L"已标注" : L"照片";
          g_thumbs.push_back(run);

          Hit hit;
          hit.rc = run.rc;
          hit.action = HitAction::CameraShot;
          hit.row = shotIndex;
          hit.body = true;
          hit.enabled = true;
          g_hits.push_back(hit);
          x += tileW + tileGap;
        }
        y += tileH + dp(8);
      }
      y += dp(2);
    }

    if (shown->barcode && g_barcode) {
      std::wstring status = utf8ToWide(g_barcode->statusText());
      int statusH = textHeight(g_font, status, contentW, dp(48));
      addText(margin, y, contentW, statusH, status, RGB(36, 99, 168), false, true);
      y += statusH + dp(2);
      std::wstring hint = L"用条码扫描枪扫描，识别后自动写入本任务。";
      int hintH = textHeight(g_font, hint, contentW, dp(30));
      addText(margin, y, contentW, hintH, hint, RGB(110, 116, 126), false, true);
      y += hintH + dp(8);
    }

    if (shown->deviceType == "handheld_cmm" && g_cmm) {
      std::wstring status = utf8ToWide(g_cmm->statusText());
      int statusH = textHeight(g_font, status, contentW, dp(48));
      addText(margin, y, contentW, statusH, status, RGB(36, 99, 168), false, true);
      y += statusH + dp(2);
      std::wstring hint = L"在仪器上完成测量，结果自动填入本任务；先测量后建任务时点「采用最近一次」。";
      int hintH = textHeight(g_font, hint, contentW, dp(40));
      addText(margin, y, contentW, hintH, hint, RGB(110, 116, 126), false, true);
      y += hintH + dp(5);
      int useW = textWidth(g_font, L"采用最近一次") + dp(36);
      addButton(margin, y, useW, dp(28), L"采用最近一次", HitAction::CmmUseLast, -1, g_cmm->hasLastValues(), false,
                true);
      y += dp(28) + dp(8);
    }

    if (shown->deviceType == "deflection_gauge" && g_deflection) {
      std::wstring status = utf8ToWide(g_deflection->statusText());
      int statusH = textHeight(g_font, status, contentW, dp(48));
      addText(margin, y, contentW, statusH, status, RGB(36, 99, 168), false, true);
      y += statusH + dp(2);
      std::wstring hint = L"挠度仪通过网线（Modbus TCP）接入，测量值自动填入本任务；先测量后建任务时点「采用最近一次」。";
      int hintH = textHeight(g_font, hint, contentW, dp(40));
      addText(margin, y, contentW, hintH, hint, RGB(110, 116, 126), false, true);
      y += hintH + dp(5);
      int useW = textWidth(g_font, L"采用最近一次") + dp(36);
      addButton(margin, y, useW, dp(28), L"采用最近一次", HitAction::DeflectionUseLast, -1,
                g_deflection->hasLastValues(), false, true);
      y += dp(28) + dp(8);
    }

    std::wstring targetHead = L"测量目标";
    int targetHeadH = textHeight(g_fontBold, targetHead, contentW, dp(24), true);
    addText(margin, y, contentW, targetHeadH, targetHead, RGB(20, 20, 20), true, true, false, true);
    y += targetHeadH + dp(3);
    if (shown->targets.empty()) {
      addText(margin, y, contentW, tagH, L"无", RGB(140, 140, 140), false, true, false, true);
      y += tagH + dp(12);
    } else {
      for (const auto& field : shown->targets) {
        std::wstring label = utf8ToWide(field.label);
        std::wstring value = utf8ToWide(field.value);
        int labelW = addLabel(margin, y, label);
        addTag(margin + labelW + dp(6), y, contentW - labelW - dp(6), value);
        y += tagH + dp(6);
      }
      y += dp(6);
    }

    for (size_t rowIndex = 0; rowIndex < shown->rows.size(); ++rowIndex) {
      const RowView& row = shown->rows[rowIndex];
      std::wstring title = utf8ToWide(row.title);
      int titleH = textHeight(g_fontBold, title, contentW, dp(24), true);
      addText(margin, y, contentW, titleH, title, RGB(20, 20, 20), true, true, false, true);
      y += titleH + dp(4);

      // 图片项：缩略图直接排在标题下面，有图片就不再显示工艺说明和值那一行。
      if (row.image && !row.images.empty()) {
        int tileW = dp(104);
        int tileH = dp(84);
        int tileGap = dp(8);
        int x = margin;
        int drawn = 0;
        for (const auto& image : row.images) {
          std::string path = image.path;
          if (path.empty() && g_endoscope) path = joinPath(g_endoscope->downloadDir(), image.fileName);
          if (path.empty() || GetFileAttributesW(utf8ToWide(path).c_str()) == INVALID_FILE_ATTRIBUTES) continue;
          if (x > margin && x + tileW > margin + contentW) {
            x = margin;
            y += tileH + dp(6);
          }
          ShotThumb* thumb = ensureImageThumb(path, tileW - dp(8), tileH - dp(22));
          ThumbRun run;
          run.rc = {x, y, x + tileW, y + tileH};
          run.bmp = thumb ? thumb->bmp : nullptr;
          run.imageWidth = thumb ? thumb->width : 0;
          run.imageHeight = thumb ? thumb->height : 0;
          run.caption = utf8ToWide(image.fileName);
          run.deleteBadge = shown->deviceType == "endoscope" && g_tasks;
          g_thumbs.push_back(run);
          g_endoImages.push_back(path);
          g_endoImageNames.push_back(image.fileName);
          Hit hit;
          hit.rc = run.rc;
          hit.action = HitAction::EndoImage;
          hit.row = static_cast<int>(g_endoImages.size()) - 1;
          hit.body = true;
          hit.enabled = true;
          g_hits.push_back(hit);
          if (run.deleteBadge) {
            int badge = dp(18);
            Hit del;
            del.rc = {run.rc.right - badge - dp(2), run.rc.top + dp(2), run.rc.right - dp(2), run.rc.top + dp(2) + badge};
            del.action = HitAction::EndoImageDelete;
            del.row = hit.row;
            del.body = true;
            del.enabled = true;
            g_hits.push_back(del);
          }
          x += tileW + tileGap;
          ++drawn;
        }
        if (drawn > 0) {
          y += tileH + dp(10);
          continue;
        }
      }

      bool segment = row.code == "qualified";
      int segmentW = dp(56);
      int segmentTotal = segment ? segmentW * 2 + dp(2) : 0;
      std::wstring value = row.collected ? utf8ToWide(row.valueText) : L"未采集";
      int valueGap = dp(12);
      int valueW = segment ? segmentTotal : textWidth(g_font, value) + dp(2);
      int maxValueW = std::max(dp(72), contentW / 2);
      if (!segment && valueW > maxValueW) valueW = maxValueW;
      int reqW = std::max(dp(80), contentW - valueW - valueGap);
      valueW = contentW - reqW - valueGap;
      int blockTop = y;
      int cursorX = margin;
      int cursorY = y;
      int limitX = margin + reqW;
      bool hideRequirements = row.file && row.collected;
      if (hideRequirements) {
        // 报告已到：用文件名占掉工艺说明那一行。
        y = blockTop + tagH;
      } else if (row.requirements.empty()) {
        // 没有要求就留空，不显示占位文字。
        y += tagH;
      } else {
        for (const auto& field : row.requirements) {
          std::wstring label = utf8ToWide(field.label);
          std::wstring fieldValue = utf8ToWide(field.value);
          int labelW = textWidth(g_font, label);
          int naturalTag = textWidth(g_font, fieldValue) + tagPadX * 2;
          int maxTag = std::max(dp(36), reqW - labelW - dp(6));
          int tagW = std::min(std::max(naturalTag, dp(28)), maxTag);
          int need = labelW + dp(6) + tagW;
          if (cursorX > margin && cursorX + need > limitX) {
            cursorY += tagH + dp(4);
            cursorX = margin;
          }
          addText(cursorX, cursorY, labelW, tagH, label, RGB(120, 124, 132), false, true, false, true);
          addText(cursorX + labelW + dp(6), cursorY, tagW, tagH, fieldValue, RGB(48, 52, 58), false, true, false, true, true);
          cursorX += need + dp(10);
        }
        y = cursorY + tagH;
      }

      if (segment) {
        // 是否合格：分段选择器放在值的位置，默认合格。
        bool current = row.collected ? row.valueText != "不合格" : true;
        int segmentH = tagH + dp(2);
        int segmentX = margin + reqW + valueGap;
        Hit passHit;
        passHit.rc = {segmentX, blockTop, segmentX + segmentW, blockTop + segmentH};
        passHit.action = HitAction::QualifiedPass;
        passHit.row = static_cast<int>(rowIndex);
        passHit.body = true;
        passHit.segment = true;
        passHit.active = current;
        passHit.activeColor = RGB(0, 140, 60);
        passHit.label = L"合格";
        Hit failHit;
        failHit.rc = {segmentX + segmentW, blockTop, segmentX + segmentW * 2, blockTop + segmentH};
        failHit.action = HitAction::QualifiedFail;
        failHit.row = static_cast<int>(rowIndex);
        failHit.body = true;
        failHit.segment = true;
        failHit.active = !current;
        failHit.activeColor = RGB(200, 40, 40);
        failHit.label = L"不合格";
        g_hits.push_back(passHit);
        g_hits.push_back(failHit);
      } else if (row.file) {
        if (row.collected && !row.report.path.empty()) {
          // 有报告：文件名放在原来工艺说明的位置，右边是删除文档。
          int deleteW = textWidth(g_font, L"删除文档") + dp(28);
          int gapW = dp(10);
          int nameW = std::max(dp(60), contentW - deleteW - gapW);
          int rowH = std::max(tagH, y - blockTop);
          addText(margin, blockTop, nameW, rowH, value, RGB(36, 99, 168), false, true, false, true);
          Hit openHit;
          openHit.rc = {margin, blockTop, margin + nameW, blockTop + rowH};
          openHit.action = HitAction::OpenReport;
          openHit.row = static_cast<int>(rowIndex);
          openHit.plain = true;
          openHit.body = true;
          openHit.enabled = true;
          g_hits.push_back(openHit);
          addButton(margin + contentW - deleteW, blockTop, deleteW, dp(26), L"删除文档", HitAction::DeleteReport,
                    static_cast<int>(rowIndex), true, false, true);
        } else {
          addText(margin + reqW + valueGap, blockTop, valueW, std::max(tagH, y - blockTop), value, RGB(130, 130, 130),
                  false, true, true, true);
        }
      } else {
        COLORREF valueColor = row.collected ? RGB(16, 122, 64) : RGB(130, 130, 130);
        addText(margin + reqW + valueGap, blockTop, valueW, std::max(tagH, y - blockTop), value, valueColor, false, true, true, true);
      }
      y += dp(12);
    }
  };

  int gutter = 0;
  int buttonH = dp(36);
  int footerH = dp(14);
  if (shown) footerH += buttonH + dp(12);
  int noticeH = 0;
  if (!g_notice.empty() && !g_undelivered) {
    noticeH = textHeight(g_font, g_notice, width - margin * 2 - dp(16), dp(80)) + dp(16);
    footerH += noticeH + gap;
  }
  int screenH = GetSystemMetrics(SM_CYSCREEN);
  if (screenH < dp(200)) screenH = dp(200);
  int limit = MulDiv(screenH, 70, 100);
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int workLimit = (work.bottom - work.top) - dp(8);
  if (workLimit > dp(160) && limit > workLimit) limit = workLimit;
  for (int pass = 0; pass < 2; ++pass) {
    g_lines.clear();
    g_hits.clear();
    g_thumbs.clear();
    g_endoImages.clear();
    g_endoImageNames.clear();
    g_switchIds.clear();
    contentW = width - margin * 2 - gutter;
    layoutBody();
    g_bodyHeight = y + dp(4);
    int maxView = std::max(dp(48), limit - g_titleH - footerH);
    if (g_bodyHeight > maxView && gutter == 0) {
      gutter = dp(16);
      continue;
    }
    g_viewHeight = std::min(g_bodyHeight, maxView);
    break;
  }
  g_viewTop = g_titleH;
  g_footerTop = g_viewTop + g_viewHeight;
  g_height = g_footerTop + footerH;
  clampScroll();

  int footY = g_footerTop + dp(10);
  if (!g_notice.empty() && !g_undelivered) {
    int pad = dp(8);
    addWarning(margin, footY, contentW, noticeH, g_notice);
    footY += noticeH + gap;
  }
  auto fitButton = [&](const std::wstring& label) { return textWidth(g_font, label) + dp(36); };
  if (shown && g_undelivered) {
    int backW = std::min(contentW, fitButton(L"返回当前测量"));
    addButton(margin, footY, backW, buttonH, L"返回当前测量", HitAction::Back, -1, true);
  } else if (shown) {
    int buttonGap = dp(8);
    bool canSubmit = shown->pending && shown->allCollected && !g_submitting;
    bool mock = g_tasks->mockCollectEnabled();
    int buttonX = margin;
    if (mock) {
      int mockW = fitButton(L"模拟数据");
      addButton(buttonX, footY, mockW, buttonH, L"模拟数据", HitAction::MockFill, -1, shown->pending && !g_submitting);
      buttonX += mockW + buttonGap;
    }
    int clearW = fitButton(L"清除重测");
    addButton(buttonX, footY, clearW, buttonH, L"清除重测", HitAction::Clear, -1, shown->pending && !g_submitting);
    int submitW = std::max(fitButton(L"提交测量"), fitButton(L"提交中"));
    int submitX = margin + contentW - submitW;
    addButton(submitX, footY, submitW, buttonH, g_submitting ? L"提交中" : L"提交测量", HitAction::Submit, -1, canSubmit, g_submitting);
  }

  int iconY = std::max(0, (g_titleH - icon) / 2);
  int hideX = width - iconPad - icon;
  int settingsX = hideX - iconGap - icon;
  addButton(settingsX, iconY, icon, icon, L"", HitAction::Settings, -1, true);
  addButton(hideX, iconY, icon, icon, L"", HitAction::Hide, -1, true);
  g_width = width;
  updateThumb();
  placeWindow();
}

std::string settingsPath() { return joinPath(exeDirectory(), "config.json"); }

void loadWindowSettings() {
  std::string text = readTextFile(settingsPath());
  if (text.empty()) return;
  try {
    auto config = nlohmann::json::parse(text);
    if (config.is_object() && config.contains("alwaysOnTop") && config["alwaysOnTop"].is_boolean()) {
      g_alwaysOnTop = config["alwaysOnTop"].get<bool>();
    }
  } catch (...) {
  }
}

void saveWindowSettings() {
  nlohmann::json config = nlohmann::json::object();
  std::string text = readTextFile(settingsPath());
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object()) config = std::move(parsed);
    } catch (...) {
    }
  }
  config["alwaysOnTop"] = g_alwaysOnTop;
  writeTextFile(settingsPath(), config.dump(-1, ' ', false));
}

bool startupEnabled() {
  HKEY key = nullptr;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, kRunKey, 0, KEY_QUERY_VALUE, &key) != ERROR_SUCCESS) return false;
  DWORD type = 0;
  DWORD size = 0;
  LONG rc = RegQueryValueExW(key, kRunValueName, nullptr, &type, nullptr, &size);
  RegCloseKey(key);
  return rc == ERROR_SUCCESS && (type == REG_SZ || type == REG_EXPAND_SZ) && size > sizeof(wchar_t);
}

void setStartupEnabled(bool enabled) {
  HKEY key = nullptr;
  if (RegCreateKeyExW(HKEY_CURRENT_USER, kRunKey, 0, nullptr, 0, KEY_SET_VALUE, nullptr, &key, nullptr) != ERROR_SUCCESS) return;
  if (!enabled) {
    RegDeleteValueW(key, kRunValueName);
  } else {
    wchar_t path[MAX_PATH]{};
    GetModuleFileNameW(nullptr, path, MAX_PATH);
    std::wstring command = L"\"";
    command += path;
    command += L"\"";
    RegSetValueExW(key, kRunValueName, 0, REG_SZ, reinterpret_cast<const BYTE*>(command.c_str()),
                   static_cast<DWORD>((command.size() + 1) * sizeof(wchar_t)));
  }
  RegCloseKey(key);
}

void showPanel() {
  if (!g_hwnd) return;
  layoutPanel();
  ShowWindow(g_hwnd, SW_SHOW);
  SetForegroundWindow(g_hwnd);
}

int hitTest(int x, int y) {
  POINT pt{x, y};
  for (int i = static_cast<int>(g_hits.size()) - 1; i >= 0; --i) {
    const Hit& hit = g_hits[static_cast<size_t>(i)];
    RECT rc = hit.rc;
    if (hit.body) {
      if (y < g_viewTop || y >= g_viewTop + g_viewHeight) continue;
      if (g_thumbVisible && x >= g_track.left) continue;
      OffsetRect(&rc, 0, g_viewTop - g_scroll);
    }
    if (PtInRect(&rc, pt)) return i;
  }
  return -1;
}

const TaskView* currentView(const std::vector<TaskView>& views) {
  for (const auto& view : views) {
    if (utf8ToWide(view.taskId) == g_shownId) return &view;
  }
  return views.empty() ? nullptr : &views.front();
}

void openSettings();
void openEndoscopeTest();
void openCameraPreview();
void closeTaskFromPanel();
std::wstring cameraSummaryLine();
void refreshCameraDeviceCombo();
std::wstring barcodeSummaryLine();
void refreshBarcodeDeviceCombo();
std::wstring cmmSummaryLine();
void openDeflectionTest();
std::wstring deflectionSummaryLine();
std::wstring deflectionLastLine();
void refreshDeflectionUi();
void refreshCmmSerialCombo();
void refreshCmmBaudCombo(int baud);
void updateCmmTransportState();
void refreshCmmUi();
void startCameraShotForTask(const std::string& taskId);
void openShotEditor(int index);
std::wstring cameraShotHint(const TaskView& view);
ShotThumb* ensureShotThumb(int index, int maxWidth, int maxHeight);
ShotThumb* ensureImageThumb(const std::string& path, int maxWidth, int maxHeight);
void openImageViewer(const std::string& path);

void fire(int index) {
  if (index < 0 || index >= static_cast<int>(g_hits.size())) return;
  const Hit& hit = g_hits[static_cast<size_t>(index)];
  if (!hit.enabled || !g_tasks) return;
  if (hit.action == HitAction::Hide) {
    ShowWindow(g_hwnd, SW_HIDE);
    return;
  }
  if (hit.action == HitAction::Settings) {
    openSettings();
    return;
  }
  if (hit.action == HitAction::EndoscopeTest) {
    openEndoscopeTest();
    return;
  }
  if (hit.action == HitAction::UseLatest) {
    if (!g_endoscope) return;
    std::thread([] {
      std::string message;
      bool ok = g_endoscope && g_endoscope->useLatestCapture(message);
      auto* text = new std::wstring(utf8ToWide(message));
      if (!g_hwnd || !PostMessageW(g_hwnd, WM_APP_ENDO_MESSAGE, ok ? 1 : 0, reinterpret_cast<LPARAM>(text))) delete text;
    }).detach();
    return;
  }
  if (hit.action == HitAction::CmmUseLast) {
    if (!g_cmm) return;
    std::string message;
    g_cmm->attachLast(message);
    g_notice = utf8ToWide(message);
    layoutPanel();
    return;
  }
  if (hit.action == HitAction::DeflectionUseLast) {
    if (!g_deflection) return;
    std::string message;
    g_deflection->attachLast(message);
    g_notice = utf8ToWide(message);
    layoutPanel();
    return;
  }
  if (hit.action == HitAction::EndoImage) {
    if (hit.row >= 0 && hit.row < static_cast<int>(g_endoImages.size())) {
      openImageViewer(g_endoImages[static_cast<size_t>(hit.row)]);
    }
    return;
  }
  if (hit.action == HitAction::EndoImageDelete) {
    if (!g_tasks || hit.row < 0 || hit.row >= static_cast<int>(g_endoImageNames.size())) return;
    std::string removed;
    std::string message;
    g_tasks->removeEndoscopeImage(g_endoImageNames[static_cast<size_t>(hit.row)], removed, message);
    if (!removed.empty()) DeleteFileW(utf8ToWide(removed).c_str());
    g_notice = utf8ToWide(message);
    layoutPanel();
    return;
  }
  if (hit.action == HitAction::DeleteReport) {
    if (!g_tasks) return;
    std::string removed;
    std::string message;
    g_tasks->removeEndoscopeReport(removed, message);
    if (!removed.empty()) DeleteFileW(utf8ToWide(removed).c_str());
    g_notice = utf8ToWide(message);
    layoutPanel();
    return;
  }
  if (hit.action == HitAction::Close) {
    closeTaskFromPanel();
    return;
  }
  if (hit.action == HitAction::CameraOpen) {
    openCameraPreview();
    return;
  }
  if (hit.action == HitAction::CameraShot) {
    openShotEditor(hit.row);
    return;
  }
  if (hit.action == HitAction::Back) {
    g_undelivered = false;
    g_notice.clear();
    layoutPanel();
    return;
  }
  if (hit.action == HitAction::Switch) {
    HMENU menu = CreatePopupMenu();
    auto views = g_tasks->views();
    for (size_t i = 0; i < views.size() && i < g_switchIds.size(); ++i) {
      std::wstring label = utf8ToWide(views[i].deviceName + " " + views[i].taskId);
      AppendMenuW(menu, MF_STRING, ID_SWITCH_BASE + static_cast<UINT>(i), label.c_str());
    }
    POINT pt{};
    GetCursorPos(&pt);
    SetForegroundWindow(g_hwnd);
    int cmd = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_LEFTALIGN, pt.x, pt.y, 0, g_hwnd, nullptr);
    DestroyMenu(menu);
    if (cmd >= static_cast<int>(ID_SWITCH_BASE)) {
      size_t picked = static_cast<size_t>(cmd - static_cast<int>(ID_SWITCH_BASE));
      if (picked < g_switchIds.size()) {
        g_followLatest = false;
        g_shownId = utf8ToWide(g_switchIds[picked]);
        layoutPanel();
      }
    }
    return;
  }

  auto views = g_tasks->views();
  const TaskView* view = currentView(views);
  if (!view) return;
  if (hit.action == HitAction::OpenReport) {
    if (hit.row < 0 || hit.row >= static_cast<int>(view->rows.size())) return;
    const std::string& path = view->rows[static_cast<size_t>(hit.row)].report.path;
    if (path.empty()) return;
    ShellExecuteW(g_hwnd, L"open", utf8ToWide(path).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    return;
  }
  if (hit.action == HitAction::QualifiedPass || hit.action == HitAction::QualifiedFail) {
    if (hit.row < 0 || hit.row >= static_cast<int>(view->rows.size())) return;
    std::string message;
    bool qualified = hit.action == HitAction::QualifiedPass;
    g_tasks->setTaskBool(view->taskId, view->rows[static_cast<size_t>(hit.row)].code, qualified, message);
    g_notice = utf8ToWide(message);
    layoutPanel();
    return;
  }
  if (hit.action == HitAction::Collect) {
    if (hit.row < 0 || hit.row >= static_cast<int>(view->rows.size())) return;
    g_notice.clear();
    nlohmann::json body = {{"taskId", view->taskId}, {"code", view->rows[static_cast<size_t>(hit.row)].code}};
    if (view->rows[static_cast<size_t>(hit.row)].collected) g_tasks->testRetest(body);
    else g_tasks->testCollect(body);
    return;
  }
  if (hit.action == HitAction::Clear) {
    g_notice.clear();
    g_undelivered = false;
    g_tasks->testClear({{"taskId", view->taskId}});
    return;
  }
  if (hit.action == HitAction::MockFill) {
    if (!g_tasks->mockCollectEnabled()) return;
    g_notice.clear();
    g_undelivered = false;
    for (const auto& row : view->rows) {
      nlohmann::json body = {{"taskId", view->taskId}, {"code", row.code}};
      if (row.collected) g_tasks->testRetest(body);
      else g_tasks->testCollect(body);
    }
    return;
  }
  if (hit.action == HitAction::Submit) {
    if (g_submitting) return;
    if (!view->allCollected) {
      g_notice = L"尚有参数未采集，无法提交";
      layoutPanel();
      MessageBoxW(g_hwnd, g_notice.c_str(), L"测量适配程序", MB_ICONWARNING | MB_OK);
      return;
    }
    g_submitting = true;
    g_notice.clear();
    layoutPanel();
    std::string taskId = view->taskId;
    std::thread([taskId] {
      std::wstring notice;
      if (g_tasks) {
        HttpResult result = g_tasks->testSubmit({{"taskId", taskId}});
        bool delivered = result.status >= 200 && result.status < 300;
        if (result.body.contains("delivered") && result.body["delivered"].is_boolean()) {
          delivered = result.body["delivered"].get<bool>();
        }
        if (!delivered) {
          std::string message = "提交失败";
          if (result.body.contains("message") && result.body["message"].is_string() &&
              !result.body["message"].get<std::string>().empty()) {
            message = result.body["message"].get<std::string>();
          }
          notice = utf8ToWide(message);
        }
      }
      auto* text = new std::wstring(std::move(notice));
      if (!g_hwnd || !PostMessageW(g_hwnd, WM_APP_WARN, 0, reinterpret_cast<LPARAM>(text))) delete text;
    }).detach();
  }
}

HBITMAP bitmapFromPngResource(int id, int& outW, int& outH) {
  outW = 0;
  outH = 0;
  HRSRC found = FindResourceW(g_inst, MAKEINTRESOURCEW(id), RT_RCDATA);
  if (!found) return nullptr;
  HGLOBAL loaded = LoadResource(g_inst, found);
  DWORD size = SizeofResource(g_inst, found);
  void* bytes = LockResource(loaded);
  if (!bytes || size == 0) return nullptr;
  HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE, size);
  if (!memory) return nullptr;
  void* buffer = GlobalLock(memory);
  if (!buffer) {
    GlobalFree(memory);
    return nullptr;
  }
  memcpy(buffer, bytes, size);
  GlobalUnlock(memory);
  IStream* stream = nullptr;
  if (CreateStreamOnHGlobal(memory, TRUE, &stream) != S_OK) {
    GlobalFree(memory);
    return nullptr;
  }
  Gdiplus::Bitmap bitmap(stream, FALSE);
  if (bitmap.GetLastStatus() != Gdiplus::Ok) {
    stream->Release();
    return nullptr;
  }
  UINT width = bitmap.GetWidth();
  UINT height = bitmap.GetHeight();
  BITMAPINFO info{};
  info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  info.bmiHeader.biWidth = static_cast<LONG>(width);
  info.bmiHeader.biHeight = -static_cast<LONG>(height);
  info.bmiHeader.biPlanes = 1;
  info.bmiHeader.biBitCount = 32;
  info.bmiHeader.biCompression = BI_RGB;
  void* bits = nullptr;
  HBITMAP dib = CreateDIBSection(nullptr, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
  Gdiplus::BitmapData data{};
  Gdiplus::Rect rect(0, 0, static_cast<INT>(width), static_cast<INT>(height));
  if (!dib || !bits || bitmap.LockBits(&rect, Gdiplus::ImageLockModeRead, PixelFormat32bppARGB, &data) != Gdiplus::Ok) {
    if (dib) DeleteObject(dib);
    stream->Release();
    return nullptr;
  }
  auto* dst = static_cast<unsigned char*>(bits);
  for (UINT y = 0; y < height; ++y) {
    auto* src = static_cast<unsigned char*>(data.Scan0) + static_cast<size_t>(y) * static_cast<size_t>(data.Stride);
    auto* row = dst + static_cast<size_t>(y) * width * 4;
    for (UINT x = 0; x < width; ++x) {
      unsigned int b = src[x * 4 + 0];
      unsigned int g = src[x * 4 + 1];
      unsigned int r = src[x * 4 + 2];
      unsigned int a = src[x * 4 + 3];
      row[x * 4 + 0] = static_cast<unsigned char>(b * a / 255);
      row[x * 4 + 1] = static_cast<unsigned char>(g * a / 255);
      row[x * 4 + 2] = static_cast<unsigned char>(r * a / 255);
      row[x * 4 + 3] = static_cast<unsigned char>(a);
    }
  }
  bitmap.UnlockBits(&data);
  stream->Release();
  outW = static_cast<int>(width);
  outH = static_cast<int>(height);
  return dib;
}

void loadHeaderIcons() {
  if (!g_gdiplus) {
    Gdiplus::GdiplusStartupInput input;
    if (Gdiplus::GdiplusStartup(&g_gdiplus, &input, nullptr) != Gdiplus::Ok) {
      g_gdiplus = 0;
      return;
    }
  }
  g_settingsBmp = bitmapFromPngResource(IDR_HEADER_SETTINGS, g_settingsBmpW, g_settingsBmpH);
  g_hideBmp = bitmapFromPngResource(IDR_HEADER_HIDE, g_hideBmpW, g_hideBmpH);
}

void drawHeaderIcon(HDC dc, const RECT& rc, HBITMAP bmp, int srcW, int srcH) {
  if (!bmp || srcW < 1 || srcH < 1) return;
  int pad = std::max(1, dp(2));
  int x = rc.left + pad;
  int y = rc.top + pad;
  int w = (rc.right - rc.left) - pad * 2;
  int h = (rc.bottom - rc.top) - pad * 2;
  if (w < 1 || h < 1) return;
  HDC mem = CreateCompatibleDC(dc);
  HGDIOBJ old = SelectObject(mem, bmp);
  BLENDFUNCTION blend{};
  blend.BlendOp = AC_SRC_OVER;
  blend.SourceConstantAlpha = 255;
  blend.AlphaFormat = AC_SRC_ALPHA;
  AlphaBlend(dc, x, y, w, h, mem, 0, 0, srcW, srcH, blend);
  SelectObject(mem, old);
  DeleteDC(mem);
}

HBITMAP dibFromBitmap(Gdiplus::Bitmap& bitmap, int width, int height) {
  if (width <= 0 || height <= 0) return nullptr;
  BITMAPINFO info{};
  info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  info.bmiHeader.biWidth = width;
  info.bmiHeader.biHeight = -height;
  info.bmiHeader.biPlanes = 1;
  info.bmiHeader.biBitCount = 32;
  info.bmiHeader.biCompression = BI_RGB;
  void* bits = nullptr;
  HBITMAP dib = CreateDIBSection(nullptr, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
  if (!dib || !bits) {
    if (dib) DeleteObject(dib);
    return nullptr;
  }
  Gdiplus::BitmapData pixels{};
  Gdiplus::Rect rect(0, 0, width, height);
  if (bitmap.LockBits(&rect, Gdiplus::ImageLockModeRead, PixelFormat32bppARGB, &pixels) != Gdiplus::Ok) {
    DeleteObject(dib);
    return nullptr;
  }
  auto* destination = static_cast<unsigned char*>(bits);
  for (int y = 0; y < height; ++y) {
    auto* line = static_cast<unsigned char*>(pixels.Scan0) + static_cast<size_t>(y) * static_cast<size_t>(pixels.Stride);
    auto* row = destination + static_cast<size_t>(y) * width * 4;
    for (int x = 0; x < width; ++x) {
      unsigned int b = line[x * 4 + 0];
      unsigned int g = line[x * 4 + 1];
      unsigned int r = line[x * 4 + 2];
      unsigned int a = line[x * 4 + 3];
      row[x * 4 + 0] = static_cast<unsigned char>(b * a / 255);
      row[x * 4 + 1] = static_cast<unsigned char>(g * a / 255);
      row[x * 4 + 2] = static_cast<unsigned char>(r * a / 255);
      row[x * 4 + 3] = static_cast<unsigned char>(a);
    }
  }
  bitmap.UnlockBits(&pixels);
  return dib;
}

// 按原始分辨率把图片文件转成 DIB，供面板和查看窗口用 StretchBlt 绘制。
HBITMAP dibFromImageFile(const std::string& path, int& outWidth, int& outHeight) {
  outWidth = 0;
  outHeight = 0;
  if (path.empty()) return nullptr;
  Gdiplus::Bitmap source(utf8ToWide(path).c_str());
  if (source.GetLastStatus() != Gdiplus::Ok) return nullptr;
  int width = static_cast<int>(source.GetWidth());
  int height = static_cast<int>(source.GetHeight());
  HBITMAP dib = dibFromBitmap(source, width, height);
  if (!dib) return nullptr;
  outWidth = width;
  outHeight = height;
  return dib;
}

HBITMAP bitmapFromFileScaled(const std::string& path, int maxWidth, int maxHeight, int& outWidth, int& outHeight) {
  outWidth = 0;
  outHeight = 0;
  if (path.empty() || maxWidth <= 0 || maxHeight <= 0) return nullptr;
  Gdiplus::Bitmap source(utf8ToWide(path).c_str());
  if (source.GetLastStatus() != Gdiplus::Ok) return nullptr;
  int sourceW = static_cast<int>(source.GetWidth());
  int sourceH = static_cast<int>(source.GetHeight());
  if (sourceW <= 0 || sourceH <= 0) return nullptr;
  double scale = std::min(static_cast<double>(maxWidth) / sourceW, static_cast<double>(maxHeight) / sourceH);
  int drawW = std::max(1, static_cast<int>(sourceW * scale));
  int drawH = std::max(1, static_cast<int>(sourceH * scale));
  Gdiplus::Bitmap scaled(drawW, drawH, PixelFormat32bppARGB);
  if (scaled.GetLastStatus() != Gdiplus::Ok) return nullptr;
  {
    Gdiplus::Graphics graphics(&scaled);
    graphics.SetInterpolationMode(Gdiplus::InterpolationModeHighQualityBicubic);
    graphics.DrawImage(&source, Gdiplus::Rect(0, 0, drawW, drawH), 0, 0, sourceW, sourceH, Gdiplus::UnitPixel);
  }
  HBITMAP dib = dibFromBitmap(scaled, drawW, drawH);
  if (!dib) return nullptr;
  outWidth = drawW;
  outHeight = drawH;
  return dib;
}

void clearShotThumbs() {
  for (auto& thumb : g_shotThumbs) {
    if (thumb.bmp) DeleteObject(thumb.bmp);
  }
  g_shotThumbs.clear();
}

std::string shotImagePath(const CameraShot& record) {
  return record.marked && !record.markedPath.empty() ? record.markedPath : record.originalPath;
}

ShotThumb* ensureImageThumb(const std::string& path, int maxWidth, int maxHeight) {
  if (path.empty()) return nullptr;
  for (auto& thumb : g_shotThumbs) {
    if (thumb.path == path) return &thumb;
  }
  ShotThumb thumb;
  thumb.path = path;
  thumb.bmp = bitmapFromFileScaled(path, maxWidth, maxHeight, thumb.width, thumb.height);
  if (!thumb.bmp) return nullptr;
  g_shotThumbs.push_back(std::move(thumb));
  return &g_shotThumbs.back();
}

ShotThumb* ensureShotThumb(int index, int maxWidth, int maxHeight) {
  if (index < 0 || index >= static_cast<int>(g_shots.size())) return nullptr;
  return ensureImageThumb(shotImagePath(g_shots[static_cast<size_t>(index)]), maxWidth, maxHeight);
}

// 下一次拍照会填到哪个采集项：优先没采集的图片项，否则最后一张图片项。
std::wstring cameraShotHint(const TaskView& view) {
  for (const auto& row : view.rows) {
    if (row.image && !row.collected) return L"本次拍照填入：" + utf8ToWide(row.title);
  }
  for (auto it = view.rows.rbegin(); it != view.rows.rend(); ++it) {
    if (it->image) return L"本次拍照追加到：" + utf8ToWide(it->title);
  }
  return L"当前任务没有图片项";
}

void drawShotThumb(HDC mem, const RECT& rc, HBITMAP bmp, const std::wstring& caption, int imageWidth,
                   int imageHeight) {
  HBRUSH bg = CreateSolidBrush(RGB(242, 244, 248));
  FillRect(mem, &rc, bg);
  DeleteObject(bg);
  HPEN border = CreatePen(PS_SOLID, 1, RGB(202, 208, 216));
  HGDIOBJ oldPen = SelectObject(mem, border);
  HGDIOBJ oldBrush = SelectObject(mem, GetStockObject(NULL_BRUSH));
  Rectangle(mem, rc.left, rc.top, rc.right, rc.bottom);
  SelectObject(mem, oldBrush);
  SelectObject(mem, oldPen);
  DeleteObject(border);
  int innerTop = rc.top + dp(4);
  int innerHeight = (rc.bottom - rc.top) - dp(22);
  if (bmp && imageWidth > 0 && imageHeight > 0 && innerHeight > dp(8)) {
    int innerWidth = (rc.right - rc.left) - dp(8);
    HDC memdc = CreateCompatibleDC(mem);
    HGDIOBJ oldBmp = SelectObject(memdc, bmp);
    SetStretchBltMode(mem, HALFTONE);
    SetBrushOrgEx(mem, 0, 0, nullptr);
    StretchBlt(mem, rc.left + dp(4), innerTop, innerWidth, innerHeight, memdc, 0, 0, imageWidth, imageHeight, SRCCOPY);
    SelectObject(memdc, oldBmp);
    DeleteDC(memdc);
  }
  if (!caption.empty()) {
    RECT captionRc{rc.left + dp(3), rc.bottom - dp(18), rc.right - dp(3), rc.bottom - dp(3)};
    SelectObject(mem, g_font);
    SetBkMode(mem, TRANSPARENT);
    SetTextColor(mem, RGB(90, 96, 106));
    DrawTextW(mem, caption.c_str(), -1, &captionRc, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS);
  }
}

void paint(HDC target) {  RECT client{};
  GetClientRect(g_hwnd, &client);
  int width = std::max(1L, client.right - client.left);
  int height = std::max(1L, client.bottom - client.top);
  HDC mem = CreateCompatibleDC(target);
  HBITMAP bmp = CreateCompatibleBitmap(target, width, height);
  HGDIOBJ oldBmp = SelectObject(mem, bmp);
  HBRUSH bgBrush = CreateSolidBrush(RGB(248, 249, 251));
  FillRect(mem, &client, bgBrush);
  RECT title{0, 0, width, g_titleH};
  HBRUSH titleBrush = CreateSolidBrush(RGB(24, 58, 110));
  SetBkMode(mem, TRANSPARENT);

  auto drawRun = [&](const TextRun& run, int dy) {
    RECT rc = run.rc;
    OffsetRect(&rc, 0, dy);
    if (run.tag) {
      COLORREF fill = RGB(232, 234, 238);
      int radius = dp(6);
      HPEN pen = CreatePen(PS_SOLID, 1, fill);
      HBRUSH brush = CreateSolidBrush(fill);
      HGDIOBJ oldPen = SelectObject(mem, pen);
      HGDIOBJ oldBrush = SelectObject(mem, brush);
      RoundRect(mem, rc.left, rc.top, rc.right, rc.bottom, radius, radius);
      SelectObject(mem, oldPen);
      SelectObject(mem, oldBrush);
      DeleteObject(pen);
      DeleteObject(brush);
      InflateRect(&rc, -dp(8), -dp(2));
    } else if (run.warning) {
      HBRUSH warnBrush = CreateSolidBrush(RGB(255, 236, 214));
      FillRect(mem, &rc, warnBrush);
      DeleteObject(warnBrush);
      InflateRect(&rc, -dp(8), -dp(6));
    }
    SelectObject(mem, run.bold ? g_fontBold : g_font);
    SetTextColor(mem, run.color);
    UINT format = DT_NOPREFIX | DT_END_ELLIPSIS | (run.right ? DT_RIGHT : DT_LEFT);
    format |= run.single ? (DT_SINGLELINE | DT_VCENTER) : DT_WORDBREAK;
    DrawTextW(mem, run.text.c_str(), -1, &rc, format);
  };
  auto drawHit = [&](const Hit& hit, int dy) {
    RECT rc = hit.rc;
    OffsetRect(&rc, 0, dy);
    if (hit.action == HitAction::Settings || hit.action == HitAction::Hide || hit.plain) return;
    COLORREF fill = RGB(36, 99, 168);
    COLORREF textColor = RGB(255, 255, 255);
    int radius = dp(8);
    if (hit.segment) {
      fill = hit.active ? hit.activeColor : RGB(232, 234, 238);
      textColor = hit.active ? RGB(255, 255, 255) : RGB(70, 74, 82);
      radius = dp(6);
    } else if (hit.busy) {
      fill = RGB(184, 116, 20);
    } else if (!hit.enabled) {
      fill = RGB(186, 190, 196);
    }
    HPEN pen = CreatePen(PS_SOLID, 1, fill);
    HBRUSH brush = CreateSolidBrush(fill);
    HGDIOBJ oldPen = SelectObject(mem, pen);
    HGDIOBJ oldBrush = SelectObject(mem, brush);
    RoundRect(mem, rc.left, rc.top, rc.right, rc.bottom, radius, radius);
    SelectObject(mem, oldPen);
    SelectObject(mem, oldBrush);
    DeleteObject(pen);
    DeleteObject(brush);
    SelectObject(mem, g_font);
    SetTextColor(mem, textColor);
    DrawTextW(mem, hit.label.c_str(), -1, &rc, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
  };

  if (g_viewHeight > 0) {
    IntersectClipRect(mem, 0, g_viewTop, width, g_viewTop + g_viewHeight);
    for (const auto& run : g_lines) {
      if (run.body) drawRun(run, g_viewTop - g_scroll);
    }
    for (const auto& hit : g_hits) {
      if (hit.body) drawHit(hit, g_viewTop - g_scroll);
    }
    for (const auto& thumb : g_thumbs) {
      RECT rc = thumb.rc;
      OffsetRect(&rc, 0, g_viewTop - g_scroll);
      drawShotThumb(mem, rc, thumb.bmp, thumb.caption, thumb.imageWidth, thumb.imageHeight);
      if (thumb.deleteBadge) {
        int d = dp(18);
        int bx = rc.right - d - dp(2);
        int by = rc.top + dp(2);
        HBRUSH badgeBrush = CreateSolidBrush(RGB(196, 48, 48));
        HPEN badgePen = CreatePen(PS_SOLID, 1, RGB(196, 48, 48));
        HGDIOBJ oldBrush = SelectObject(mem, badgeBrush);
        HGDIOBJ oldPen = SelectObject(mem, badgePen);
        Ellipse(mem, bx, by, bx + d, by + d);
        SelectObject(mem, oldBrush);
        SelectObject(mem, oldPen);
        DeleteObject(badgeBrush);
        DeleteObject(badgePen);
        SetBkMode(mem, TRANSPARENT);
        SelectObject(mem, g_font);
        SetTextColor(mem, RGB(255, 255, 255));
        RECT badgeRc{bx, by, bx + d, by + d};
        DrawTextW(mem, L"×", -1, &badgeRc, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
      }
    }
    SelectClipRgn(mem, nullptr);
  }
  RECT footer{0, g_footerTop, width, height};
  FillRect(mem, &footer, bgBrush);
  if (g_footerTop > g_titleH) {
    HPEN pen = CreatePen(PS_SOLID, 1, RGB(220, 224, 230));
    HGDIOBJ oldPen = SelectObject(mem, pen);
    MoveToEx(mem, 0, g_footerTop, nullptr);
    LineTo(mem, width, g_footerTop);
    SelectObject(mem, oldPen);
    DeleteObject(pen);
  }
  for (const auto& run : g_lines) {
    if (!run.body) drawRun(run, 0);
  }
  for (const auto& hit : g_hits) {
    if (!hit.body) drawHit(hit, 0);
  }
  if (g_thumbVisible) {
    HBRUSH trackBrush = CreateSolidBrush(RGB(226, 230, 236));
    FillRect(mem, &g_track, trackBrush);
    DeleteObject(trackBrush);
    HBRUSH thumbBrush = CreateSolidBrush(RGB(150, 158, 170));
    FillRect(mem, &g_thumb, thumbBrush);
    DeleteObject(thumbBrush);
  }

  FillRect(mem, &title, titleBrush);
  SetBkMode(mem, TRANSPARENT);
  SelectObject(mem, g_fontBold);
  SetTextColor(mem, RGB(255, 255, 255));
  int titleLeft = dp(10) + dp(20) + dp(8);
  int titleRight = width - dp(72);
  for (const auto& hit : g_hits) {
    if (hit.action == HitAction::Settings) titleRight = hit.rc.left - dp(4);
  }
  int appIcon = dp(20);
  int appX = dp(10);
  int appY = std::max(0, (g_titleH - appIcon) / 2);
  HICON brand = g_iconBig ? g_iconBig : g_iconSmall;
  if (brand) DrawIconEx(mem, appX, appY, brand, appIcon, appIcon, 0, nullptr, DI_NORMAL);
  RECT titleText{titleLeft, 0, titleRight, g_titleH};
  DrawTextW(mem, kHeaderTitle, -1, &titleText, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
  for (const auto& hit : g_hits) {
    if (hit.action == HitAction::Settings) drawHeaderIcon(mem, hit.rc, g_settingsBmp, g_settingsBmpW, g_settingsBmpH);
    else if (hit.action == HitAction::Hide) drawHeaderIcon(mem, hit.rc, g_hideBmp, g_hideBmpW, g_hideBmpH);
  }

  DeleteObject(bgBrush);
  DeleteObject(titleBrush);
  BitBlt(target, 0, 0, width, height, mem, 0, 0, SRCCOPY);
  SelectObject(mem, oldBmp);
  DeleteObject(bmp);
  DeleteDC(mem);
}

HICON loadAppIcon(int cx, int cy) {
  return static_cast<HICON>(LoadImageW(g_inst, MAKEINTRESOURCEW(IDI_APP), IMAGE_ICON, cx, cy, LR_DEFAULTCOLOR));
}

void loadAppIcons() {
  g_iconBig = loadAppIcon(GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON));
  g_iconSmall = loadAppIcon(GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON));
  if (!g_iconBig) g_iconBig = LoadIconW(nullptr, IDI_APPLICATION);
  if (!g_iconSmall) g_iconSmall = g_iconBig;
}

void addTray() {
  g_nid = {};
  g_nid.cbSize = NOTIFYICONDATA_V2_SIZE;
  g_nid.hWnd = g_hwnd;
  g_nid.uID = 1;
  g_nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
  g_nid.uCallbackMessage = WM_TRAY;
  g_nid.hIcon = g_iconSmall ? g_iconSmall : LoadIconW(nullptr, IDI_APPLICATION);
  std::wstring tip = std::wstring(L"测量适配程序 ") + kAppVersion;
  wcscpy_s(g_nid.szTip, tip.c_str());
  Shell_NotifyIconW(NIM_ADD, &g_nid);
}

std::wstring trimWide(std::wstring text) {
  auto space = [](wchar_t ch) { return ch == L' ' || ch == L'\t' || ch == L'\r' || ch == L'\n'; };
  while (!text.empty() && space(text.front())) text.erase(text.begin());
  while (!text.empty() && space(text.back())) text.pop_back();
  return text;
}

HWND addChild(HWND parent, const wchar_t* klass, const wchar_t* text, DWORD exStyle, DWORD style, int id, int x, int y, int w, int h) {
  HWND hwnd = CreateWindowExW(exStyle, klass, text, WS_CHILD | WS_VISIBLE | style, x, y, w, h, parent,
                              reinterpret_cast<HMENU>(static_cast<INT_PTR>(id)), g_inst, nullptr);
  if (hwnd && g_font) SendMessageW(hwnd, WM_SETFONT, reinterpret_cast<WPARAM>(g_font), TRUE);
  return hwnd;
}

std::wstring endoscopeSummaryLine() {
  if (!g_endoscope) return L"内窥镜：未初始化";
  EndoscopeStatus status = g_endoscope->status();
  if (!status.enabled) return L"内窥镜采集：已关闭";
  if (!status.adbInstalled) return L"ADB：未安装 — 请点击“安装 ADB”";
  std::wstring line = L"ADB ";
  line += status.adbVersion.empty() ? L"已安装" : utf8ToWide(status.adbVersion);
  line += L" · ";
  if (status.deviceConnected) {
    line += L"设备 ";
    line += utf8ToWide(status.deviceModel.empty() ? status.deviceSerial : status.deviceModel);
    line += L" 已连接";
  } else {
    line += L"未连接设备";
  }
  line += status.watching ? L" · 监听中" : L" · 未监听";
  return line;
}

void ensureDirectoryTree(const std::string& path) {
  if (path.empty()) return;
  SHCreateDirectoryExW(nullptr, utf8ToWide(path).c_str(), nullptr);
}

void openDirectoryInExplorer(HWND owner, const std::string& path) {
  if (path.empty()) return;
  ensureDirectoryTree(path);
  ShellExecuteW(owner, L"open", utf8ToWide(path).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

HWND settingsItem(int id) {
  for (HWND page : g_settingsPages) {
    if (page && IsWindow(page)) {
      HWND item = GetDlgItem(page, id);
      if (item) return item;
    }
  }
  return g_settings ? GetDlgItem(g_settings, id) : nullptr;
}

std::wstring andonLightMark(AndonLight light) {
  switch (light) {
    case AndonLight::Green:
      return L"● 绿灯";
    case AndonLight::Yellow:
      return L"● 黄灯";
    case AndonLight::Red:
      return L"● 红灯";
    case AndonLight::Off:
      return L"○ 熄灭";
    default:
      return L"○ 未知";
  }
}

COLORREF andonColorOf(AndonLight light) {
  switch (light) {
    case AndonLight::Green:
      return RGB(0, 140, 60);
    case AndonLight::Yellow:
      return RGB(190, 135, 0);
    case AndonLight::Red:
      return RGB(200, 40, 40);
    case AndonLight::Off:
      return RGB(120, 120, 120);
    default:
      return RGB(96, 96, 96);
  }
}

std::wstring andonStatusText() {
  if (!g_andon) return L"安灯服务未初始化";
  AndonStatus status = g_andon->status();
  AndonConfig config = g_andon->config();
  if (!config.enabled) return L"未启用。勾选上面的开关、填写 API 地址后保存。";
  std::wstring text = L"消息：";
  text += status.message.empty() ? L"—" : utf8ToWide(status.message);
  text += L"\r\n最后成功：";
  text += status.lastSuccessAt.empty() ? L"等待第一次查询…" : utf8ToWide(status.lastSuccessAt);
  if (status.pollCount > 0) {
    text += L"　轮询 " + std::to_wstring(status.pollCount) + L" 次";
    if (status.failCount > 0) text += L"，连续失败 " + std::to_wstring(status.failCount) + L" 次";
  }
  if (!status.lastError.empty()) {
    text += L"\r\n最近错误：" + utf8ToWide(status.lastError);
  }
  if (!status.deviceError.empty()) {
    text += L"\r\n设备联动：" + utf8ToWide(status.deviceError);
  }
  return text;
}

AndonDeviceInfo andonDeviceInfo(bool force = false) {
  static AndonDeviceInfo cached;
  static ULONGLONG cachedAt = 0;
  ULONGLONG now = GetTickCount64();
  if (force || cachedAt == 0 || now - cachedAt >= 3000) {
    cached = probeAndonDevice();
    cachedAt = now;
  }
  return cached;
}

std::wstring andonDeviceText(const AndonDeviceInfo& info, bool outputEnabled = true) {
  std::wstring text = L"CP210x 驱动：";
  if (info.driverInstalled) {
    text += L"已安装";
  } else if (info.devicePresent) {
    text += L"未安装或未生效";
  } else {
    text += L"未安装";
  }
  text += L"\r\n设备：";
  if (info.deviceReady) {
    text += L"已连接";
    if (!info.port.empty()) text += L"（" + utf8ToWide(info.port) + L"）";
  } else if (info.devicePresent) {
    text += L"已插入，驱动未就绪";
    if (info.problemCode > 0) text += L"（代码 " + std::to_wstring(info.problemCode) + L"）";
  } else {
    text += L"未检测到";
  }
  if (!outputEnabled) text += L" · 输出已被环境变量禁用";
  if (!info.ports.empty()) {
    text += L"\r\n串口：";
    for (size_t i = 0; i < info.ports.size(); ++i) {
      if (i) text += L"、";
      text += utf8ToWide(info.ports[i]);
    }
  }
  if (!info.driverInstalled && info.devicePresent) {
    text += L"\r\n请重新插拔设备让驱动生效；仍不行时重装驱动。";
  } else if (!info.driverInstalled) {
    text += L"\r\n请安装 Silicon Labs CP210x 驱动后点「重新检测」。";
  } else if (info.devicePresent && !info.deviceReady) {
    text += L"\r\n请重新插拔设备或重装 CP210x 驱动后点「重新检测」。";
  }
  return text;
}

void refreshAndonUi() {
  if (!g_settings) return;
  AndonStatus status = g_andon ? g_andon->status() : AndonStatus{};
  g_andonColor = andonColorOf(status.light);
  HWND swatch = settingsItem(IDC_SET_ANDON_SWATCH);
  if (swatch) {
    SetWindowTextW(swatch, andonLightMark(status.light).c_str());
    InvalidateRect(swatch, nullptr, TRUE);
  }
  HWND state = settingsItem(IDC_SET_ANDON_STATE);
  if (state) SetWindowTextW(state, andonStatusText().c_str());
  AndonDeviceInfo info = andonDeviceInfo();
  bool outputEnabled = g_andon ? g_andon->status().deviceOutputEnabled : true;
  HWND device = settingsItem(IDC_SET_ANDON_DEVICE);
  if (device) SetWindowTextW(device, andonDeviceText(info, outputEnabled).c_str());
  bool ready = info.deviceReady;
  if (!ready && g_andon) ready = !g_andon->config().devicePort.empty();
  BOOL enabled = (ready && outputEnabled) ? TRUE : FALSE;
  for (int id : {IDC_SET_ANDON_GREEN, IDC_SET_ANDON_YELLOW, IDC_SET_ANDON_RED, IDC_SET_ANDON_OFF}) {
    if (HWND button = settingsItem(id)) EnableWindow(button, enabled);
  }
}

void startAndonTest(int color) {
  if (!g_andon) return;
  if (HWND status = settingsItem(IDC_SET_STATUS)) SetWindowTextW(status, L"正在发送安灯控制指令…");
  std::thread([color] {
    std::string message;
    bool ok = g_andon && g_andon->testLight(color, message);
    auto* text = new std::wstring(utf8ToWide(message));
    HWND target = g_settings;
    if (!target || !PostMessageW(target, WM_APP_ANDON_TEST, ok ? 1 : 0, reinterpret_cast<LPARAM>(text))) delete text;
  }).detach();
}

void fillSettings(HWND hwnd) {
  (void)hwnd;
  std::string url;
  if (g_tasks) {
    HttpResult callback = g_tasks->getCallback();
    if (callback.body.contains("callbackUrl") && callback.body["callbackUrl"].is_string()) {
      url = callback.body["callbackUrl"].get<std::string>();
    }
  }
  if (HWND edit = settingsItem(IDC_SET_URL)) SetWindowTextW(edit, utf8ToWide(url).c_str());
  int modeId = (g_tasks && g_tasks->processMode() == TaskService::ProcessMode::Queue) ? IDC_SET_QUEUE : IDC_SET_OVERWRITE;
  if (HWND overwrite = settingsItem(IDC_SET_OVERWRITE)) {
    SendMessageW(overwrite, BM_SETCHECK, modeId == IDC_SET_OVERWRITE ? BST_CHECKED : BST_UNCHECKED, 0);
  }
  if (HWND queueButton = settingsItem(IDC_SET_QUEUE)) {
    SendMessageW(queueButton, BM_SETCHECK, modeId == IDC_SET_QUEUE ? BST_CHECKED : BST_UNCHECKED, 0);
  }
  if (HWND check = settingsItem(IDC_SET_MOCK)) {
    SendMessageW(check, BM_SETCHECK, (g_tasks && g_tasks->mockCollectEnabled()) ? BST_CHECKED : BST_UNCHECKED, 0);
  }
  if (HWND check = settingsItem(IDC_SET_STARTUP)) {
    SendMessageW(check, BM_SETCHECK, startupEnabled() ? BST_CHECKED : BST_UNCHECKED, 0);
  }
  std::string logPath = g_tasks ? g_tasks->logFilePath() : "";
  if (HWND edit = settingsItem(IDC_SET_LOG)) SetWindowTextW(edit, utf8ToWide(logPath).c_str());
  if (g_endoscope) {
    EndoscopeConfig config = g_endoscope->config();
    if (HWND check = settingsItem(IDC_SET_ENDO_ENABLE)) {
      SendMessageW(check, BM_SETCHECK, config.enabled ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    if (HWND check = settingsItem(IDC_SET_ENDO_AUTOPULL)) {
      SendMessageW(check, BM_SETCHECK, config.autoPull ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    if (HWND check = settingsItem(IDC_SET_ENDO_AUTOATTACH)) {
      SendMessageW(check, BM_SETCHECK, config.autoAttach ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    if (HWND status = settingsItem(IDC_SET_ENDO_STATUS)) {
      SetWindowTextW(status, endoscopeSummaryLine().c_str());
    }
    if (HWND install = settingsItem(IDC_SET_ENDO_INSTALL)) {
      EnableWindow(install, !g_endoscope->status().adbInstalled);
    }
  } else {
    if (HWND status = settingsItem(IDC_SET_ENDO_STATUS)) SetWindowTextW(status, L"内窥镜未初始化");
    if (HWND install = settingsItem(IDC_SET_ENDO_INSTALL)) EnableWindow(install, FALSE);
  }
  if (g_andon) {
    AndonConfig config = g_andon->config();
    if (HWND check = settingsItem(IDC_SET_ANDON_ENABLE)) {
      SendMessageW(check, BM_SETCHECK, config.enabled ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    if (HWND edit = settingsItem(IDC_SET_ANDON_URL)) SetWindowTextW(edit, utf8ToWide(config.apiUrl).c_str());
    if (HWND edit = settingsItem(IDC_SET_ANDON_POLL)) {
      SetWindowTextW(edit, std::to_wstring(config.pollSeconds).c_str());
    }
  }
  if (g_camera) {
    CameraConfig config = g_camera->config();
    if (HWND check = settingsItem(IDC_SET_CAMERA_ENABLE)) {
      SendMessageW(check, BM_SETCHECK, config.enabled ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    refreshCameraDeviceCombo();
    HWND mode = settingsItem(IDC_SET_CAMERA_MODE);
    int modeIndex = 1;
    for (int i = 0; i < 3; ++i) {
      if (kCameraModes[i][0] == config.width && kCameraModes[i][1] == config.height) modeIndex = i;
    }
    if (mode) SendMessageW(mode, CB_SETCURSEL, modeIndex, 0);
    if (HWND fps = settingsItem(IDC_SET_CAMERA_FPS)) SetWindowTextW(fps, std::to_wstring(config.fps).c_str());
    HWND exposureMode = settingsItem(IDC_SET_CAMERA_EXPOSURE_MODE);
    if (exposureMode) SendMessageW(exposureMode, CB_SETCURSEL, config.exposureMode == "manual" ? 1 : 0, 0);
    if (HWND exposure = settingsItem(IDC_SET_CAMERA_EXPOSURE)) {
      SetWindowTextW(exposure, std::to_wstring(config.exposure).c_str());
    }
    if (HWND wbLock = settingsItem(IDC_SET_CAMERA_WB_LOCK)) {
      SendMessageW(wbLock, BM_SETCHECK, config.lockWhiteBalance ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    if (HWND wb = settingsItem(IDC_SET_CAMERA_WB)) SetWindowTextW(wb, std::to_wstring(config.whiteBalance).c_str());
    if (HWND status = settingsItem(IDC_SET_CAMERA_STATUS)) SetWindowTextW(status, cameraSummaryLine().c_str());
  }
  if (g_barcode) {
    BarcodeConfig config = g_barcode->config();
    if (HWND check = settingsItem(IDC_SET_BARCODE_ENABLE)) {
      SendMessageW(check, BM_SETCHECK, config.enabled ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    refreshBarcodeDeviceCombo();
    if (HWND suffix = settingsItem(IDC_SET_BARCODE_SUFFIX)) {
      int index = config.suffix == "tab" ? 1 : (config.suffix == "none" ? 2 : 0);
      SendMessageW(suffix, CB_SETCURSEL, index, 0);
    }
    if (HWND edit = settingsItem(IDC_SET_BARCODE_MIN)) {
      SetWindowTextW(edit, std::to_wstring(config.minLength).c_str());
    }
    if (HWND edit = settingsItem(IDC_SET_BARCODE_MAX)) {
      SetWindowTextW(edit, std::to_wstring(config.maxLength).c_str());
    }
    if (HWND status = settingsItem(IDC_SET_BARCODE_STATUS)) {
      SetWindowTextW(status, barcodeSummaryLine().c_str());
    }
  }
  if (g_cmm) {
    CmmConfig config = g_cmm->config();
    if (HWND check = settingsItem(IDC_SET_CMM_ENABLE)) {
      SendMessageW(check, BM_SETCHECK, config.enabled ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    if (HWND transport = settingsItem(IDC_SET_CMM_TRANSPORT)) {
      int index = config.transport == "tcp-client" ? 1 : (config.transport == "serial" ? 2 : (config.transport == "file" ? 3 : 0));
      SendMessageW(transport, CB_SETCURSEL, index, 0);
    }
    refreshCmmSerialCombo();
    refreshCmmBaudCombo(config.baud);
    if (HWND edit = settingsItem(IDC_SET_CMM_HOST)) SetWindowTextW(edit, utf8ToWide(config.host).c_str());
    if (HWND edit = settingsItem(IDC_SET_CMM_PORT)) SetWindowTextW(edit, std::to_wstring(config.port).c_str());
    if (HWND edit = settingsItem(IDC_SET_CMM_FILE)) SetWindowTextW(edit, utf8ToWide(config.filePath).c_str());
    if (HWND format = settingsItem(IDC_SET_CMM_FORMAT)) {
      int index = config.format == "csv" ? 1 : (config.format == "json" ? 2 : 0);
      SendMessageW(format, CB_SETCURSEL, index, 0);
    }
    if (HWND edit = settingsItem(IDC_SET_CMM_MAPPING)) SetWindowTextW(edit, utf8ToWide(config.mapping).c_str());
    if (HWND edit = settingsItem(IDC_SET_CMM_SCALE)) {
      wchar_t buffer[64];
      swprintf_s(buffer, L"%g", config.scale);
      SetWindowTextW(edit, buffer);
    }
    if (HWND edit = settingsItem(IDC_SET_CMM_TRIGGER)) SetWindowTextW(edit, utf8ToWide(config.trigger).c_str());
    if (HWND check = settingsItem(IDC_SET_CMM_AUTOATTACH)) {
      SendMessageW(check, BM_SETCHECK, config.autoAttach ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    if (HWND statusItem = settingsItem(IDC_SET_CMM_STATUS)) SetWindowTextW(statusItem, cmmSummaryLine().c_str());
    refreshCmmUi();
    updateCmmTransportState();
  }
  if (g_deflection) {
    DeflectionConfig config = g_deflection->config();
    if (HWND check = settingsItem(IDC_SET_DEFLECTION_ENABLE)) {
      SendMessageW(check, BM_SETCHECK, config.enabled ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    if (HWND edit = settingsItem(IDC_SET_DEFLECTION_HOST)) SetWindowTextW(edit, utf8ToWide(config.host).c_str());
    if (HWND edit = settingsItem(IDC_SET_DEFLECTION_PORT)) SetWindowTextW(edit, std::to_wstring(config.port).c_str());
    if (HWND edit = settingsItem(IDC_SET_DEFLECTION_UNIT)) SetWindowTextW(edit, std::to_wstring(config.unitId).c_str());
    if (HWND combo = settingsItem(IDC_SET_DEFLECTION_FUNCTION)) {
      SendMessageW(combo, CB_SETCURSEL, config.function == 4 ? 1 : 0, 0);
    }
    if (HWND edit = settingsItem(IDC_SET_DEFLECTION_START)) {
      SetWindowTextW(edit, std::to_wstring(config.startRegister).c_str());
    }
    if (HWND edit = settingsItem(IDC_SET_DEFLECTION_COUNT)) {
      SetWindowTextW(edit, std::to_wstring(config.registerCount).c_str());
    }
    if (HWND combo = settingsItem(IDC_SET_DEFLECTION_DATATYPE)) {
      const wchar_t* types[5] = {L"int16", L"uint16", L"int32", L"uint32", L"float32"};
      int index = 4;
      for (int i = 0; i < 5; ++i) {
        if (config.dataType == wideToUtf8(types[i])) index = i;
      }
      SendMessageW(combo, CB_SETCURSEL, index, 0);
    }
    if (HWND combo = settingsItem(IDC_SET_DEFLECTION_BYTEORDER)) {
      int index = 0;
      if (config.byteOrder == "CDAB") index = 1;
      else if (config.byteOrder == "BADC") index = 2;
      else if (config.byteOrder == "DCBA") index = 3;
      SendMessageW(combo, CB_SETCURSEL, index, 0);
    }
    if (HWND edit = settingsItem(IDC_SET_DEFLECTION_SCALE)) {
      wchar_t buffer[64];
      swprintf_s(buffer, L"%g", config.scale);
      SetWindowTextW(edit, buffer);
    }
    if (HWND edit = settingsItem(IDC_SET_DEFLECTION_MAPPING)) {
      SetWindowTextW(edit, utf8ToWide(config.mapping).c_str());
    }
    if (HWND edit = settingsItem(IDC_SET_DEFLECTION_POLL)) SetWindowTextW(edit, std::to_wstring(config.pollMs).c_str());
    if (HWND edit = settingsItem(IDC_SET_DEFLECTION_TIMEOUT)) {
      SetWindowTextW(edit, std::to_wstring(config.timeoutMs).c_str());
    }
    if (HWND check = settingsItem(IDC_SET_DEFLECTION_AUTOATTACH)) {
      SendMessageW(check, BM_SETCHECK, config.autoAttach ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    refreshDeflectionUi();
  }
  refreshAndonUi();
  if (HWND status = settingsItem(IDC_SET_STATUS)) SetWindowTextW(status, L"");
}
constexpr wchar_t kSettingsPageClass[] = L"MeasurementAdapterSettingsPage";

LRESULT CALLBACK settingsPageProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_COMMAND: {
      HWND parent = GetParent(hwnd);
      if (parent) return SendMessageW(parent, WM_COMMAND, wParam, lParam);
      break;
    }
    case WM_CTLCOLORSTATIC: {
      HDC dc = reinterpret_cast<HDC>(wParam);
      SetBkMode(dc, TRANSPARENT);
      if (GetDlgCtrlID(reinterpret_cast<HWND>(lParam)) == IDC_SET_ANDON_SWATCH) SetTextColor(dc, g_andonColor);
      return reinterpret_cast<LRESULT>(GetSysColorBrush(COLOR_BTNFACE));
    }
    case WM_CTLCOLORBTN:
      SetBkMode(reinterpret_cast<HDC>(wParam), TRANSPARENT);
      return reinterpret_cast<LRESULT>(GetSysColorBrush(COLOR_BTNFACE));
    case WM_ERASEBKGND: {
      RECT rc{};
      GetClientRect(hwnd, &rc);
      FillRect(reinterpret_cast<HDC>(wParam), &rc, GetSysColorBrush(COLOR_BTNFACE));
      return 1;
    }
    default:
      break;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

void buildGeneralPage(HWND page) {
  RECT client{};
  GetClientRect(page, &client);
  int width = client.right - client.left;
  int y = dp(4);
  int labelH = dp(20);
  int editH = dp(28);
  int gap = dp(8);
  int checkH = dp(26);
  addChild(page, L"STATIC", L"回调地址", 0, SS_LEFT, 0, 0, y, width, labelH);
  y += labelH + dp(2);
  HWND url = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_URL, 0, y, width, editH);
  SendMessageW(url, EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(L"http://server/api/measurement/result"));
  y += editH + gap + dp(6);
  addChild(page, L"STATIC", L"处理 API 的模式", 0, SS_LEFT, 0, 0, y, width, labelH);
  y += labelH + dp(2);
  addChild(page, L"BUTTON", L"覆盖模式（只保留最近一个任务，其余丢弃）", 0,
           BS_AUTORADIOBUTTON | BS_MULTILINE | WS_GROUP | WS_TABSTOP, IDC_SET_OVERWRITE, 0, y, width, dp(34));
  y += dp(36);
  addChild(page, L"BUTTON", L"队列模式（多个任务排队，可选择先处理哪一个，也可强制关闭）", 0,
           BS_AUTORADIOBUTTON | BS_MULTILINE | WS_TABSTOP, IDC_SET_QUEUE, 0, y, width, dp(34));
  y += dp(36) + dp(4);
  addChild(page, L"BUTTON", L"启用开发模拟采集", 0, BS_AUTOCHECKBOX | WS_GROUP | WS_TABSTOP, IDC_SET_MOCK, 0, y, width,
           checkH);
  y += checkH + dp(2);
  addChild(page, L"BUTTON", L"开机自启动", 0, BS_AUTOCHECKBOX | WS_TABSTOP, IDC_SET_STARTUP, 0, y, width, checkH);
  y += checkH + gap + dp(4);
  addChild(page, L"STATIC", L"日志文件地址", 0, SS_LEFT, 0, 0, y, width, labelH);
  y += labelH + dp(2);
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_LOG, 0, y, width, editH);
  y += editH + gap;
  addChild(page, L"BUTTON", L"定位到日志文件", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_LOCATE, 0, y, dp(140), dp(30));
}

void buildDevicePage(HWND page) {
  RECT client{};
  GetClientRect(page, &client);
  int width = client.right - client.left;
  int y = dp(6);
  addChild(page, L"STATIC",
           L"扫描本机已接入的 COM 口、USB 转串口和原生 USB 设备。\r\n"
           L"串口和 USB 转串口标记为允许采集，协议是 Modbus RTU，可按原始字节收发。\r\n"
           L"原生 USB 只列出，不做寄存器解析。",
           0, SS_LEFT, 0, 0, y, width, dp(72));
  y += dp(76);
  addChild(page, L"BUTTON", L"打开设备检测", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_DEVICE, 0, y, dp(150), dp(32));
  y += dp(42);
  addChild(page, L"STATIC",
           L"安灯设备通过 USB 转串口接入本机时，也会出现在设备检测列表里。\r\n"
           L"如果列表里没有它，请先检查 USB 转串口驱动是否安装。",
           0, SS_LEFT, 0, 0, y, width, dp(52));
}

void buildEndoscopePage(HWND page) {
  RECT client{};
  GetClientRect(page, &client);
  int width = client.right - client.left;
  int gap = dp(8);
  int y = dp(4);
  addChild(page, L"BUTTON", L"启用内窥镜采集监听", 0, BS_AUTOCHECKBOX | WS_TABSTOP, IDC_SET_ENDO_ENABLE, 0, y, width,
           dp(24));
  y += dp(28);
  addChild(page, L"STATIC", L"", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_SET_ENDO_STATUS, 0, y, width, dp(20));
  y += dp(24);
  int half = (width - gap) / 2;
  addChild(page, L"BUTTON", L"检测 ADB", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ENDO_DETECT, 0, y, half, dp(28));
  addChild(page, L"BUTTON", L"安装 ADB", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ENDO_INSTALL, half + gap, y,
           width - half - gap, dp(28));
  y += dp(32) + dp(4);
  addChild(page, L"BUTTON", L"自动下载新截图", 0, BS_AUTOCHECKBOX | WS_TABSTOP, IDC_SET_ENDO_AUTOPULL, 0, y, half,
           dp(24));
  addChild(page, L"BUTTON", L"自动填入内窥图像", 0, BS_AUTOCHECKBOX | WS_TABSTOP, IDC_SET_ENDO_AUTOATTACH, half + gap, y,
           width - half - gap, dp(24));
  y += dp(32);
  addChild(page, L"BUTTON", L"内窥镜测试…", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ENDO_TEST, 0, y, dp(140), dp(28));
  addChild(page, L"BUTTON", L"打开采集目录", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ENDO_OPEN, dp(148), y, dp(140),
           dp(28));
  y += dp(38);
  addChild(page, L"STATIC",
           L"设备用 USB 连接并开启 USB 调试；首次使用可点「安装 ADB」。\r\n"
           L"默认监听设备外置 SD 卡和内置存储 endoscope 目录。",
           0, SS_LEFT, 0, 0, y, width, dp(44));
}

std::wstring cameraSummaryLine() {
  if (!g_camera) return L"相机：未初始化";
  return utf8ToWide(g_camera->statusText());
}

void refreshCameraDeviceCombo() {
  HWND combo = settingsItem(IDC_SET_CAMERA_DEVICE);
  if (!combo || !g_camera) return;
  CameraConfig config = g_camera->config();
  std::vector<CameraDeviceInfo> devices = g_camera->devices();
  SendMessageW(combo, CB_RESETCONTENT, 0, 0);
  std::wstring wanted = utf8ToWide(config.device);
  int selected = 0;
  for (size_t i = 0; i < devices.size(); ++i) {
    std::wstring name = utf8ToWide(devices[i].name);
    int index = static_cast<int>(SendMessageW(combo, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(name.c_str())));
    if (index >= 0) SendMessageW(combo, CB_SETITEMDATA, index, static_cast<LPARAM>(i));
    if (!wanted.empty() && name == wanted) selected = static_cast<int>(i);
  }
  if (!devices.empty()) SendMessageW(combo, CB_SETCURSEL, selected, 0);
}

void buildCameraPage(HWND page) {
  RECT client{};
  GetClientRect(page, &client);
  int width = client.right - client.left;
  int gap = dp(8);
  int y = dp(4);

  addChild(page, L"BUTTON", L"启用 CCD 相机（预览与拍照）", 0, BS_AUTOCHECKBOX | WS_TABSTOP, IDC_SET_CAMERA_ENABLE, 0, y,
           width, dp(24));
  y += dp(30);

  addChild(page, L"STATIC", L"设备", 0, SS_LEFT, 0, 0, y + dp(4), dp(56), dp(20));
  int detectW = dp(96);
  addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP, IDC_SET_CAMERA_DEVICE,
           dp(52), y, width - dp(52) - detectW - gap, dp(200));
  addChild(page, L"BUTTON", L"重新检测", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_CAMERA_DETECT, width - detectW, y,
           detectW, dp(26));
  y += dp(34);

  addChild(page, L"STATIC", L"分辨率", 0, SS_LEFT, 0, 0, y + dp(4), dp(56), dp(20));
  HWND mode = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
                       IDC_SET_CAMERA_MODE, dp(52), y, dp(150), dp(140));
  const wchar_t* modeLabels[3] = {L"2592×1944（5MP）", L"1280×960", L"640×480"};
  for (int i = 0; i < 3; ++i) {
    int index = static_cast<int>(SendMessageW(mode, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(modeLabels[i])));
    if (index >= 0) SendMessageW(mode, CB_SETITEMDATA, index, static_cast<LPARAM>(i));
  }
  addChild(page, L"STATIC", L"帧率", 0, SS_LEFT, 0, dp(216), y + dp(4), dp(40), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_CAMERA_FPS, dp(256),
           y, dp(56), dp(24));
  addChild(page, L"STATIC", L"fps（1–30）", 0, SS_LEFT, 0, dp(320), y + dp(4), width - dp(320), dp(20));
  y += dp(34);

  addChild(page, L"STATIC", L"曝光", 0, SS_LEFT, 0, 0, y + dp(4), dp(56), dp(20));
  HWND exposureMode = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
                               IDC_SET_CAMERA_EXPOSURE_MODE, dp(52), y, dp(150), dp(120));
  SendMessageW(exposureMode, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"自动（软件测光）"));
  SendMessageW(exposureMode, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"手动"));
  addChild(page, L"STATIC", L"曝光值", 0, SS_LEFT, 0, dp(210), y + dp(4), dp(48), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_CAMERA_EXPOSURE, dp(258), y,
           dp(56), dp(24));
  addChild(page, L"STATIC", L"-11…-2，越小越暗", 0, SS_LEFT, 0, dp(322), y + dp(4), width - dp(322), dp(20));
  y += dp(34);

  addChild(page, L"BUTTON", L"固定色温", 0, BS_AUTOCHECKBOX | WS_TABSTOP, IDC_SET_CAMERA_WB_LOCK, 0, y, dp(120),
           dp(24));
  addChild(page, L"STATIC", L"色温", 0, SS_LEFT, 0, dp(126), y + dp(2), dp(40), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_CAMERA_WB, dp(168), y,
           dp(64), dp(24));
  addChild(page, L"STATIC", L"K（2800–6500）", 0, SS_LEFT, 0, dp(240), y + dp(2), width - dp(240), dp(20));
  y += dp(34);

  addChild(page, L"BUTTON", L"打开相机预览", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_CAMERA_PREVIEW, 0, y, dp(150),
           dp(30));
  y += dp(38);
  addChild(page, L"STATIC", L"", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_SET_CAMERA_STATUS, 0, y, width, dp(22));
  y += dp(26);
  addChild(page, L"STATIC",
           L"预览窗口实时显示相机画面，点「拍照」把当前画面存到 camera\\captures。\r\n"
           L"自动曝光按画面亮度测光，进入合适区间就不再调整，所以不会一亮一暗；场景变了点「重新测光」。\r\n"
           L"曝光和白平衡保存后重新打开预览生效，参数写进 config.json。",
           0, SS_LEFT, 0, 0, y, width, dp(92));
}

std::wstring barcodeSummaryLine() {
  if (!g_barcode) return L"条码枪：未初始化";
  return utf8ToWide(g_barcode->statusText());
}

void refreshBarcodeDeviceCombo() {
  HWND combo = settingsItem(IDC_SET_BARCODE_DEVICE);
  if (!combo || !g_barcode) return;
  std::vector<BarcodeDeviceInfo> devices = g_barcode->devices();
  SendMessageW(combo, CB_RESETCONTENT, 0, 0);
  int selected = -1;
  for (size_t i = 0; i < devices.size(); ++i) {
    std::wstring label = utf8ToWide(devices[i].name);
    if (!devices[i].id.empty()) label += L"  (" + utf8ToWide(devices[i].id) + L")";
    int index = static_cast<int>(SendMessageW(combo, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(label.c_str())));
    if (index >= 0) SendMessageW(combo, CB_SETITEMDATA, index, static_cast<LPARAM>(i));
    if (devices[i].selected) selected = static_cast<int>(i);
  }
  BarcodeConfig config = g_barcode->config();
  if (selected < 0 && !config.device.empty()) {
    std::wstring label = L"（未连接）" + utf8ToWide(config.device);
    int index = static_cast<int>(SendMessageW(combo, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(label.c_str())));
    if (index >= 0) {
      SendMessageW(combo, CB_SETITEMDATA, index, static_cast<LPARAM>(-1));
      selected = index;
    }
  }
  if (selected >= 0) SendMessageW(combo, CB_SETCURSEL, selected, 0);
}

void buildBarcodePage(HWND page) {
  RECT client{};
  GetClientRect(page, &client);
  int width = client.right - client.left;
  int gap = dp(8);
  int y = dp(4);

  addChild(page, L"BUTTON", L"启用条码扫描枪（USB HID 键盘）", 0, BS_AUTOCHECKBOX | WS_TABSTOP,
           IDC_SET_BARCODE_ENABLE, 0, y, width, dp(24));
  y += dp(30);
  addChild(page, L"STATIC", L"", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_SET_BARCODE_STATUS, 0, y, width, dp(20));
  y += dp(28);

  addChild(page, L"STATIC", L"设备", 0, SS_LEFT, 0, 0, y + dp(4), dp(48), dp(20));
  int detectW = dp(96);
  addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
           IDC_SET_BARCODE_DEVICE, dp(48), y, width - dp(48) - detectW - gap, dp(200));
  addChild(page, L"BUTTON", L"重新检测", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_BARCODE_DETECT, width - detectW, y,
           detectW, dp(26));
  y += dp(34);

  addChild(page, L"STATIC", L"结束符", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  HWND suffix = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
                         IDC_SET_BARCODE_SUFFIX, dp(64), y, width - dp(64), dp(140));
  SendMessageW(suffix, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"回车（Enter，扫描枪默认）"));
  SendMessageW(suffix, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"制表符（Tab）"));
  SendMessageW(suffix, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"无（停止输入 0.25 秒后自动完成）"));
  y += dp(36);

  addChild(page, L"STATIC", L"最短长度", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_BARCODE_MIN, dp(64), y,
           dp(56), dp(24));
  addChild(page, L"STATIC", L"最长长度", 0, SS_LEFT, 0, dp(136), y + dp(4), dp(64), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_BARCODE_MAX, dp(200),
           y, dp(56), dp(24));
  addChild(page, L"STATIC", L"个字符（1–512）", 0, SS_LEFT, 0, dp(264), y + dp(4), width - dp(264), dp(20));
  y += dp(38);

  addChild(page, L"STATIC",
           L"条码枪按 USB HID 键盘方式接入，扫描后自动写入当前条码采集任务，不需要手动输入。\r\n"
           L"设备下拉列出本机 USB HID 键盘；扫一次条码即可在上面的状态行看到最近条码。\r\n"
           L"扫描内容也会进入当前焦点窗口，扫描时建议让本程序保持在前台。",
           0, SS_LEFT, 0, 0, y, width, dp(76));
}

const int kCmmBauds[] = {1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200};

std::wstring cmmSummaryLine() {
  if (!g_cmm) return L"三坐标仪：未初始化";
  return utf8ToWide(g_cmm->statusText());
}

void refreshCmmUi() {
  if (HWND status = settingsItem(IDC_SET_CMM_STATUS)) SetWindowTextW(status, cmmSummaryLine().c_str());
  if (HWND last = settingsItem(IDC_SET_CMM_LAST)) {
    std::string raw;
    if (g_cmm) {
      nlohmann::json statusJson = g_cmm->statusJson();
      if (statusJson.contains("lastFrame") && statusJson["lastFrame"].is_string()) {
        raw = statusJson["lastFrame"].get<std::string>();
      }
    }
    SetWindowTextW(last, (L"最近收到：" + utf8ToWide(raw)).c_str());
  }
}

std::wstring deflectionSummaryLine() {
  if (!g_deflection) return L"挠度仪：未初始化";
  return utf8ToWide(g_deflection->statusText());
}

std::wstring deflectionLastLine() {
  if (!g_deflection) return L"最近读取：挠度仪未初始化";
  nlohmann::json status = g_deflection->statusJson(1);
  std::string registers = status.value("lastRegisterText", std::string());
  if (registers.empty()) return L"最近读取：还没有读到数据";
  std::wstring text = L"最近读取：寄存器 " + utf8ToWide(registers);
  if (status.contains("lastValues") && status["lastValues"].is_object() && !status["lastValues"].empty()) {
    std::wstring values;
    for (auto it = status["lastValues"].begin(); it != status["lastValues"].end(); ++it) {
      if (!values.empty()) values += L"，";
      values += utf8ToWide(it.key()) + L"=";
      double number = it.value().is_number() ? it.value().get<double>() : 0;
      wchar_t buffer[64];
      swprintf_s(buffer, L"%g", number);
      values += buffer;
    }
    text += L" → " + values;
  }
  return text;
}

void refreshDeflectionUi() {
  if (HWND status = settingsItem(IDC_SET_DEFLECTION_STATUS)) SetWindowTextW(status, deflectionSummaryLine().c_str());
  if (HWND last = settingsItem(IDC_SET_DEFLECTION_LAST)) SetWindowTextW(last, deflectionLastLine().c_str());
}

void refreshCmmSerialCombo() {
  HWND combo = settingsItem(IDC_SET_CMM_SERIAL);
  if (!combo) return;
  CmmConfig config = g_cmm ? g_cmm->config() : CmmConfig{};
  std::wstring wanted = utf8ToWide(config.serialPort);
  SendMessageW(combo, CB_RESETCONTENT, 0, 0);
  std::vector<std::string> ports = andonDeviceInfo().ports;
  if (!config.serialPort.empty() &&
      std::find(ports.begin(), ports.end(), config.serialPort) == ports.end()) {
    ports.push_back(config.serialPort);
  }
  for (const auto& port : ports) {
    std::wstring label = utf8ToWide(port);
    SendMessageW(combo, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(label.c_str()));
  }
  SetWindowTextW(combo, wanted.c_str());
}

void refreshCmmBaudCombo(int baud) {
  HWND combo = settingsItem(IDC_SET_CMM_BAUD);
  if (!combo) return;
  SendMessageW(combo, CB_RESETCONTENT, 0, 0);
  int selected = -1;
  for (int value : kCmmBauds) {
    std::wstring label = std::to_wstring(value);
    int index = static_cast<int>(SendMessageW(combo, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(label.c_str())));
    if (index >= 0) SendMessageW(combo, CB_SETITEMDATA, index, static_cast<LPARAM>(value));
    if (value == baud) selected = index;
  }
  if (selected < 0) {
    std::wstring label = std::to_wstring(baud);
    selected = static_cast<int>(SendMessageW(combo, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(label.c_str())));
    if (selected >= 0) SendMessageW(combo, CB_SETITEMDATA, selected, static_cast<LPARAM>(baud));
  }
  SendMessageW(combo, CB_SETCURSEL, selected, 0);
}

void updateCmmTransportState() {
  HWND transport = settingsItem(IDC_SET_CMM_TRANSPORT);
  if (!transport) return;
  int index = static_cast<int>(SendMessageW(transport, CB_GETCURSEL, 0, 0));
  bool serial = index == 2;
  bool file = index == 3;
  bool network = index == 0 || index == 1;
  for (int id : {IDC_SET_CMM_SERIAL, IDC_SET_CMM_BAUD, IDC_SET_CMM_DETECT}) {
    if (HWND item = settingsItem(id)) EnableWindow(item, serial ? TRUE : FALSE);
  }
  for (int id : {IDC_SET_CMM_HOST, IDC_SET_CMM_PORT}) {
    if (HWND item = settingsItem(id)) EnableWindow(item, network ? TRUE : FALSE);
  }
  if (HWND item = settingsItem(IDC_SET_CMM_FILE)) EnableWindow(item, file ? TRUE : FALSE);
}

void buildCmmPage(HWND page) {
  RECT client{};
  GetClientRect(page, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  int y = dp(4);

  addChild(page, L"BUTTON", L"启用三坐标仪采集（基恩士 XM 等手持式探针三坐标）", 0, BS_AUTOCHECKBOX | WS_TABSTOP,
           IDC_SET_CMM_ENABLE, 0, y, width, dp(24));
  y += dp(30);

  addChild(page, L"STATIC", L"连接方式", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  HWND transport = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
                            IDC_SET_CMM_TRANSPORT, dp(68), y, width - dp(68), dp(200));
  SendMessageW(transport, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"网络：本机监听端口（三坐标软件发过来）"));
  SendMessageW(transport, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"网络：连接设备地址（本机去连）"));
  SendMessageW(transport, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"串口（RS-232C / USB 转串口）"));
  SendMessageW(transport, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"结果文件（三坐标软件自动保存的 CSV/文本）"));
  y += dp(34);

  addChild(page, L"STATIC", L"串口", 0, SS_LEFT, 0, 0, y + dp(4), dp(36), dp(20));
  HWND serial = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWN | WS_VSCROLL | WS_TABSTOP,
                         IDC_SET_CMM_SERIAL, dp(38), y, dp(108), dp(200));
  (void)serial;
  addChild(page, L"STATIC", L"波特率", 0, SS_LEFT, 0, dp(154), y + dp(4), dp(44), dp(20));
  HWND baud = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
                       IDC_SET_CMM_BAUD, dp(200), y, dp(96), dp(160));
  (void)baud;
  int detectW = dp(88);
  addChild(page, L"BUTTON", L"重新检测", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_CMM_DETECT,
           width - detectW, y, detectW, dp(26));
  y += dp(34);

  addChild(page, L"STATIC", L"主机", 0, SS_LEFT, 0, 0, y + dp(4), dp(36), dp(20));
  HWND host = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_CMM_HOST, dp(38), y,
                       dp(150), dp(24));
  SendMessageW(host, EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(L"192.168.1.10"));
  addChild(page, L"STATIC", L"端口", 0, SS_LEFT, 0, dp(196), y + dp(4), dp(36), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_CMM_PORT, dp(234), y,
           dp(64), dp(24));
  y += dp(34);

  addChild(page, L"STATIC", L"结果文件", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  HWND file = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_CMM_FILE, dp(68), y,
                       width - dp(68), dp(24));
  SendMessageW(file, EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(L"D:\\CMM\\results.csv"));
  y += dp(34);

  addChild(page, L"STATIC", L"数据格式", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  HWND dataFormat = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
                             IDC_SET_CMM_FORMAT, dp(68), y, dp(196), dp(140));
  SendMessageW(dataFormat, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"键值对（D=50.001、R:0.008）"));
  SendMessageW(dataFormat, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"CSV（逗号/分号/制表符）"));
  SendMessageW(dataFormat, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"JSON"));
  addChild(page, L"STATIC", L"单位换算", 0, SS_LEFT, 0, dp(272), y + dp(4), dp(60), dp(20));
  HWND scale = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_CMM_SCALE, dp(336),
                        y, dp(64), dp(24));
  SendMessageW(scale, EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(L"1"));
  y += dp(34);

  addChild(page, L"STATIC", L"字段映射", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  HWND mapping = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_CMM_MAPPING,
                          dp(68), y, width - dp(68), dp(24));
  SendMessageW(mapping, EM_SETCUEBANNER, TRUE,
               reinterpret_cast<LPARAM>(L"inner_diameter=D;roundness=R;cylindricity=C"));
  y += dp(34);

  addChild(page, L"STATIC", L"触发指令", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  HWND trigger = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_CMM_TRIGGER,
                          dp(68), y, width - dp(68), dp(24));
  SendMessageW(trigger, EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(L"可留空；换行写 \\r\\n"));
  y += dp(34);

  addChild(page, L"BUTTON", L"收到结果后自动填入当前三坐标任务", 0, BS_AUTOCHECKBOX | WS_TABSTOP,
           IDC_SET_CMM_AUTOATTACH, 0, y, width, dp(24));
  y += dp(30);

  addChild(page, L"STATIC", L"", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_SET_CMM_STATUS, 0, y, width, dp(20));
  y += dp(22);
  addChild(page, L"STATIC", L"最近收到：", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_SET_CMM_LAST, 0, y, width, dp(20));
  y += dp(24);
  int noteH = std::max(dp(54), height - y - dp(4));
  addChild(page, L"STATIC",
           L"设备把每次测量结果按行发过来（以回车/换行结尾），程序按「字段映射」解析成内径、圆度、圆柱度等采集项。\r\n"
           L"映射写法：采集项=报文里的字段，多条用 ; 隔开；字段写纯数字表示第几个数值。\r\n"
           L"先测量后建任务时，面板上点「采用最近一次」补填；日志只记事件，不记测量值。",
           0, SS_LEFT, 0, 0, y, width, noteH);
}

void buildDeflectionPage(HWND page) {
  RECT client{};
  GetClientRect(page, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  int y = dp(4);

  addChild(page, L"BUTTON", L"启用挠度仪采集（网线接入，Modbus TCP）", 0, BS_AUTOCHECKBOX | WS_TABSTOP,
           IDC_SET_DEFLECTION_ENABLE, 0, y, width, dp(24));
  y += dp(30);

  addChild(page, L"STATIC", L"仪表地址", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  HWND host = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_DEFLECTION_HOST,
                       dp(68), y, dp(140), dp(24));
  SendMessageW(host, EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(L"192.168.1.100"));
  addChild(page, L"STATIC", L"端口", 0, SS_LEFT, 0, dp(218), y + dp(4), dp(36), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_DEFLECTION_PORT,
           dp(256), y, dp(60), dp(24));
  y += dp(34);

  addChild(page, L"STATIC", L"从站", 0, SS_LEFT, 0, 0, y + dp(4), dp(36), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_DEFLECTION_UNIT,
           dp(38), y, dp(56), dp(24));
  addChild(page, L"STATIC", L"功能码", 0, SS_LEFT, 0, dp(108), y + dp(4), dp(56), dp(20));
  HWND function = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
                           IDC_SET_DEFLECTION_FUNCTION, dp(166), y, dp(196), dp(120));
  SendMessageW(function, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"03 读保持寄存器"));
  SendMessageW(function, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"04 读输入寄存器"));
  y += dp(34);

  addChild(page, L"STATIC", L"起始寄存器", 0, SS_LEFT, 0, 0, y + dp(4), dp(76), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_DEFLECTION_START, dp(78), y,
           dp(64), dp(24));
  addChild(page, L"STATIC", L"数量", 0, SS_LEFT, 0, dp(150), y + dp(4), dp(36), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_DEFLECTION_COUNT,
           dp(188), y, dp(56), dp(24));
  addChild(page, L"STATIC", L"数据类型", 0, SS_LEFT, 0, dp(252), y + dp(4), dp(64), dp(20));
  HWND dataType = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
                           IDC_SET_DEFLECTION_DATATYPE, dp(318), y, dp(110), dp(160));
  for (const wchar_t* item : {L"int16", L"uint16", L"int32", L"uint32", L"float32"}) {
    SendMessageW(dataType, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(item));
  }
  y += dp(34);

  addChild(page, L"STATIC", L"字节序", 0, SS_LEFT, 0, 0, y + dp(4), dp(48), dp(20));
  HWND byteOrder = addChild(page, L"COMBOBOX", L"", WS_EX_CLIENTEDGE, CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
                            IDC_SET_DEFLECTION_BYTEORDER, dp(50), y, dp(96), dp(120));
  for (const wchar_t* item : {L"ABCD", L"CDAB", L"BADC", L"DCBA"}) {
    SendMessageW(byteOrder, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(item));
  }
  addChild(page, L"STATIC", L"单位换算", 0, SS_LEFT, 0, dp(158), y + dp(4), dp(64), dp(20));
  HWND scale = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_DEFLECTION_SCALE,
                        dp(224), y, dp(56), dp(24));
  SendMessageW(scale, EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(L"1"));
  addChild(page, L"STATIC", L"轮询", 0, SS_LEFT, 0, dp(292), y + dp(4), dp(36), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_DEFLECTION_POLL,
           dp(330), y, dp(56), dp(24));
  addChild(page, L"STATIC", L"毫秒", 0, SS_LEFT, 0, dp(392), y + dp(4), dp(36), dp(20));
  y += dp(34);

  addChild(page, L"STATIC", L"应答超时", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_DEFLECTION_TIMEOUT,
           dp(68), y, dp(56), dp(24));
  addChild(page, L"STATIC", L"毫秒", 0, SS_LEFT, 0, dp(128), y + dp(4), dp(36), dp(20));
  addChild(page, L"BUTTON", L"自动填入当前挠度任务", 0, BS_AUTOCHECKBOX | WS_TABSTOP, IDC_SET_DEFLECTION_AUTOATTACH,
           dp(172), y, width - dp(172), dp(24));
  y += dp(34);

  addChild(page, L"STATIC", L"字段映射", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  HWND mapping = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP,
                          IDC_SET_DEFLECTION_MAPPING, dp(68), y, width - dp(68), dp(24));
  SendMessageW(mapping, EM_SETCUEBANNER, TRUE,
               reinterpret_cast<LPARAM>(L"span=0;deflection=2:float32;residual_deflection=4:float32"));
  y += dp(26);
  addChild(page, L"STATIC", L"采集项=偏移[:类型]，多条用 ; 分开；类型省略时用上面的数据类型。", 0, SS_LEFT, 0,
           dp(68), y, width - dp(68), dp(20));
  y += dp(30);

  addChild(page, L"STATIC", L"", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_SET_DEFLECTION_STATUS, 0, y, width, dp(20));
  y += dp(22);
  addChild(page, L"STATIC", L"最近读取：", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_SET_DEFLECTION_LAST, 0, y, width, dp(20));
  y += dp(26);

  int buttonW = dp(150);
  addChild(page, L"BUTTON", L"测试连接", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_DEFLECTION_TEST_CONNECT, 0, y, dp(100),
           dp(30));
  addChild(page, L"BUTTON", L"打开挠度仪测试…", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_DEFLECTION_TEST_WINDOW,
           dp(108), y, buttonW, dp(30));
  y += dp(38);

  int noteH = std::max(dp(54), height - y - dp(4));
  addChild(page, L"STATIC",
           L"挠度仪作为 Modbus TCP 从站，程序按「轮询」间隔读寄存器，按字段映射换算后自动填入当前挠度任务。\r\n"
           L"仪表返回 µm 时把单位换算填 0.001；32 位值按仪表手册选字节序（ABCD / CDAB / BADC / DCBA）。\r\n"
           L"调试时点「测试连接」或打开测试窗口，可看到原始寄存器值和解析结果；日志只记事件，不记测量值。",
           0, SS_LEFT, 0, 0, y, width, noteH);
}

void buildSimulatedPage(HWND page) {
  RECT client{};
  GetClientRect(page, &client);
  int width = client.right - client.left;
  int y = dp(4);
  addChild(page, L"STATIC",
           L"点下面的按钮直接在本机创建一条采集任务，不需要服务端下发，也不要求已配置回调地址。\r\n"
           L"任务号以 SIM- 开头，测量目标里会标出「模拟采集任务」。",
           0, SS_LEFT, 0, 0, y, width, dp(56));
  y += dp(62);

  struct SimButton {
    const wchar_t* label;
    int id;
  };
  const SimButton buttons[] = {
      {L"创建内窥镜采集任务", IDC_SET_SIM_ENDO},
      {L"创建三坐标测量仪采集任务", IDC_SET_SIM_CMM},
      {L"创建挠度测量仪采集任务", IDC_SET_SIM_DEFLECTION},
      {L"创建相机采集任务", IDC_SET_SIM_CAMERA},
      {L"创建条码采集任务", IDC_SET_SIM_BARCODE},
  };
  for (const auto& button : buttons) {
    addChild(page, L"BUTTON", button.label, 0, BS_PUSHBUTTON | WS_TABSTOP, button.id, 0, y, width, dp(32));
    y += dp(40);
  }

  addChild(page, L"STATIC", L"", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_SET_SIM_STATUS, 0, y, width, dp(24));
  y += dp(30);
  addChild(page, L"STATIC",
           L"任务按当前处理模式加入：覆盖模式会替换尚未提交的任务，队列模式会保留。\r\n"
           L"模拟任务不校验回调地址；提交时仍按当前回调地址发送。",
           0, SS_LEFT, 0, 0, y, width, dp(48));
}

void createSimulatedTaskFromSettings(const char* deviceType, const wchar_t* label) {
  if (!g_tasks) return;
  std::string taskId;
  std::string message;
  bool ok = g_tasks->createSimulatedTask(deviceType, taskId, message);
  HWND status = settingsItem(IDC_SET_SIM_STATUS);
  if (status) {
    std::wstring text = ok ? (std::wstring(L"已创建") + label + L"采集任务：" + utf8ToWide(taskId))
                           : (L"创建失败：" + utf8ToWide(message));
    SetWindowTextW(status, text.c_str());
  }
  if (ok) layoutPanel();
}

void buildAndonPage(HWND page) {
  RECT client{};
  GetClientRect(page, &client);
  int width = client.right - client.left;
  int y = dp(4);
  addChild(page, L"BUTTON", L"启用安灯信息通讯（定时轮询服务器）", 0, BS_AUTOCHECKBOX | WS_TABSTOP,
           IDC_SET_ANDON_ENABLE, 0, y, width, dp(26));
  y += dp(32);
  addChild(page, L"STATIC", L"安灯查询 API 地址", 0, SS_LEFT, 0, 0, y, width, dp(20));
  y += dp(22);
  HWND url = addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_ANDON_URL, 0, y,
                      width, dp(28));
  SendMessageW(url, EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(L"http://server/api/andon/status"));
  y += dp(28) + dp(10);

  addChild(page, L"STATIC", L"轮询间隔", 0, SS_LEFT, 0, 0, y + dp(4), dp(64), dp(20));
  addChild(page, L"EDIT", L"", WS_EX_CLIENTEDGE, ES_NUMBER | ES_AUTOHSCROLL | WS_TABSTOP, IDC_SET_ANDON_POLL, dp(66), y,
           dp(64), dp(26));
  addChild(page, L"STATIC", L"秒（2–3600，建议 5 秒）", 0, SS_LEFT, 0, dp(140), y + dp(4), width - dp(140), dp(20));
  y += dp(26) + dp(12);

  int groupH = dp(116);
  addChild(page, L"BUTTON", L"当前状态", 0, BS_GROUPBOX, 0, 0, y, width, groupH);
  addChild(page, L"STATIC", L"○ 未知", 0, SS_LEFT | SS_CENTERIMAGE, IDC_SET_ANDON_SWATCH, dp(10), y + dp(22), dp(84),
           dp(24));
  addChild(page, L"STATIC", L"", 0, SS_LEFT, IDC_SET_ANDON_STATE, dp(100), y + dp(22), width - dp(110), dp(84));
  y += groupH + dp(8);

  addChild(page, L"BUTTON", L"立即查询", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ANDON_NOW, 0, y, dp(110), dp(28));
  addChild(page, L"STATIC", L"保存后按间隔自动查询；点「立即查询」只查一次。", 0, SS_LEFT, 0, dp(120), y + dp(5),
           width - dp(120), dp(18));
  y += dp(28) + dp(12);

  int deviceH = dp(156);
  addChild(page, L"BUTTON", L"安灯设备", 0, BS_GROUPBOX, 0, 0, y, width, deviceH);
  addChild(page, L"STATIC", L"", 0, SS_LEFT, IDC_SET_ANDON_DEVICE, dp(10), y + dp(20), width - dp(20), dp(52));
  int buttonY = y + dp(78);
  int buttonGap = dp(6);
  int buttonW = (width - dp(20) - buttonGap * 4) / 5;
  addChild(page, L"BUTTON", L"重新检测", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ANDON_DETECT, dp(10), buttonY, buttonW,
           dp(28));
  addChild(page, L"BUTTON", L"测试绿灯", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ANDON_GREEN,
           dp(10) + (buttonW + buttonGap), buttonY, buttonW, dp(28));
  addChild(page, L"BUTTON", L"测试黄灯", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ANDON_YELLOW,
           dp(10) + (buttonW + buttonGap) * 2, buttonY, buttonW, dp(28));
  addChild(page, L"BUTTON", L"测试红灯", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ANDON_RED,
           dp(10) + (buttonW + buttonGap) * 3, buttonY, buttonW, dp(28));
  addChild(page, L"BUTTON", L"熄灭", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_ANDON_OFF,
           dp(10) + (buttonW + buttonGap) * 4, buttonY, width - dp(10) - (buttonW + buttonGap) * 4 - dp(10), dp(28));
  addChild(page, L"STATIC", L"串口就绪后，点绿、黄、红可直接测试继电器。", 0, SS_LEFT, 0, dp(10), buttonY + dp(34),
           width - dp(20), dp(20));
  for (int id : {IDC_SET_ANDON_GREEN, IDC_SET_ANDON_YELLOW, IDC_SET_ANDON_RED, IDC_SET_ANDON_OFF}) {
    EnableWindow(GetDlgItem(page, id), FALSE);
  }
}

void showSettingsTab(int index) {
  if (index < 0 || index > 8) return;
  for (int i = 0; i < 9; ++i) {
    if (g_settingsPages[i]) ShowWindow(g_settingsPages[i], i == index ? SW_SHOW : SW_HIDE);
  }
  if (g_settingsTab) TabCtrl_SetCurSel(g_settingsTab, index);
}

void buildSettings(HWND hwnd) {
  RECT client{};
  GetClientRect(hwnd, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  int margin = dp(12);
  int footerH = dp(68);
  int tabH = std::max(dp(360), height - margin - footerH - margin);

  g_settingsTab = CreateWindowExW(0, WC_TABCONTROLW, L"", WS_CHILD | WS_VISIBLE | WS_TABSTOP | TCS_FOCUSNEVER, margin,
                                  margin, width - margin * 2, tabH, hwnd,
                                  reinterpret_cast<HMENU>(static_cast<INT_PTR>(IDC_SET_TAB)), g_inst, nullptr);
  if (!g_settingsTab) return;
  SendMessageW(g_settingsTab, WM_SETFONT, reinterpret_cast<WPARAM>(g_font), TRUE);

  const wchar_t* titles[9] = {L"通用", L"串口设备", L"内窥镜", L"安灯", L"相机", L"条码", L"三坐标仪",
                              L"挠度仪", L"模拟采集任务"};
  for (int i = 0; i < 9; ++i) {
    TCITEMW item{};
    item.mask = TCIF_TEXT;
    item.pszText = const_cast<wchar_t*>(titles[i]);
    TabCtrl_InsertItem(g_settingsTab, i, &item);
  }

  RECT pageRc{};
  GetClientRect(g_settingsTab, &pageRc);
  TabCtrl_AdjustRect(g_settingsTab, FALSE, &pageRc);
  RECT tabRc{};
  GetWindowRect(g_settingsTab, &tabRc);
  MapWindowPoints(HWND_DESKTOP, hwnd, reinterpret_cast<POINT*>(&tabRc), 2);
  OffsetRect(&pageRc, tabRc.left, tabRc.top);

  int pageW = pageRc.right - pageRc.left;
  int pageH = pageRc.bottom - pageRc.top;
  for (int i = 0; i < 9; ++i) {
    g_settingsPages[i] = CreateWindowExW(0, kSettingsPageClass, L"", WS_CHILD | WS_CLIPCHILDREN, pageRc.left,
                                         pageRc.top, pageW, pageH, hwnd, nullptr, g_inst, nullptr);
    if (!g_settingsPages[i]) continue;
    switch (i) {
      case 0:
        buildGeneralPage(g_settingsPages[i]);
        break;
      case 1:
        buildDevicePage(g_settingsPages[i]);
        break;
      case 2:
        buildEndoscopePage(g_settingsPages[i]);
        break;
      case 3:
        buildAndonPage(g_settingsPages[i]);
        break;
      case 4:
        buildCameraPage(g_settingsPages[i]);
        break;
      case 5:
        buildBarcodePage(g_settingsPages[i]);
        break;
      case 6:
        buildCmmPage(g_settingsPages[i]);
        break;
      case 7:
        buildDeflectionPage(g_settingsPages[i]);
        break;
      default:
        buildSimulatedPage(g_settingsPages[i]);
        break;
    }
  }
  showSettingsTab(0);

  int footerTop = tabRc.bottom + dp(8);
  addChild(hwnd, L"STATIC", L"", 0, SS_LEFT, IDC_SET_STATUS, margin, footerTop, width - margin * 2, dp(20));
  int half = (width - margin * 2 - dp(8)) / 2;
  int buttonY = footerTop + dp(26);
  addChild(hwnd, L"BUTTON", L"保存", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_SAVE, margin, buttonY, half, dp(32));
  addChild(hwnd, L"BUTTON", L"关闭", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SET_CLOSE, margin + half + dp(8), buttonY,
           width - margin * 2 - half - dp(8), dp(32));
}

std::wstring settingsText(int id) {
  HWND item = settingsItem(id);
  if (!item) return L"";
  int n = GetWindowTextLengthW(item);
  std::wstring text(static_cast<size_t>(n + 1), L'\0');
  if (n > 0) GetWindowTextW(item, &text[0], n + 1);
  text.resize(wcslen(text.c_str()));
  return trimWide(text);
}

CameraConfig cameraConfigFromUi() {
  CameraConfig config;
  if (!g_camera) return config;
  config = g_camera->config();
  if (HWND check = settingsItem(IDC_SET_CAMERA_ENABLE)) {
    config.enabled = SendMessageW(check, BM_GETCHECK, 0, 0) == BST_CHECKED;
  }
  if (HWND device = settingsItem(IDC_SET_CAMERA_DEVICE)) {
    int index = static_cast<int>(SendMessageW(device, CB_GETCURSEL, 0, 0));
    if (index >= 0) {
      wchar_t buffer[256]{};
      if (SendMessageW(device, CB_GETLBTEXT, index, reinterpret_cast<LPARAM>(buffer)) != CB_ERR) {
        config.device = wideToUtf8(buffer);
      }
    }
  }
  if (HWND mode = settingsItem(IDC_SET_CAMERA_MODE)) {
    int index = static_cast<int>(SendMessageW(mode, CB_GETCURSEL, 0, 0));
    if (index >= 0 && index < 3) {
      config.width = kCameraModes[index][0];
      config.height = kCameraModes[index][1];
    }
  }
  std::wstring fpsText = settingsText(IDC_SET_CAMERA_FPS);
  if (!fpsText.empty()) config.fps = std::max(1, std::min(30, _wtoi(fpsText.c_str())));
  if (HWND exposureMode = settingsItem(IDC_SET_CAMERA_EXPOSURE_MODE)) {
    int index = static_cast<int>(SendMessageW(exposureMode, CB_GETCURSEL, 0, 0));
    config.exposureMode = index == 1 ? "manual" : "auto";
  }
  std::wstring exposureText = settingsText(IDC_SET_CAMERA_EXPOSURE);
  if (!exposureText.empty()) config.exposure = std::max(-11, std::min(-2, _wtoi(exposureText.c_str())));
  if (HWND wbLock = settingsItem(IDC_SET_CAMERA_WB_LOCK)) {
    config.lockWhiteBalance = SendMessageW(wbLock, BM_GETCHECK, 0, 0) == BST_CHECKED;
  }
  std::wstring wbText = settingsText(IDC_SET_CAMERA_WB);
  if (!wbText.empty()) config.whiteBalance = std::max(2800, std::min(6500, _wtoi(wbText.c_str())));
  return config;
}

BarcodeConfig barcodeConfigFromUi() {
  BarcodeConfig config;
  if (!g_barcode) return config;
  config = g_barcode->config();
  if (HWND check = settingsItem(IDC_SET_BARCODE_ENABLE)) {
    config.enabled = SendMessageW(check, BM_GETCHECK, 0, 0) == BST_CHECKED;
  }
  if (HWND combo = settingsItem(IDC_SET_BARCODE_DEVICE)) {
    int index = static_cast<int>(SendMessageW(combo, CB_GETCURSEL, 0, 0));
    if (index >= 0) {
      int data = static_cast<int>(SendMessageW(combo, CB_GETITEMDATA, index, 0));
      std::vector<BarcodeDeviceInfo> devices = g_barcode->devices();
      if (data >= 0 && data < static_cast<int>(devices.size())) config.device = devices[static_cast<size_t>(data)].id;
    }
  }
  if (HWND suffix = settingsItem(IDC_SET_BARCODE_SUFFIX)) {
    int index = static_cast<int>(SendMessageW(suffix, CB_GETCURSEL, 0, 0));
    config.suffix = index == 1 ? "tab" : (index == 2 ? "none" : "enter");
  }
  std::wstring minText = settingsText(IDC_SET_BARCODE_MIN);
  if (!minText.empty()) config.minLength = _wtoi(minText.c_str());
  std::wstring maxText = settingsText(IDC_SET_BARCODE_MAX);
  if (!maxText.empty()) config.maxLength = _wtoi(maxText.c_str());
  return config;
}

CmmConfig cmmConfigFromUi() {
  CmmConfig config;
  if (!g_cmm) return config;
  config = g_cmm->config();
  if (HWND check = settingsItem(IDC_SET_CMM_ENABLE)) {
    config.enabled = SendMessageW(check, BM_GETCHECK, 0, 0) == BST_CHECKED;
  }
  if (HWND transport = settingsItem(IDC_SET_CMM_TRANSPORT)) {
    int index = static_cast<int>(SendMessageW(transport, CB_GETCURSEL, 0, 0));
    config.transport = index == 1 ? "tcp-client" : (index == 2 ? "serial" : (index == 3 ? "file" : "tcp-server"));
  }
  config.serialPort = wideToUtf8(settingsText(IDC_SET_CMM_SERIAL));
  if (HWND baud = settingsItem(IDC_SET_CMM_BAUD)) {
    int index = static_cast<int>(SendMessageW(baud, CB_GETCURSEL, 0, 0));
    if (index >= 0) {
      int value = static_cast<int>(SendMessageW(baud, CB_GETITEMDATA, index, 0));
      if (value >= 1200) config.baud = value;
    }
  }
  config.host = wideToUtf8(settingsText(IDC_SET_CMM_HOST));
  std::wstring portText = settingsText(IDC_SET_CMM_PORT);
  if (!portText.empty()) config.port = _wtoi(portText.c_str());
  config.filePath = wideToUtf8(settingsText(IDC_SET_CMM_FILE));
  if (HWND format = settingsItem(IDC_SET_CMM_FORMAT)) {
    int index = static_cast<int>(SendMessageW(format, CB_GETCURSEL, 0, 0));
    config.format = index == 1 ? "csv" : (index == 2 ? "json" : "keyvalue");
  }
  config.mapping = wideToUtf8(settingsText(IDC_SET_CMM_MAPPING));
  std::wstring scaleText = settingsText(IDC_SET_CMM_SCALE);
  if (!scaleText.empty()) config.scale = _wtof(scaleText.c_str());
  config.trigger = wideToUtf8(settingsText(IDC_SET_CMM_TRIGGER));
  if (HWND check = settingsItem(IDC_SET_CMM_AUTOATTACH)) {
    config.autoAttach = SendMessageW(check, BM_GETCHECK, 0, 0) == BST_CHECKED;
  }
  return config;
}

std::string settingsComboText(int id) {
  HWND combo = settingsItem(id);
  if (!combo) return "";
  int index = static_cast<int>(SendMessageW(combo, CB_GETCURSEL, 0, 0));
  if (index < 0) return "";
  wchar_t buffer[128]{};
  if (SendMessageW(combo, CB_GETLBTEXT, index, reinterpret_cast<LPARAM>(buffer)) == CB_ERR) return "";
  return wideToUtf8(buffer);
}

DeflectionConfig deflectionConfigFromUi() {
  DeflectionConfig config;
  if (!g_deflection) return config;
  config = g_deflection->config();
  if (HWND check = settingsItem(IDC_SET_DEFLECTION_ENABLE)) {
    config.enabled = SendMessageW(check, BM_GETCHECK, 0, 0) == BST_CHECKED;
  }
  config.host = wideToUtf8(settingsText(IDC_SET_DEFLECTION_HOST));
  std::wstring portText = settingsText(IDC_SET_DEFLECTION_PORT);
  if (!portText.empty()) config.port = _wtoi(portText.c_str());
  std::wstring unitText = settingsText(IDC_SET_DEFLECTION_UNIT);
  if (!unitText.empty()) config.unitId = _wtoi(unitText.c_str());
  if (HWND combo = settingsItem(IDC_SET_DEFLECTION_FUNCTION)) {
    int index = static_cast<int>(SendMessageW(combo, CB_GETCURSEL, 0, 0));
    config.function = index == 1 ? 4 : 3;
  }
  std::wstring startText = settingsText(IDC_SET_DEFLECTION_START);
  if (!startText.empty()) config.startRegister = _wtoi(startText.c_str());
  std::wstring countText = settingsText(IDC_SET_DEFLECTION_COUNT);
  if (!countText.empty()) config.registerCount = _wtoi(countText.c_str());
  if (HWND combo = settingsItem(IDC_SET_DEFLECTION_DATATYPE)) {
    static const wchar_t* kTypes[5] = {L"int16", L"uint16", L"int32", L"uint32", L"float32"};
    int index = static_cast<int>(SendMessageW(combo, CB_GETCURSEL, 0, 0));
    if (index >= 0 && index < 5) config.dataType = wideToUtf8(kTypes[index]);
  }
  if (HWND combo = settingsItem(IDC_SET_DEFLECTION_BYTEORDER)) {
    static const wchar_t* kOrders[4] = {L"ABCD", L"CDAB", L"BADC", L"DCBA"};
    int index = static_cast<int>(SendMessageW(combo, CB_GETCURSEL, 0, 0));
    if (index >= 0 && index < 4) config.byteOrder = wideToUtf8(kOrders[index]);
  }
  std::wstring scaleText = settingsText(IDC_SET_DEFLECTION_SCALE);
  if (!scaleText.empty()) config.scale = _wtof(scaleText.c_str());
  config.mapping = wideToUtf8(settingsText(IDC_SET_DEFLECTION_MAPPING));
  std::wstring pollText = settingsText(IDC_SET_DEFLECTION_POLL);
  if (!pollText.empty()) config.pollMs = _wtoi(pollText.c_str());
  std::wstring timeoutText = settingsText(IDC_SET_DEFLECTION_TIMEOUT);
  if (!timeoutText.empty()) config.timeoutMs = _wtoi(timeoutText.c_str());
  if (HWND check = settingsItem(IDC_SET_DEFLECTION_AUTOATTACH)) {
    config.autoAttach = SendMessageW(check, BM_GETCHECK, 0, 0) == BST_CHECKED;
  }
  return config;
}

void saveSettingsFrom(HWND hwnd) {
  if (!g_tasks) return;
  HWND status = settingsItem(IDC_SET_STATUS);
  if (g_andon) {
    bool andonEnabled = SendMessageW(settingsItem(IDC_SET_ANDON_ENABLE), BM_GETCHECK, 0, 0) == BST_CHECKED;
    std::wstring pollText = settingsText(IDC_SET_ANDON_POLL);
    int pollSeconds = pollText.empty() ? 0 : _wtoi(pollText.c_str());
    std::string code;
    std::string message;
    if (!g_andon->applySettings(andonEnabled, wideToUtf8(settingsText(IDC_SET_ANDON_URL)), pollSeconds, code, message)) {
      if (status) SetWindowTextW(status, utf8ToWide(message).c_str());
      return;
    }
  }
  if (g_barcode) {
    BarcodeConfig barcodeConfig = barcodeConfigFromUi();
    std::string code;
    std::string message;
    if (!g_barcode->applySettings(barcodeConfig, code, message)) {
      if (status) SetWindowTextW(status, utf8ToWide(message).c_str());
      return;
    }
    refreshBarcodeDeviceCombo();
    if (HWND barcodeStatus = settingsItem(IDC_SET_BARCODE_STATUS)) {
      SetWindowTextW(barcodeStatus, barcodeSummaryLine().c_str());
    }
  }
  if (g_cmm) {
    std::string code;
    std::string message;
    if (!g_cmm->applySettings(cmmConfigFromUi(), code, message)) {
      if (status) SetWindowTextW(status, utf8ToWide(message).c_str());
      return;
    }
    if (HWND cmmStatus = settingsItem(IDC_SET_CMM_STATUS)) {
      SetWindowTextW(cmmStatus, cmmSummaryLine().c_str());
    }
    updateCmmTransportState();
  }
  if (g_deflection) {
    std::string code;
    std::string message;
    if (!g_deflection->applySettings(deflectionConfigFromUi(), code, message)) {
      if (status) SetWindowTextW(status, utf8ToWide(message).c_str());
      return;
    }
    refreshDeflectionUi();
  }
  std::wstring url = settingsText(IDC_SET_URL);
  if (!url.empty()) {
    HttpResult saved = g_tasks->putCallback({{"callbackUrl", wideToUtf8(url)}});
    if (saved.status < 200 || saved.status >= 300) {
      std::string message = "回调地址保存失败";
      if (saved.body.contains("message") && saved.body["message"].is_string()) {
        message = saved.body["message"].get<std::string>();
      }
      if (status) SetWindowTextW(status, utf8ToWide(message).c_str());
      return;
    }
  }
  bool queue = SendMessageW(settingsItem(IDC_SET_QUEUE), BM_GETCHECK, 0, 0) == BST_CHECKED;
  bool mock = SendMessageW(settingsItem(IDC_SET_MOCK), BM_GETCHECK, 0, 0) == BST_CHECKED;
  bool startup = SendMessageW(settingsItem(IDC_SET_STARTUP), BM_GETCHECK, 0, 0) == BST_CHECKED;
  g_tasks->updateSettings(queue ? TaskService::ProcessMode::Queue : TaskService::ProcessMode::Overwrite, mock,
                          wideToUtf8(settingsText(IDC_SET_LOG)));
  setStartupEnabled(startup);
  if (g_endoscope) {
    bool endoEnabled = SendMessageW(settingsItem(IDC_SET_ENDO_ENABLE), BM_GETCHECK, 0, 0) == BST_CHECKED;
    bool autoPull = SendMessageW(settingsItem(IDC_SET_ENDO_AUTOPULL), BM_GETCHECK, 0, 0) == BST_CHECKED;
    bool autoAttach = SendMessageW(settingsItem(IDC_SET_ENDO_AUTOATTACH), BM_GETCHECK, 0, 0) == BST_CHECKED;
    g_endoscope->applySettings(endoEnabled, autoPull, autoAttach);
    if (HWND endoStatus = settingsItem(IDC_SET_ENDO_STATUS)) {
      SetWindowTextW(endoStatus, endoscopeSummaryLine().c_str());
    }
  }
  if (g_camera) {
    g_camera->applySettings(cameraConfigFromUi());
    if (HWND cameraStatus = settingsItem(IDC_SET_CAMERA_STATUS)) {
      SetWindowTextW(cameraStatus, cameraSummaryLine().c_str());
    }
  }
  if (HWND log = settingsItem(IDC_SET_LOG)) SetWindowTextW(log, utf8ToWide(g_tasks->logFilePath()).c_str());
  if (status) SetWindowTextW(status, L"已保存");
  refreshAndonUi();
  if (g_hwnd) layoutPanel();
}

void locateLogFrom(HWND hwnd) {
  std::wstring path = settingsText(IDC_SET_LOG);
  if (path.empty() && g_tasks) path = utf8ToWide(g_tasks->logFilePath());
  HWND status = settingsItem(IDC_SET_STATUS);
  if (path.empty()) {
    if (status) SetWindowTextW(status, L"请先填写日志文件地址");
    return;
  }
  if (!ensureFileExists(wideToUtf8(path))) {
    if (status) SetWindowTextW(status, L"无法创建日志文件");
    return;
  }
  std::wstring args = L"/select,\"" + path + L"\"";
  HINSTANCE launched = ShellExecuteW(hwnd, L"open", L"explorer.exe", args.c_str(), nullptr, SW_SHOWNORMAL);
  if (reinterpret_cast<INT_PTR>(launched) <= 32) {
    if (status) SetWindowTextW(status, L"无法打开日志文件所在位置");
  }
}

LRESULT CALLBACK settingsProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_CREATE:
      buildSettings(hwnd);
      fillSettings(hwnd);
      SetTimer(hwnd, 1, 1000, nullptr);
      return 0;
    case WM_TIMER:
      if (wParam == 1) {
        if (g_endoscope) {
          if (HWND endoStatus = settingsItem(IDC_SET_ENDO_STATUS)) {
            SetWindowTextW(endoStatus, endoscopeSummaryLine().c_str());
          }
          if (HWND install = settingsItem(IDC_SET_ENDO_INSTALL)) {
            EnableWindow(install, !g_endoscope->status().adbInstalled);
          }
        }
        refreshAndonUi();
        if (HWND cameraStatus = settingsItem(IDC_SET_CAMERA_STATUS)) {
          SetWindowTextW(cameraStatus, cameraSummaryLine().c_str());
        }
        if (HWND barcodeStatus = settingsItem(IDC_SET_BARCODE_STATUS)) {
          SetWindowTextW(barcodeStatus, barcodeSummaryLine().c_str());
        }
        refreshCmmUi();
        refreshDeflectionUi();
      }
      return 0;
    case WM_APP_DEFLECTION_MESSAGE: {
      std::wstring message;
      if (lParam) {
        auto* text = reinterpret_cast<std::wstring*>(lParam);
        message = *text;
        delete text;
      }
      if (HWND status = settingsItem(IDC_SET_STATUS)) {
        SetWindowTextW(status, ((wParam ? L"测试连接：" : L"测试连接失败：") + message).c_str());
      }
      refreshDeflectionUi();
      return 0;
    }
    case WM_APP_ANDON_REFRESH:
      refreshAndonUi();
      if (HWND status = settingsItem(IDC_SET_STATUS)) SetWindowTextW(status, L"已查询");
      return 0;
    case WM_APP_ANDON_TEST: {
      std::wstring message;
      if (lParam) {
        auto* text = reinterpret_cast<std::wstring*>(lParam);
        message = *text;
        delete text;
      }
      if (HWND status = settingsItem(IDC_SET_STATUS)) SetWindowTextW(status, message.c_str());
      return 0;
    }
    case WM_NOTIFY: {
      auto* header = reinterpret_cast<LPNMHDR>(lParam);
      if (header && header->idFrom == IDC_SET_TAB && header->code == TCN_SELCHANGE) {
        showSettingsTab(TabCtrl_GetCurSel(g_settingsTab));
      }
      return 0;
    }
    case WM_COMMAND:
      if (HIWORD(wParam) == CBN_SELCHANGE && reinterpret_cast<HWND>(lParam) == settingsItem(IDC_SET_CMM_TRANSPORT)) {
        updateCmmTransportState();
        return 0;
      }
      if (LOWORD(wParam) == IDC_SET_SAVE) saveSettingsFrom(hwnd);
      else if (LOWORD(wParam) == IDC_SET_LOCATE) locateLogFrom(hwnd);
      else if (LOWORD(wParam) == IDC_SET_DEVICE) openDeviceProbe(hwnd);
      else if (LOWORD(wParam) == IDC_SET_ENDO_DETECT) {
        if (g_endoscope) {
          g_endoscope->requestRestart();
          if (HWND endoStatus = settingsItem(IDC_SET_ENDO_STATUS)) {
            SetWindowTextW(endoStatus, L"正在检测 ADB 和内窥镜设备...");
          }
        }
      } else if (LOWORD(wParam) == IDC_SET_ENDO_INSTALL) {
        if (g_endoscope) {
          HttpResult installed = g_endoscope->installBundledAdb();
          std::wstring message = L"ADB 安装失败";
          if (installed.status >= 200 && installed.status < 300) {
            message = L"ADB 已安装，正在重新检测...";
          } else if (installed.body.contains("message") && installed.body["message"].is_string()) {
            message = utf8ToWide(installed.body["message"].get<std::string>());
          }
          if (HWND endoStatus = settingsItem(IDC_SET_ENDO_STATUS)) SetWindowTextW(endoStatus, message.c_str());
        }
      } else if (LOWORD(wParam) == IDC_SET_ENDO_TEST) {
        openEndoscopeTest();
      } else if (LOWORD(wParam) == IDC_SET_ENDO_OPEN) {
        if (g_endoscope) openDirectoryInExplorer(hwnd, g_endoscope->downloadDir());
      } else if (LOWORD(wParam) == IDC_SET_ANDON_NOW) {
        if (HWND status = settingsItem(IDC_SET_STATUS)) SetWindowTextW(status, L"正在查询…");
        std::thread([] {
          if (g_andon) g_andon->pollNow();
          if (g_settings) PostMessageW(g_settings, WM_APP_ANDON_REFRESH, 0, 0);
        }).detach();
      } else if (LOWORD(wParam) == IDC_SET_ANDON_DETECT) {
        AndonDeviceInfo info = andonDeviceInfo(true);
        bool outputEnabled = g_andon ? g_andon->status().deviceOutputEnabled : true;
        std::wstring text = andonDeviceText(info, outputEnabled);
        if (HWND device = settingsItem(IDC_SET_ANDON_DEVICE)) SetWindowTextW(device, text.c_str());
        refreshAndonUi();
        MessageBoxW(hwnd, text.c_str(), L"安灯设备", MB_ICONINFORMATION | MB_OK);
      } else if (LOWORD(wParam) == IDC_SET_ANDON_GREEN) {
        startAndonTest(1);
      } else if (LOWORD(wParam) == IDC_SET_ANDON_YELLOW) {
        startAndonTest(2);
      } else if (LOWORD(wParam) == IDC_SET_ANDON_RED) {
        startAndonTest(3);
      } else if (LOWORD(wParam) == IDC_SET_ANDON_OFF) {
        startAndonTest(0);
      } else if (LOWORD(wParam) == IDC_SET_CAMERA_PREVIEW) {
        openCameraPreview();
      } else if (LOWORD(wParam) == IDC_SET_CAMERA_DETECT) {
        refreshCameraDeviceCombo();
        if (HWND cameraStatus = settingsItem(IDC_SET_CAMERA_STATUS)) {
          SetWindowTextW(cameraStatus, cameraSummaryLine().c_str());
        }
      } else if (LOWORD(wParam) == IDC_SET_BARCODE_DETECT) {
        if (g_barcode) {
          g_barcode->refresh();
          refreshBarcodeDeviceCombo();
          if (HWND barcodeStatus = settingsItem(IDC_SET_BARCODE_STATUS)) {
            SetWindowTextW(barcodeStatus, barcodeSummaryLine().c_str());
          }
        }
      } else if (LOWORD(wParam) == IDC_SET_CMM_DETECT) {
        refreshCmmSerialCombo();
        refreshCmmUi();
      } else if (LOWORD(wParam) == IDC_SET_DEFLECTION_TEST_CONNECT) {
        std::string host = wideToUtf8(settingsText(IDC_SET_DEFLECTION_HOST));
        int port = _wtoi(settingsText(IDC_SET_DEFLECTION_PORT).c_str());
        int unitId = _wtoi(settingsText(IDC_SET_DEFLECTION_UNIT).c_str());
        int function = 3;
        if (HWND combo = settingsItem(IDC_SET_DEFLECTION_FUNCTION)) {
          function = SendMessageW(combo, CB_GETCURSEL, 0, 0) == 1 ? 4 : 3;
        }
        int startRegister = _wtoi(settingsText(IDC_SET_DEFLECTION_START).c_str());
        int registerCount = _wtoi(settingsText(IDC_SET_DEFLECTION_COUNT).c_str());
        int timeoutMs = _wtoi(settingsText(IDC_SET_DEFLECTION_TIMEOUT).c_str());
        if (timeoutMs <= 0) timeoutMs = 1000;
        if (HWND status = settingsItem(IDC_SET_STATUS)) SetWindowTextW(status, L"正在连接挠度仪…");
        std::thread([host, port, unitId, function, startRegister, registerCount, timeoutMs] {
          std::string message;
          bool ok = g_deflection && g_deflection->probe(host, port, unitId, function, startRegister, registerCount,
                                                        timeoutMs, message);
          auto* text = new std::wstring(utf8ToWide(message));
          HWND target = g_settings;
          if (!target || !PostMessageW(target, WM_APP_DEFLECTION_MESSAGE, ok ? 1 : 0,
                                       reinterpret_cast<LPARAM>(text))) {
            delete text;
          }
        }).detach();
      } else if (LOWORD(wParam) == IDC_SET_DEFLECTION_TEST_WINDOW) {
        openDeflectionTest();
      } else if (LOWORD(wParam) == IDC_SET_SIM_ENDO) {
        createSimulatedTaskFromSettings("endoscope", L"内窥镜");
      } else if (LOWORD(wParam) == IDC_SET_SIM_CMM) {
        createSimulatedTaskFromSettings("handheld_cmm", L"三坐标测量仪");
      } else if (LOWORD(wParam) == IDC_SET_SIM_DEFLECTION) {
        createSimulatedTaskFromSettings("deflection_gauge", L"挠度测量仪");
      } else if (LOWORD(wParam) == IDC_SET_SIM_CAMERA) {
        createSimulatedTaskFromSettings("camera", L"相机");
      } else if (LOWORD(wParam) == IDC_SET_SIM_BARCODE) {
        createSimulatedTaskFromSettings("barcode", L"条码");
      } else if (LOWORD(wParam) == IDC_SET_CLOSE) {
        DestroyWindow(hwnd);
      }
      return 0;
    case WM_CLOSE:
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      KillTimer(hwnd, 1);
      g_settingsTab = nullptr;
      for (HWND& page : g_settingsPages) page = nullptr;
      if (hwnd == g_settings) g_settings = nullptr;
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

void openSettings() {
  if (!g_inst) return;
  if (g_settings && IsWindow(g_settings)) {
    ShowWindow(g_settings, SW_SHOW);
    SetForegroundWindow(g_settings);
    return;
  }
  static bool registered = false;
  if (!registered) {
    WNDCLASSW pageClass{};
    pageClass.lpfnWndProc = settingsPageProc;
    pageClass.hInstance = g_inst;
    pageClass.lpszClassName = kSettingsPageClass;
    pageClass.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    pageClass.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    RegisterClassW(&pageClass);

    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = settingsProc;
    wc.hInstance = g_inst;
    wc.lpszClassName = L"MeasurementAdapterSettings";
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    wc.hIcon = g_iconBig;
    wc.hIconSm = g_iconSmall;
    RegisterClassExW(&wc);
    registered = true;
  }
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int workW = static_cast<int>(work.right - work.left);
  int workH = static_cast<int>(work.bottom - work.top);
  int width = std::min(dp(620), std::max(dp(420), workW - dp(16)));
  int height = std::min(dp(640), std::max(dp(460), workH - dp(16)));
  int x = work.left + std::max(0, (workW - width) / 2);
  int y = work.top + std::max(0, (workH - height) / 2);
  DWORD exStyle = WS_EX_APPWINDOW;
  if (g_alwaysOnTop) exStyle |= WS_EX_TOPMOST;
  g_settings = CreateWindowExW(exStyle, L"MeasurementAdapterSettings", L"设置",
                               WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_CLIPCHILDREN, x, y, width, height, g_hwnd,
                               nullptr, g_inst, nullptr);
  if (!g_settings) return;
  ShowWindow(g_settings, SW_SHOW);
  SetForegroundWindow(g_settings);
}

std::wstring endoscopeKindText(const std::string& kind) {
  if (kind == "measure") return L"新测量";
  if (kind == "capture") return L"新拍照";
  if (kind == "freeze") return L"新冻结";
  if (kind == "report") return L"新报告";
  if (kind == "scan") return L"手动拉取";
  return L"新文件";
}

std::string formatEndoscopeBytes(long long bytes) {
  char buffer[64];
  if (bytes < 1024) std::snprintf(buffer, sizeof(buffer), "%lld B", bytes);
  else if (bytes < 1024LL * 1024LL) std::snprintf(buffer, sizeof(buffer), "%.1f KB", static_cast<double>(bytes) / 1024.0);
  else std::snprintf(buffer, sizeof(buffer), "%.2f MB", static_cast<double>(bytes) / (1024.0 * 1024.0));
  return buffer;
}

std::wstring endoscopeTestSummary() {
  if (!g_endoscope) return L"内窥镜服务未初始化。";
  EndoscopeStatus status = g_endoscope->status();
  std::wstring text;
  text += L"ADB：";
  text += status.adbInstalled ? L"已安装" : L"未安装";
  if (!status.adbVersion.empty()) text += L" · " + utf8ToWide(status.adbVersion);
  text += L"\r\n";
  if (!status.adbPath.empty()) text += L"ADB 路径：" + utf8ToWide(status.adbPath) + L"\r\n";
  text += L"设备：";
  if (status.deviceConnected) {
    text += utf8ToWide(status.deviceModel.empty() ? status.deviceSerial : status.deviceModel);
    text += L"（" + utf8ToWide(status.deviceSerial) + L"）已连接";
  } else {
    text += status.adbInstalled ? L"未连接" : L"等待 ADB";
  }
  text += L"\r\n";
  text += L"监听：";
  text += status.watching ? L"运行中" : (status.enabled ? L"未启动" : L"已关闭");
  if (!status.watchError.empty()) text += L" · " + utf8ToWide(status.watchError);
  text += L"\r\n";
  if (!status.watchDirs.empty()) {
    text += L"目录：";
    for (size_t i = 0; i < status.watchDirs.size() && i < 3; ++i) {
      if (i) text += L"，";
      text += utf8ToWide(status.watchDirs[i]);
    }
    if (status.watchDirs.size() > 3) text += L" 等 " + std::to_wstring(status.watchDirs.size()) + L" 个";
    text += L"\r\n";
  }
  text += L"下载：" + utf8ToWide(g_endoscope->downloadDir()) + L"\r\n";
  text += L"日志：" + utf8ToWide(g_endoscope->logDir()) + L"　最近：" + utf8ToWide(g_endoscope->latestEventText());
  return text;
}

std::wstring endoscopeEventLogText() {
  if (!g_endoscope) return L"";
  std::vector<EndoscopeEvent> events = g_endoscope->recentEvents(40);
  if (events.empty()) return L"暂无事件。在设备上拍照或测量后，这里会实时显示。\r\n";
  std::wstring text;
  for (const auto& event : events) {
    text += L"[" + utf8ToWide(event.time) + L"] " + endoscopeKindText(event.kind) + L" ";
    text += utf8ToWide(event.fileName.empty() ? event.name : event.fileName);
    text += L"  " + utf8ToWide(formatEndoscopeBytes(event.totalSize));
    if (!event.note.empty()) text += L"  · " + utf8ToWide(event.note);
    text += L"\r\n";
  }
  return text;
}

int layoutEndoscopeTest(HWND hwnd) {
  RECT client{};
  GetClientRect(hwnd, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  int margin = dp(16);
  int contentW = std::max(dp(240), width - margin * 2);
  int y = margin;
  addChild(hwnd, L"STATIC", L"", 0, SS_LEFT, IDC_ENDO_SUMMARY, margin, y, contentW, dp(136));
  y += dp(140);
  int buttonRow = dp(36);
  int logH = std::max(dp(120), height - y - buttonRow * 2 - margin - dp(12));
  addChild(hwnd, L"EDIT", L"", WS_EX_CLIENTEDGE,
           ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL | WS_VSCROLL | WS_TABSTOP, IDC_ENDO_LOG, margin, y, contentW, logH);
  y += logH + dp(8);

  int gap = dp(8);
  int quarter = (contentW - gap * 3) / 4;
  addChild(hwnd, L"BUTTON", L"重新检测", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_ENDO_REFRESH, margin, y, quarter, dp(30));
  addChild(hwnd, L"BUTTON", L"开始监听", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_ENDO_START, margin + (quarter + gap), y,
           quarter, dp(30));
  addChild(hwnd, L"BUTTON", L"停止监听", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_ENDO_STOP, margin + (quarter + gap) * 2, y,
           quarter, dp(30));
  addChild(hwnd, L"BUTTON", L"打开采集目录", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_ENDO_OPEN,
           margin + (quarter + gap) * 3, y, contentW - (quarter + gap) * 3, dp(30));
  y += dp(34);
  int wide = dp(120);
  addChild(hwnd, L"BUTTON", L"拉取最近一组", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_ENDO_PULL, margin, y, wide, dp(30));
  addChild(hwnd, L"BUTTON", L"采用最新图", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_ENDO_USE, margin + wide + gap, y, wide,
           dp(30));
  addChild(hwnd, L"BUTTON", L"关闭", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_ENDO_CLOSE, margin + contentW - dp(100), y, dp(100),
           dp(30));
  return y + dp(30) + margin;
}

void refreshEndoscopeTest(HWND hwnd) {
  if (hwnd != g_endoTest) return;
  SetWindowTextW(GetDlgItem(hwnd, IDC_ENDO_SUMMARY), endoscopeTestSummary().c_str());
  std::wstring log = endoscopeEventLogText();
  if (log != g_endoTestLogText) {
    g_endoTestLogText = log;
    HWND edit = GetDlgItem(hwnd, IDC_ENDO_LOG);
    SetWindowTextW(edit, log.c_str());
    SendMessageW(edit, EM_SETSEL, 0, 0);
    SendMessageW(edit, EM_SCROLLCARET, 0, 0);
  }
}

LRESULT CALLBACK endoscopeTestProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_CREATE: {
      int need = layoutEndoscopeTest(hwnd);
      RECT window{};
      RECT client{};
      GetWindowRect(hwnd, &window);
      GetClientRect(hwnd, &client);
      int chromeH = (window.bottom - window.top) - (client.bottom - client.top);
      int chromeW = (window.right - window.left) - (client.right - client.left);
      int width = (client.right - client.left) + chromeW;
      int height = need + chromeH;
      RECT work{};
      SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
      int x = work.left + std::max(0, (static_cast<int>(work.right - work.left) - width) / 2);
      int y = work.top + std::max(0, (static_cast<int>(work.bottom - work.top) - height) / 2);
      SetWindowPos(hwnd, nullptr, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
      refreshEndoscopeTest(hwnd);
      SetTimer(hwnd, 1, 900, nullptr);
      return 0;
    }
    case WM_TIMER:
      if (wParam == 1) refreshEndoscopeTest(hwnd);
      return 0;
    case WM_APP_ENDO_MESSAGE: {
      auto* text = reinterpret_cast<std::wstring*>(lParam);
      std::wstring message;
      if (text) {
        message = *text;
        delete text;
      }
      if (wParam) {
        MessageBoxW(hwnd, message.c_str(), L"内窥镜", MB_ICONINFORMATION | MB_OK);
      } else if (!message.empty()) {
        MessageBoxW(hwnd, message.c_str(), L"内窥镜", MB_ICONWARNING | MB_OK);
      }
      refreshEndoscopeTest(hwnd);
      return 0;
    }
    case WM_COMMAND:
      if (LOWORD(wParam) == IDC_ENDO_REFRESH) {
        if (g_endoscope) g_endoscope->requestRestart();
        refreshEndoscopeTest(hwnd);
      } else if (LOWORD(wParam) == IDC_ENDO_START) {
        if (g_endoscope) g_endoscope->setEnabled(true);
        refreshEndoscopeTest(hwnd);
      } else if (LOWORD(wParam) == IDC_ENDO_STOP) {
        if (g_endoscope) g_endoscope->setEnabled(false);
        refreshEndoscopeTest(hwnd);
      } else if (LOWORD(wParam) == IDC_ENDO_OPEN) {
        if (g_endoscope) openDirectoryInExplorer(hwnd, g_endoscope->downloadDir());
      } else if (LOWORD(wParam) == IDC_ENDO_PULL) {
        std::thread([] {
          std::string message;
          bool ok = g_endoscope && g_endoscope->pullLatestExisting(message);
          auto* text = new std::wstring(utf8ToWide(message));
          HWND target = g_endoTest;
          if (!target || !PostMessageW(target, WM_APP_ENDO_MESSAGE, ok ? 1 : 0, reinterpret_cast<LPARAM>(text))) {
            delete text;
          }
        }).detach();
      } else if (LOWORD(wParam) == IDC_ENDO_USE) {
        std::thread([] {
          std::string message;
          bool ok = g_endoscope && g_endoscope->useLatestCapture(message);
          auto* text = new std::wstring(utf8ToWide(message));
          HWND target = g_endoTest;
          if (!target || !PostMessageW(target, WM_APP_ENDO_MESSAGE, ok ? 1 : 0, reinterpret_cast<LPARAM>(text))) {
            delete text;
          }
        }).detach();
      } else if (LOWORD(wParam) == IDC_ENDO_CLOSE) {
        DestroyWindow(hwnd);
      }
      return 0;
    case WM_CLOSE:
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      KillTimer(hwnd, 1);
      if (hwnd == g_endoTest) g_endoTest = nullptr;
      g_endoTestLogText.clear();
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

void openEndoscopeTest() {
  if (!g_inst) return;
  if (g_endoTest && IsWindow(g_endoTest)) {
    ShowWindow(g_endoTest, SW_SHOW);
    SetForegroundWindow(g_endoTest);
    refreshEndoscopeTest(g_endoTest);
    return;
  }
  static bool registered = false;
  if (!registered) {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = endoscopeTestProc;
    wc.hInstance = g_inst;
    wc.lpszClassName = L"MeasurementAdapterEndoscopeTest";
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    wc.hIcon = g_iconBig;
    wc.hIconSm = g_iconSmall;
    RegisterClassExW(&wc);
    registered = true;
  }
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int width = dp(700);
  int height = dp(650);
  int x = work.left + std::max(0, (static_cast<int>(work.right - work.left) - width) / 2);
  int y = work.top + std::max(0, (static_cast<int>(work.bottom - work.top) - height) / 2);
  DWORD exStyle = WS_EX_APPWINDOW;
  if (g_alwaysOnTop) exStyle |= WS_EX_TOPMOST;
  g_endoTest = CreateWindowExW(exStyle, L"MeasurementAdapterEndoscopeTest", L"内窥镜测试",
                               WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_CLIPCHILDREN, x, y, width, height, g_hwnd,
                               nullptr, g_inst, nullptr);
  if (!g_endoTest) return;
  ShowWindow(g_endoTest, SW_SHOW);
  SetForegroundWindow(g_endoTest);
  refreshEndoscopeTest(g_endoTest);
}

std::wstring deflectionTestDirectionText(const std::string& direction) {
  if (direction == "tx") return L"发送";
  if (direction == "rx") return L"接收";
  if (direction == "err") return L"错误";
  if (direction == "info") return L"信息";
  return L"读取";
}

std::wstring deflectionTestSummary() {
  if (!g_deflection) return L"挠度仪服务未初始化。";
  nlohmann::json status = g_deflection->statusJson(1);
  nlohmann::json config = status.value("config", nlohmann::json::object());
  std::wstring text;
  if (!g_deflTestNotice.empty()) text += L"提示：" + g_deflTestNotice + L"\r\n";
  text += L"状态：";
  if (status.value("envDisabled", false)) {
    text += L"已被环境变量 MEASUREMENT_DEFLECTION=0 禁用";
  } else if (!status.value("enabled", false)) {
    text += L"未启用";
  } else {
    text += status.value("connected", false) ? L"已连接" : L"未连接";
  }
  std::string endpoint = status.value("endpoint", std::string());
  if (!endpoint.empty()) text += L"（" + utf8ToWide(endpoint) + L"）";
  std::string localAddress = status.value("localAddress", std::string());
  if (!localAddress.empty()) text += L" · 本机 " + utf8ToWide(localAddress);
  text += L"\r\n";
  int function = config.value("function", 3);
  text += L"读取：" + std::wstring(function == 4 ? L"输入寄存器（04）" : L"保持寄存器（03）") +
          L" · 从站 " + std::to_wstring(config.value("unitId", 1)) +
          L" · 起始 " + std::to_wstring(config.value("startRegister", 0)) +
          L" · 数量 " + std::to_wstring(config.value("registerCount", 0)) + L"\r\n";
  text += L"轮询 " + std::to_wstring(config.value("pollMs", 0)) + L" 毫秒 · 超时 " +
          std::to_wstring(config.value("timeoutMs", 0)) + L" 毫秒 · 类型 " +
          utf8ToWide(config.value("dataType", std::string())) + L" · 字节序 " +
          utf8ToWide(config.value("byteOrder", std::string())) + L"\r\n";
  std::string mapping = config.value("mapping", std::string());
  text += L"字段映射：" + (mapping.empty() ? std::wstring(L"（未配置）") : utf8ToWide(mapping)) + L"\r\n";
  std::string parsed;
  if (status.contains("lastValues") && status["lastValues"].is_object() && !status["lastValues"].empty()) {
    for (auto it = status["lastValues"].begin(); it != status["lastValues"].end(); ++it) {
      if (!parsed.empty()) parsed += "，";
      char buffer[64];
      std::snprintf(buffer, sizeof(buffer), "%g", it.value().get<double>());
      parsed += it.key() + std::string("=") + buffer;
    }
  }
  text += L"最近：";
  text += parsed.empty() ? std::wstring(L"还没有读到测量值") : utf8ToWide(parsed);
  text += L" · 已读 " + std::to_wstring(status.value("frameCount", 0)) + L" 帧";
  std::string lastFrameAt = status.value("lastFrameAt", std::string());
  if (!lastFrameAt.empty()) text += L"（" + utf8ToWide(lastFrameAt) + L"）";
  text += L"\r\n寄存器：";
  std::string registers = status.value("lastRegisterText", std::string());
  text += registers.empty() ? std::wstring(L"—") : utf8ToWide(registers);
  std::string lastError = status.value("lastError", std::string());
  if (!lastError.empty()) text += L"\r\n最近错误：" + utf8ToWide(lastError);
  return text;
}

std::wstring deflectionTestLogText() {
  if (!g_deflection) return L"";
  nlohmann::json status = g_deflection->statusJson(80);
  if (!status.contains("history") || !status["history"].is_array() || status["history"].empty()) {
    return L"暂无记录。点「立即读取」或等待轮询，这里会显示发送帧、应答帧和解析结果。\r\n";
  }
  std::wstring text;
  for (const auto& entry : status["history"]) {
    text += L"[" + utf8ToWide(entry.value("time", std::string())) + L"] ";
    text += deflectionTestDirectionText(entry.value("direction", std::string())) + L"  ";
    text += utf8ToWide(entry.value("text", std::string()));
    std::string parsed = entry.value("parsed", std::string());
    if (!parsed.empty()) text += L"  → " + utf8ToWide(parsed);
    text += L"\r\n";
  }
  return text;
}

int layoutDeflectionTest(HWND hwnd) {
  RECT client{};
  GetClientRect(hwnd, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  int margin = dp(16);
  int contentW = std::max(dp(260), width - margin * 2);
  int y = margin;
  addChild(hwnd, L"STATIC", L"", 0, SS_LEFT, IDC_DEFL_SUMMARY, margin, y, contentW, dp(160));
  y += dp(164);
  int buttonRow = dp(38);
  int logH = std::max(dp(120), height - y - buttonRow * 2 - margin - dp(12));
  addChild(hwnd, L"EDIT", L"", WS_EX_CLIENTEDGE,
           ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL | WS_VSCROLL | WS_TABSTOP, IDC_DEFL_LOG, margin, y, contentW,
           logH);
  y += logH + dp(8);

  int gap = dp(8);
  int quarter = (contentW - gap * 3) / 4;
  addChild(hwnd, L"BUTTON", L"立即读取", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_DEFL_READ, margin, y, quarter, dp(30));
  addChild(hwnd, L"BUTTON", L"重新连接", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_DEFL_RECONNECT, margin + quarter + gap, y,
           quarter, dp(30));
  addChild(hwnd, L"BUTTON", L"清空记录", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_DEFL_CLEAR,
           margin + (quarter + gap) * 2, y, quarter, dp(30));
  addChild(hwnd, L"BUTTON", L"关闭", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_DEFL_CLOSE,
           margin + (quarter + gap) * 3, y, contentW - (quarter + gap) * 3, dp(30));
  return y + dp(30) + margin;
}

void refreshDeflectionTest(HWND hwnd) {
  if (hwnd != g_deflTest) return;
  SetWindowTextW(GetDlgItem(hwnd, IDC_DEFL_SUMMARY), deflectionTestSummary().c_str());
  std::wstring log = deflectionTestLogText();
  if (log != g_deflTestLogText) {
    g_deflTestLogText = log;
    HWND edit = GetDlgItem(hwnd, IDC_DEFL_LOG);
    SetWindowTextW(edit, log.c_str());
    SendMessageW(edit, EM_SETSEL, static_cast<WPARAM>(-1), static_cast<LPARAM>(-1));
    SendMessageW(edit, EM_SCROLLCARET, 0, 0);
  }
}

LRESULT CALLBACK deflectionTestProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_CREATE: {
      int need = layoutDeflectionTest(hwnd);
      RECT window{};
      RECT client{};
      GetWindowRect(hwnd, &window);
      GetClientRect(hwnd, &client);
      int chromeH = (window.bottom - window.top) - (client.bottom - client.top);
      int chromeW = (window.right - window.left) - (client.right - client.left);
      int width = (client.right - client.left) + chromeW;
      int height = need + chromeH;
      RECT work{};
      SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
      int x = work.left + std::max(0, (static_cast<int>(work.right - work.left) - width) / 2);
      int y = work.top + std::max(0, (static_cast<int>(work.bottom - work.top) - height) / 2);
      SetWindowPos(hwnd, nullptr, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
      refreshDeflectionTest(hwnd);
      SetTimer(hwnd, 1, 900, nullptr);
      return 0;
    }
    case WM_TIMER:
      if (wParam == 1) refreshDeflectionTest(hwnd);
      return 0;
    case WM_APP_DEFLECTION_TEST: {
      auto* text = reinterpret_cast<std::wstring*>(lParam);
      std::wstring message;
      if (text) {
        message = *text;
        delete text;
      }
      g_deflTestNotice = (wParam ? L"读取成功：" : L"读取失败：") + message;
      refreshDeflectionTest(hwnd);
      return 0;
    }
    case WM_COMMAND:
      if (LOWORD(wParam) == IDC_DEFL_READ) {
        g_deflTestNotice = L"正在读取…";
        refreshDeflectionTest(hwnd);
        std::thread([] {
          std::string code;
          std::string message;
          bool ok = g_deflection && g_deflection->readNow(code, message);
          auto* text = new std::wstring(utf8ToWide(message));
          HWND target = g_deflTest;
          if (!target || !PostMessageW(target, WM_APP_DEFLECTION_TEST, ok ? 1 : 0, reinterpret_cast<LPARAM>(text))) {
            delete text;
          }
        }).detach();
      } else if (LOWORD(wParam) == IDC_DEFL_RECONNECT) {
        if (g_deflection) g_deflection->refresh();
        g_deflTestNotice = L"已按当前保存的配置重新连接。";
        refreshDeflectionTest(hwnd);
      } else if (LOWORD(wParam) == IDC_DEFL_CLEAR) {
        if (g_deflection) g_deflection->clearHistory();
        g_deflTestNotice.clear();
        g_deflTestLogText.clear();
        refreshDeflectionTest(hwnd);
      } else if (LOWORD(wParam) == IDC_DEFL_CLOSE) {
        DestroyWindow(hwnd);
      }
      return 0;
    case WM_CLOSE:
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      KillTimer(hwnd, 1);
      if (hwnd == g_deflTest) g_deflTest = nullptr;
      g_deflTestLogText.clear();
      g_deflTestNotice.clear();
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

void openDeflectionTest() {
  if (!g_inst) return;
  if (g_deflTest && IsWindow(g_deflTest)) {
    ShowWindow(g_deflTest, SW_SHOW);
    SetForegroundWindow(g_deflTest);
    refreshDeflectionTest(g_deflTest);
    return;
  }
  static bool registered = false;
  if (!registered) {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = deflectionTestProc;
    wc.hInstance = g_inst;
    wc.lpszClassName = L"MeasurementAdapterDeflectionTest";
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    wc.hIcon = g_iconBig;
    wc.hIconSm = g_iconSmall;
    RegisterClassExW(&wc);
    registered = true;
  }
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int width = dp(760);
  int height = dp(660);
  int x = work.left + std::max(0, (static_cast<int>(work.right - work.left) - width) / 2);
  int y = work.top + std::max(0, (static_cast<int>(work.bottom - work.top) - height) / 2);
  DWORD exStyle = WS_EX_APPWINDOW;
  if (g_alwaysOnTop) exStyle |= WS_EX_TOPMOST;
  g_deflTest = CreateWindowExW(exStyle, L"MeasurementAdapterDeflectionTest", L"挠度仪测试",
                               WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_CLIPCHILDREN, x, y, width, height,
                               g_hwnd, nullptr, g_inst, nullptr);
  if (!g_deflTest) return;
  ShowWindow(g_deflTest, SW_SHOW);
  SetForegroundWindow(g_deflTest);
  refreshDeflectionTest(g_deflTest);
}

constexpr wchar_t kCameraPreviewClass[] = L"MeasurementAdapterCameraPreview";
std::wstring g_camStatusCache;
std::wstring g_camNotice;
ULONGLONG g_camNoticeUntil = 0;

std::wstring fileNameOf(const std::string& path) {
  size_t pos = path.find_last_of("\\/");
  return utf8ToWide(pos == std::string::npos ? path : path.substr(pos + 1));
}

std::wstring cameraPreviewStatus() {
  if (!g_camera) return L"相机未初始化";
  CameraStatus status = g_camera->status();
  std::wstring text = utf8ToWide(g_camera->statusText());
  if (status.previewing) {
    CameraConfig config = g_camera->config();
    if (g_camera->pipeline().rfind("DirectShow", 0) == 0) {
      // DirectShow 方式下曝光和白平衡交给相机自己，程序不做软件测光。
      text += L" · 相机自动 ";
      if (status.brightness > 0) text += L"（亮度 " + std::to_wstring(status.brightness) + L"）";
    } else {
      if (config.exposureMode == "auto") {
        text += status.exposureLocked ? L" · 自动测光 " : L" · 自动测光中 ";
      } else {
        text += L" · 手动曝光 ";
      }
      text += std::to_wstring(status.exposureValue);
      if (status.brightness > 0) text += L"（亮度 " + std::to_wstring(status.brightness) + L"）";
    }
  }
  if (!status.controlError.empty()) text += L" · " + utf8ToWide(status.controlError);
  if (!status.lastCapturePath.empty()) text += L" · 最近 " + fileNameOf(status.lastCapturePath);
  return text;
}

void layoutCameraPreview(HWND hwnd) {
  RECT client{};
  GetClientRect(hwnd, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  int margin = dp(12);
  int statusH = dp(22);
  int buttonH = dp(30);
  int barH = dp(42);
  g_camViewRect.left = margin;
  g_camViewRect.top = margin + statusH + dp(6);
  g_camViewRect.right = std::max(static_cast<int>(g_camViewRect.left) + dp(80), width - margin);
  g_camViewRect.bottom = std::max(static_cast<int>(g_camViewRect.top) + dp(80), height - margin - barH);
  if (HWND status = GetDlgItem(hwnd, IDC_CAM_STATUS)) {
    MoveWindow(status, margin, margin, std::max(dp(80), width - margin * 2), statusH, TRUE);
  }
  int y = g_camViewRect.bottom + dp(6);
  int shootW = dp(110);
  int relockW = dp(96);
  int openW = dp(130);
  int closeW = dp(88);
  int gap = dp(8);
  int x = margin;
  if (HWND shoot = GetDlgItem(hwnd, IDC_CAM_SHOOT)) {
    MoveWindow(shoot, x, y, shootW, buttonH, TRUE);
    x += shootW + gap;
  }
  if (HWND relock = GetDlgItem(hwnd, IDC_CAM_RELOCK)) {
    MoveWindow(relock, x, y, relockW, buttonH, TRUE);
    x += relockW + gap;
  }
  if (HWND open = GetDlgItem(hwnd, IDC_CAM_OPEN)) MoveWindow(open, x, y, openW, buttonH, TRUE);
  int fullW = dp(96);
  if (HWND full = GetDlgItem(hwnd, IDC_CAM_FULLSCREEN)) {
    MoveWindow(full, std::max(margin, width - margin - closeW - dp(8) - fullW), y, fullW, buttonH, TRUE);
    SetWindowTextW(full, g_camFullscreen ? L"退出全屏" : L"全屏");
  }
  if (HWND close = GetDlgItem(hwnd, IDC_CAM_CLOSE)) {
    MoveWindow(close, std::max(margin, width - margin - closeW), y, closeW, buttonH, TRUE);
  }
}

void releaseCameraCanvas() {
  if (g_camCanvas) {
    if (g_camCanvasOld) SelectObject(g_camCanvas, g_camCanvasOld);
    DeleteDC(g_camCanvas);
    g_camCanvas = nullptr;
    g_camCanvasOld = nullptr;
  }
  if (g_camCanvasBmp) {
    DeleteObject(g_camCanvasBmp);
    g_camCanvasBmp = nullptr;
  }
  g_camCanvasW = 0;
  g_camCanvasH = 0;
}

// 预览走双缓冲：先在内存 DC 上把底色和画面画完，再一次性 BitBlt 到窗口。
// 否则每帧都会先把画面区域刷成深色再贴图，屏幕上能看到一闪一闪的暗帧。
bool ensureCameraCanvas(HDC reference, int width, int height) {
  if (g_camCanvas && g_camCanvasBmp && g_camCanvasW == width && g_camCanvasH == height) return true;
  releaseCameraCanvas();
  g_camCanvas = CreateCompatibleDC(reference);
  if (!g_camCanvas) return false;
  g_camCanvasBmp = CreateCompatibleBitmap(reference, width, height);
  if (!g_camCanvasBmp) {
    DeleteDC(g_camCanvas);
    g_camCanvas = nullptr;
    return false;
  }
  g_camCanvasOld = SelectObject(g_camCanvas, g_camCanvasBmp);
  g_camCanvasW = width;
  g_camCanvasH = height;
  return true;
}

void paintCameraPreview(HDC target) {
  RECT client{};
  GetClientRect(g_camPreview, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  if (width <= 0 || height <= 0) return;
  bool buffered = ensureCameraCanvas(target, width, height);
  HDC dc = buffered ? g_camCanvas : target;
  FillRect(dc, &client, GetSysColorBrush(COLOR_BTNFACE));
  HBRUSH dark = CreateSolidBrush(RGB(24, 24, 24));
  FillRect(dc, &g_camViewRect, dark);
  DeleteObject(dark);

  bool hasFrame = !g_camFrame.empty() && g_camFrameW > 0 && g_camFrameH > 0;
  int viewW = g_camViewRect.right - g_camViewRect.left;
  int viewH = g_camViewRect.bottom - g_camViewRect.top;
  if (hasFrame && viewW > 0 && viewH > 0) {
    double scale = std::min(static_cast<double>(viewW) / g_camFrameW, static_cast<double>(viewH) / g_camFrameH);
    int drawW = std::max(1, static_cast<int>(g_camFrameW * scale));
    int drawH = std::max(1, static_cast<int>(g_camFrameH * scale));
    int drawX = g_camViewRect.left + (viewW - drawW) / 2;
    int drawY = g_camViewRect.top + (viewH - drawH) / 2;
    BITMAPINFO info{};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = g_camFrameW;
    info.bmiHeader.biHeight = g_camFrameBottomUp ? g_camFrameH : -g_camFrameH;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 24;
    info.bmiHeader.biCompression = BI_RGB;
    SetStretchBltMode(dc, HALFTONE);
    SetBrushOrgEx(dc, 0, 0, nullptr);
    StretchDIBits(dc, drawX, drawY, drawW, drawH, 0, 0, g_camFrameW, g_camFrameH, g_camFrame.data(), &info,
                  DIB_RGB_COLORS, SRCCOPY);
  } else {
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, RGB(190, 190, 190));
    RECT rc = g_camViewRect;
    const wchar_t* text = L"等待画面…";
    DrawTextW(dc, text, -1, &rc, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
  }
  if (buffered) BitBlt(target, 0, 0, width, height, g_camCanvas, 0, 0, SRCCOPY);
}

void refreshCameraPreview(HWND hwnd) {
  if (hwnd != g_camPreview || !g_camera) return;
  if (!IsIconic(hwnd)) {
    std::vector<unsigned char> frame;
    int width = 0;
    int height = 0;
    bool bottomUp = false;
    long long seq = g_camFrameSeq;
    if (g_camera->latestFrame(width, height, bottomUp, frame, seq)) {
      g_camFrame = std::move(frame);
      g_camFrameW = width;
      g_camFrameH = height;
      g_camFrameBottomUp = bottomUp;
      g_camFrameSeq = seq;
      InvalidateRect(hwnd, &g_camViewRect, FALSE);
    }
  }
  std::wstring status = GetTickCount64() < g_camNoticeUntil ? g_camNotice : cameraPreviewStatus();
  if (status != g_camStatusCache) {
    g_camStatusCache = status;
    if (HWND item = GetDlgItem(hwnd, IDC_CAM_STATUS)) SetWindowTextW(item, status.c_str());
  }
  if (HWND shoot = GetDlgItem(hwnd, IDC_CAM_SHOOT)) EnableWindow(shoot, g_camCapturing ? FALSE : TRUE);
}

void toggleCameraFullscreen(HWND hwnd) {
  if (!g_camFullscreen) {
    GetWindowRect(hwnd, &g_camSavedRect);
    g_camSavedStyle = GetWindowLongW(hwnd, GWL_STYLE);
    g_camSavedExStyle = GetWindowLongW(hwnd, GWL_EXSTYLE);
    HMONITOR monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info{};
    info.cbSize = sizeof(info);
    if (!GetMonitorInfoW(monitor, &info)) return;
    SetWindowLongW(hwnd, GWL_STYLE, WS_POPUP | WS_VISIBLE);
    SetWindowLongW(hwnd, GWL_EXSTYLE, g_camSavedExStyle & ~static_cast<LONG>(WS_EX_APPWINDOW));
    SetWindowPos(hwnd, HWND_TOP, info.rcMonitor.left, info.rcMonitor.top, info.rcMonitor.right - info.rcMonitor.left,
                 info.rcMonitor.bottom - info.rcMonitor.top, SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    g_camFullscreen = true;
  } else {
    SetWindowLongW(hwnd, GWL_STYLE, g_camSavedStyle);
    SetWindowLongW(hwnd, GWL_EXSTYLE, g_camSavedExStyle);
    SetWindowPos(hwnd, HWND_TOP, g_camSavedRect.left, g_camSavedRect.top, g_camSavedRect.right - g_camSavedRect.left,
                 g_camSavedRect.bottom - g_camSavedRect.top, SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    g_camFullscreen = false;
  }
  layoutCameraPreview(hwnd);
  InvalidateRect(hwnd, nullptr, FALSE);
}

LRESULT CALLBACK cameraPreviewProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_CREATE:
      addChild(hwnd, L"STATIC", L"", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_CAM_STATUS, 0, 0, dp(100), dp(22));
      addChild(hwnd, L"BUTTON", L"拍照", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_CAM_SHOOT, 0, 0, dp(110), dp(30));
      addChild(hwnd, L"BUTTON", L"重新测光", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_CAM_RELOCK, 0, 0, dp(96), dp(30));
      addChild(hwnd, L"BUTTON", L"打开截图目录", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_CAM_OPEN, 0, 0, dp(130), dp(30));
      addChild(hwnd, L"BUTTON", L"全屏", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_CAM_FULLSCREEN, 0, 0, dp(96), dp(30));
      addChild(hwnd, L"BUTTON", L"关闭", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_CAM_CLOSE, 0, 0, dp(88), dp(30));
      g_camFrame.clear();
      g_camFrameW = 0;
      g_camFrameH = 0;
      g_camFrameBottomUp = false;
      g_camFrameSeq = 0;
      g_camCapturing = false;
      g_camStatusCache.clear();
      g_camNotice.clear();
      g_camNoticeUntil = 0;
      layoutCameraPreview(hwnd);
      if (g_camera) {
        std::string error;
        if (!g_camera->startPreview(error)) {
          g_camNotice = utf8ToWide(error);
          g_camNoticeUntil = GetTickCount64() + 6000;
        }
      }
      SetTimer(hwnd, 1, 33, nullptr);
      return 0;
    case WM_SIZE:
      layoutCameraPreview(hwnd);
      InvalidateRect(hwnd, nullptr, FALSE);
      return 0;
    case WM_TIMER:
      if (wParam == 1) refreshCameraPreview(hwnd);
      return 0;
    case WM_PAINT: {
      PAINTSTRUCT ps{};
      HDC dc = BeginPaint(hwnd, &ps);
      paintCameraPreview(dc);
      EndPaint(hwnd, &ps);
      return 0;
    }
    case WM_ERASEBKGND:
      return 1;
    case WM_COMMAND:
      if (LOWORD(wParam) == IDC_CAM_SHOOT) {
        if (g_capturingShot) return 0;
        auto views = g_tasks ? g_tasks->views() : std::vector<TaskView>{};
        const TaskView* view = currentView(views);
        if (view && view->camera) {
          startCameraShotForTask(view->taskId);
          return 0;
        }
        if (g_camCapturing) return 0;
        g_camCapturing = true;
        if (HWND shoot = GetDlgItem(hwnd, IDC_CAM_SHOOT)) EnableWindow(shoot, FALSE);
        std::thread([] {
          std::string path;
          std::string error;
          bool ok = g_camera && g_camera->captureStill(path, error);
          std::wstring message = ok ? L"已保存 " + fileNameOf(path)
                                    : L"拍照失败：" + utf8ToWide(error.empty() ? "未知原因" : error);
          auto* text = new std::wstring(message);
          HWND target = g_camPreview;
          if (!target || !PostMessageW(target, WM_APP_CAMERA_MESSAGE, ok ? 1 : 0, reinterpret_cast<LPARAM>(text))) {
            delete text;
          }
        }).detach();
      } else if (LOWORD(wParam) == IDC_CAM_RELOCK) {
        if (g_camera) g_camera->requestExposureRelock();
        g_camNotice = L"正在重新测光…";
        g_camNoticeUntil = GetTickCount64() + 1800;
        g_camStatusCache.clear();
      } else if (LOWORD(wParam) == IDC_CAM_OPEN) {
        if (g_camera) openDirectoryInExplorer(hwnd, g_camera->captureDir());
      } else if (LOWORD(wParam) == IDC_CAM_FULLSCREEN) {
        toggleCameraFullscreen(hwnd);
      } else if (LOWORD(wParam) == IDC_CAM_CLOSE) {
        DestroyWindow(hwnd);
      }
      return 0;
    case WM_KEYDOWN:
      if (wParam == VK_ESCAPE && g_camFullscreen) {
        toggleCameraFullscreen(hwnd);
      }
      return 0;
    case WM_APP_CAMERA_MESSAGE: {
      g_camCapturing = false;
      std::wstring message;
      if (lParam) {
        auto* text = reinterpret_cast<std::wstring*>(lParam);
        message = *text;
        delete text;
      }
      if (!message.empty()) {
        g_camNotice = message;
        g_camNoticeUntil = GetTickCount64() + 5000;
        g_camStatusCache.clear();
      }
      return 0;
    }
    case WM_CLOSE:
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      KillTimer(hwnd, 1);
      if (g_camera) g_camera->stopPreview();
      releaseCameraCanvas();
      g_camFrame.clear();
      g_camFrameW = 0;
      g_camFrameH = 0;
      g_camFrameSeq = 0;
      g_camStatusCache.clear();
      g_camNotice.clear();
      g_camNoticeUntil = 0;
      g_camFullscreen = false;
      if (hwnd == g_camPreview) g_camPreview = nullptr;
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

void openCameraPreview() {
  if (!g_inst) return;
  if (g_camPreview && IsWindow(g_camPreview)) {
    ShowWindow(g_camPreview, SW_SHOW);
    SetForegroundWindow(g_camPreview);
    return;
  }
  static bool registered = false;
  if (!registered) {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = cameraPreviewProc;
    wc.hInstance = g_inst;
    wc.lpszClassName = kCameraPreviewClass;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    wc.hIcon = g_iconBig;
    wc.hIconSm = g_iconSmall;
    RegisterClassExW(&wc);
    registered = true;
  }
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int workW = static_cast<int>(work.right - work.left);
  int workH = static_cast<int>(work.bottom - work.top);
  int width = std::min(dp(960), std::max(dp(560), workW - dp(24)));
  int height = std::min(dp(760), std::max(dp(420), workH - dp(24)));
  int x = work.left + std::max(0, (workW - width) / 2);
  int y = work.top + std::max(0, (workH - height) / 2);
  DWORD exStyle = WS_EX_APPWINDOW;
  if (g_alwaysOnTop) exStyle |= WS_EX_TOPMOST;
  g_camPreview = CreateWindowExW(exStyle, kCameraPreviewClass, L"CCD 相机预览",
                                 WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, x, y, width, height, g_hwnd, nullptr, g_inst,
                                 nullptr);
  if (!g_camPreview) return;
  ShowWindow(g_camPreview, SW_SHOW);
  SetForegroundWindow(g_camPreview);
}

// ---------------- 拍照取证：拍照 + 标注 ----------------

struct ShotCaptureOutcome {
  bool ok = false;
  std::string error;
  CameraShot shot;
};

void startCameraShotForTask(const std::string& taskId) {
  if (g_capturingShot || !g_camera || taskId.empty()) return;
  CameraShot record;
  if (!shot::create(exeDirectory(), taskId, record)) {
    g_shotNotice = L"无法创建拍照目录";
    g_shotNoticeUntil = GetTickCount64() + 5000;
    layoutPanel();
    return;
  }
  g_capturingShot = true;
  g_shotNotice = L"正在拍照…";
  g_shotNoticeUntil = GetTickCount64() + 8000;
  layoutPanel();
  std::thread([record]() mutable {
    auto* outcome = new ShotCaptureOutcome();
    outcome->shot = record;
    std::string error;
    outcome->ok = g_camera && g_camera->captureTo(record.originalPath, error);
    outcome->error = error;
    if (!outcome->ok) shot::remove(record);
    HWND target = g_hwnd;
    if (!target || !PostMessageW(target, WM_APP_SHOT_CAPTURED, 0, reinterpret_cast<LPARAM>(outcome))) {
      if (outcome->ok) shot::remove(record);
      delete outcome;
    }
  }).detach();
}

void releaseEditorCanvas() {
  if (g_editCanvasDc) {
    if (g_editCanvasOld) SelectObject(g_editCanvasDc, g_editCanvasOld);
    DeleteDC(g_editCanvasDc);
    g_editCanvasDc = nullptr;
    g_editCanvasOld = nullptr;
  }
  if (g_editCanvasBmp) {
    DeleteObject(g_editCanvasBmp);
    g_editCanvasBmp = nullptr;
  }
  g_editCanvasWidth = 0;
  g_editCanvasHeight = 0;
}

bool ensureEditorCanvas(HDC reference, int width, int height) {
  if (g_editCanvasDc && g_editCanvasBmp && g_editCanvasWidth == width && g_editCanvasHeight == height) return true;
  releaseEditorCanvas();
  g_editCanvasDc = CreateCompatibleDC(reference);
  if (!g_editCanvasDc) return false;
  g_editCanvasBmp = CreateCompatibleBitmap(reference, width, height);
  if (!g_editCanvasBmp) {
    DeleteDC(g_editCanvasDc);
    g_editCanvasDc = nullptr;
    return false;
  }
  g_editCanvasOld = SelectObject(g_editCanvasDc, g_editCanvasBmp);
  g_editCanvasWidth = width;
  g_editCanvasHeight = height;
  return true;
}

void rebuildEditorView() {
  if (g_editViewBmp) {
    DeleteObject(g_editViewBmp);
    g_editViewBmp = nullptr;
  }
  int width = g_editCanvasRect.right - g_editCanvasRect.left;
  int height = g_editCanvasRect.bottom - g_editCanvasRect.top;
  if (width <= 0 || height <= 0 || g_editShot.originalPath.empty()) return;
  int outWidth = 0;
  int outHeight = 0;
  g_editViewBmp = bitmapFromFileScaled(g_editShot.originalPath, width, height, outWidth, outHeight);
}

void editorUpdateMapping(HWND hwnd) {
  RECT client{};
  GetClientRect(hwnd, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  int margin = dp(12);
  int hintH = dp(22);
  int barH = dp(34);
  int descLabelH = dp(18);
  int descH = dp(54);
  int descBlock = descLabelH + dp(4) + descH + dp(8);
  int areaW = std::max(dp(120), width - margin * 2);
  int areaH = std::max(dp(120), height - margin * 2 - hintH - dp(6) - descBlock - barH - dp(6));
  double scale = 1.0;
  if (g_editImageW > 0 && g_editImageH > 0) {
    scale = std::min(static_cast<double>(areaW) / g_editImageW, static_cast<double>(areaH) / g_editImageH);
  }
  int viewW = std::max(1, static_cast<int>(g_editImageW * scale));
  int viewH = std::max(1, static_cast<int>(g_editImageH * scale));
  g_editScale = scale;
  g_editOffsetX = margin + (areaW - viewW) / 2;
  g_editOffsetY = margin + hintH + dp(6) + (areaH - viewH) / 2;
  g_editCanvasRect = {g_editOffsetX, g_editOffsetY, g_editOffsetX + viewW, g_editOffsetY + viewH};
}

void editorLayout(HWND hwnd) {
  editorUpdateMapping(hwnd);
  RECT client{};
  GetClientRect(hwnd, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  int margin = dp(12);
  int hintH = dp(22);
  int barH = dp(34);
  int descLabelH = dp(18);
  int descH = dp(54);
  int areaW = std::max(dp(120), width - margin * 2);
  if (HWND hint = GetDlgItem(hwnd, IDC_SHOT_HINT)) {
    MoveWindow(hint, margin, margin, areaW, hintH, TRUE);
  }
  int y = height - margin - barH;
  int descTop = g_editCanvasRect.bottom + dp(8);
  if (HWND label = GetDlgItem(hwnd, IDC_SHOT_DESC_LABEL)) {
    MoveWindow(label, margin, descTop, areaW, descLabelH, TRUE);
  }
  if (HWND desc = GetDlgItem(hwnd, IDC_SHOT_DESC)) {
    MoveWindow(desc, margin, descTop + descLabelH + dp(4), areaW, descH, TRUE);
  }
  int x = margin;
  auto place = [&](int id, const wchar_t* label, int w) {
    if (HWND button = GetDlgItem(hwnd, id)) {
      MoveWindow(button, x, y, w, barH, TRUE);
      SetWindowTextW(button, label);
    }
    x += w + dp(8);
  };
  place(IDC_SHOT_UNDO, L"撤销", dp(84));
  place(IDC_SHOT_REDO, L"重做", dp(84));
  place(IDC_SHOT_RESET, L"还原原图", dp(104));
  place(IDC_SHOT_DELETE, L"删除照片", dp(104));
  int saveW = dp(96);
  int closeW = dp(88);
  if (HWND save = GetDlgItem(hwnd, IDC_SHOT_SAVE)) {
    MoveWindow(save, width - margin - closeW - dp(8) - saveW, y, saveW, barH, TRUE);
  }
  if (HWND close = GetDlgItem(hwnd, IDC_SHOT_CLOSE)) {
    MoveWindow(close, width - margin - closeW, y, closeW, barH, TRUE);
  }
  rebuildEditorView();
}

void editorPaint(HDC target) {
  RECT client{};
  GetClientRect(g_shotEditor, &client);
  int width = client.right - client.left;
  int height = client.bottom - client.top;
  if (width <= 0 || height <= 0) return;
  bool buffered = ensureEditorCanvas(target, width, height);
  HDC dc = buffered ? g_editCanvasDc : target;
  FillRect(dc, &client, GetSysColorBrush(COLOR_BTNFACE));

  HBRUSH frame = CreateSolidBrush(RGB(18, 18, 18));
  FillRect(dc, &g_editCanvasRect, frame);
  DeleteObject(frame);
  if (g_editViewBmp) {
    HDC mem = CreateCompatibleDC(dc);
    HGDIOBJ old = SelectObject(mem, g_editViewBmp);
    BitBlt(dc, g_editCanvasRect.left, g_editCanvasRect.top, g_editCanvasRect.right - g_editCanvasRect.left,
           g_editCanvasRect.bottom - g_editCanvasRect.top, mem, 0, 0, SRCCOPY);
    SelectObject(mem, old);
    DeleteDC(mem);
  }

  HPEN pen = CreatePen(PS_SOLID, std::max(2, dp(2)), RGB(226, 32, 32));
  HGDIOBJ oldPen = SelectObject(dc, pen);
  HGDIOBJ oldBrush = SelectObject(dc, GetStockObject(NULL_BRUSH));
  auto drawMark = [&](const ShotEllipse& mark) {
    int cx = g_editOffsetX + static_cast<int>(mark.cx * g_editScale);
    int cy = g_editOffsetY + static_cast<int>(mark.cy * g_editScale);
    int rx = std::max(1, static_cast<int>(mark.rx * g_editScale));
    int ry = std::max(1, static_cast<int>(mark.ry * g_editScale));
    Ellipse(dc, cx - rx, cy - ry, cx + rx, cy + ry);
  };
  for (const auto& mark : g_editMarks) drawMark(mark);
  if (g_editDragging && g_editHasPending) drawMark(g_editPending);
  SelectObject(dc, oldBrush);
  SelectObject(dc, oldPen);
  DeleteObject(pen);

  if (buffered) BitBlt(target, 0, 0, width, height, g_editCanvasDc, 0, 0, SRCCOPY);
}

bool editorPointToImage(int x, int y, double& imageX, double& imageY) {
  if (x < g_editCanvasRect.left || x >= g_editCanvasRect.right || y < g_editCanvasRect.top ||
      y >= g_editCanvasRect.bottom || g_editScale <= 0) {
    return false;
  }
  imageX = (x - g_editOffsetX) / g_editScale;
  imageY = (y - g_editOffsetY) / g_editScale;
  return true;
}

void editorPushHistory() {
  if (g_editHistoryPos + 1 < static_cast<int>(g_editHistory.size())) {
    g_editHistory.resize(static_cast<size_t>(g_editHistoryPos + 1));
  }
  g_editHistory.push_back(g_editMarks);
  g_editHistoryPos = static_cast<int>(g_editHistory.size()) - 1;
}

void editorUndo() {
  if (g_editHistoryPos <= 0) return;
  --g_editHistoryPos;
  g_editMarks = g_editHistory[static_cast<size_t>(g_editHistoryPos)];
  InvalidateRect(g_shotEditor, &g_editCanvasRect, FALSE);
}

void editorRedo() {
  if (g_editHistoryPos + 1 >= static_cast<int>(g_editHistory.size())) return;
  ++g_editHistoryPos;
  g_editMarks = g_editHistory[static_cast<size_t>(g_editHistoryPos)];
  InvalidateRect(g_shotEditor, &g_editCanvasRect, FALSE);
}

void editorDiscardDraft() {
  if (g_editIndex < 0) shot::remove(g_editShot);
}

std::wstring editorDescription(HWND hwnd) {
  HWND edit = GetDlgItem(hwnd, IDC_SHOT_DESC);
  if (!edit) return L"";
  int length = GetWindowTextLengthW(edit);
  std::wstring text(static_cast<size_t>(length + 1), L'\0');
  if (length > 0) GetWindowTextW(edit, &text[0], length + 1);
  text.resize(wcslen(text.c_str()));
  return trimWide(text);
}

void editorSave(HWND hwnd) {
  if (!g_tasks) return;
  CameraShot record = g_editShot;
  record.marks = g_editMarks;
  record.description = wideToUtf8(editorDescription(hwnd));
  std::string error;
  if (!shot::save(record, error)) {
    MessageBoxW(hwnd, utf8ToWide(error).c_str(), L"保存失败", MB_ICONWARNING | MB_OK);
    return;
  }
  std::string imagePath = record.marked && !record.markedPath.empty() ? record.markedPath : record.originalPath;
  std::string base64 = readFileBase64(imagePath);
  if (base64.empty()) {
    MessageBoxW(hwnd, L"读取图片失败，无法填入任务", L"保存失败", MB_ICONWARNING | MB_OK);
    return;
  }
  std::string code;
  std::string message;
  if (!g_tasks->attachCameraShot(record.taskId, record.fileName, "image/jpeg", base64, record.description, code,
                                 message)) {
    MessageBoxW(hwnd, utf8ToWide(message).c_str(), L"保存失败", MB_ICONWARNING | MB_OK);
    return;
  }
  record.code = code;
  g_editShot = record;
  if (g_editIndex >= 0 && g_editIndex < static_cast<int>(g_shots.size())) {
    g_shots[static_cast<size_t>(g_editIndex)] = record;
  } else {
    g_shots.push_back(record);
    g_editIndex = static_cast<int>(g_shots.size()) - 1;
  }
  clearShotThumbs();
  g_shotNotice = utf8ToWide(message);
  g_shotNoticeUntil = GetTickCount64() + 6000;
  g_editIndex = -2;  // 已保存，销毁窗口时不要删照片
  DestroyWindow(hwnd);
  layoutPanel();
}

void editorDelete(HWND hwnd) {
  if (MessageBoxW(hwnd, L"删除这张照片？删除后任务里也不再包含它。", L"删除照片",
                  MB_ICONQUESTION | MB_YESNO | MB_DEFBUTTON2) != IDYES) {
    return;
  }
  if (g_editIndex >= 0 && g_editIndex < static_cast<int>(g_shots.size())) {
    std::string message;
    if (g_tasks) g_tasks->detachCameraShot(g_shots[static_cast<size_t>(g_editIndex)].taskId,
                                           g_shots[static_cast<size_t>(g_editIndex)].fileName, message);
    shot::remove(g_shots[static_cast<size_t>(g_editIndex)]);
    g_shots.erase(g_shots.begin() + g_editIndex);
  } else {
    shot::remove(g_editShot);
  }
  clearShotThumbs();
  g_editIndex = -2;
  g_shotNotice = L"已删除照片";
  g_shotNoticeUntil = GetTickCount64() + 4000;
  DestroyWindow(hwnd);
  layoutPanel();
}

LRESULT CALLBACK shotEditorProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_CREATE: {
      addChild(hwnd, L"STATIC", L"", 0, SS_LEFT | SS_ENDELLIPSIS, IDC_SHOT_HINT, 0, 0, dp(100), dp(22));
      addChild(hwnd, L"BUTTON", L"撤销", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SHOT_UNDO, 0, 0, dp(84), dp(34));
      addChild(hwnd, L"BUTTON", L"重做", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SHOT_REDO, 0, 0, dp(84), dp(34));
      addChild(hwnd, L"BUTTON", L"还原原图", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SHOT_RESET, 0, 0, dp(104), dp(34));
      addChild(hwnd, L"BUTTON", L"删除照片", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SHOT_DELETE, 0, 0, dp(104), dp(34));
      addChild(hwnd, L"BUTTON", L"保存", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SHOT_SAVE, 0, 0, dp(96), dp(34));
      addChild(hwnd, L"BUTTON", L"关闭", 0, BS_PUSHBUTTON | WS_TABSTOP, IDC_SHOT_CLOSE, 0, 0, dp(88), dp(34));
      addChild(hwnd, L"STATIC", L"描述", 0, SS_LEFT, IDC_SHOT_DESC_LABEL, 0, 0, dp(100), dp(18));
      HWND desc = addChild(hwnd, L"EDIT", L"", WS_EX_CLIENTEDGE,
                           ES_MULTILINE | ES_AUTOVSCROLL | ES_WANTRETURN | WS_VSCROLL | WS_TABSTOP, IDC_SHOT_DESC, 0, 0,
                           dp(100), dp(54));
      if (desc) SendMessageW(desc, EM_SETLIMITTEXT, 500, 0);
      editorLayout(hwnd);
      if (HWND hint = GetDlgItem(hwnd, IDC_SHOT_HINT)) {
        SetWindowTextW(hint, L"按住鼠标在照片上拖动，画红圈标注有问题的位置；可以画多个。");
      }
      return 0;
    }
    case WM_SIZE:
      editorLayout(hwnd);
      InvalidateRect(hwnd, nullptr, FALSE);
      return 0;
    case WM_PAINT: {
      PAINTSTRUCT ps{};
      HDC dc = BeginPaint(hwnd, &ps);
      editorPaint(dc);
      EndPaint(hwnd, &ps);
      return 0;
    }
    case WM_ERASEBKGND:
      return 1;
    case WM_LBUTTONDOWN: {
      editorUpdateMapping(hwnd);
      double imageX = 0;
      double imageY = 0;
      if (!editorPointToImage(GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam), imageX, imageY)) return 0;
      g_editDragging = true;
      g_editHasPending = false;
      g_editStartX = imageX;
      g_editStartY = imageY;
      SetCapture(hwnd);
      return 0;
    }
    case WM_MOUSEMOVE: {
      if (!g_editDragging) return 0;
      double imageX = 0;
      double imageY = 0;
      if (!editorPointToImage(GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam), imageX, imageY)) return 0;
      g_editPending.cx = (g_editStartX + imageX) / 2;
      g_editPending.cy = (g_editStartY + imageY) / 2;
      g_editPending.rx = std::fabs(imageX - g_editStartX) / 2;
      g_editPending.ry = std::fabs(imageY - g_editStartY) / 2;
      g_editHasPending = true;
      InvalidateRect(hwnd, &g_editCanvasRect, FALSE);
      return 0;
    }
    case WM_LBUTTONUP: {
      if (!g_editDragging) return 0;
      g_editDragging = false;
      ReleaseCapture();
      if (g_editHasPending && (g_editPending.rx > 1.5 || g_editPending.ry > 1.5)) {
        g_editMarks.push_back(g_editPending);
        editorPushHistory();
      }
      g_editHasPending = false;
      InvalidateRect(hwnd, &g_editCanvasRect, FALSE);
      return 0;
    }
    case WM_COMMAND:
      if (LOWORD(wParam) == IDC_SHOT_UNDO) {
        editorUndo();
      } else if (LOWORD(wParam) == IDC_SHOT_REDO) {
        editorRedo();
      } else if (LOWORD(wParam) == IDC_SHOT_RESET) {
        if (!g_editMarks.empty()) {
          g_editMarks.clear();
          editorPushHistory();
          InvalidateRect(hwnd, &g_editCanvasRect, FALSE);
        }
      } else if (LOWORD(wParam) == IDC_SHOT_DELETE) {
        editorDelete(hwnd);
      } else if (LOWORD(wParam) == IDC_SHOT_SAVE) {
        editorSave(hwnd);
      } else if (LOWORD(wParam) == IDC_SHOT_CLOSE) {
        editorDiscardDraft();
        g_editIndex = -2;
        DestroyWindow(hwnd);
        layoutPanel();
      }
      return 0;
    case WM_KEYDOWN:
      if (wParam == VK_ESCAPE) {
        editorDiscardDraft();
        g_editIndex = -2;
        DestroyWindow(hwnd);
        layoutPanel();
      } else if (wParam == 'Z' && (GetKeyState(VK_CONTROL) & 0x8000)) {
        editorUndo();
      } else if (wParam == 'Y' && (GetKeyState(VK_CONTROL) & 0x8000)) {
        editorRedo();
      }
      return 0;
    case WM_CLOSE:
      editorDiscardDraft();
      g_editIndex = -2;
      DestroyWindow(hwnd);
      layoutPanel();
      return 0;
    case WM_DESTROY:
      releaseEditorCanvas();
      if (g_editViewBmp) {
        DeleteObject(g_editViewBmp);
        g_editViewBmp = nullptr;
      }
      delete g_editImage;
      g_editImage = nullptr;
      g_editImageW = 0;
      g_editImageH = 0;
      g_editMarks.clear();
      g_editHistory.clear();
      g_editHistoryPos = 0;
      if (hwnd == g_shotEditor) g_shotEditor = nullptr;
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

void openShotEditor(int index) {
  if (!g_inst) return;
  CameraShot record;
  if (index >= 0 && index < static_cast<int>(g_shots.size())) {
    record = g_shots[static_cast<size_t>(index)];
    shot::load(record);
  } else {
    record = g_pendingShot;
  }
  if (record.originalPath.empty()) return;

  if (g_shotEditor && IsWindow(g_shotEditor)) {
    // 关掉旧的编辑窗口；如果是未保存的草稿，连同文件一起丢掉。
    if (g_editIndex < 0) shot::remove(g_editShot);
    DestroyWindow(g_shotEditor);
  }

  g_editShot = record;
  g_editIndex = (index >= 0 && index < static_cast<int>(g_shots.size())) ? index : -1;
  g_editMarks = record.marks;
  g_editHistory.clear();
  g_editHistory.push_back(g_editMarks);
  g_editHistoryPos = 0;
  g_editDragging = false;
  g_editHasPending = false;

  delete g_editImage;
  g_editImage = new Gdiplus::Bitmap(utf8ToWide(record.originalPath).c_str());
  if (g_editImage->GetLastStatus() != Gdiplus::Ok) {
    delete g_editImage;
    g_editImage = nullptr;
    MessageBoxW(g_hwnd, L"无法打开照片", L"照片预览", MB_ICONWARNING | MB_OK);
    return;
  }
  g_editImageW = static_cast<int>(g_editImage->GetWidth());
  g_editImageH = static_cast<int>(g_editImage->GetHeight());
  if (g_editImageW <= 0 || g_editImageH <= 0) {
    delete g_editImage;
    g_editImage = nullptr;
    return;
  }

  static bool registered = false;
  if (!registered) {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = shotEditorProc;
    wc.hInstance = g_inst;
    wc.lpszClassName = L"MeasurementAdapterShotEditor";
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    wc.hIcon = g_iconBig;
    wc.hIconSm = g_iconSmall;
    RegisterClassExW(&wc);
    registered = true;
  }
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int workW = static_cast<int>(work.right - work.left);
  int workH = static_cast<int>(work.bottom - work.top);
  int width = std::min(dp(1040), std::max(dp(620), workW - dp(32)));
  int height = std::min(dp(820), std::max(dp(520), workH - dp(32)));
  int x = work.left + std::max(0, (workW - width) / 2);
  int y = work.top + std::max(0, (workH - height) / 2);
  DWORD exStyle = WS_EX_APPWINDOW;
  if (g_alwaysOnTop) exStyle |= WS_EX_TOPMOST;
  g_shotEditor = CreateWindowExW(exStyle, L"MeasurementAdapterShotEditor", L"照片标注",
                                 WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, x, y, width, height, g_hwnd, nullptr, g_inst,
                                 nullptr);
  if (!g_shotEditor) return;
  if (HWND desc = GetDlgItem(g_shotEditor, IDC_SHOT_DESC)) {
    SetWindowTextW(desc, utf8ToWide(g_editShot.description).c_str());
  }
  SetWindowPos(g_shotEditor, g_alwaysOnTop ? HWND_TOPMOST : HWND_TOP, 0, 0, 0, 0,
               SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
  ShowWindow(g_shotEditor, SW_SHOW);
  SetForegroundWindow(g_shotEditor);
  SetActiveWindow(g_shotEditor);
  SetFocus(g_shotEditor);
  InvalidateRect(g_shotEditor, nullptr, FALSE);
}

void closeTaskFromPanel() {
  if (!g_tasks || g_tasks->processMode() != TaskService::ProcessMode::Queue) return;
  auto views = g_tasks->views();
  if (views.empty()) return;
  std::string picked;
  if (views.size() == 1) {
    picked = views[0].taskId;
  } else {
    HMENU menu = CreatePopupMenu();
    AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, L"选择要关闭的任务");
    for (size_t i = 0; i < views.size(); ++i) {
      std::wstring label = utf8ToWide(views[i].deviceName + "  " + views[i].taskId);
      AppendMenuW(menu, MF_STRING, ID_SWITCH_BASE + static_cast<UINT>(i), label.c_str());
    }
    POINT pt{};
    GetCursorPos(&pt);
    SetForegroundWindow(g_hwnd);
    int cmd = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_LEFTALIGN, pt.x, pt.y, 0, g_hwnd, nullptr);
    DestroyMenu(menu);
    if (cmd < static_cast<int>(ID_SWITCH_BASE)) return;
    size_t index = static_cast<size_t>(cmd - static_cast<int>(ID_SWITCH_BASE));
    if (index >= views.size()) return;
    picked = views[index].taskId;
  }
  std::wstring prompt = L"强制关闭任务 " + utf8ToWide(picked) + L" ？\n该任务会从本机队列移除，不会回调服务端。";
  if (MessageBoxW(g_hwnd, prompt.c_str(), L"关闭任务", MB_YESNO | MB_ICONWARNING) != IDYES) return;
  HttpResult result = g_tasks->closeTask(picked);
  if (result.status < 200 || result.status >= 300) {
    std::string message = "无法关闭任务";
    if (result.body.contains("message") && result.body["message"].is_string()) {
      message = result.body["message"].get<std::string>();
    }
    g_notice = utf8ToWide(message);
    layoutPanel();
    MessageBoxW(g_hwnd, g_notice.c_str(), L"测量适配程序", MB_ICONWARNING | MB_OK);
    return;
  }
  layoutPanel();
}

void showTrayMenu() {
  HMENU menu = CreatePopupMenu();
  AppendMenuW(menu, MF_STRING, ID_TRAY_SHOW, L"显示面板");
  AppendMenuW(menu, MF_STRING, ID_TRAY_SETTINGS, L"设置");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING | (g_alwaysOnTop ? MF_CHECKED : 0), ID_TRAY_TOPMOST, L"窗口始终居于最上");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  std::wstring version = std::wstring(L"版本 ") + kAppVersion;
  AppendMenuW(menu, MF_STRING | MF_GRAYED, ID_TRAY_VERSION, version.c_str());
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING, ID_TRAY_EXIT, L"退出");
  POINT pt{};
  GetCursorPos(&pt);
  SetForegroundWindow(g_hwnd);
  TrackPopupMenu(menu, TPM_RIGHTBUTTON | TPM_RIGHTALIGN | TPM_BOTTOMALIGN, pt.x, pt.y, 0, g_hwnd, nullptr);
  PostMessageW(g_hwnd, WM_NULL, 0, 0);
  DestroyMenu(menu);
}

LRESULT CALLBACK panelProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  if (g_taskbarCreated != 0 && msg == g_taskbarCreated) {
    Shell_NotifyIconW(NIM_ADD, &g_nid);
    return 0;
  }
  switch (msg) {
    case WM_CREATE:
      return 0;
    case WM_ERASEBKGND:
      return 1;
    case WM_PAINT: {
      PAINTSTRUCT ps{};
      HDC hdc = BeginPaint(hwnd, &ps);
      paint(hdc);
      EndPaint(hwnd, &ps);
      return 0;
    }
    case WM_APP_REFRESH:
      if (wParam) {
        g_followLatest = true;
        if (!g_submitting) {
          g_notice.clear();
          g_undelivered = false;
        }
        // 新测量任务到达时把面板唤到前台，避免面板被隐藏/最小化时操作员看不到任务
        if (IsIconic(g_hwnd)) {
          ShowWindow(g_hwnd, SW_RESTORE);
        } else {
          ShowWindow(g_hwnd, SW_SHOW);
        }
        SetForegroundWindow(g_hwnd);
      }
      layoutPanel();
      return 0;
    case WM_APP_WARN: {
      g_submitting = false;
      std::wstring notice;
      if (lParam) {
        auto* text = reinterpret_cast<std::wstring*>(lParam);
        notice = *text;
        delete text;
      }
      g_notice = notice;
      g_undelivered = !notice.empty();
      layoutPanel();
      return 0;
    }
    case WM_APP_SHOT_CAPTURED: {
      auto* outcome = reinterpret_cast<ShotCaptureOutcome*>(lParam);
      if (outcome) {
        g_capturingShot = false;
        if (outcome->ok) {
          g_pendingShot = outcome->shot;
          g_pendingShot.marks.clear();
          g_shotNotice.clear();
          g_shotNoticeUntil = 0;
          openShotEditor(-1);
        } else {
          g_shotNotice = L"拍照失败：" + utf8ToWide(outcome->error);
          g_shotNoticeUntil = GetTickCount64() + 6000;
        }
        delete outcome;
      }
      layoutPanel();
      return 0;
    }
    case WM_APP_ENDO_MESSAGE: {
      std::wstring message;
      if (lParam) {
        auto* text = reinterpret_cast<std::wstring*>(lParam);
        message = *text;
        delete text;
      }
      if (wParam) {
        notifyEndoscopeBalloon("内窥镜采图", wideToUtf8(message), false);
      } else if (!message.empty()) {
        MessageBoxW(g_hwnd, message.c_str(), L"内窥镜", MB_ICONWARNING | MB_OK);
      }
      layoutPanel();
      return 0;
    }
    case WM_APP_TOAST: {
      auto* request = reinterpret_cast<ToastRequest*>(lParam);
      if (request) {
        showToast(request->title, request->text, request->warning);
        delete request;
      }
      return 0;
    }
    case WM_MOUSEWHEEL: {
      int delta = GET_WHEEL_DELTA_WPARAM(wParam);
      if (delta == 0 || g_bodyHeight <= g_viewHeight) return 0;
      g_scroll -= (delta / WHEEL_DELTA) * dp(48);
      clampScroll();
      updateThumb();
      InvalidateRect(hwnd, nullptr, FALSE);
      return 0;
    }
    case WM_LBUTTONDOWN: {
      POINT pt{GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam)};
      if (g_thumbVisible && PtInRect(&g_thumb, pt)) {
        g_dragThumb = true;
        g_dragY = pt.y;
        g_dragScroll = g_scroll;
        SetCapture(hwnd);
        return 0;
      }
      if (g_thumbVisible && PtInRect(&g_track, pt)) {
        int page = std::max(dp(48), g_viewHeight * 4 / 5);
        g_scroll += pt.y < g_thumb.top ? -page : page;
        clampScroll();
        updateThumb();
        InvalidateRect(hwnd, nullptr, FALSE);
        return 0;
      }
      g_pressed = hitTest(pt.x, pt.y);
      if (g_pressed >= 0) SetCapture(hwnd);
      return 0;
    }
    case WM_MOUSEMOVE:
      if (g_dragThumb) {
        int trackH = g_track.bottom - g_track.top;
        int thumbH = g_thumb.bottom - g_thumb.top;
        int travel = std::max(1, trackH - thumbH);
        int maxScroll = std::max(0, g_bodyHeight - g_viewHeight);
        g_scroll = g_dragScroll + (GET_Y_LPARAM(lParam) - g_dragY) * maxScroll / travel;
        clampScroll();
        updateThumb();
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      return 0;
    case WM_LBUTTONUP:
      if (g_dragThumb) {
        g_dragThumb = false;
        if (GetCapture() == hwnd) ReleaseCapture();
        return 0;
      }
      if (GetCapture() == hwnd) ReleaseCapture();
      {
        int hit = hitTest(GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam));
        if (hit == g_pressed) fire(hit);
        g_pressed = -1;
      }
      return 0;
    case WM_DISPLAYCHANGE:
    case WM_SETTINGCHANGE:
      layoutPanel();
      return 0;
    case WM_CLOSE:
      ShowWindow(hwnd, SW_HIDE);
      return 0;
    case WM_TRAY:
      if (lParam == WM_LBUTTONUP || lParam == WM_LBUTTONDBLCLK) {
        showPanel();
      } else if (lParam == WM_RBUTTONUP || lParam == WM_CONTEXTMENU) {
        showTrayMenu();
      }
      return 0;
    case WM_COMMAND:
      if (LOWORD(wParam) == ID_TRAY_SHOW) {
        showPanel();
      } else if (LOWORD(wParam) == ID_TRAY_SETTINGS) {
        openSettings();
      } else if (LOWORD(wParam) == ID_TRAY_TOPMOST) {
        g_alwaysOnTop = !g_alwaysOnTop;
        saveWindowSettings();
        if (g_hwnd) {
          SetWindowPos(g_hwnd, g_alwaysOnTop ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0,
                       SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
        if (g_settings) {
          SetWindowPos(g_settings, g_alwaysOnTop ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0,
                       SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
      } else if (LOWORD(wParam) == ID_TRAY_EXIT) {
        DestroyWindow(hwnd);
      }
      return 0;
    case WM_DESTROY:
      if (g_imageViewer && IsWindow(g_imageViewer)) DestroyWindow(g_imageViewer);
      while (!g_toasts.empty()) DestroyWindow(g_toasts.back()->hwnd);
      Shell_NotifyIconW(NIM_DELETE, &g_nid);
      if (g_iconSmall && g_iconSmall != g_iconBig) DestroyIcon(g_iconSmall);
      if (g_iconBig) DestroyIcon(g_iconBig);
      g_iconSmall = nullptr;
      g_iconBig = nullptr;
      if (g_settingsBmp) DeleteObject(g_settingsBmp);
      if (g_hideBmp) DeleteObject(g_hideBmp);
      g_settingsBmp = nullptr;
      g_hideBmp = nullptr;
      if (g_gdiplus) {
        Gdiplus::GdiplusShutdown(g_gdiplus);
        g_gdiplus = 0;
      }
      PostQuitMessage(0);
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

constexpr wchar_t kImageViewerClass[] = L"MeasurementAdapterImageViewer";

void paintImageViewer(HWND hwnd) {
  PAINTSTRUCT ps{};
  HDC dc = BeginPaint(hwnd, &ps);
  RECT rc{};
  GetClientRect(hwnd, &rc);
  HBRUSH bg = CreateSolidBrush(RGB(18, 18, 20));
  FillRect(dc, &rc, bg);
  DeleteObject(bg);
  int clientW = rc.right - rc.left;
  int clientH = rc.bottom - rc.top;
  if (g_viewerBmp && g_viewerW > 0 && g_viewerH > 0 && clientW > 0 && clientH > 0) {
    double zoom = g_viewerZoom;
    if (g_viewerFit) {
      zoom = std::min(static_cast<double>(clientW) / g_viewerW, static_cast<double>(clientH) / g_viewerH);
      if (zoom > 1.0) zoom = std::min(zoom, 4.0);
    }
    int drawW = std::max(1, static_cast<int>(std::lround(g_viewerW * zoom)));
    int drawH = std::max(1, static_cast<int>(std::lround(g_viewerH * zoom)));
    int drawX = (clientW - drawW) / 2 + g_viewerPanX;
    int drawY = (clientH - drawH) / 2 + g_viewerPanY;
    HDC mem = CreateCompatibleDC(dc);
    HGDIOBJ old = SelectObject(mem, g_viewerBmp);
    SetStretchBltMode(dc, HALFTONE);
    SetBrushOrgEx(dc, 0, 0, nullptr);
    StretchBlt(dc, drawX, drawY, drawW, drawH, mem, 0, 0, g_viewerW, g_viewerH, SRCCOPY);
    SelectObject(mem, old);
    DeleteDC(mem);

    wchar_t tail[160];
    swprintf_s(tail, L" · %d×%d · 缩放 %d%% · 滚轮缩放，拖动平移，双击适应窗口，Esc 关闭", g_viewerW, g_viewerH,
               static_cast<int>(std::lround(zoom * 100.0)));
    std::wstring info = g_viewerName + tail;
    SelectObject(dc, g_font);
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, RGB(198, 202, 210));
    RECT textRc{dp(12), clientH - dp(26), clientW - dp(12), clientH - dp(6)};
    DrawTextW(dc, info.c_str(), -1, &textRc, DT_LEFT | DT_SINGLELINE | DT_END_ELLIPSIS);
  }
  EndPaint(hwnd, &ps);
}

LRESULT CALLBACK imageViewerProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_PAINT:
      paintImageViewer(hwnd);
      return 0;
    case WM_ERASEBKGND:
      return 1;
    case WM_SIZE:
      InvalidateRect(hwnd, nullptr, FALSE);
      return 0;
    case WM_MOUSEWHEEL: {
      int delta = GET_WHEEL_DELTA_WPARAM(wParam);
      if (!g_viewerBmp || delta == 0) return 0;
      g_viewerZoom = std::max(0.05, std::min(8.0, g_viewerZoom * (delta > 0 ? 1.15 : 1.0 / 1.15)));
      g_viewerFit = false;
      InvalidateRect(hwnd, nullptr, FALSE);
      return 0;
    }
    case WM_LBUTTONDOWN:
      if (g_viewerBmp) {
        g_viewerDragging = true;
        g_viewerDragPoint = POINT{GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam)};
        g_viewerDragPanX = g_viewerPanX;
        g_viewerDragPanY = g_viewerPanY;
        SetCapture(hwnd);
      }
      return 0;
    case WM_MOUSEMOVE:
      if (g_viewerDragging) {
        g_viewerPanX = g_viewerDragPanX + GET_X_LPARAM(lParam) - g_viewerDragPoint.x;
        g_viewerPanY = g_viewerDragPanY + GET_Y_LPARAM(lParam) - g_viewerDragPoint.y;
        g_viewerFit = false;
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      return 0;
    case WM_LBUTTONUP:
      if (g_viewerDragging) {
        g_viewerDragging = false;
        if (GetCapture() == hwnd) ReleaseCapture();
      }
      return 0;
    case WM_LBUTTONDBLCLK:
      g_viewerFit = true;
      g_viewerZoom = 1.0;
      g_viewerPanX = 0;
      g_viewerPanY = 0;
      InvalidateRect(hwnd, nullptr, FALSE);
      return 0;
    case WM_KEYDOWN:
      if (wParam == VK_ESCAPE) {
        DestroyWindow(hwnd);
        return 0;
      }
      if (wParam == VK_ADD || wParam == VK_OEM_PLUS) {
        g_viewerZoom = std::min(8.0, g_viewerZoom * 1.15);
        g_viewerFit = false;
        InvalidateRect(hwnd, nullptr, FALSE);
        return 0;
      }
      if (wParam == VK_SUBTRACT || wParam == VK_OEM_MINUS) {
        g_viewerZoom = std::max(0.05, g_viewerZoom / 1.15);
        g_viewerFit = false;
        InvalidateRect(hwnd, nullptr, FALSE);
        return 0;
      }
      return 0;
    case WM_CLOSE:
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      if (g_viewerBmp) {
        DeleteObject(g_viewerBmp);
        g_viewerBmp = nullptr;
      }
      g_viewerW = 0;
      g_viewerH = 0;
      g_viewerDragging = false;
      g_imageViewer = nullptr;
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

void openImageViewer(const std::string& path) {
  int width = 0;
  int height = 0;
  HBITMAP bmp = dibFromImageFile(path, width, height);
  if (!bmp) {
    MessageBoxW(g_hwnd, L"无法打开这张图片文件。", L"内窥图像", MB_ICONWARNING | MB_OK);
    return;
  }
  static bool registered = false;
  if (!registered && g_inst) {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = imageViewerProc;
    wc.hInstance = g_inst;
    wc.lpszClassName = kImageViewerClass;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = nullptr;
    wc.hIcon = g_iconBig;
    wc.hIconSm = g_iconSmall;
    RegisterClassExW(&wc);
    registered = true;
  }
  if (g_imageViewer && IsWindow(g_imageViewer)) DestroyWindow(g_imageViewer);
  g_viewerBmp = bmp;
  g_viewerW = width;
  g_viewerH = height;
  g_viewerName = utf8ToWide(shot::baseNameOf(path));
  g_viewerZoom = 1.0;
  g_viewerFit = true;
  g_viewerPanX = 0;
  g_viewerPanY = 0;
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int workW = std::max(dp(320), static_cast<int>(work.right - work.left));
  int workH = std::max(dp(240), static_cast<int>(work.bottom - work.top));
  int winW = std::min(std::max(dp(720), dp(900)), workW - dp(16));
  int winH = std::min(std::max(dp(520), dp(680)), workH - dp(16));
  int x = work.left + (workW - winW) / 2;
  int y = work.top + (workH - winH) / 2;
  std::wstring title = L"内窥图像 - " + g_viewerName;
  DWORD exStyle = WS_EX_APPWINDOW;
  if (g_alwaysOnTop) exStyle |= WS_EX_TOPMOST;
  g_imageViewer = CreateWindowExW(exStyle, kImageViewerClass, title.c_str(), WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, x,
                                  y, winW, winH, g_hwnd, nullptr, g_inst, nullptr);
  if (!g_imageViewer) return;
  ShowWindow(g_imageViewer, SW_SHOW);
  SetForegroundWindow(g_imageViewer);
}

constexpr wchar_t kToastClass[] = L"MeasurementAdapterToast";

void layoutToasts() {
  RECT work{};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int x = work.right - dp(kToastWidth) - dp(16);
  if (x < work.left) x = work.left + dp(8);
  int y = work.top + dp(16);
  for (auto* card : g_toasts) {
    SetWindowPos(card->hwnd, HWND_TOPMOST, x, y, dp(kToastWidth), dp(kToastHeight), SWP_NOACTIVATE | SWP_SHOWWINDOW);
    y += dp(kToastHeight) + dp(8);
  }
}

void paintToast(HWND hwnd, const ToastCard& card) {
  PAINTSTRUCT ps{};
  HDC dc = BeginPaint(hwnd, &ps);
  RECT rc{};
  GetClientRect(hwnd, &rc);
  HBRUSH bg = CreateSolidBrush(RGB(26, 33, 44));
  FillRect(dc, &rc, bg);
  DeleteObject(bg);
  RECT bar{0, 0, dp(4), rc.bottom};
  HBRUSH accent = CreateSolidBrush(card.warning ? RGB(222, 146, 30) : RGB(56, 132, 214));
  FillRect(dc, &bar, accent);
  DeleteObject(accent);
  HPEN pen = CreatePen(PS_SOLID, 1, RGB(58, 68, 84));
  HGDIOBJ oldPen = SelectObject(dc, pen);
  HGDIOBJ oldBrush = SelectObject(dc, GetStockObject(NULL_BRUSH));
  Rectangle(dc, rc.left, rc.top, rc.right, rc.bottom);
  SelectObject(dc, oldBrush);
  SelectObject(dc, oldPen);
  DeleteObject(pen);
  SetBkMode(dc, TRANSPARENT);
  SelectObject(dc, g_fontBold);
  SetTextColor(dc, RGB(246, 248, 251));
  RECT titleRc{dp(14), dp(9), rc.right - dp(12), dp(30)};
  DrawTextW(dc, card.title.c_str(), -1, &titleRc, DT_LEFT | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
  SelectObject(dc, g_font);
  SetTextColor(dc, RGB(198, 206, 218));
  RECT textRc{dp(14), dp(31), rc.right - dp(12), rc.bottom - dp(7)};
  DrawTextW(dc, card.text.c_str(), -1, &textRc, DT_LEFT | DT_WORDBREAK | DT_END_ELLIPSIS | DT_NOPREFIX);
  EndPaint(hwnd, &ps);
}

LRESULT CALLBACK toastProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  auto* card = reinterpret_cast<ToastCard*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
  switch (msg) {
    case WM_PAINT:
      if (card) {
        paintToast(hwnd, *card);
        return 0;
      }
      break;
    case WM_ERASEBKGND:
      return 1;
    case WM_TIMER:
      DestroyWindow(hwnd);
      return 0;
    case WM_LBUTTONUP:
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      if (card) {
        for (auto it = g_toasts.begin(); it != g_toasts.end(); ++it) {
          if (*it == card) {
            g_toasts.erase(it);
            break;
          }
        }
        delete card;
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
      }
      layoutToasts();
      return 0;
    default:
      break;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

// 采集到数据时的通知：屏幕右上角的小卡片，5 秒后自动消失，点一下也可以关掉。
void showToast(const std::wstring& title, const std::wstring& text, bool warning) {
  if (!g_inst || !g_hwnd) return;
  static bool registered = false;
  if (!registered) {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = toastProc;
    wc.hInstance = g_inst;
    wc.lpszClassName = kToastClass;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = nullptr;
    RegisterClassExW(&wc);
    registered = true;
  }
  while (g_toasts.size() >= 3) DestroyWindow(g_toasts.front()->hwnd);
  auto* card = new ToastCard;
  card->title = title;
  card->text = text;
  card->warning = warning;
  card->hwnd = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, kToastClass, L"", WS_POPUP, 0, 0,
                               dp(kToastWidth), dp(kToastHeight), g_hwnd, nullptr, g_inst, nullptr);
  if (!card->hwnd) {
    delete card;
    return;
  }
  SetWindowLongPtrW(card->hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(card));
  g_toasts.push_back(card);
  ShowWindow(card->hwnd, SW_SHOWNOACTIVATE);
  SetTimer(card->hwnd, 1, kToastLifeMs, nullptr);
  layoutToasts();
  InvalidateRect(card->hwnd, nullptr, TRUE);
}

}  // namespace

void notifyPanel(bool focusLatest) {
  if (g_hwnd) PostMessageW(g_hwnd, WM_APP_REFRESH, focusLatest ? 1 : 0, 0);
}

void notifyEndoscopeBalloon(const std::string& title, const std::string& text, bool warning) {
  // 通知固定显示在屏幕右上角，不再用任务栏气泡。
  if (!g_hwnd) return;
  auto* request = new ToastRequest;
  request->title = utf8ToWide(title);
  request->text = utf8ToWide(text);
  request->warning = warning;
  if (!PostMessageW(g_hwnd, WM_APP_TOAST, 0, reinterpret_cast<LPARAM>(request))) delete request;
  MessageBeep(warning ? MB_ICONWARNING : MB_ICONASTERISK);
}

void* createPanel(void* instance, TaskService& tasks, EndoscopeService& endoscope, AndonService& andon,
                  CameraService& camera, BarcodeService& barcode, CmmService& cmm, DeflectionService& deflection) {
  g_tasks = &tasks;
  g_endoscope = &endoscope;
  g_andon = &andon;
  g_camera = &camera;
  g_barcode = &barcode;
  g_cmm = &cmm;
  g_deflection = &deflection;
  g_inst = static_cast<HINSTANCE>(instance);
  g_taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
  loadWindowSettings();
  loadAppIcons();
  loadHeaderIcons();
  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = panelProc;
  wc.hInstance = g_inst;
  wc.lpszClassName = L"MeasurementAdapterPanel";
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
  wc.hIcon = g_iconBig;
  wc.hIconSm = g_iconSmall;
  RegisterClassExW(&wc);

  DWORD exStyle = WS_EX_TOOLWINDOW;
  if (g_alwaysOnTop) exStyle |= WS_EX_TOPMOST;
  g_hwnd = CreateWindowExW(exStyle, wc.lpszClassName, kHeaderTitle, WS_POPUP, 100, 100, g_width, g_height, nullptr,
                           nullptr, g_inst, nullptr);
  if (!g_hwnd) return nullptr;

  HDC dc = GetDC(g_hwnd);
  int dpi = GetDeviceCaps(dc, LOGPIXELSY);
  if (dpi <= 0) dpi = 96;
  g_dpi = dpi;
  ReleaseDC(g_hwnd, dc);
  g_font = makeFont(dpi, FW_NORMAL);
  g_fontBold = makeFont(dpi, FW_SEMIBOLD);

  addTray();
  layoutPanel();
  ShowWindow(g_hwnd, SW_SHOW);
  return g_hwnd;
}
