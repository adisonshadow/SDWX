#include "barcode.h"

#include "util.h"

#include <hidsdi.h>
#include <windows.h>

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <cwchar>

namespace {

constexpr wchar_t kWindowClass[] = L"MeasurementAdapterBarcodeInput";
constexpr UINT_PTR kIdleTimer = 1;
constexpr UINT kIdlePollMs = 100;
constexpr ULONGLONG kIdleFinishMs = 250;
constexpr UINT kMaxRawInputBytes = 4096;

bool envEquals(const char* name, const char* value) {
  const char* text = std::getenv(name);
  return text && std::strcmp(text, value) == 0;
}

std::wstring upperCopy(std::wstring text) {
  if (!text.empty()) CharUpperBuffW(&text[0], static_cast<DWORD>(text.size()));
  return text;
}

std::wstring rawDevicePath(HANDLE device) {
  if (!device) return L"";
  UINT chars = 0;
  if (GetRawInputDeviceInfoW(device, RIDI_DEVICENAME, nullptr, &chars) == static_cast<UINT>(-1) || chars == 0) {
    return L"";
  }
  std::wstring path(chars, L'\0');
  if (GetRawInputDeviceInfoW(device, RIDI_DEVICENAME, &path[0], &chars) == static_cast<UINT>(-1)) return L"";
  path.resize(wcslen(path.c_str()));
  return path;
}

// 从 \\?\HID#VID_34EB&PID_1502#... 里取出 VID_34EB&PID_1502，重插 USB 也不变。
std::wstring deviceKey(const std::wstring& path) {
  std::wstring upper = upperCopy(path);
  size_t vid = upper.find(L"VID_");
  size_t pid = upper.find(L"PID_");
  if (vid == std::wstring::npos || pid == std::wstring::npos) return L"";
  if (vid + 8 > upper.size() || pid + 8 > upper.size()) return L"";
  return upper.substr(vid, 8) + L"&" + upper.substr(pid, 8);
}

std::wstring productName(const std::wstring& path) {
  HANDLE handle = CreateFileW(path.c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr);
  if (handle == INVALID_HANDLE_VALUE) return L"";
  wchar_t buffer[256] = {};
  std::wstring name;
  if (HidD_GetProductString(handle, buffer, sizeof(buffer))) name = buffer;
  if (name.empty() && HidD_GetManufacturerString(handle, buffer, sizeof(buffer))) name = buffer;
  CloseHandle(handle);
  return name;
}

bool isBarcodeLikeName(const std::wstring& name) {
  std::wstring upper = upperCopy(name);
  return upper.find(L"BARCODE") != std::wstring::npos || upper.find(L"SCANNER") != std::wstring::npos ||
         upper.find(L"扫码") != std::wstring::npos || upper.find(L"条码") != std::wstring::npos ||
         upper.find(L"扫描") != std::wstring::npos;
}

// 只处理键盘上能直接产生 ASCII 的按键，够条码使用。
bool keyCharacter(WORD vkey, bool shift, bool caps, char& out) {
  if (vkey >= '0' && vkey <= '9') {
    static const char kShifted[] = ")!@#$%^&*(";
    out = shift ? kShifted[vkey - '0'] : static_cast<char>(vkey);
    return true;
  }
  if (vkey >= 'A' && vkey <= 'Z') {
    char letter = static_cast<char>(vkey);
    out = (shift != caps) ? letter : static_cast<char>(letter - 'A' + 'a');
    return true;
  }
  if (vkey >= VK_NUMPAD0 && vkey <= VK_NUMPAD9) {
    out = static_cast<char>('0' + vkey - VK_NUMPAD0);
    return true;
  }
  switch (vkey) {
    case VK_SPACE:
      out = ' ';
      return true;
    case VK_OEM_1:
      out = shift ? ':' : ';';
      return true;
    case VK_OEM_PLUS:
      out = shift ? '+' : '=';
      return true;
    case VK_OEM_COMMA:
      out = shift ? '<' : ',';
      return true;
    case VK_OEM_MINUS:
      out = shift ? '_' : '-';
      return true;
    case VK_OEM_PERIOD:
      out = shift ? '>' : '.';
      return true;
    case VK_OEM_2:
      out = shift ? '?' : '/';
      return true;
    case VK_OEM_3:
      out = shift ? '~' : '`';
      return true;
    case VK_OEM_4:
      out = shift ? '{' : '[';
      return true;
    case VK_OEM_5:
      out = shift ? '|' : '\\';
      return true;
    case VK_OEM_6:
      out = shift ? '}' : ']';
      return true;
    case VK_OEM_7:
      out = shift ? '"' : '\'';
      return true;
    case VK_OEM_102:
      out = shift ? '|' : '\\';
      return true;
    default:
      return false;
  }
}

}  // namespace

