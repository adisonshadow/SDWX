#include "andon_device.h"

#include "util.h"

#include <windows.h>
#include <setupapi.h>
#include <cfgmgr32.h>
#include <winreg.h>

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <mutex>
#include <string>
#include <vector>

namespace {

// 与设备检测窗口使用相同的串口设备接口 GUID。
const GUID kComPortGuid = {0x86E0D1E0, 0x8089, 0x11D0, {0x9C, 0xE4, 0x08, 0x00, 0x3E, 0x30, 0x1F, 0x73}};

std::wstring upperText(std::wstring text) {
  for (wchar_t& ch : text) {
    if (ch >= L'a' && ch <= L'z') ch = static_cast<wchar_t>(ch - L'a' + L'A');
  }
  return text;
}

std::vector<std::wstring> deviceProperties(HDEVINFO info, SP_DEVINFO_DATA* device, DWORD property) {
  DWORD type = 0;
  DWORD bytes = 0;
  SetupDiGetDeviceRegistryPropertyW(info, device, property, &type, nullptr, 0, &bytes);
  if (bytes < sizeof(wchar_t)) return {};
  std::vector<wchar_t> buffer(bytes / sizeof(wchar_t) + 1, L'\0');
  if (!SetupDiGetDeviceRegistryPropertyW(info, device, property, &type, reinterpret_cast<BYTE*>(buffer.data()), bytes,
                                        nullptr)) {
    return {};
  }
  std::vector<std::wstring> values;
  const wchar_t* cursor = buffer.data();
  while (*cursor) {
    std::wstring value(cursor);
    if (!value.empty()) values.push_back(std::move(value));
    cursor += wcslen(cursor) + 1;
  }
  return values;
}

std::wstring regValue(HKEY key, const wchar_t* name) {
  DWORD type = 0;
  DWORD bytes = 0;
  if (RegQueryValueExW(key, name, nullptr, &type, nullptr, &bytes) != ERROR_SUCCESS || type != REG_SZ ||
      bytes < sizeof(wchar_t)) {
    return L"";
  }
  std::wstring text(bytes / sizeof(wchar_t), L'\0');
  if (RegQueryValueExW(key, name, nullptr, &type, reinterpret_cast<BYTE*>(&text[0]), &bytes) != ERROR_SUCCESS) return L"";
  while (!text.empty() && text.back() == L'\0') text.pop_back();
  return text;
}

bool serviceInstalled(const wchar_t* name) {
  std::wstring path = std::wstring(L"SYSTEM\\CurrentControlSet\\Services\\") + name;
  HKEY key = nullptr;
  if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, path.c_str(), 0, KEY_READ, &key) != ERROR_SUCCESS) return false;
  RegCloseKey(key);
  return true;
}

bool driverStoreInstalled() {
  wchar_t windows[MAX_PATH]{};
  if (GetWindowsDirectoryW(windows, MAX_PATH) == 0) return false;
  std::wstring pattern = std::wstring(windows) + L"\\System32\\DriverStore\\FileRepository\\silabser.inf_*";
  WIN32_FIND_DATAW data{};
  HANDLE find = FindFirstFileW(pattern.c_str(), &data);
  if (find != INVALID_HANDLE_VALUE) {
    FindClose(find);
    return true;
  }
  std::wstring sys = std::wstring(windows) + L"\\System32\\drivers\\silabser.sys";
  return GetFileAttributesW(sys.c_str()) != INVALID_FILE_ATTRIBUTES;
}

bool isCp210xHardware(const std::vector<std::wstring>& hardwareIds) {
  for (const auto& id : hardwareIds) {
    if (upperText(id).find(L"VID_10C4") != std::wstring::npos) return true;
  }
  return false;
}

}  // namespace

