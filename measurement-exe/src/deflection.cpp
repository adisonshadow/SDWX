#include "deflection.h"

#include "http_result.h"
#include "util.h"

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <string>
#include <vector>

namespace {

constexpr int kSummaryStart = 256;
constexpr int kSummaryCount = 32;
constexpr int kCurrentStart = 288;
constexpr int kRecordWords = 112;
constexpr int kHistoryBase = 400;
constexpr int kMaxHistoryRecords = 20;
constexpr size_t kMaxHistoryLog = 200;
constexpr uint32_t kCompleteSevenPoints = 0x7F;

std::string trimText(const std::string& text) {
  size_t begin = 0;
  size_t end = text.size();
  while (begin < end && static_cast<unsigned char>(text[begin]) <= ' ') ++begin;
  while (end > begin && static_cast<unsigned char>(text[end - 1]) <= ' ') --end;
  return text.substr(begin, end - begin);
}

uint32_t word32(const std::vector<uint16_t>& registers, size_t offset) {
  return (static_cast<uint32_t>(registers[offset]) << 16) | registers[offset + 1];
}

int32_t signed32(const std::vector<uint16_t>& registers, size_t offset) {
  return static_cast<int32_t>(word32(registers, offset));
}

std::string asciiField(const std::vector<uint16_t>& registers, size_t offset, size_t words) {
  std::string text;
  for (size_t i = 0; i < words; ++i) {
    uint16_t word = registers[offset + i];
    char high = static_cast<char>((word >> 8) & 0xFF);
    char low = static_cast<char>(word & 0xFF);
    if (high == '\0') return text;
    text.push_back(high);
    if (low == '\0') return text;
    text.push_back(low);
  }
  return text;
}

std::string formatNumber(double value) {
  char buffer[64];
  std::snprintf(buffer, sizeof(buffer), "%.6g", value);
  return buffer;
}

std::string formatMm(double value) {
  char buffer[64];
  std::snprintf(buffer, sizeof(buffer), "%.3f", value);
  return buffer;
}

std::string formatSecondsSince2000(uint32_t seconds, bool valid) {
  if (!valid) return "";
  std::tm base{};
  base.tm_year = 100;  // 2000
  base.tm_mon = 0;
  base.tm_mday = 1;
  std::time_t start = std::mktime(&base);
  if (start == static_cast<std::time_t>(-1)) return "";
  std::time_t moment = start + static_cast<std::time_t>(seconds);
  std::tm local{};
  if (localtime_s(&local, &moment) != 0) return "";
  char buffer[40];
  std::snprintf(buffer, sizeof(buffer), "%04d-%02d-%02d %02d:%02d:%02d", local.tm_year + 1900, local.tm_mon + 1,
                local.tm_mday, local.tm_hour, local.tm_min, local.tm_sec);
  return buffer;
}

const char* resultText(int value) {
  if (value == 1) return "PASS";
  if (value == 2) return "FAIL";
  return "未判";
}

const char* statusTextOf(int status) {
  switch (status) {
    case 0: return "无记录";
    case 1: return "进行中";
    case 2: return "正常封存";
    case 3: return "异常保留";
    default: return "未知";
  }
}

std::string hexText(const std::vector<unsigned char>& data) {
  static const char* kDigits = "0123456789ABCDEF";
  std::string out;
  out.reserve(data.size() * 3);
  for (size_t i = 0; i < data.size(); ++i) {
    if (i) out.push_back(' ');
    out.push_back(kDigits[(data[i] >> 4) & 0x0F]);
    out.push_back(kDigits[data[i] & 0x0F]);
  }
  return out;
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

void writeWord32(std::vector<uint16_t>& registers, size_t offset, uint32_t value) {
  registers[offset] = static_cast<uint16_t>((value >> 16) & 0xFFFF);
  registers[offset + 1] = static_cast<uint16_t>(value & 0xFFFF);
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
  if (config.source != "history" && config.source != "current") {
    code = "DEFLECTION_SOURCE_INVALID";
    message = "读取内容必须是 history（最新历史）或 current（当前测量）";
    return false;
  }
  if (config.historyIndex < 1 || config.historyIndex > kMaxHistoryRecords) {
    code = "DEFLECTION_INDEX_RANGE";
    message = "历史序号必须是 1 到 20（1 为最新）";
    return false;
  }
  if (config.pointIndex < 0 || config.pointIndex > 7) {
    code = "DEFLECTION_POINT_RANGE";
    message = "测点必须是 0（全部）到 7";
    return false;
  }
  if (!(config.spanMm >= 0) || config.spanMm > 100000) {
    code = "DEFLECTION_SPAN_RANGE";
    message = "测量跨距必须是 0 到 100000 mm";
    return false;
  }
  if (config.pollMs < 200 || config.pollMs > 60000) {
    code = "DEFLECTION_POLL_RANGE";
    message = "轮询间隔必须是 200 到 60000 毫秒";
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
        if (node.contains("source") && node["source"].is_string()) config.source = node["source"].get<std::string>();
        if (node.contains("historyIndex") && node["historyIndex"].is_number_integer()) {
          config.historyIndex = node["historyIndex"].get<int>();
        }
        if (node.contains("pointIndex") && node["pointIndex"].is_number_integer()) {
          config.pointIndex = node["pointIndex"].get<int>();
        }
        if (node.contains("spanMm") && node["spanMm"].is_number()) config.spanMm = node["spanMm"].get<double>();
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
      {"enabled", config_.enabled},
      {"host", config_.host},
      {"port", config_.port},
      {"unitId", config_.unitId},
      {"source", config_.source},
      {"historyIndex", config_.historyIndex},
      {"pointIndex", config_.pointIndex},
      {"spanMm", config_.spanMm},
      {"pollMs", config_.pollMs},
      {"timeoutMs", config_.timeoutMs},
      {"autoAttach", config_.autoAttach},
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
  config.source = trimText(config.source);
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
  entry.text = text.size() > 8000 ? text.substr(0, 8000) : text;
  entry.parsed = parsed;
  entry.ok = ok;
  history_.push_back(std::move(entry));
  while (history_.size() > kMaxHistoryLog) history_.pop_front();
  lastMessage_ = parsed.empty() ? text : parsed;
}

void DeflectionService::clearHistory() {
  std::lock_guard<std::mutex> lock(mu_);
  history_.clear();
}

void DeflectionService::rememberSummaryLocked(const SummaryData& summary) {
  if (!summary.valid) return;
  lastSummary_ = summary;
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
      RecordData record;
      SummaryData summary;
      std::string exchange;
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
        ok = fetchRecord(handle, config, record, summary, exchange, error, connectionLost);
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
        sleepFor(std::max(500, config.pollMs));
        continue;
      }
      std::string parsed;
      std::string message;
      emitRecord(record, summary, endpoint, exchange, parsed, message);
      appendHistory("read", exchange, parsed, true);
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

bool DeflectionService::readBlock(std::uintptr_t socket, const DeflectionConfig& config, int start, int count,
                                  std::vector<uint16_t>& registers, std::string& exchange, std::string& error,
                                  bool& connectionLost) {
  connectionLost = false;
  SOCKET sock = static_cast<SOCKET>(socket);
  registers.clear();
  if (count < 1 || count > 125) {
    error = "Modbus 单次读取数量必须是 1 到 125";
    return false;
  }
  uint16_t transaction = transactionId_++;
  if (transactionId_ == 0) transactionId_ = 1;
  std::vector<unsigned char> request(12, 0);
  request[0] = static_cast<unsigned char>(transaction >> 8);
  request[1] = static_cast<unsigned char>(transaction & 0xFF);
  request[4] = 0;
  request[5] = 6;
  request[6] = static_cast<unsigned char>(config.unitId & 0xFF);
  request[7] = 4;  // 厂商协议固定功能码 04
  request[8] = static_cast<unsigned char>((start >> 8) & 0xFF);
  request[9] = static_cast<unsigned char>(start & 0xFF);
  request[10] = static_cast<unsigned char>((count >> 8) & 0xFF);
  request[11] = static_cast<unsigned char>(count & 0xFF);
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
  exchange += "TX " + hexText(request) + "\r\nRX " + hexText(response);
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
  if (function == static_cast<unsigned char>(0x80 | 4)) {
    unsigned char exception = pdu.size() > 1 ? pdu[1] : 0;
    error = "仪表返回异常码 " + std::to_string(static_cast<int>(exception));
    return false;
  }
  if (function != 4) {
    error = "仪表应答功能码不是 04";
    return false;
  }
  if (pdu.size() < 2) {
    error = "仪表应答数据不足";
    return false;
  }
  size_t byteCount = pdu[1];
  size_t expected = static_cast<size_t>(count) * 2;
  if (byteCount != expected || pdu.size() < 2 + byteCount) {
    error = "仪表应答寄存器数量不符";
    return false;
  }
  registers.reserve(static_cast<size_t>(count));
  for (int i = 0; i < count; ++i) {
    size_t base = 2 + static_cast<size_t>(i) * 2;
    registers.push_back(static_cast<uint16_t>((static_cast<uint16_t>(pdu[base]) << 8) | pdu[base + 1]));
  }
  return true;
}

bool DeflectionService::parseSummary(const std::vector<uint16_t>& registers, SummaryData& summary,
                                     std::string& error) const {
  if (registers.size() < static_cast<size_t>(kSummaryCount)) {
    error = "摘要区数据不足 32 字";
    return false;
  }
  summary.valid = false;
  summary.identifier = registers[0];
  summary.version = registers[1];
  summary.multiplier = registers[2];
  summary.wordsPerRecord = registers[3];
  summary.capacity = registers[4];
  summary.historyCount = registers[5];
  summary.generation = word32(registers, 10);
  summary.flags = registers[12];
  uint16_t errorWord = registers[13];
  summary.currentError = errorWord & 0xFF;
  summary.historyError = (errorWord >> 8) & 0xFF;
  summary.newestRecordNo = word32(registers, 18);
  summary.oldestRecordNo = word32(registers, 20);
  if (summary.wordsPerRecord != kRecordWords) {
    error = "仪表每笔字数不是 112（读到 " + std::to_string(summary.wordsPerRecord) + "）";
    return false;
  }
  if (summary.capacity == 0 || summary.capacity > kMaxHistoryRecords) {
    error = "仪表历史容量不正确（" + std::to_string(summary.capacity) + "）";
    return false;
  }
  if (summary.historyCount > summary.capacity) {
    error = "仪表历史数量超过容量";
    return false;
  }
  summary.valid = true;
  return true;
}

bool DeflectionService::parseRecord(const std::vector<uint16_t>& registers, RecordData& record,
                                    std::string& error) const {
  if (registers.size() < static_cast<size_t>(kRecordWords)) {
    error = "历史记录数据不足 112 字";
    return false;
  }
  record.valid = false;
  record.status = registers[0];
  record.overallResult = registers[1];
  record.validBits = registers[2];
  record.timeFlags = registers[3];
  record.recordNo = word32(registers, 4);
  record.paramRevision = word32(registers, 6);
  record.lowerLimit = word32(registers, 8) / 1000.0;
  record.upperLimit = word32(registers, 10) / 1000.0;
  uint32_t startSeconds = word32(registers, 12);
  uint32_t endSeconds = word32(registers, 14);
  record.startTime = formatSecondsSince2000(startSeconds, (record.timeFlags & 0x01) != 0);
  record.endTime = formatSecondsSince2000(endSeconds, (record.timeFlags & 0x02) != 0);
  record.probeFailures = word32(registers, 16);
  record.generation = word32(registers, 18);
  record.product = asciiField(registers, 20, 8);
  record.operatorName = asciiField(registers, 28, 8);
  for (int i = 0; i < 7; ++i) {
    PointData& point = record.points[i];
    point.index = i + 1;
    point.maxMm = signed32(registers, 36 + static_cast<size_t>(i) * 2) / 1000.0;
    point.minMm = signed32(registers, 50 + static_cast<size_t>(i) * 2) / 1000.0;
    point.rangeMm = word32(registers, 64 + static_cast<size_t>(i) * 2) / 1000.0;
    point.samples = word32(registers, 78 + static_cast<size_t>(i) * 2);
    point.result = registers[92 + i];
  }
  record.firstError = registers[99];
  record.currentPoint = registers[100];
  record.saturation = registers[101];
  record.valid = true;
  return true;
}

bool DeflectionService::buildValuesLocked(const RecordData& record, DeflectionValues& values,
                                          std::string& parsed) const {
  if (!record.valid) {
    parsed = "历史记录无效";
    return false;
  }
  if (record.status != 2) {
    parsed = std::string("历史记录状态是「") + statusTextOf(record.status) + "」，不是正常封存";
    return false;
  }
  uint32_t bits = record.validBits != 0 ? record.validBits : kCompleteSevenPoints;
  int pointIndex = config_.pointIndex;
  double deflection = -1e18;
  double residual = -1e18;
  int used = 0;
  for (int i = 0; i < 7; ++i) {
    if (pointIndex != 0 && pointIndex != i + 1) continue;
    if ((bits & (1u << i)) == 0) continue;
    deflection = std::max(deflection, record.points[i].maxMm);
    residual = std::max(residual, record.points[i].minMm);
    ++used;
  }
  if (used == 0) {
    parsed = "本笔记录没有有效的七点数据";
    return false;
  }
  values.clear();
  values["deflection"] = deflection;
  values["residual_deflection"] = residual;
  if (config_.spanMm > 0) values["span"] = config_.spanMm;
  parsed = "记录 " + std::to_string(record.recordNo) + " · " + resultText(record.overallResult) + " · 挠度 " +
           formatMm(deflection) + " mm · 残余 " + formatMm(residual) + " mm";
  if (config_.spanMm > 0) parsed += " · 跨距 " + formatMm(config_.spanMm) + " mm";
  return true;
}

bool DeflectionService::emitRecord(const RecordData& record, const SummaryData& summary, const std::string& source,
                                   const std::string& exchange, std::string& parsed, std::string& message) {
  DeflectionValues values;
  bool parsedOk = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    lastRecord_ = record;
    rememberSummaryLocked(summary);
    ++frameCount_;
    lastFrameAt_ = nowIso8601();
    lastRecordText_ = std::string("记录 ") + std::to_string(record.recordNo) + " · " +
                      resultText(record.overallResult) + " · " + statusTextOf(record.status);
    parsedOk = buildValuesLocked(record, values, parsed);
    if (!parsedOk) {
      lastError_ = parsed;
      lastMessage_ = parsed;
    } else {
      lastValues_ = values;
      hasLast_ = true;
      lastError_.clear();
    }
  }
  if (!parsedOk) {
    notifyUi();
    message = parsed;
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
  (void)exchange;
  return true;
}

bool DeflectionService::readSummary(std::uintptr_t socket, const DeflectionConfig& config, SummaryData& summary,
                                    std::string& exchange, std::string& error, bool& connectionLost) {
  std::vector<uint16_t> registers;
  if (!readBlock(socket, config, kSummaryStart, kSummaryCount, registers, exchange, error, connectionLost)) {
    return false;
  }
  if (!parseSummary(registers, summary, error)) return false;
  if (summary.historyCount == 0) {
    error = "仪表还没有历史记录";
    return false;
  }
  if (summary.generation == 0 || (summary.generation % 2) != 0) {
    error = "历史发布代次无效（" + std::to_string(summary.generation) + "）";
    return false;
  }
  if ((summary.flags & 0x01) != 0) {
    error = "历史正在更新，请稍后再读";
    return false;
  }
  if ((summary.flags & 0x04) != 0 || summary.historyError != 0) {
    error = "仪表历史发布错误（" + std::to_string(summary.historyError) + "）";
    return false;
  }
  return true;
}

bool DeflectionService::readRecordAt(std::uintptr_t socket, const DeflectionConfig& config, uint32_t base,
                                     std::string& exchange, std::string& error, bool& connectionLost,
                                     RecordData& record) {
  std::vector<uint16_t> registers;
  if (!readBlock(socket, config, static_cast<int>(base), kRecordWords, registers, exchange, error, connectionLost)) {
    return false;
  }
  return parseRecord(registers, record, error);
}

bool DeflectionService::fetchRecord(std::uintptr_t socket, const DeflectionConfig& config, RecordData& record,
                                    SummaryData& summary, std::string& exchange, std::string& error,
                                    bool& connectionLost) {
  connectionLost = false;
  if (config.source == "current") {
    std::vector<uint16_t> registers;
    if (!readBlock(socket, config, kSummaryStart, kSummaryCount, registers, exchange, error, connectionLost)) {
      return false;
    }
    std::string summaryError;
    if (!parseSummary(registers, summary, summaryError)) {
      error = summaryError;
      return false;
    }
    if ((summary.flags & 0x08) != 0 || summary.currentError != 0) {
      error = "仪表当前测量发布错误（" + std::to_string(summary.currentError) + "）";
      return false;
    }
    if (!readRecordAt(socket, config, kCurrentStart, exchange, error, connectionLost, record)) return false;
    if (record.status != 2) {
      error = std::string("当前测量记录状态是「") + statusTextOf(record.status) + "」，还没有正常封存";
      return false;
    }
    return true;
  }

  for (int attempt = 0; attempt < 3; ++attempt) {
    exchange.clear();
    SummaryData first;
    if (!readSummary(socket, config, first, exchange, error, connectionLost)) return false;
    if (first.historyCount == 0) {
      error = "仪表还没有历史记录";
      return false;
    }
    if (config.historyIndex > static_cast<int>(first.historyCount)) {
      error = "仪表只有 " + std::to_string(first.historyCount) + " 笔历史，没有第 " +
              std::to_string(config.historyIndex) + " 笔";
      return false;
    }
    uint32_t base = static_cast<uint32_t>(kHistoryBase + kRecordWords * (config.historyIndex - 1));
    if (!readRecordAt(socket, config, base, exchange, error, connectionLost, record)) return false;
    if (record.status != 2) {
      error = std::string("历史记录状态是「") + statusTextOf(record.status) + "」，不是正常封存";
      return false;
    }
    if (record.generation != first.generation) {
      error = "历史记录代次和摘要不一致，稍后重试";
      continue;
    }
    SummaryData second;
    if (!readSummary(socket, config, second, exchange, error, connectionLost)) return false;
    if (second.historyCount != first.historyCount || second.generation != first.generation) {
      error = "读取期间历史数据有更新，正在重试";
      continue;
    }
    summary = first;
    return true;
  }
  error = "历史数据持续更新，暂时读不到稳定的一笔，请稍后再试";
  return false;
}

bool DeflectionService::injectRecord(const std::vector<int>& input, std::string& code, std::string& message) {
  if (input.size() < static_cast<size_t>(kRecordWords)) {
    code = "DEFLECTION_FRAME_INVALID";
    message = "历史记录需要 112 个寄存器，收到 " + std::to_string(input.size()) + " 个";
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
  RecordData record;
  std::string error;
  if (!parseRecord(registers, record, error)) {
    code = "DEFLECTION_FRAME_INVALID";
    message = error;
    return false;
  }
  SummaryData summary;
  summary.valid = true;
  summary.identifier = 4454;
  summary.version = 0x0100;
  summary.multiplier = 1000;
  summary.wordsPerRecord = kRecordWords;
  summary.capacity = kMaxHistoryRecords;
  summary.historyCount = 1;
  summary.generation = record.generation != 0 ? record.generation : 2;
  summary.newestRecordNo = record.recordNo;
  summary.oldestRecordNo = record.recordNo;
  std::string parsed;
  bool ok = emitRecord(record, summary, "测试寄存器", "", parsed, message);
  appendHistory("info", "测试历史记录 " + std::to_string(record.recordNo), parsed, ok);
  if (!ok) {
    code = "DEFLECTION_FRAME_INVALID";
    return false;
  }
  code.clear();
  return true;
}

bool DeflectionService::simulateRecord(std::string& code, std::string& message) {
  int round = simulationCounter_++;
  int delta = (round % 5) - 2;  // -2..+2 mm/1000，连续点击时数值略微变化
  static const int kMaxima[7] = {1909, 1915, 1905, 1909, 1926, 1936, 1943};
  static const int kMinima[7] = {1842, 1836, 1834, 1842, 1872, 1883, 1902};
  static const uint32_t kSamples[7] = {260, 259, 253, 258, 259, 259, 252};
  std::vector<uint16_t> registers(kRecordWords, 0);
  registers[0] = 2;
  registers[1] = 1;
  registers[2] = static_cast<uint16_t>(kCompleteSevenPoints);
  registers[3] = 0x07;
  uint32_t recordNo = 4 + static_cast<uint32_t>(round % 90);
  writeWord32(registers, 4, recordNo);
  writeWord32(registers, 6, 1);
  writeWord32(registers, 8, 0);
  writeWord32(registers, 10, 2000);
  SYSTEMTIME st{};
  GetLocalTime(&st);
  std::tm local{};
  local.tm_year = st.wYear - 1900;
  local.tm_mon = st.wMonth - 1;
  local.tm_mday = st.wDay;
  local.tm_hour = st.wHour;
  local.tm_min = st.wMinute;
  local.tm_sec = st.wSecond;
  std::tm base{};
  base.tm_year = 100;
  base.tm_mon = 0;
  base.tm_mday = 1;
  std::time_t baseTime = std::mktime(&base);
  std::time_t now = std::mktime(&local);
  uint32_t seconds = now > baseTime ? static_cast<uint32_t>(now - baseTime) : 0;
  writeWord32(registers, 12, seconds);
  writeWord32(registers, 14, seconds);
  writeWord32(registers, 16, 0);
  writeWord32(registers, 18, 2);
  const std::string product = "SN12345678";
  const std::string operatorName = "host";
  for (size_t i = 0; i < 8; ++i) {
    char high = i * 2 < product.size() ? product[i * 2] : '\0';
    char low = i * 2 + 1 < product.size() ? product[i * 2 + 1] : '\0';
    registers[20 + i] = static_cast<uint16_t>((static_cast<unsigned char>(high) << 8) |
                                              static_cast<unsigned char>(low));
  }
  for (size_t i = 0; i < 8; ++i) {
    char high = i * 2 < operatorName.size() ? operatorName[i * 2] : '\0';
    char low = i * 2 + 1 < operatorName.size() ? operatorName[i * 2 + 1] : '\0';
    registers[28 + i] = static_cast<uint16_t>((static_cast<unsigned char>(high) << 8) |
                                              static_cast<unsigned char>(low));
  }
  for (int i = 0; i < 7; ++i) {
    int maxValue = kMaxima[i] + delta;
    int minValue = kMinima[i] + delta;
    int range = maxValue - minValue;
    writeWord32(registers, 36 + static_cast<size_t>(i) * 2, static_cast<uint32_t>(maxValue));
    writeWord32(registers, 50 + static_cast<size_t>(i) * 2, static_cast<uint32_t>(minValue));
    writeWord32(registers, 64 + static_cast<size_t>(i) * 2, static_cast<uint32_t>(range));
    writeWord32(registers, 78 + static_cast<size_t>(i) * 2, kSamples[i]);
    registers[92 + i] = 1;
  }
  registers[99] = 0;
  registers[100] = 7;
  registers[101] = 0;

  RecordData record;
  std::string error;
  if (!parseRecord(registers, record, error)) {
    code = "DEFLECTION_SIMULATE_FAILED";
    message = error;
    return false;
  }
  SummaryData summary;
  summary.valid = true;
  summary.identifier = 4454;
  summary.version = 0x0100;
  summary.multiplier = 1000;
  summary.wordsPerRecord = kRecordWords;
  summary.capacity = kMaxHistoryRecords;
  summary.historyCount = 1;
  summary.generation = 2;
  summary.newestRecordNo = record.recordNo;
  summary.oldestRecordNo = record.recordNo;
  std::string parsed;
  bool ok = emitRecord(record, summary, "模拟数据", "SIM", parsed, message);
  appendHistory("sim", "模拟历史记录 " + std::to_string(record.recordNo), parsed, ok);
  notifyUi();
  if (!ok) {
    code = "DEFLECTION_SIMULATE_FAILED";
    return false;
  }
  code.clear();
  message = "已模拟一笔历史记录：" + parsed + "；" + message;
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
  RecordData record;
  SummaryData summary;
  std::string exchange;
  std::string error;
  bool connectionLost = false;
  bool ok = fetchRecord(handle, config, record, summary, exchange, error, connectionLost);
  if (temporary) closesocket(tempSocket);
  if (!ok) {
    code = "DEFLECTION_READ_FAILED";
    message = error;
    appendHistory("err", error, "", false);
    notifyUi();
    return false;
  }
  std::string parsed;
  bool emitted = emitRecord(record, summary, temporary ? "测试读取" : "", exchange, parsed, message);
  appendHistory("read", exchange, parsed, emitted);
  if (!emitted) {
    code = "DEFLECTION_FRAME_INVALID";
    return false;
  }
  code.clear();
  return true;
}

bool DeflectionService::probe(const std::string& host, int port, int unitId, const std::string& source,
                              int historyIndex, int timeoutMs, std::string& message) {
  DeflectionConfig config;
  config.host = trimText(host);
  config.port = port;
  config.unitId = unitId;
  config.source = source;
  config.historyIndex = historyIndex;
  config.timeoutMs = timeoutMs;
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
  if (config.source != "history" && config.source != "current") {
    message = "读取内容必须是 history 或 current";
    return false;
  }
  if (config.historyIndex < 1 || config.historyIndex > kMaxHistoryRecords) {
    message = "历史序号必须是 1 到 20";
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
  RecordData record;
  SummaryData summary;
  std::string exchange;
  std::string error;
  bool connectionLost = false;
  bool ok = false;
  {
    std::lock_guard<std::mutex> io(ioMu_);
    ok = fetchRecord(static_cast<std::uintptr_t>(sock), config, record, summary, exchange, error, connectionLost);
  }
  closesocket(sock);
  if (!ok) {
    message = error;
    appendHistory("err", error, "", false);
    notifyUi();
    return false;
  }
  {
    std::lock_guard<std::mutex> lock(mu_);
    lastRecord_ = record;
    rememberSummaryLocked(summary);
    lastRecordText_ = std::string("记录 ") + std::to_string(record.recordNo) + " · " +
                      resultText(record.overallResult) + " · " + statusTextOf(record.status);
  }
  message = "已连接：历史 " + std::to_string(summary.historyCount) + " 笔，记录 " +
            std::to_string(record.recordNo) + "，" + resultText(record.overallResult);
  appendHistory("read", exchange, message, true);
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
      message = "还没有读到挠度测量结果";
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
  if (lastSummary_.valid) {
    text += " · 历史 " + std::to_string(lastSummary_.historyCount) + " 笔";
  }
  if (lastRecord_.valid) {
    text += " · 记录 " + std::to_string(lastRecord_.recordNo) + " · " + resultText(lastRecord_.overallResult);
    if (hasLast_ && lastValues_.count("deflection")) {
      text += " · 挠度 " + formatMm(lastValues_.at("deflection")) + " mm";
    }
    if (hasLast_ && lastValues_.count("residual_deflection")) {
      text += " · 残余 " + formatMm(lastValues_.at("residual_deflection")) + " mm";
    }
  }
  if (frameCount_ > 0) text += " · 已读 " + std::to_string(frameCount_) + " 笔";
  if (!lastError_.empty()) text += " · " + lastError_;
  return text;
}

nlohmann::json DeflectionService::recordJson(const RecordData& record) const {
  if (!record.valid) return nullptr;
  nlohmann::json points = nlohmann::json::array();
  for (const auto& point : record.points) {
    points.push_back({
        {"index", point.index},
        {"max", point.maxMm},
        {"min", point.minMm},
        {"range", point.rangeMm},
        {"samples", point.samples},
        {"result", point.result},
    });
  }
  return {
      {"recordNo", record.recordNo},
      {"status", record.status},
      {"overallResult", record.overallResult},
      {"validBits", record.validBits},
      {"timeFlags", record.timeFlags},
      {"startTime", record.startTime},
      {"endTime", record.endTime},
      {"lowerLimit", record.lowerLimit},
      {"upperLimit", record.upperLimit},
      {"product", record.product},
      {"operator", record.operatorName},
      {"probeFailures", record.probeFailures},
      {"generation", record.generation},
      {"firstError", record.firstError},
      {"currentPoint", record.currentPoint},
      {"points", points},
  };
}

nlohmann::json DeflectionService::summaryJson(const SummaryData& summary) const {
  if (!summary.valid) return nullptr;
  return {
      {"identifier", summary.identifier},
      {"version", summary.version},
      {"multiplier", summary.multiplier},
      {"wordsPerRecord", summary.wordsPerRecord},
      {"capacity", summary.capacity},
      {"historyCount", summary.historyCount},
      {"generation", summary.generation},
      {"flags", summary.flags},
      {"currentError", summary.currentError},
      {"historyError", summary.historyError},
      {"newestRecordNo", summary.newestRecordNo},
      {"oldestRecordNo", summary.oldestRecordNo},
  };
}

nlohmann::json DeflectionService::statusJson(size_t historyLimit) const {
  std::lock_guard<std::mutex> lock(mu_);
  nlohmann::json values = nlohmann::json::object();
  for (const auto& pair : lastValues_) values[pair.first] = pair.second;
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
           {"source", config_.source},
           {"historyIndex", config_.historyIndex},
           {"pointIndex", config_.pointIndex},
           {"spanMm", config_.spanMm},
           {"pollMs", config_.pollMs},
           {"timeoutMs", config_.timeoutMs},
           {"autoAttach", config_.autoAttach},
       }},
      {"connected", connected_},
      {"endpoint", endpoint_},
      {"localAddress", localAddress_},
      {"frameCount", frameCount_},
      {"lastFrameAt", lastFrameAt_},
      {"lastRecordText", lastRecordText_},
      {"lastSummary", summaryJson(lastSummary_)},
      {"lastRecord", recordJson(lastRecord_)},
      {"lastValues", values},
      {"lastMessage", lastMessage_},
      {"lastTaskId", lastTaskId_},
      {"lastError", lastError_},
      {"history", history},
  };
}