BarcodeService::BarcodeService(std::string exeDir) : exeDir_(std::move(exeDir)) {
  envDisabled_ = envEquals("MEASUREMENT_BARCODE", "0");
  allowInjected_ = envEquals("MEASUREMENT_BARCODE_ALLOW_INJECTED", "1");
  loadConfig();
  if (envDisabled_) config_.enabled = false;
}

BarcodeService::~BarcodeService() { stop(); }

void BarcodeService::loadConfig() {
  config_ = BarcodeConfig{};
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (text.empty()) return;
  try {
    auto root = nlohmann::json::parse(text);
    if (!root.is_object() || !root.contains("barcode") || !root["barcode"].is_object()) return;
    const auto& barcode = root["barcode"];
    if (barcode.contains("enabled") && barcode["enabled"].is_boolean()) {
      config_.enabled = barcode["enabled"].get<bool>();
    }
    if (barcode.contains("device") && barcode["device"].is_string()) {
      config_.device = barcode["device"].get<std::string>();
    }
    if (barcode.contains("suffix") && barcode["suffix"].is_string()) {
      std::string suffix = barcode["suffix"].get<std::string>();
      if (suffix == "enter" || suffix == "tab" || suffix == "none") config_.suffix = suffix;
    }
    if (barcode.contains("minLength") && barcode["minLength"].is_number_integer()) {
      int value = barcode["minLength"].get<int>();
      if (value >= 1 && value <= 64) config_.minLength = value;
    }
    if (barcode.contains("maxLength") && barcode["maxLength"].is_number_integer()) {
      int value = barcode["maxLength"].get<int>();
      if (value >= 1 && value <= 512) config_.maxLength = value;
    }
    if (config_.maxLength < config_.minLength) config_.maxLength = config_.minLength;
  } catch (...) {
  }
}

void BarcodeService::saveConfigLocked() const {
  nlohmann::json root = nlohmann::json::object();
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object()) root = std::move(parsed);
    } catch (...) {
    }
  }
  root["barcode"] = {
      {"enabled", config_.enabled},
      {"device", config_.device},
      {"suffix", config_.suffix},
      {"minLength", config_.minLength},
      {"maxLength", config_.maxLength},
  };
  writeTextFile(joinPath(exeDir_, "config.json"), root.dump(-1, ' ', false));
}

void BarcodeService::refreshDevicesLocked() {
  devices_.clear();
  std::vector<RAWINPUTDEVICELIST> list;
  UINT count = 0;
  if (GetRawInputDeviceList(nullptr, &count, sizeof(RAWINPUTDEVICELIST)) != static_cast<UINT>(-1) && count > 0) {
    list.resize(count);
    UINT got = GetRawInputDeviceList(list.data(), &count, sizeof(RAWINPUTDEVICELIST));
    if (got == static_cast<UINT>(-1)) got = 0;
    for (UINT i = 0; i < got; ++i) {
      if (list[i].dwType != RIM_TYPEKEYBOARD) continue;
      std::wstring path = rawDevicePath(list[i].hDevice);
      if (path.empty()) continue;
      // 只列 USB HID 键盘，避免把本机 PS/2 键盘当条码枪。
      std::wstring upper = upperCopy(path);
      if (upper.find(L"HID#") == std::wstring::npos && upper.find(L"HID\\") == std::wstring::npos) continue;
      std::wstring key = deviceKey(path);
      BarcodeDeviceInfo info;
      info.path = wideToUtf8(path);
      info.id = key.empty() ? info.path : wideToUtf8(key);
      std::wstring name = productName(path);
      info.name = name.empty() ? "USB HID 键盘" : wideToUtf8(name);
      bool duplicate = false;
      for (const auto& existing : devices_) {
        if (existing.path == info.path) duplicate = true;
      }
      if (!duplicate) devices_.push_back(std::move(info));
    }
  }
  rebuildSelectionLocked();
}