AndonDeviceInfo probeAndonDevice() {
  AndonDeviceInfo info;
  info.driverInstalled = serviceInstalled(L"silabser") || driverStoreInstalled();

  HDEVINFO comInfo = SetupDiGetClassDevsW(&kComPortGuid, nullptr, nullptr, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
  if (comInfo != INVALID_HANDLE_VALUE) {
    SP_DEVICE_INTERFACE_DATA iface{};
    iface.cbSize = sizeof(iface);
    for (DWORD index = 0; SetupDiEnumDeviceInterfaces(comInfo, nullptr, &kComPortGuid, index, &iface); ++index) {
      DWORD bytes = 0;
      SetupDiGetDeviceInterfaceDetailW(comInfo, &iface, nullptr, 0, &bytes, nullptr);
      if (bytes < sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W)) continue;
      std::vector<unsigned char> buffer(bytes);
      auto* detail = reinterpret_cast<SP_DEVICE_INTERFACE_DETAIL_DATA_W*>(buffer.data());
      detail->cbSize = sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W);
      SP_DEVINFO_DATA device{};
      device.cbSize = sizeof(device);
      if (!SetupDiGetDeviceInterfaceDetailW(comInfo, &iface, detail, bytes, nullptr, &device)) continue;

      HKEY key = SetupDiOpenDevRegKey(comInfo, &device, DICS_FLAG_GLOBAL, 0, DIREG_DEV, KEY_READ);
      std::wstring port = key == INVALID_HANDLE_VALUE ? L"" : regValue(key, L"PortName");
      if (key != INVALID_HANDLE_VALUE) RegCloseKey(key);
      if (!port.empty()) {
        std::string narrow = wideToUtf8(port);
        if (std::find(info.ports.begin(), info.ports.end(), narrow) == info.ports.end()) info.ports.push_back(narrow);
      }

      std::vector<std::wstring> hardware = deviceProperties(comInfo, &device, SPDRP_HARDWAREID);
      if (isCp210xHardware(hardware)) {
        info.devicePresent = true;
        info.deviceReady = true;
        info.driverInstalled = true;
        if (!port.empty()) info.port = wideToUtf8(port);
      }
    }
    SetupDiDestroyDeviceInfoList(comInfo);
  }

  // 驱动没装时不会有串口接口，但仍能从 USB 总线上的设备节点看到 CP210x 已插入。
  // 这里按枚举器 "USB" 取全部 USB 设备，未安装驱动的未知设备也能列出来。
  HDEVINFO usbInfo = SetupDiGetClassDevsW(nullptr, L"USB", nullptr, DIGCF_PRESENT | DIGCF_ALLCLASSES);
  if (usbInfo != INVALID_HANDLE_VALUE) {
    SP_DEVINFO_DATA device{};
    device.cbSize = sizeof(device);
    for (DWORD index = 0; SetupDiEnumDeviceInfo(usbInfo, index, &device); ++index) {
      std::vector<std::wstring> hardware = deviceProperties(usbInfo, &device, SPDRP_HARDWAREID);
      if (!isCp210xHardware(hardware)) continue;

      info.devicePresent = true;
      ULONG status = 0;
      ULONG problem = 0;
      if (CM_Get_DevNode_Status(&status, &problem, device.DevInst, 0) == CR_SUCCESS) {
        info.problemCode = static_cast<int>(problem);
        if (problem == 0 && (status & DN_DRIVER_LOADED) != 0) {
          info.deviceReady = true;
          info.driverInstalled = true;
        }
      } else {
        info.problemCode = -1;
      }
    }
    SetupDiDestroyDeviceInfoList(usbInfo);
  }

  std::sort(info.ports.begin(), info.ports.end(), [](const std::string& left, const std::string& right) {
    int leftNumber = left.size() > 3 ? std::atoi(left.c_str() + 3) : 0;
    int rightNumber = right.size() > 3 ? std::atoi(right.c_str() + 3) : 0;
    return leftNumber < rightNumber;
  });
  return info;
}

namespace {

constexpr int kResponseTimeoutMs = 200;
constexpr int kTotalTimeoutMs = 600;

std::mutex g_busMutex;
int g_method = 0;
std::string g_methodPort;

uint16_t crc16(const uint8_t* data, size_t length) {
  uint16_t crc = 0xFFFF;
  for (size_t index = 0; index < length; ++index) {
    crc ^= data[index];
    for (int bit = 0; bit < 8; ++bit) {
      if (crc & 1) {
        crc = static_cast<uint16_t>((crc >> 1) ^ 0xA001);
      } else {
        crc >>= 1;
      }
    }
  }
  return crc;
}

void appendCrc(std::vector<uint8_t>& frame) {
  uint16_t crc = crc16(frame.data(), frame.size());
  frame.push_back(static_cast<uint8_t>(crc & 0xFF));
  frame.push_back(static_cast<uint8_t>((crc >> 8) & 0xFF));
}

std::string exceptionText(uint8_t code) {
  switch (code) {
    case 1:
      return "功能码不支持";
    case 2:
      return "寄存器地址不存在";
    case 3:
      return "数据值不合法";
    case 4:
      return "设备执行失败";
    default:
      return "未知错误";
  }
}

class ModbusPort {
 public:
  ModbusPort(std::string port, int baud, int slave) : port_(std::move(port)), baud_(baud), slave_(slave) {}
  ~ModbusPort() { close(); }

