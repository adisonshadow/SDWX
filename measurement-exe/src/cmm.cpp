#include "cmm.h"

#include "frame_parse.h"
#include "http_result.h"
#include "standard.h"
#include "util.h"

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace {

std::string trimText(const std::string& text) {
  size_t begin = 0;
  size_t end = text.size();
  while (begin < end && static_cast<unsigned char>(text[begin]) <= ' ') ++begin;
  while (end > begin && static_cast<unsigned char>(text[end - 1]) <= ' ') --end;
  return text.substr(begin, end - begin);
}

std::string upperText(const std::string& text) {
  std::string out = text;
  for (char& ch : out) ch = static_cast<char>(std::toupper(static_cast<unsigned char>(ch)));
  return out;
}


bool allDigits(const std::string& text) {
  if (text.empty()) return false;
  for (char ch : text) {
    if (ch < '0' || ch > '9') return false;
  }
  return true;
}


std::string unescapeCommand(const std::string& text) {
  std::string out;
  out.reserve(text.size());
  for (size_t index = 0; index < text.size(); ++index) {
    if (text[index] != '\\' || index + 1 >= text.size()) {
      out.push_back(text[index]);
      continue;
    }
    char next = text[++index];
    switch (next) {
      case 'r': out.push_back('\r'); break;
      case 'n': out.push_back('\n'); break;
      case 't': out.push_back('\t'); break;
      case '\\': out.push_back('\\'); break;
      case '0': out.push_back('\0'); break;
      default: out.push_back(next); break;
    }
  }
  return out;
}

template <typename Fn>
void drainLines(std::string& pending, Fn onLine) {
  size_t start = 0;
  for (size_t index = 0; index < pending.size(); ++index) {
    if (pending[index] != '\n' && pending[index] != '\r') continue;
    std::string line = pending.substr(start, index - start);
    if (pending[index] == '\r' && index + 1 < pending.size() && pending[index + 1] == '\n') ++index;
    start = index + 1;
    if (!trimText(line).empty()) onLine(line);
  }
  pending.erase(0, start);
  // 一直等不到换行时丢掉过长的半截数据，避免内存一直涨。
  if (pending.size() > 65536) pending.clear();
}

bool waitReadable(SOCKET socketHandle, int timeoutMs) {
  fd_set readable;
  FD_ZERO(&readable);
  FD_SET(socketHandle, &readable);
  timeval timeout{timeoutMs / 1000, (timeoutMs % 1000) * 1000};
  return select(0, &readable, nullptr, nullptr, &timeout) > 0;
}

bool resolveEndpoint(const std::string& host, int port, sockaddr_in& address) {
  address = sockaddr_in{};
  address.sin_family = AF_INET;
  address.sin_port = htons(static_cast<unsigned short>(port));
  if (inet_pton(AF_INET, host.c_str(), &address.sin_addr) == 1) return true;
  addrinfo hints{};
  hints.ai_family = AF_INET;
  hints.ai_socktype = SOCK_STREAM;
  addrinfo* result = nullptr;
  if (getaddrinfo(host.c_str(), nullptr, &hints, &result) != 0 || !result) return false;
  address.sin_addr = reinterpret_cast<sockaddr_in*>(result->ai_addr)->sin_addr;
  freeaddrinfo(result);
  return true;
}

bool connectWithTimeout(SOCKET socketHandle, const sockaddr_in& address, int timeoutMs) {
  unsigned long nonBlocking = 1;
  ioctlsocket(socketHandle, FIONBIO, &nonBlocking);
  int rc = connect(socketHandle, reinterpret_cast<const sockaddr*>(&address), sizeof(address));
  if (rc == SOCKET_ERROR) {
    int error = WSAGetLastError();
    if (error != WSAEWOULDBLOCK && error != WSAEINPROGRESS) return false;
    fd_set writable;
    fd_set failed;
    FD_ZERO(&writable);
    FD_ZERO(&failed);
    FD_SET(socketHandle, &writable);
    FD_SET(socketHandle, &failed);
    timeval timeout{timeoutMs / 1000, (timeoutMs % 1000) * 1000};
    rc = select(0, nullptr, &writable, &failed, &timeout);
    if (rc <= 0 || FD_ISSET(socketHandle, &failed)) return false;
    int soError = 0;
    int length = sizeof(soError);
    if (getsockopt(socketHandle, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&soError), &length) != 0 ||
        soError != 0) {
      return false;
    }
  }
  nonBlocking = 0;
  ioctlsocket(socketHandle, FIONBIO, &nonBlocking);
  return true;
}

