#include "deflection.h"

#include "http_result.h"
#include "standard.h"
#include "util.h"

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <algorithm>
#include <chrono>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace {

constexpr size_t kMaxRegisters = 125;
constexpr size_t kMaxHistory = 200;

std::string trimText(const std::string& text) {
  size_t begin = 0;
  size_t end = text.size();
  while (begin < end && static_cast<unsigned char>(text[begin]) <= ' ') ++begin;
  while (end > begin && static_cast<unsigned char>(text[end - 1]) <= ' ') --end;
  return text.substr(begin, end - begin);
}

int typeRegisters(const std::string& type) {
  if (type == "int16" || type == "uint16") return 1;
  if (type == "int32" || type == "uint32" || type == "float32") return 2;
  return 0;
}

bool parseUnsigned(const std::string& text, int& out) {
  std::string trimmed = trimText(text);
  if (trimmed.empty()) return false;
  char* end = nullptr;
  long value = std::strtol(trimmed.c_str(), &end, 0);  // 支持十进制和 0x 十六进制
  if (end == trimmed.c_str() || *end != '\0') return false;
  if (value < 0) return false;
  out = static_cast<int>(value);
  return true;
}

std::string hexText(const unsigned char* data, size_t size) {
  static const char* kDigits = "0123456789ABCDEF";
  std::string out;
  out.reserve(size * 3);
  for (size_t i = 0; i < size; ++i) {
    if (i) out.push_back(' ');
    out.push_back(kDigits[(data[i] >> 4) & 0x0F]);
    out.push_back(kDigits[data[i] & 0x0F]);
  }
  return out;
}

std::string hexText(const std::vector<unsigned char>& data) { return hexText(data.data(), data.size()); }

std::string formatNumber(double value) {
  char buffer[64];
  std::snprintf(buffer, sizeof(buffer), "%.6g", value);
  return buffer;
}