void BarcodeService::rebuildSelectionLocked() {
  selectedPath_.clear();
  selectedId_.clear();
  for (auto& device : devices_) device.selected = false;
  if (devices_.empty()) return;

  int picked = -1;
  if (!config_.device.empty()) {
    std::wstring wanted = utf8ToWide(config_.device);
    for (size_t i = 0; i < devices_.size(); ++i) {
      std::wstring id = utf8ToWide(devices_[i].id);
      std::wstring path = utf8ToWide(devices_[i].path);
      if (_wcsicmp(id.c_str(), wanted.c_str()) == 0 || _wcsicmp(path.c_str(), wanted.c_str()) == 0) {
        picked = static_cast<int>(i);
        break;
      }
    }
  } else if (devices_.size() == 1) {
    picked = 0;
  } else {
    for (size_t i = 0; i < devices_.size(); ++i) {
      if (isBarcodeLikeName(utf8ToWide(devices_[i].name))) {
        picked = static_cast<int>(i);
        break;
      }
    }
  }

  if (picked >= 0) {
    devices_[picked].selected = true;
    selectedPath_ = utf8ToWide(devices_[picked].path);
    selectedId_ = devices_[picked].id;
  } else if (!config_.device.empty()) {
    selectedId_ = config_.device;
  }
}

std::string BarcodeService::selectedNameLocked() const {
  if (selectedPath_.empty()) return "";
  for (const auto& device : devices_) {
    if (device.selected) return device.name;
  }
  return "";
}

BarcodeConfig BarcodeService::config() const {
  std::lock_guard<std::mutex> lock(mu_);
  return config_;
}

std::vector<BarcodeDeviceInfo> BarcodeService::devices() const {
  std::lock_guard<std::mutex> lock(mu_);
  return devices_;
}

bool BarcodeService::applySettings(const BarcodeConfig& config, std::string& code, std::string& message) {
  BarcodeConfig next = config;
  if (next.suffix != "enter" && next.suffix != "tab" && next.suffix != "none") {
    code = "BARCODE_SUFFIX_INVALID";
    message = "结束符必须是 enter、tab 或 none";
    return false;
  }
  if (next.minLength < 1 || next.minLength > 64) {
    code = "BARCODE_MIN_LENGTH_RANGE";
    message = "最短长度必须是 1 到 64";
    return false;
  }
  if (next.maxLength < next.minLength || next.maxLength > 512) {
    code = "BARCODE_MAX_LENGTH_RANGE";
    message = "最长长度必须是 " + std::to_string(next.minLength) + " 到 512";
    return false;
  }
  {
    std::lock_guard<std::mutex> lock(mu_);
    config_ = next;
    buffer_.clear();
    overflow_ = false;
    shift_ = false;
    rebuildSelectionLocked();
    saveConfigLocked();
  }
  notifyUi();
  return true;
}

void BarcodeService::refresh() {
  {
    std::lock_guard<std::mutex> lock(mu_);
    refreshDevicesLocked();
  }
  notifyUi();
}

void BarcodeService::setUiNotify(std::function<void()> notify) {
  std::lock_guard<std::mutex> lock(mu_);
  notify_ = std::move(notify);
}

void BarcodeService::setScanSink(std::function<bool(const std::string&, std::string&)> sink) {
  std::lock_guard<std::mutex> lock(mu_);
  sink_ = std::move(sink);
}

void BarcodeService::notifyUi() {
  std::function<void()> callback;
  {
    std::lock_guard<std::mutex> lock(mu_);
    callback = notify_;
  }
  if (callback) callback();
}

void BarcodeService::start() {
  std::lock_guard<std::mutex> lock(mu_);
  if (hwnd_) return;
  refreshDevicesLocked();
  if (envDisabled_) {
    listenError_ = "条码监听已被环境变量 MEASUREMENT_BARCODE=0 关闭";
    return;
  }

  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = &BarcodeService::windowProc;
  wc.hInstance = GetModuleHandleW(nullptr);
  wc.lpszClassName = kWindowClass;
  RegisterClassExW(&wc);

  hwnd_ = CreateWindowExW(WS_EX_TOOLWINDOW, kWindowClass, L"", WS_POPUP, 0, 0, 0, 0, nullptr, nullptr,
                          GetModuleHandleW(nullptr), this);
  if (!hwnd_) {
    listenError_ = "无法创建条码监听窗口";
    return;
  }

  RAWINPUTDEVICE keyboard{};
  keyboard.usUsagePage = 0x01;
  keyboard.usUsage = 0x06;
  keyboard.dwFlags = RIDEV_INPUTSINK | RIDEV_DEVNOTIFY;
  keyboard.hwndTarget = hwnd_;
  if (!RegisterRawInputDevices(&keyboard, 1, sizeof(keyboard))) {
    listenError_ = "注册键盘 Raw Input 失败";
    DestroyWindow(hwnd_);
    hwnd_ = nullptr;
    return;
  }
  listenError_.clear();
  listening_ = true;
  idleTimer_ = SetTimer(hwnd_, kIdleTimer, kIdlePollMs, nullptr) != 0;
}