std::string normalizeSerialPort(const std::string& text) {
  std::string port = upperText(trimText(text));
  if (port.empty()) return port;
  if (allDigits(port)) port = "COM" + port;
  return port;
}

bool validateConfig(const CmmConfig& config, std::string& code, std::string& message) {
  if (config.transport != "tcp-server" && config.transport != "tcp-client" && config.transport != "serial" &&
      config.transport != "file") {
    code = "CMM_TRANSPORT_INVALID";
    message = "连接方式必须是 tcp-server、tcp-client、serial 或 file";
    return false;
  }
  if (config.format != "keyvalue" && config.format != "csv" && config.format != "json") {
    code = "CMM_FORMAT_INVALID";
    message = "数据格式必须是 keyvalue、csv 或 json";
    return false;
  }
  if (config.port < 1 || config.port > 65535) {
    code = "CMM_PORT_RANGE";
    message = "端口必须是 1 到 65535 的整数";
    return false;
  }
  if (config.baud < 1200 || config.baud > 115200) {
    code = "CMM_BAUD_RANGE";
    message = "波特率必须是 1200 到 115200";
    return false;
  }
  if (!(config.scale > 0) || config.scale > 10000) {
    code = "CMM_SCALE_RANGE";
    message = "单位换算系数必须大于 0 且不超过 10000";
    return false;
  }
  if (config.enabled) {
    if (config.transport == "tcp-client" && trimText(config.host).empty()) {
      code = "CMM_HOST_REQUIRED";
      message = "设备地址不能为空";
      return false;
    }
    if (config.transport == "serial" && trimText(config.serialPort).empty()) {
      code = "CMM_SERIAL_REQUIRED";
      message = "串口不能为空";
      return false;
    }
    if (config.transport == "file" && trimText(config.filePath).empty()) {
      code = "CMM_FILE_REQUIRED";
      message = "结果文件路径不能为空";
      return false;
    }
  }
  const DeviceDef* device = findDevice("handheld_cmm");
  for (const auto& entry : frameparse::parseMapping(config.mapping)) {
    if (!device || !findParam(*device, entry.code)) {
      code = "CMM_MAPPING_INVALID";
      message = "字段映射里的采集项不存在：" + entry.code;
      return false;
    }
  }
  return true;
}

}  // namespace

CmmService::CmmService(std::string exeDir) : exeDir_(std::move(exeDir)) {
  const char* disabled = std::getenv("MEASUREMENT_CMM");
  envDisabled_ = disabled && std::string(disabled) == "0";
  loadConfig();
  WSADATA data{};
  WSAStartup(MAKEWORD(2, 2), &data);
}

CmmService::~CmmService() {
  stop();
  WSACleanup();
}