std::string registerListText(const std::vector<uint16_t>& registers) {
  std::string text;
  for (size_t i = 0; i < registers.size(); ++i) {
    if (i) text += " ";
    text += std::to_string(registers[i]);
  }
  return text;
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

std::string localAddressOf(SOCKET socketHandle) {
  sockaddr_in address{};
  int length = sizeof(address);
  if (getsockname(socketHandle, reinterpret_cast<sockaddr*>(&address), &length) != 0) return "";
  char ip[INET_ADDRSTRLEN]{};
  if (!inet_ntop(AF_INET, &address.sin_addr, ip, sizeof(ip))) return "";
  return std::string(ip) + ":" + std::to_string(ntohs(address.sin_port));
}

bool recvAll(SOCKET socketHandle, unsigned char* data, size_t size, int timeoutMs, std::string& error) {
  ULONGLONG deadline = GetTickCount64() + static_cast<ULONGLONG>(timeoutMs);
  size_t received = 0;
  while (received < size) {
    ULONGLONG now = GetTickCount64();
    if (now >= deadline) {
      error = "等待仪表应答超时（" + std::to_string(timeoutMs) + " 毫秒）";
      return false;
    }
    int slice = static_cast<int>(std::min<ULONGLONG>(deadline - now, 200));
    if (!waitReadable(socketHandle, slice)) continue;
    int count = recv(socketHandle, reinterpret_cast<char*>(data) + received, static_cast<int>(size - received), 0);
    if (count <= 0) {
      error = "连接已断开";
      return false;
    }
    received += static_cast<size_t>(count);
  }
  return true;
}

// 按 ABCD / CDAB / BADC / DCBA 重排 32 位的 4 个字节，再按大端解释。
uint32_t reorder32(const std::vector<uint16_t>& registers, size_t offset, const std::string& byteOrder) {
  unsigned char b0 = static_cast<unsigned char>(registers[offset] >> 8);
  unsigned char b1 = static_cast<unsigned char>(registers[offset] & 0xFF);
  unsigned char b2 = static_cast<unsigned char>(registers[offset + 1] >> 8);
  unsigned char b3 = static_cast<unsigned char>(registers[offset + 1] & 0xFF);
  unsigned char o0 = b0;
  unsigned char o1 = b1;
  unsigned char o2 = b2;
  unsigned char o3 = b3;
  if (byteOrder == "CDAB") {
    o0 = b2;
    o1 = b3;
    o2 = b0;
    o3 = b1;
  } else if (byteOrder == "BADC") {
    o0 = b1;
    o1 = b0;
    o2 = b3;
    o3 = b2;
  } else if (byteOrder == "DCBA") {
    o0 = b3;
    o1 = b2;
    o2 = b1;
    o3 = b0;
  }
  return (static_cast<uint32_t>(o0) << 24) | (static_cast<uint32_t>(o1) << 16) |
         (static_cast<uint32_t>(o2) << 8) | static_cast<uint32_t>(o3);
}

// 解析 "code=0" / "code=2:float32" 这样的映射；类型省略时用 defaultType。
std::vector<DeflectionService::MappingEntry> parseMappingEntries(const std::string& text,
                                                                const std::string& defaultType, bool& allValid) {
  std::vector<DeflectionService::MappingEntry> entries;
  allValid = true;
  std::string item;
  auto flush = [&]() {
    std::string entry = trimText(item);
    item.clear();
    if (entry.empty()) return;
    size_t equals = entry.find('=');
    if (equals == std::string::npos) {
      allValid = false;
      return;
    }
    std::string code = trimText(entry.substr(0, equals));
    std::string spec = trimText(entry.substr(equals + 1));
    size_t colon = spec.find(':');
    std::string type = colon == std::string::npos ? defaultType : trimText(spec.substr(colon + 1));
    std::string offsetText = colon == std::string::npos ? spec : trimText(spec.substr(0, colon));
    int offset = 0;
    if (code.empty() || !parseUnsigned(offsetText, offset) || typeRegisters(type) == 0) {
      allValid = false;
      return;
    }
    for (const auto& existing : entries) {
      if (existing.code == code) return;
    }
    entries.push_back({code, offset, type});
  };
  for (char ch : text) {
    if (ch == ';' || ch == ',' || ch == '\n' || ch == '\r') {
      flush();
    } else {
      item.push_back(ch);
    }
  }
  flush();
  return entries;
}

bool validateConfig(const DeflectionConfig& config, std::string& code, std::string& message) {
  if (!(config.port >= 1 && config.port <= 65535)) {
    code = "DEFLECTION_PORT_RANGE";
    message = "端口必须是 1 到 65535 的整数";
    return false;
  }
  if (config.unitId < 1 || config.unitId > 247) {
    code = "DEFLECTION_UNIT_RANGE";
    message = "从站地址必须是 1 到 247";
    return false;
  }
  if (config.function != 3 && config.function != 4) {
    code = "DEFLECTION_FUNCTION_INVALID";
    message = "功能码必须是 3（保持寄存器）或 4（输入寄存器）";
    return false;
  }
  if (config.startRegister < 0 || config.startRegister > 65535) {
    code = "DEFLECTION_START_RANGE";
    message = "起始寄存器必须是 0 到 65535";
    return false;
  }
  if (config.registerCount < 1 || config.registerCount > static_cast<int>(kMaxRegisters)) {
    code = "DEFLECTION_COUNT_RANGE";
    message = "寄存器数量必须是 1 到 125";
    return false;
  }
  if (typeRegisters(config.dataType) == 0) {
    code = "DEFLECTION_DATA_TYPE_INVALID";
    message = "数据类型必须是 int16、uint16、int32、uint32 或 float32";
    return false;
  }
  if (config.byteOrder != "ABCD" && config.byteOrder != "CDAB" && config.byteOrder != "BADC" &&
      config.byteOrder != "DCBA") {
    code = "DEFLECTION_BYTE_ORDER_INVALID";
    message = "字节序必须是 ABCD、CDAB、BADC 或 DCBA";
    return false;
  }
  if (!(config.scale > 0) || config.scale > 10000) {
    code = "DEFLECTION_SCALE_RANGE";
    message = "单位换算系数必须大于 0 且不超过 10000";
    return false;
  }
  if (config.pollMs < 100 || config.pollMs > 60000) {
    code = "DEFLECTION_POLL_RANGE";
    message = "轮询间隔必须是 100 到 60000 毫秒";
    return false;
  }
  if (config.timeoutMs < 200 || config.timeoutMs > 10000) {
    code = "DEFLECTION_TIMEOUT_RANGE";
    message = "应答超时必须是 200 到 10000 毫秒";
    return false;
  }
  if (config.enabled && trimText(config.host).empty()) {
    code = "DEFLECTION_HOST_REQUIRED";
    message = "仪表地址不能为空";
    return false;
  }
  bool allValid = true;
  std::vector<DeflectionService::MappingEntry> entries = parseMappingEntries(config.mapping, config.dataType, allValid);
  if (!allValid) {
    code = "DEFLECTION_MAPPING_INVALID";
    message = "字段映射写法是 采集项=寄存器偏移[:类型]，多条用 ; 分开";
    return false;
  }
  const DeviceDef* device = findDevice("deflection_gauge");
  for (const auto& entry : entries) {
    if (!device || !findParam(*device, entry.code)) {
      code = "DEFLECTION_MAPPING_INVALID";
      message = "字段映射里的采集项不存在：" + entry.code;
      return false;
    }
    int need = typeRegisters(entry.type);
    if (entry.offset + need > config.registerCount) {
      code = "DEFLECTION_MAPPING_INVALID";
      message = "字段映射超出读取范围：" + entry.code;
      return false;
    }
  }
  return true;
}

}  // namespace