void BarcodeService::stop() {
  HWND hwnd = nullptr;
  {
    std::lock_guard<std::mutex> lock(mu_);
    hwnd = hwnd_;
    hwnd_ = nullptr;
    listening_ = false;
    idleTimer_ = false;
  }
  if (!hwnd) return;
  KillTimer(hwnd, kIdleTimer);
  RAWINPUTDEVICE remove{};
  remove.usUsagePage = 0x01;
  remove.usUsage = 0x06;
  remove.dwFlags = RIDEV_REMOVE;
  remove.hwndTarget = nullptr;
  RegisterRawInputDevices(&remove, 1, sizeof(remove));
  DestroyWindow(hwnd);
}

LRESULT CALLBACK BarcodeService::windowProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  auto* self = reinterpret_cast<BarcodeService*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
  if (msg == WM_NCCREATE) {
    auto* create = reinterpret_cast<CREATESTRUCTW*>(lParam);
    self = static_cast<BarcodeService*>(create->lpCreateParams);
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
  }
  if (self) return self->handleMessage(hwnd, msg, wParam, lParam);
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

LRESULT BarcodeService::handleMessage(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_INPUT:
      handleRawInput(lParam);
      return 0;
    case WM_INPUT_DEVICE_CHANGE:
      refresh();
      return 0;
    case WM_TIMER:
      if (wParam == kIdleTimer) pollIdle();
      return 0;
    case WM_NCDESTROY:
      SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

void BarcodeService::handleRawInput(LPARAM lParam) {
  UINT size = 0;
  if (GetRawInputData(reinterpret_cast<HRAWINPUT>(lParam), RID_INPUT, nullptr, &size, sizeof(RAWINPUTHEADER)) != 0) {
    return;
  }
  if (size == 0 || size > kMaxRawInputBytes) return;
  unsigned char buffer[kMaxRawInputBytes];
  if (GetRawInputData(reinterpret_cast<HRAWINPUT>(lParam), RID_INPUT, buffer, &size, sizeof(RAWINPUTHEADER)) != size) {
    return;
  }
  auto* raw = reinterpret_cast<RAWINPUT*>(buffer);
  if (raw->header.dwType != RIM_TYPEKEYBOARD) return;

  bool matched = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    if (!config_.enabled || !listening_) return;
    std::wstring path = rawDevicePath(raw->header.hDevice);
    matched = !selectedPath_.empty() && _wcsicmp(path.c_str(), selectedPath_.c_str()) == 0;
  }
  // 自动化测试用 SendInput 合成按键时 hDevice 为空，只有显式打开开关才接受。
  if (!matched && allowInjected_ && raw->header.hDevice == nullptr) matched = true;
  if (!matched) return;

  const RAWKEYBOARD& key = raw->data.keyboard;
  bool down = (key.Flags & RI_KEY_BREAK) == 0;
  handleKey(key.VKey, key.MakeCode, down);
}

void BarcodeService::handleKey(WORD vkey, WORD, bool down) {
  std::string finished;
  bool statusChanged = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    if (!config_.enabled || !listening_) return;
    if (vkey == VK_SHIFT || vkey == VK_LSHIFT || vkey == VK_RSHIFT) {
      shift_ = down;
      return;
    }
    if (!down) return;

    if (vkey == VK_RETURN || vkey == VK_TAB) {
      if (!buffer_.empty()) {
        if (overflow_) {
          lastMessage_ = "条码超过最长长度，已忽略";
        } else if (static_cast<int>(buffer_.size()) < config_.minLength) {
          lastMessage_ = "条码短于最短长度，已忽略";
        } else {
          finished = buffer_;
        }
        buffer_.clear();
        overflow_ = false;
        statusChanged = finished.empty();
      }
      lastKeyTick_ = GetTickCount64();
    } else {
      bool caps = (GetKeyState(VK_CAPITAL) & 1) != 0;
      char ch = 0;
      if (keyCharacter(vkey, shift_, caps, ch)) {
        if (static_cast<int>(buffer_.size()) >= config_.maxLength) {
          overflow_ = true;
        } else {
          buffer_.push_back(ch);
        }
      }
      lastKeyTick_ = GetTickCount64();
    }
  }
  if (!finished.empty()) {
    completeScan(std::move(finished));
  } else if (statusChanged) {
    notifyUi();
  }
}