void CmmService::loadConfig() {
  CmmConfig config;
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object() && parsed.contains("cmm") && parsed["cmm"].is_object()) {
        const auto& node = parsed["cmm"];
        if (node.contains("enabled") && node["enabled"].is_boolean()) config.enabled = node["enabled"].get<bool>();
        if (node.contains("transport") && node["transport"].is_string()) {
          config.transport = node["transport"].get<std::string>();
        }
        if (node.contains("host") && node["host"].is_string()) config.host = node["host"].get<std::string>();
        if (node.contains("port") && node["port"].is_number_integer()) config.port = node["port"].get<int>();
        if (node.contains("serialPort") && node["serialPort"].is_string()) {
          config.serialPort = upperText(node["serialPort"].get<std::string>());
        }
        if (node.contains("baud") && node["baud"].is_number_integer()) config.baud = node["baud"].get<int>();
        if (node.contains("format") && node["format"].is_string()) config.format = node["format"].get<std::string>();
        if (node.contains("mapping") && node["mapping"].is_string()) config.mapping = node["mapping"].get<std::string>();
        if (node.contains("csvHeader") && node["csvHeader"].is_boolean()) {
          config.csvHeader = node["csvHeader"].get<bool>();
        }
        if (node.contains("scale") && node["scale"].is_number()) config.scale = node["scale"].get<double>();
        if (node.contains("trigger") && node["trigger"].is_string()) config.trigger = node["trigger"].get<std::string>();
        if (node.contains("autoAttach") && node["autoAttach"].is_boolean()) {
          config.autoAttach = node["autoAttach"].get<bool>();
        }
        if (node.contains("filePath") && node["filePath"].is_string()) {
          config.filePath = node["filePath"].get<std::string>();
        }
      }
    } catch (...) {
    }
  }
  std::lock_guard<std::mutex> lock(mu_);
  config_ = std::move(config);
}

void CmmService::saveConfigLocked() const {
  nlohmann::json root = nlohmann::json::object();
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object()) root = std::move(parsed);
    } catch (...) {
    }
  }
  root["cmm"] = {
      {"enabled", config_.enabled},
      {"transport", config_.transport},
      {"host", config_.host},
      {"port", config_.port},
      {"serialPort", config_.serialPort},
      {"baud", config_.baud},
      {"format", config_.format},
      {"mapping", config_.mapping},
      {"csvHeader", config_.csvHeader},
      {"scale", config_.scale},
      {"trigger", config_.trigger},
      {"autoAttach", config_.autoAttach},
      {"filePath", config_.filePath},
  };
  writeTextFile(joinPath(exeDir_, "config.json"), dumpJson(root));
}

void CmmService::setUiNotify(std::function<void()> notify) {
  std::lock_guard<std::mutex> lock(mu_);
  notify_ = std::move(notify);
}

void CmmService::setSink(CmmSink sink) {
  std::lock_guard<std::mutex> lock(mu_);
  sink_ = std::move(sink);
}

CmmConfig CmmService::config() const {
  std::lock_guard<std::mutex> lock(mu_);
  return config_;
}

bool CmmService::applySettings(const CmmConfig& input, std::string& code, std::string& message) {
  CmmConfig config = input;
  config.host = trimText(config.host);
  config.serialPort = normalizeSerialPort(config.serialPort);
  config.filePath = trimText(config.filePath);
  config.mapping = trimText(config.mapping);
  config.trigger = trimText(config.trigger);
  if (!validateConfig(config, code, message)) return false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config_ = config;
    saveConfigLocked();
  }
  {
    std::lock_guard<std::mutex> lifecycle(lifecycleMu_);
    stopWorkerLocked();
    startWorkerLocked();
  }
  message = config.enabled ? "已保存，正在连接三坐标仪" : "已保存，三坐标仪未启用";
  notifyUi();
  return true;
}

void CmmService::start() {
  std::lock_guard<std::mutex> lifecycle(lifecycleMu_);
  stopWorkerLocked();
  startWorkerLocked();
}

void CmmService::stop() {
  std::lock_guard<std::mutex> lifecycle(lifecycleMu_);
  stopWorkerLocked();
}

void CmmService::refresh() {
  std::lock_guard<std::mutex> lifecycle(lifecycleMu_);
  stopWorkerLocked();
  startWorkerLocked();
}