DeflectionService::DeflectionService(std::string exeDir) : exeDir_(std::move(exeDir)) {
  const char* disabled = std::getenv("MEASUREMENT_DEFLECTION");
  envDisabled_ = disabled && std::string(disabled) == "0";
  loadConfig();
  WSADATA data{};
  WSAStartup(MAKEWORD(2, 2), &data);
}

DeflectionService::~DeflectionService() {
  stop();
  WSACleanup();
}

void DeflectionService::loadConfig() {
  DeflectionConfig config;
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object() && parsed.contains("deflection") && parsed["deflection"].is_object()) {
        const auto& node = parsed["deflection"];
        if (node.contains("enabled") && node["enabled"].is_boolean()) config.enabled = node["enabled"].get<bool>();
        if (node.contains("host") && node["host"].is_string()) config.host = node["host"].get<std::string>();
        if (node.contains("port") && node["port"].is_number_integer()) config.port = node["port"].get<int>();
        if (node.contains("unitId") && node["unitId"].is_number_integer()) config.unitId = node["unitId"].get<int>();
        if (node.contains("function") && node["function"].is_number_integer()) {
          config.function = node["function"].get<int>();
        }
        if (node.contains("startRegister") && node["startRegister"].is_number_integer()) {
          config.startRegister = node["startRegister"].get<int>();
        }
        if (node.contains("registerCount") && node["registerCount"].is_number_integer()) {
          config.registerCount = node["registerCount"].get<int>();
        }
        if (node.contains("dataType") && node["dataType"].is_string()) {
          config.dataType = node["dataType"].get<std::string>();
        }
        if (node.contains("byteOrder") && node["byteOrder"].is_string()) {
          config.byteOrder = node["byteOrder"].get<std::string>();
        }
        if (node.contains("mapping") && node["mapping"].is_string()) config.mapping = node["mapping"].get<std::string>();
        if (node.contains("scale") && node["scale"].is_number()) config.scale = node["scale"].get<double>();
        if (node.contains("pollMs") && node["pollMs"].is_number_integer()) config.pollMs = node["pollMs"].get<int>();
        if (node.contains("timeoutMs") && node["timeoutMs"].is_number_integer()) {
          config.timeoutMs = node["timeoutMs"].get<int>();
        }
        if (node.contains("autoAttach") && node["autoAttach"].is_boolean()) {
          config.autoAttach = node["autoAttach"].get<bool>();
        }
      }
    } catch (...) {
    }
  }
  std::lock_guard<std::mutex> lock(mu_);
  config_ = std::move(config);
}

void DeflectionService::saveConfigLocked() const {
  nlohmann::json root = nlohmann::json::object();
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object()) root = std::move(parsed);
    } catch (...) {
    }
  }
  root["deflection"] = {
      {"enabled", config_.enabled},       {"host", config_.host},
      {"port", config_.port},             {"unitId", config_.unitId},
      {"function", config_.function},     {"startRegister", config_.startRegister},
      {"registerCount", config_.registerCount}, {"dataType", config_.dataType},
      {"byteOrder", config_.byteOrder},   {"mapping", config_.mapping},
      {"scale", config_.scale},           {"pollMs", config_.pollMs},
      {"timeoutMs", config_.timeoutMs},   {"autoAttach", config_.autoAttach},
  };
  writeTextFile(joinPath(exeDir_, "config.json"), dumpJson(root));
}

void DeflectionService::setUiNotify(std::function<void()> notify) {
  std::lock_guard<std::mutex> lock(mu_);
  notify_ = std::move(notify);
}

void DeflectionService::setSink(DeflectionSink sink) {
  std::lock_guard<std::mutex> lock(mu_);
  sink_ = std::move(sink);
}

DeflectionConfig DeflectionService::config() const {
  std::lock_guard<std::mutex> lock(mu_);
  return config_;
}