  ModbusPort(const ModbusPort&) = delete;
  ModbusPort& operator=(const ModbusPort&) = delete;

  bool open(std::string& error) {
    if (handle_ != INVALID_HANDLE_VALUE) return true;
    std::wstring path = utf8ToWide(port_);
    if (path.rfind(L"\\\\.\\", 0) != 0) path = L"\\\\.\\" + path;
    handle_ = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    if (handle_ == INVALID_HANDLE_VALUE) {
      error = "无法打开串口 " + port_ + "（可能被其他程序占用）";
      return false;
    }
    SetupComm(handle_, 4096, 4096);
    DCB dcb{};
    dcb.DCBlength = sizeof(dcb);
    if (!GetCommState(handle_, &dcb)) {
      error = "无法读取串口 " + port_ + " 参数";
      close();
      return false;
    }
    int baud = baud_;
    if (baud < 1200 || baud > 115200) baud = 9600;
    dcb.BaudRate = static_cast<DWORD>(baud);
    dcb.ByteSize = 8;
    dcb.Parity = NOPARITY;
    dcb.StopBits = ONESTOPBIT;
    dcb.fBinary = TRUE;
    dcb.fParity = FALSE;
    dcb.fOutxCtsFlow = FALSE;
    dcb.fOutxDsrFlow = FALSE;
    dcb.fDtrControl = DTR_CONTROL_DISABLE;
    dcb.fDsrSensitivity = FALSE;
    dcb.fOutX = FALSE;
    dcb.fInX = FALSE;
    dcb.fRtsControl = RTS_CONTROL_DISABLE;
    if (!SetCommState(handle_, &dcb)) {
      error = "无法设置串口 " + port_ + " 参数";
      close();
      return false;
    }
    COMMTIMEOUTS timeouts{};
    timeouts.ReadIntervalTimeout = 20;
    timeouts.ReadTotalTimeoutMultiplier = 0;
    timeouts.ReadTotalTimeoutConstant = kResponseTimeoutMs;
    timeouts.WriteTotalTimeoutMultiplier = 0;
    timeouts.WriteTotalTimeoutConstant = 500;
    SetCommTimeouts(handle_, &timeouts);
    return true;
  }

  void close() {
    if (handle_ != INVALID_HANDLE_VALUE) {
      CloseHandle(handle_);
      handle_ = INVALID_HANDLE_VALUE;
    }
  }

  bool writeOutput(int channel, bool on, std::string& error) {
    if (channel < 0 || channel > 31) {
      error = "输出通道号超出范围";
      return false;
    }
    if (g_methodPort != port_) {
      g_method = 0;
      g_methodPort = port_;
    }
    if (g_method != 0) {
      if (writeByMethod(g_method, channel, on, error)) return true;
      g_method = 0;
    }
    std::string firstError;
    for (int method = 1; method <= 4; ++method) {
      std::string attemptError;
      if (writeByMethod(method, channel, on, attemptError)) {
        g_method = method;
        return true;
      }
      if (firstError.empty()) firstError = attemptError;
    }
    error = "无法控制安灯输出：" + firstError;
    return false;
  }

 private:
  bool writeByMethod(int method, int channel, bool on, std::string& error) {
    switch (method) {
      case 1:
        return writeCoil(32 + channel, on, error);
      case 2:
        return writeRegister(40500 + channel, on ? 0x0003 : 0x0004, error);
      case 3:
        return writeRegister(40332 + channel, on ? 1 : 0, error);
      case 4:
        return writeCoil(channel, on, error);
      default:
        error = "未知的控制方式";
        return false;
    }
  }

  bool writeCoil(int address, bool on, std::string& error) {
    std::vector<uint8_t> request{static_cast<uint8_t>(slave_), 0x05, static_cast<uint8_t>((address >> 8) & 0xFF),
                                 static_cast<uint8_t>(address & 0xFF), static_cast<uint8_t>(on ? 0xFF : 0x00), 0x00};
    appendCrc(request);
    std::vector<uint8_t> response;
    if (!transact(request, response, error)) return false;
    if (response.size() < 8 || response[2] != request[2] || response[3] != request[3] ||
        response[4] != request[4] || response[5] != request[5]) {
      error = "写入线圈后返回内容不一致";
      return false;
    }
    return true;
  }