void CmmService::startWorkerLocked() {
  CmmConfig config;
  bool disabled = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
    disabled = envDisabled_;
    csvHeader_.clear();
    connected_ = false;
    endpoint_.clear();
    lastError_.clear();
    if (!config.enabled) return;
    if (disabled) {
      lastError_ = "三坐标仪已被环境变量 MEASUREMENT_CMM=0 禁用";
      return;
    }
  }
  workerRun_ = true;
  worker_ = std::thread([this] { runWorker(); });
}

void CmmService::stopWorkerLocked() {
  workerRun_ = false;
  {
    std::lock_guard<std::mutex> lock(waitMu_);
    waitCv_.notify_all();
  }
  if (worker_.joinable()) worker_.join();
  std::lock_guard<std::mutex> lock(mu_);
  connected_ = false;
}

void CmmService::sleepFor(int milliseconds) {
  std::unique_lock<std::mutex> lock(waitMu_);
  waitCv_.wait_for(lock, std::chrono::milliseconds(milliseconds), [this] { return !workerRun_.load(); });
}

void CmmService::notifyUi() {
  std::function<void()> notify;
  {
    std::lock_guard<std::mutex> lock(mu_);
    notify = notify_;
  }
  if (notify) notify();
}

void CmmService::setConnection(bool connected, const std::string& endpoint, const std::string& error) {
  bool changed = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    changed = connected_ != connected || endpoint_ != endpoint || lastError_ != error;
    connected_ = connected;
    endpoint_ = endpoint;
    lastError_ = error;
  }
  if (changed) notifyUi();
}

void CmmService::runWorker() {
  CmmConfig config;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
  }
  if (config.transport == "serial") {
    runSerial(config);
  } else if (config.transport == "tcp-client") {
    runTcpClient(config);
  } else if (config.transport == "file") {
    runFile(config);
  } else {
    runTcpServer(config);
  }
  std::lock_guard<std::mutex> lock(mu_);
  connected_ = false;
}

void CmmService::runTcpServer(const CmmConfig& config) {
  SOCKET listenSocket = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (listenSocket == INVALID_SOCKET) {
    setConnection(false, "", "无法创建网络套接字");
    return;
  }
  sockaddr_in address{};
  address.sin_family = AF_INET;
  address.sin_addr.s_addr = htonl(INADDR_ANY);
  address.sin_port = htons(static_cast<unsigned short>(config.port));
  BOOL reuse = TRUE;
  setsockopt(listenSocket, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&reuse), sizeof(reuse));
  if (bind(listenSocket, reinterpret_cast<sockaddr*>(&address), sizeof(address)) == SOCKET_ERROR ||
      listen(listenSocket, 1) == SOCKET_ERROR) {
    setConnection(false, "", "无法监听端口 " + std::to_string(config.port) + "（可能已被占用）");
    closesocket(listenSocket);
    return;
  }
  std::string endpoint = "监听 0.0.0.0:" + std::to_string(config.port);
  setConnection(false, endpoint, "");
  SOCKET client = INVALID_SOCKET;
  std::string pending;
  while (workerRun_) {
    if (client == INVALID_SOCKET) {
      if (!waitReadable(listenSocket, 300)) continue;
      client = accept(listenSocket, nullptr, nullptr);
      if (client == INVALID_SOCKET) continue;
      pending.clear();
      setConnection(true, endpoint, "");
      continue;
    }
    if (!waitReadable(client, 200)) continue;
    char buffer[1024];
    int received = recv(client, buffer, sizeof(buffer), 0);
    if (received <= 0) {
      closesocket(client);
      client = INVALID_SOCKET;
      setConnection(false, endpoint, "设备已断开，等待重新连接");
      continue;
    }
    pending.append(buffer, static_cast<size_t>(received));
    drainLines(pending, [this](const std::string& line) {
      std::string message;
      std::string taskId;
      processLine(line, message, taskId);
    });
    notifyUi();
  }
  if (client != INVALID_SOCKET) closesocket(client);
  closesocket(listenSocket);
}