bool DeflectionService::applySettings(const DeflectionConfig& input, std::string& code, std::string& message) {
  DeflectionConfig config = input;
  config.host = trimText(config.host);
  config.mapping = trimText(config.mapping);
  config.dataType = trimText(config.dataType);
  config.byteOrder = trimText(config.byteOrder);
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
  message = config.enabled ? "已保存，正在连接挠度仪" : "已保存，挠度仪未启用";
  notifyUi();
  return true;
}

void DeflectionService::start() {
  std::lock_guard<std::mutex> lifecycle(lifecycleMu_);
  stopWorkerLocked();
  startWorkerLocked();
}

void DeflectionService::stop() {
  std::lock_guard<std::mutex> lifecycle(lifecycleMu_);
  stopWorkerLocked();
}

void DeflectionService::refresh() {
  std::lock_guard<std::mutex> lifecycle(lifecycleMu_);
  stopWorkerLocked();
  startWorkerLocked();
}

void DeflectionService::startWorkerLocked() {
  DeflectionConfig config;
  bool disabled = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
    disabled = envDisabled_;
    connected_ = false;
    endpoint_.clear();
    localAddress_.clear();
    lastError_.clear();
    socket_ = 0;
    if (!config.enabled) return;
    if (disabled) {
      lastError_ = "挠度仪已被环境变量 MEASUREMENT_DEFLECTION=0 禁用";
      return;
    }
  }
  workerRun_ = true;
  worker_ = std::thread([this] { runWorker(); });
}

void DeflectionService::stopWorkerLocked() {
  workerRun_ = false;
  {
    std::lock_guard<std::mutex> lock(waitMu_);
    waitCv_.notify_all();
  }
  if (worker_.joinable()) worker_.join();
  std::lock_guard<std::mutex> lock(mu_);
  connected_ = false;
  socket_ = 0;
  localAddress_.clear();
}

void DeflectionService::sleepFor(int milliseconds) {
  std::unique_lock<std::mutex> lock(waitMu_);
  waitCv_.wait_for(lock, std::chrono::milliseconds(milliseconds), [this] { return !workerRun_.load(); });
}

void DeflectionService::notifyUi() {
  std::function<void()> notify;
  {
    std::lock_guard<std::mutex> lock(mu_);
    notify = notify_;
  }
  if (notify) notify();
}

void DeflectionService::setConnection(bool connected, const std::string& endpoint, const std::string& error) {
  bool changed = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    changed = connected_ != connected || endpoint_ != endpoint || lastError_ != error;
    connected_ = connected;
    endpoint_ = endpoint;
    lastError_ = error;
    if (!connected) localAddress_.clear();
  }
  if (changed) notifyUi();
}

void DeflectionService::appendHistory(const std::string& direction, const std::string& text,
                                      const std::string& parsed, bool ok) {
  std::lock_guard<std::mutex> lock(mu_);
  HistoryEntry entry;
  entry.time = nowIso8601();
  entry.direction = direction;
  entry.text = text.size() > 4000 ? text.substr(0, 4000) : text;
  entry.parsed = parsed;
  entry.ok = ok;
  history_.push_back(std::move(entry));
  while (history_.size() > kMaxHistory) history_.pop_front();
  lastMessage_ = parsed.empty() ? text : parsed;
}

void DeflectionService::clearHistory() {
  std::lock_guard<std::mutex> lock(mu_);
  history_.clear();
}

void DeflectionService::runWorker() {
  DeflectionConfig config;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
  }
  runClient();
  std::lock_guard<std::mutex> lock(mu_);
  connected_ = false;
  socket_ = 0;
  localAddress_.clear();
}