  bool writeRegister(int address, uint16_t value, std::string& error) {
    std::vector<uint8_t> request{static_cast<uint8_t>(slave_), 0x06, static_cast<uint8_t>((address >> 8) & 0xFF),
                                 static_cast<uint8_t>(address & 0xFF), static_cast<uint8_t>((value >> 8) & 0xFF),
                                 static_cast<uint8_t>(value & 0xFF)};
    appendCrc(request);
    std::vector<uint8_t> response;
    if (!transact(request, response, error)) return false;
    if (response.size() < 8 || response[2] != request[2] || response[3] != request[3] ||
        response[4] != request[4] || response[5] != request[5]) {
      error = "写入寄存器后返回内容不一致";
      return false;
    }
    return true;
  }

  bool readBytes(uint8_t* data, size_t count, ULONGLONG deadline) {
    size_t got = 0;
    while (got < count) {
      if (GetTickCount64() > deadline) break;
      DWORD read = 0;
      if (!ReadFile(handle_, data + got, static_cast<DWORD>(count - got), &read, nullptr)) return false;
      got += read;
      if (read == 0) Sleep(10);
    }
    return got == count;
  }

  bool transact(const std::vector<uint8_t>& request, std::vector<uint8_t>& response, std::string& error) {
    if (!open(error)) return false;
    PurgeComm(handle_, PURGE_RXCLEAR | PURGE_TXCLEAR);
    DWORD written = 0;
    if (!WriteFile(handle_, request.data(), static_cast<DWORD>(request.size()), &written, nullptr) ||
        written != request.size()) {
      error = "串口 " + port_ + " 写入失败";
      close();
      return false;
    }

    const ULONGLONG deadline = GetTickCount64() + kTotalTimeoutMs;
    uint8_t header[5]{};
    if (!readBytes(header, 5, deadline)) {
      error = "串口 " + port_ + " 无响应";
      close();
      return false;
    }
    size_t expected = 8;
    if ((header[1] & 0x80) != 0) {
      expected = 5;
    } else if (header[1] == 0x03 || header[1] == 0x01) {
      expected = 5 + header[2];
    }
    std::vector<uint8_t> frame(header, header + 5);
    if (expected > 5) {
      frame.resize(expected);
      if (!readBytes(frame.data() + 5, expected - 5, deadline)) {
        error = "串口 " + port_ + " 返回数据不完整";
        close();
        return false;
      }
    }

    if (frame[0] != slave_) {
      error = "返回的从站地址不是 " + std::to_string(slave_);
      return false;
    }
    uint16_t received = static_cast<uint16_t>(frame[frame.size() - 2] | (frame[frame.size() - 1] << 8));
    if (crc16(frame.data(), frame.size() - 2) != received) {
      error = "返回数据 CRC 校验失败";
      return false;
    }
    if ((frame[1] & 0x80) != 0) {
      error = "Modbus 异常 " + std::to_string(frame[2]) + "（" + exceptionText(frame[2]) + "）";
      return false;
    }
    if (frame[1] != request[1]) {
      error = "返回的功能码不匹配";
      return false;
    }
    response = std::move(frame);
    return true;
  }

  HANDLE handle_ = INVALID_HANDLE_VALUE;
  std::string port_;
  int baud_ = 9600;
  int slave_ = 1;
};

}  // namespace

bool andonApplyLight(const std::string& port, int baud, int slave, const AndonLightChannels& channels, int color,
                     bool invertOutputs, std::string& error) {
  if (port.empty()) {
    error = "未找到安灯设备串口";
    return false;
  }
  std::lock_guard<std::mutex> lock(g_busMutex);
  ModbusPort device(port, baud, slave);
  if (!device.open(error)) return false;

  auto physical = [invertOutputs](bool on) { return invertOutputs ? !on : on; };
  const int allChannels[3] = {channels.green, channels.yellow, channels.red};
  for (int channel : allChannels) {
    if (!device.writeOutput(channel, physical(false), error)) return false;
  }
  int active = -1;
  if (color == 1) active = channels.green;
  else if (color == 2) active = channels.yellow;
  else if (color == 3) active = channels.red;
  if (active >= 0 && !device.writeOutput(active, physical(true), error)) return false;
  return true;
}

bool andonTestChannel(const std::string& port, int baud, int slave, int channel, bool on, bool invertOutputs,
                      std::string& error) {
  if (port.empty()) {
    error = "未找到安灯设备串口";
    return false;
  }
  std::lock_guard<std::mutex> lock(g_busMutex);
  ModbusPort device(port, baud, slave);
  if (!device.open(error)) return false;
  return device.writeOutput(channel, invertOutputs ? !on : on, error);
}