void CmmService::runTcpClient(const CmmConfig& config) {
  std::string endpoint = config.host + ":" + std::to_string(config.port);
  sockaddr_in address{};
  if (!resolveEndpoint(config.host, config.port, address)) {
    setConnection(false, endpoint, "无法解析主机 " + config.host);
    return;
  }
  std::string pending;
  while (workerRun_) {
    SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock == INVALID_SOCKET) {
      setConnection(false, endpoint, "无法创建网络套接字");
      return;
    }
    if (!connectWithTimeout(sock, address, 3000)) {
      closesocket(sock);
      setConnection(false, endpoint, "无法连接 " + endpoint + "，将自动重试");
      sleepFor(2000);
      continue;
    }
    setConnection(true, endpoint, "");
    pending.clear();
    if (!config.trigger.empty()) {
      std::string command = unescapeCommand(config.trigger);
      send(sock, command.data(), static_cast<int>(command.size()), 0);
    }
    while (workerRun_) {
      if (!waitReadable(sock, 200)) continue;
      char buffer[1024];
      int received = recv(sock, buffer, sizeof(buffer), 0);
      if (received <= 0) {
        setConnection(false, endpoint, "连接已断开，将自动重连");
        break;
      }
      pending.append(buffer, static_cast<size_t>(received));
      drainLines(pending, [this](const std::string& line) {
        std::string message;
        std::string taskId;
        processLine(line, message, taskId);
      });
      notifyUi();
    }
    closesocket(sock);
    if (workerRun_) sleepFor(1000);
  }
}

void CmmService::runSerial(const CmmConfig& config) {
  std::string endpoint = config.serialPort + " " + std::to_string(config.baud);
  std::wstring path = utf8ToWide(config.serialPort);
  if (path.rfind(L"\\\\.\\", 0) != 0) path = L"\\\\.\\" + path;
  std::string pending;
  while (workerRun_) {
    HANDLE handle = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    if (handle == INVALID_HANDLE_VALUE) {
      setConnection(false, endpoint, "无法打开串口 " + config.serialPort + "（可能被占用或不存在），将自动重试");
      sleepFor(3000);
      continue;
    }
    SetupComm(handle, 4096, 4096);
    DCB dcb{};
    dcb.DCBlength = sizeof(dcb);
    bool configured = GetCommState(handle, &dcb) != FALSE;
    if (configured) {
      int baud = config.baud;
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
      configured = SetCommState(handle, &dcb) != FALSE;
    }
    if (configured) {
      COMMTIMEOUTS timeouts{};
      timeouts.ReadIntervalTimeout = 20;
      timeouts.ReadTotalTimeoutMultiplier = 0;
      timeouts.ReadTotalTimeoutConstant = 200;
      timeouts.WriteTotalTimeoutMultiplier = 0;
      timeouts.WriteTotalTimeoutConstant = 500;
      configured = SetCommTimeouts(handle, &timeouts) != FALSE;
    }
    if (!configured) {
      CloseHandle(handle);
      setConnection(false, endpoint, "无法设置串口 " + config.serialPort + " 参数");
      sleepFor(2000);
      continue;
    }
    setConnection(true, endpoint, "");
    pending.clear();
    if (!config.trigger.empty()) {
      std::string command = unescapeCommand(config.trigger);
      DWORD written = 0;
      WriteFile(handle, command.data(), static_cast<DWORD>(command.size()), &written, nullptr);
    }
    while (workerRun_) {
      char buffer[512];
      DWORD received = 0;
      if (!ReadFile(handle, buffer, sizeof(buffer), &received, nullptr)) {
        setConnection(false, endpoint, "串口读取失败，将自动重连");
        break;
      }
      if (received > 0) {
        pending.append(buffer, static_cast<size_t>(received));
        drainLines(pending, [this](const std::string& line) {
          std::string message;
          std::string taskId;
          processLine(line, message, taskId);
        });
        notifyUi();
      }
    }
    CloseHandle(handle);
    if (workerRun_) sleepFor(1500);
  }
}