void DeflectionService::runClient() {
  DeflectionConfig config;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
  }
  std::string endpoint = config.host + ":" + std::to_string(config.port);
  while (workerRun_) {
    sockaddr_in address{};
    if (!resolveEndpoint(config.host, config.port, address)) {
      setConnection(false, endpoint, "无法解析仪表地址 " + config.host + "，将自动重试");
      sleepFor(3000);
      continue;
    }
    SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock == INVALID_SOCKET) {
      setConnection(false, endpoint, "无法创建网络套接字");
      sleepFor(3000);
      continue;
    }
    if (!connectWithTimeout(sock, address, 3000)) {
      closesocket(sock);
      setConnection(false, endpoint, "无法连接 " + endpoint + "，将自动重试");
      sleepFor(2000);
      continue;
    }
    if (!workerRun_) {
      closesocket(sock);
      break;
    }
    {
      std::lock_guard<std::mutex> lock(mu_);
      socket_ = static_cast<std::uintptr_t>(sock);
      localAddress_ = localAddressOf(sock);
    }
    setConnection(true, endpoint, "");
    while (workerRun_) {
      std::vector<uint16_t> registers;
      std::string txHex;
      std::string rxHex;
      std::string error;
      bool connectionLost = false;
      bool ok = false;
      {
        std::lock_guard<std::mutex> io(ioMu_);
        std::uintptr_t handle = 0;
        {
          std::lock_guard<std::mutex> lock(mu_);
          handle = socket_;
        }
        if (!handle) break;
        ok = readFrame(handle, config, registers, txHex, rxHex, error, connectionLost);
      }
      if (!ok) {
        {
          std::lock_guard<std::mutex> lock(mu_);
          lastError_ = error;
          lastMessage_ = error;
        }
        appendHistory("err", error, "", false);
        notifyUi();
        if (connectionLost || !workerRun_) break;
        sleepFor(std::max(200, config.pollMs));
        continue;
      }
      std::string parsed;
      std::string message;
      bool parsedOk = handleFrame(registers, endpoint, parsed, message);
      appendHistory("read", "TX " + txHex + "\r\nRX " + rxHex, parsed, parsedOk);
      notifyUi();
      sleepFor(config.pollMs);
    }
    {
      std::lock_guard<std::mutex> lock(mu_);
      if (socket_ == static_cast<std::uintptr_t>(sock)) socket_ = 0;
      localAddress_.clear();
    }
    closesocket(sock);
    setConnection(false, endpoint, "连接已断开，将自动重连");
    if (workerRun_) sleepFor(1000);
  }
}

bool DeflectionService::readFrame(std::uintptr_t socket, const DeflectionConfig& config,
                                  std::vector<uint16_t>& registers, std::string& txHex, std::string& rxHex,
                                  std::string& error, bool& connectionLost) {
  connectionLost = false;
  SOCKET sock = static_cast<SOCKET>(socket);
  registers.clear();
  uint16_t transaction = transactionId_++;
  if (transactionId_ == 0) transactionId_ = 1;
  std::vector<unsigned char> request(12, 0);
  request[0] = static_cast<unsigned char>(transaction >> 8);
  request[1] = static_cast<unsigned char>(transaction & 0xFF);
  request[4] = 0;
  request[5] = 6;  // unit + function + start(2) + count(2)
  request[6] = static_cast<unsigned char>(config.unitId & 0xFF);
  request[7] = static_cast<unsigned char>(config.function);
  request[8] = static_cast<unsigned char>((config.startRegister >> 8) & 0xFF);
  request[9] = static_cast<unsigned char>(config.startRegister & 0xFF);
  request[10] = static_cast<unsigned char>((config.registerCount >> 8) & 0xFF);
  request[11] = static_cast<unsigned char>(config.registerCount & 0xFF);
  txHex = hexText(request);
  if (send(sock, reinterpret_cast<const char*>(request.data()), static_cast<int>(request.size()), 0) !=
      static_cast<int>(request.size())) {
    error = "发送 Modbus 请求失败";
    connectionLost = true;
    return false;
  }

  unsigned char header[7]{};
  if (!recvAll(sock, header, sizeof(header), config.timeoutMs, error)) {
    connectionLost = error == "连接已断开";
    return false;
  }
  size_t length = (static_cast<size_t>(header[4]) << 8) | header[5];
  if (header[2] != 0 || header[3] != 0 || length < 2 || length > 260) {
    error = "仪表应答头不正确";
    return false;
  }
  std::vector<unsigned char> pdu(length - 1);
  if (!pdu.empty() && !recvAll(sock, pdu.data(), pdu.size(), config.timeoutMs, error)) {
    connectionLost = error == "连接已断开";
    return false;
  }
  std::vector<unsigned char> response(header, header + sizeof(header));
  response.insert(response.end(), pdu.begin(), pdu.end());
  rxHex = hexText(response);
  uint16_t responseTransaction = (static_cast<uint16_t>(header[0]) << 8) | header[1];
  if (responseTransaction != transaction) {
    error = "仪表应答事务号不匹配";
    return false;
  }
  if (header[6] != static_cast<unsigned char>(config.unitId & 0xFF)) {
    error = "仪表应答从站地址不匹配";
    return false;
  }
  if (pdu.empty()) {
    error = "仪表应答为空";
    return false;
  }
  unsigned char function = pdu[0];
  if (function == (static_cast<unsigned char>(config.function) | 0x80)) {
    unsigned char exception = pdu.size() > 1 ? pdu[1] : 0;
    error = "仪表返回异常码 " + std::to_string(static_cast<int>(exception));
    return false;
  }
  if (function != static_cast<unsigned char>(config.function)) {
    error = "仪表应答功能码不匹配";
    return false;
  }
  if (pdu.size() < 2) {
    error = "仪表应答数据不足";
    return false;
  }
  size_t byteCount = pdu[1];
  size_t expected = static_cast<size_t>(config.registerCount) * 2;
  if (byteCount != expected || pdu.size() < 2 + byteCount) {
    error = "仪表应答寄存器数量不符";
    return false;
  }
  registers.reserve(static_cast<size_t>(config.registerCount));
  for (int i = 0; i < config.registerCount; ++i) {
    size_t base = 2 + static_cast<size_t>(i) * 2;
    registers.push_back(static_cast<uint16_t>((static_cast<uint16_t>(pdu[base]) << 8) | pdu[base + 1]));
  }
  return true;
}