void BarcodeService::pollIdle() {
  std::string finished;
  bool statusChanged = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    if (!config_.enabled || !listening_ || buffer_.empty()) return;
    if (GetTickCount64() - lastKeyTick_ < kIdleFinishMs) return;
    if (!overflow_ && static_cast<int>(buffer_.size()) >= config_.minLength) {
      finished = buffer_;
    } else {
      lastMessage_ = overflow_ ? "条码超过最长长度，已忽略" : "条码短于最短长度，已忽略";
      statusChanged = true;
    }
    buffer_.clear();
    overflow_ = false;
  }
  if (!finished.empty()) {
    completeScan(std::move(finished));
  } else if (statusChanged) {
    notifyUi();
  }
}

void BarcodeService::completeScan(std::string code) {
  std::function<bool(const std::string&, std::string&)> sink;
  {
    std::lock_guard<std::mutex> lock(mu_);
    sink = sink_;
  }
  std::string message;
  bool filled = false;
  if (sink) filled = sink(code, message);
  {
    std::lock_guard<std::mutex> lock(mu_);
    lastCode_ = std::move(code);
    lastAt_ = nowIso8601();
    lastMessage_ = message.empty() ? (filled ? "条码已写入当前条码任务" : "没有待处理的条码采集任务") : message;
    ++scanCount_;
  }
  notifyUi();
}

bool BarcodeService::injectScan(const std::string& text, std::string& message) {
  {
    std::lock_guard<std::mutex> lock(mu_);
    if (!config_.enabled) {
      message = "条码监听已关闭";
      return false;
    }
    if (text.empty()) {
      message = "条码不能为空";
      return false;
    }
    if (static_cast<int>(text.size()) < config_.minLength) {
      message = "条码短于最短长度";
      return false;
    }
    if (static_cast<int>(text.size()) > config_.maxLength) {
      message = "条码超过最长长度";
      return false;
    }
  }
  completeScan(text);
  std::lock_guard<std::mutex> lock(mu_);
  message = lastMessage_;
  return true;
}

std::string BarcodeService::lastCode() const {
  std::lock_guard<std::mutex> lock(mu_);
  return lastCode_;
}

std::string BarcodeService::statusText() const {
  std::lock_guard<std::mutex> lock(mu_);
  if (envDisabled_) return "条码监听已关闭（环境变量 MEASUREMENT_BARCODE=0）";
  if (!config_.enabled) return "条码监听已关闭";
  if (!listening_) return listenError_.empty() ? "条码监听未启动" : "条码监听未启动：" + listenError_;
  if (devices_.empty()) return "未检测到 USB HID 键盘设备，请检查条码扫描枪是否已接入";
  if (selectedPath_.empty()) {
    return "检测到 " + std::to_string(devices_.size()) + " 个 USB HID 键盘，请在设备下拉里选择条码扫描枪";
  }
  std::string text = "正在监听：" + selectedNameLocked() + "（" + selectedId_ + "）";
  if (!lastCode_.empty()) text += " · 最近条码：" + lastCode_;
  return text;
}

nlohmann::json BarcodeService::statusJson() const {
  std::lock_guard<std::mutex> lock(mu_);
  nlohmann::json devices = nlohmann::json::array();
  for (const auto& device : devices_) {
    devices.push_back({
        {"id", device.id},
        {"name", device.name},
        {"selected", device.selected},
    });
  }
  nlohmann::json result = {
      {"enabled", config_.enabled && !envDisabled_},
      {"device", config_.device.empty() ? selectedId_ : config_.device},
      {"deviceName", selectedNameLocked()},
      {"connected", !selectedPath_.empty()},
      {"suffix", config_.suffix},
      {"minLength", config_.minLength},
      {"maxLength", config_.maxLength},
      {"listening", listening_ && config_.enabled && !envDisabled_},
      {"lastCode", lastCode_.empty() ? nlohmann::json(nullptr) : nlohmann::json(lastCode_)},
      {"lastAt", lastAt_.empty() ? nlohmann::json(nullptr) : nlohmann::json(lastAt_)},
      {"lastMessage", lastMessage_},
      {"scanCount", scanCount_},
      {"error", listenError_.empty() ? nlohmann::json(nullptr) : nlohmann::json(listenError_)},
      {"devices", std::move(devices)},
  };
  return result;
}