void CmmService::runFile(const CmmConfig& config) {
  std::string path = config.filePath;
  std::wstring widePath = utf8ToWide(path);
  long long offset = -1;
  std::string pending;
  while (workerRun_) {
    WIN32_FILE_ATTRIBUTE_DATA attributes{};
    if (!GetFileAttributesExW(widePath.c_str(), GetFileExInfoStandard, &attributes) ||
        (attributes.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
      setConnection(false, path, "结果文件不存在：" + path);
      offset = -1;
      sleepFor(1000);
      continue;
    }
    long long size = (static_cast<long long>(attributes.nFileSizeHigh) << 32) | attributes.nFileSizeLow;
    if (offset < 0 || size < offset) {
      // 只取启动之后新追加的内容；文件被截断时从头再读。
      offset = size;
      pending.clear();
    }
    if (size > offset) {
      HANDLE handle = CreateFileW(widePath.c_str(), GENERIC_READ,
                                  FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0,
                                  nullptr);
      if (handle != INVALID_HANDLE_VALUE) {
        LARGE_INTEGER position{};
        position.QuadPart = offset;
        SetFilePointerEx(handle, position, nullptr, FILE_BEGIN);
        std::string chunk;
        char buffer[1024];
        DWORD received = 0;
        long long remaining = size - offset;
        while (remaining > 0 && ReadFile(handle, buffer, sizeof(buffer), &received, nullptr) && received > 0) {
          chunk.append(buffer, received);
          remaining -= static_cast<long long>(received);
        }
        CloseHandle(handle);
        offset = size;
        pending.append(chunk);
        drainLines(pending, [this](const std::string& line) {
          std::string message;
          std::string taskId;
          processLine(line, message, taskId);
        });
        notifyUi();
      }
    }
    setConnection(true, path, "");
    sleepFor(400);
  }
}

CmmValues CmmService::parseLocked(const std::string& line) {
  std::vector<std::string> codes;
  const DeviceDef* device = findDevice("handheld_cmm");
  if (device) {
    for (const auto& param : device->params) codes.push_back(param.code);
  }
  frameparse::FrameParser parser(config_.format, config_.csvHeader, config_.mapping, config_.scale, codes);
  parser.setHeader(csvHeader_);
  bool header = false;
  CmmValues values = parser.parse(line, header);
  if (header) {
    csvHeader_ = parser.header();
    headerLine_ = true;
  }
  return values;
}

bool CmmService::processLine(const std::string& line, std::string& message, std::string& taskId) {
  std::string raw = trimText(line);
  CmmValues values;
  bool headerLine = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    headerLine_ = false;
    values = parseLocked(raw);
    headerLine = headerLine_;
    lastRaw_ = raw;
    lastFrameAt_ = nowIso8601();
    ++frameCount_;
  }
  if (values.empty()) {
    if (headerLine) {
      std::lock_guard<std::mutex> lock(mu_);
      lastError_.clear();
      lastMessage_ = "已记录 CSV 表头";
      message = lastMessage_;
      return true;
    }
    std::lock_guard<std::mutex> lock(mu_);
    lastError_ = "未从收到的数据中解析出采集项";
    lastMessage_ = lastError_;
    message = lastMessage_;
    return false;
  }

  std::string source;
  bool autoAttach = false;
  CmmSink sink;
  {
    std::lock_guard<std::mutex> lock(mu_);
    source = endpoint_.empty() ? config_.transport : endpoint_;
    autoAttach = config_.autoAttach;
    sink = sink_;
  }
  if (!autoAttach || !sink) {
    std::lock_guard<std::mutex> lock(mu_);
    lastValues_ = values;
    hasLast_ = true;
    lastError_.clear();
    lastMessage_ = "已收到测量结果，未自动填入任务";
    message = lastMessage_;
    return true;
  }

  std::string attachMessage;
  std::string attachTaskId;
  sink(values, source, attachTaskId, attachMessage);
  {
    std::lock_guard<std::mutex> lock(mu_);
    lastValues_ = values;
    hasLast_ = true;
    lastTaskId_ = attachTaskId;
    lastMessage_ = attachMessage;
    lastError_.clear();
  }
  message = attachMessage;
  taskId = attachTaskId;
  return true;
}