bool DeflectionService::parseRegistersLocked(const std::vector<uint16_t>& registers, DeflectionValues& values,
                                            std::string& parsed) const {
  bool allValid = true;
  std::vector<MappingEntry> entries = parseMappingEntries(config_.mapping, config_.dataType, allValid);
  if (!allValid) {
    parsed = "字段映射格式不正确";
    return false;
  }
  if (entries.empty()) {
    parsed = "未配置字段映射（读取到 " + std::to_string(registers.size()) + " 个寄存器）";
    return false;
  }
  double scale = config_.scale > 0 ? config_.scale : 1.0;
  for (const auto& entry : entries) {
    int need = typeRegisters(entry.type);
    if (entry.offset < 0 || static_cast<size_t>(entry.offset) + static_cast<size_t>(need) > registers.size()) {
      parsed = "寄存器数量不足：" + entry.code;
      return false;
    }
    double value = 0;
    if (entry.type == "int16") {
      value = static_cast<int16_t>(registers[static_cast<size_t>(entry.offset)]);
    } else if (entry.type == "uint16") {
      value = registers[static_cast<size_t>(entry.offset)];
    } else {
      uint32_t raw = reorder32(registers, static_cast<size_t>(entry.offset), config_.byteOrder);
      if (entry.type == "int32") {
        value = static_cast<int32_t>(raw);
      } else if (entry.type == "uint32") {
        value = raw;
      } else {
        float decoded = 0;
        std::memcpy(&decoded, &raw, sizeof(decoded));
        value = decoded;
      }
    }
    values[entry.code] = value * scale;
  }
  parsed.clear();
  for (const auto& pair : values) {
    if (!parsed.empty()) parsed += "，";
    parsed += pair.first + "=" + formatNumber(pair.second);
  }
  return !values.empty();
}

bool DeflectionService::handleFrame(const std::vector<uint16_t>& registers, const std::string& source,
                                    std::string& parsed, std::string& message) {
  DeflectionValues values;
  bool parsedOk = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    ++frameCount_;
    lastRegisters_ = registers;
    lastRegisterText_ = registerListText(registers);
    lastFrameAt_ = nowIso8601();
    lastRaw_.clear();
    for (size_t i = 0; i < registers.size(); ++i) {
      char buffer[8];
      std::snprintf(buffer, sizeof(buffer), i ? " %04X" : "%04X", registers[i]);
      lastRaw_ += buffer;
    }
    parsedOk = parseRegistersLocked(registers, values, parsed);
    if (!parsedOk) {
      // 还没配字段映射只是提示，不算通信错误。
      if (parsed.rfind("未配置", 0) == 0) {
        lastError_.clear();
      } else {
        lastError_ = parsed;
      }
      lastMessage_ = parsed;
      message = parsed;
    } else {
      lastValues_ = values;
      hasLast_ = true;
      lastError_.clear();
    }
  }
  if (!parsedOk) {
    notifyUi();
    return false;
  }
  bool autoAttach = false;
  DeflectionSink sink;
  std::string endpoint;
  {
    std::lock_guard<std::mutex> lock(mu_);
    autoAttach = config_.autoAttach;
    sink = sink_;
    endpoint = endpoint_;
  }
  if (!autoAttach || !sink) {
    std::lock_guard<std::mutex> lock(mu_);
    lastMessage_ = "已读取测量值，未自动填入任务";
    message = lastMessage_;
    notifyUi();
    return true;
  }
  std::string taskId;
  std::string attachMessage;
  sink(values, source.empty() ? endpoint : source, taskId, attachMessage);
  {
    std::lock_guard<std::mutex> lock(mu_);
    lastTaskId_ = taskId;
    lastMessage_ = attachMessage;
  }
  message = attachMessage;
  notifyUi();
  return true;
}

bool DeflectionService::injectRegisters(const std::vector<int>& input, std::string& code, std::string& message) {
  if (input.empty()) {
    code = "DEFLECTION_FRAME_INVALID";
    message = "寄存器列表为空";
    return false;
  }
  std::vector<uint16_t> registers;
  registers.reserve(input.size());
  for (int value : input) {
    if (value < 0 || value > 65535) {
      code = "DEFLECTION_FRAME_INVALID";
      message = "寄存器值必须是 0 到 65535";
      return false;
    }
    registers.push_back(static_cast<uint16_t>(value));
  }
  std::string parsed;
  bool parsedOk = handleFrame(registers, "测试寄存器", parsed, message);
  appendHistory("info", "测试寄存器：" + registerListText(registers), parsed, parsedOk);
  if (!parsedOk) {
    code = "DEFLECTION_FRAME_INVALID";
    return false;
  }
  code.clear();
  return true;
}

bool DeflectionService::readNow(std::string& code, std::string& message) {
  DeflectionConfig config;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
  }
  std::lock_guard<std::mutex> io(ioMu_);
  std::uintptr_t handle = 0;
  {
    std::lock_guard<std::mutex> lock(mu_);
    if (connected_) handle = socket_;
  }
  bool temporary = false;
  SOCKET tempSocket = INVALID_SOCKET;
  if (!handle) {
    sockaddr_in address{};
    if (!resolveEndpoint(config.host, config.port, address)) {
      code = "DEFLECTION_HOST_INVALID";
      message = "无法解析仪表地址 " + config.host;
      appendHistory("err", message, "", false);
      return false;
    }
    tempSocket = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (tempSocket == INVALID_SOCKET || !connectWithTimeout(tempSocket, address, 3000)) {
      if (tempSocket != INVALID_SOCKET) closesocket(tempSocket);
      code = "DEFLECTION_CONNECT_FAILED";
      message = "无法连接 " + config.host + ":" + std::to_string(config.port);
      appendHistory("err", message, "", false);
      return false;
    }
    handle = static_cast<std::uintptr_t>(tempSocket);
    temporary = true;
  }
  std::vector<uint16_t> registers;
  std::string txHex;
  std::string rxHex;
  std::string error;
  bool connectionLost = false;
  bool ok = readFrame(handle, config, registers, txHex, rxHex, error, connectionLost);
  if (temporary) closesocket(tempSocket);
  if (!ok) {
    code = "DEFLECTION_READ_FAILED";
    message = error;
    appendHistory("err", error, "", false);
    notifyUi();
    return false;
  }
  std::string parsed;
  bool parsedOk = handleFrame(registers, temporary ? "测试读取" : "", parsed, message);
  appendHistory("read", "TX " + txHex + "\r\nRX " + rxHex, parsed, parsedOk);
  if (!parsedOk) {
    code = "DEFLECTION_FRAME_INVALID";
    return false;
  }
  code.clear();
  return true;
}

bool DeflectionService::probe(const std::string& host, int port, int unitId, int function, int startRegister,
                              int registerCount, int timeoutMs, std::string& message) {
  DeflectionConfig config;
  config.host = trimText(host);
  config.port = port;
  config.unitId = unitId;
  config.function = function;
  config.startRegister = startRegister;
  config.registerCount = registerCount;
  config.timeoutMs = timeoutMs;
  config.mapping.clear();
  if (config.host.empty()) {
    message = "请先填写仪表地址";
    return false;
  }
  if (config.port < 1 || config.port > 65535) {
    message = "端口必须是 1 到 65535";
    return false;
  }
  if (config.unitId < 1 || config.unitId > 247) {
    message = "从站地址必须是 1 到 247";
    return false;
  }
  if (config.function != 3 && config.function != 4) {
    message = "功能码必须是 3 或 4";
    return false;
  }
  if (config.startRegister < 0 || config.startRegister > 65535) {
    message = "起始寄存器必须是 0 到 65535";
    return false;
  }
  if (config.registerCount < 1 || config.registerCount > static_cast<int>(kMaxRegisters)) {
    message = "寄存器数量必须是 1 到 125";
    return false;
  }
  sockaddr_in address{};
  if (!resolveEndpoint(config.host, config.port, address)) {
    message = "无法解析仪表地址 " + config.host;
    return false;
  }
  SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (sock == INVALID_SOCKET) {
    message = "无法创建网络套接字";
    return false;
  }
  if (!connectWithTimeout(sock, address, 3000)) {
    closesocket(sock);
    message = "无法连接 " + config.host + ":" + std::to_string(config.port);
    appendHistory("err", message, "", false);
    return false;
  }
  std::vector<uint16_t> registers;
  std::string txHex;
  std::string rxHex;
  std::string error;
  bool connectionLost = false;
  bool ok = false;
  {
    std::lock_guard<std::mutex> io(ioMu_);
    ok = readFrame(static_cast<std::uintptr_t>(sock), config, registers, txHex, rxHex, error, connectionLost);
  }
  closesocket(sock);
  if (!ok) {
    message = error;
    appendHistory("err", error, "", false);
    notifyUi();
    return false;
  }
  message = "已连接，读取 " + std::to_string(registers.size()) + " 个寄存器：" + registerListText(registers);
  appendHistory("read", "TX " + txHex + "\r\nRX " + rxHex, message, true);
  notifyUi();
  return true;
}