bool CmmService::injectLine(const std::string& line, std::string& code, std::string& message) {
  if (trimText(line).empty()) {
    code = "CMM_FRAME_INVALID";
    message = "报文为空";
    return false;
  }
  std::string taskId;
  if (!processLine(line, message, taskId)) {
    code = "CMM_FRAME_INVALID";
    return false;
  }
  code.clear();
  return true;
}

bool CmmService::hasLastValues() const {
  std::lock_guard<std::mutex> lock(mu_);
  return hasLast_ && !lastValues_.empty();
}

bool CmmService::attachLast(std::string& message) {
  CmmValues values;
  {
    std::lock_guard<std::mutex> lock(mu_);
    if (!hasLast_ || lastValues_.empty()) {
      message = "还没有收到三坐标测量结果";
      return false;
    }
    values = lastValues_;
  }
  CmmSink sink;
  {
    std::lock_guard<std::mutex> lock(mu_);
    sink = sink_;
  }
  if (!sink) {
    message = "三坐标服务未就绪";
    return false;
  }
  std::string taskId;
  bool attached = sink(values, "最近一次测量", taskId, message);
  {
    std::lock_guard<std::mutex> lock(mu_);
    lastMessage_ = message;
    if (attached) lastTaskId_ = taskId;
  }
  notifyUi();
  return attached;
}

std::string CmmService::statusText() const {
  std::lock_guard<std::mutex> lock(mu_);
  if (envDisabled_) return "三坐标仪：已被环境变量 MEASUREMENT_CMM=0 禁用";
  if (!config_.enabled) return "三坐标仪：未启用";
  std::string text = "三坐标仪：";
  text += connected_ ? "已连接" : "未连接";
  if (!endpoint_.empty()) text += "（" + endpoint_ + "）";
  if (frameCount_ > 0) text += " · 已收 " + std::to_string(frameCount_) + " 帧";
  if (hasLast_ && !lastValues_.empty()) {
    text += " · 最近 ";
    size_t count = 0;
    for (const auto& pair : lastValues_) {
      if (count >= 3) {
        text += " …";
        break;
      }
      if (count) text += "，";
      text += pair.first + "=" + frameparse::formatNumber(pair.second);
      ++count;
    }
  }
  if (!lastError_.empty()) text += " · " + lastError_;
  return text;
}

nlohmann::json CmmService::statusJson() const {
  std::lock_guard<std::mutex> lock(mu_);
  nlohmann::json values = nlohmann::json::object();
  for (const auto& pair : lastValues_) values[pair.first] = pair.second;
  return {
      {"enabled", config_.enabled && !envDisabled_},
      {"envDisabled", envDisabled_},
      {"config",
       {
           {"enabled", config_.enabled},
           {"transport", config_.transport},
           {"host", config_.host},
           {"port", config_.port},
           {"serialPort", config_.serialPort},
           {"baud", config_.baud},
           {"format", config_.format},
           {"mapping", config_.mapping},
           {"csvHeader", config_.csvHeader},
           {"scale", config_.scale},
           {"trigger", config_.trigger},
           {"autoAttach", config_.autoAttach},
           {"filePath", config_.filePath},
       }},
      {"connected", connected_},
      {"endpoint", endpoint_},
      {"frameCount", frameCount_},
      {"lastFrameAt", lastFrameAt_},
      {"lastFrame", lastRaw_},
      {"lastValues", values},
      {"lastMessage", lastMessage_},
      {"lastTaskId", lastTaskId_},
      {"lastError", lastError_},
  };
}