bool DeflectionService::hasLastValues() const {
  std::lock_guard<std::mutex> lock(mu_);
  return hasLast_ && !lastValues_.empty();
}

bool DeflectionService::attachLast(std::string& message) {
  DeflectionValues values;
  {
    std::lock_guard<std::mutex> lock(mu_);
    if (!hasLast_ || lastValues_.empty()) {
      message = "还没有收到挠度测量结果";
      return false;
    }
    values = lastValues_;
  }
  DeflectionSink sink;
  {
    std::lock_guard<std::mutex> lock(mu_);
    sink = sink_;
  }
  if (!sink) {
    message = "挠度仪服务未就绪";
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

std::string DeflectionService::statusText() const {
  std::lock_guard<std::mutex> lock(mu_);
  if (envDisabled_) return "挠度仪：已被环境变量 MEASUREMENT_DEFLECTION=0 禁用";
  if (!config_.enabled) return "挠度仪：未启用";
  std::string text = "挠度仪：";
  text += connected_ ? "已连接" : "未连接";
  if (!endpoint_.empty()) text += "（" + endpoint_ + "）";
  if (frameCount_ > 0) text += " · 已读 " + std::to_string(frameCount_) + " 帧";
  if (hasLast_ && !lastValues_.empty()) {
    text += " · 最近 ";
    size_t count = 0;
    for (const auto& pair : lastValues_) {
      if (count >= 3) {
        text += " …";
        break;
      }
      if (count) text += "，";
      text += pair.first + "=" + formatNumber(pair.second);
      ++count;
    }
  }
  if (!lastError_.empty()) text += " · " + lastError_;
  return text;
}

nlohmann::json DeflectionService::statusJson(size_t historyLimit) const {
  std::lock_guard<std::mutex> lock(mu_);
  nlohmann::json values = nlohmann::json::object();
  for (const auto& pair : lastValues_) values[pair.first] = pair.second;
  nlohmann::json registers = nlohmann::json::array();
  for (uint16_t value : lastRegisters_) registers.push_back(value);
  nlohmann::json history = nlohmann::json::array();
  size_t start = history_.size() > historyLimit ? history_.size() - historyLimit : 0;
  for (size_t i = start; i < history_.size(); ++i) {
    const HistoryEntry& entry = history_[i];
    history.push_back({
        {"time", entry.time},
        {"direction", entry.direction},
        {"text", entry.text},
        {"parsed", entry.parsed},
        {"ok", entry.ok},
    });
  }
  return {
      {"enabled", config_.enabled && !envDisabled_},
      {"envDisabled", envDisabled_},
      {"config",
       {
           {"enabled", config_.enabled},
           {"host", config_.host},
           {"port", config_.port},
           {"unitId", config_.unitId},
           {"function", config_.function},
           {"startRegister", config_.startRegister},
           {"registerCount", config_.registerCount},
           {"dataType", config_.dataType},
           {"byteOrder", config_.byteOrder},
           {"mapping", config_.mapping},
           {"scale", config_.scale},
           {"pollMs", config_.pollMs},
           {"timeoutMs", config_.timeoutMs},
           {"autoAttach", config_.autoAttach},
       }},
      {"connected", connected_},
      {"endpoint", endpoint_},
      {"localAddress", localAddress_},
      {"frameCount", frameCount_},
      {"lastFrameAt", lastFrameAt_},
      {"lastRegisters", registers},
      {"lastFrame", lastRaw_},
      {"lastRegisterText", lastRegisterText_},
      {"lastValues", values},
      {"lastMessage", lastMessage_},
      {"lastTaskId", lastTaskId_},
      {"lastError", lastError_},
      {"history", history},
  };
}
