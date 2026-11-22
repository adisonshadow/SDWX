#include "andon.h"

#include "andon_device.h"
#include "http_client.h"
#include "util.h"

#include <windows.h>

#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <initializer_list>
#include <string>

namespace {

std::string trimText(std::string text) {
  auto space = [](char ch) { return ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n'; };
  while (!text.empty() && space(text.front())) text.erase(text.begin());
  while (!text.empty() && space(text.back())) text.pop_back();
  return text;
}

std::string lowerAscii(std::string text) {
  for (char& ch : text) {
    if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
  }
  return text;
}

std::string localClock() {
  SYSTEMTIME st{};
  GetLocalTime(&st);
  char buffer[16];
  std::snprintf(buffer, sizeof(buffer), "%02u:%02u:%02u", st.wHour, st.wMinute, st.wSecond);
  return buffer;
}

std::string truncateUtf8(const std::string& text, size_t limit) {
  if (text.size() <= limit) return text;
  size_t cut = limit;
  while (cut > 0 && (static_cast<unsigned char>(text[cut]) & 0xC0) == 0x80) --cut;
  return text.substr(0, cut) + "…";
}

bool isValidUtf8(const std::string& text) {
  if (text.empty()) return true;
  int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), static_cast<int>(text.size()), nullptr, 0);
  return count > 0;
}

AndonLight lightFromText(std::string text) {
  text = lowerAscii(trimText(std::move(text)));
  if (text.empty()) return AndonLight::Off;
  if (text == "green" || text == "g" || text == "ok" || text == "normal" || text == "running" || text == "ready" ||
      text == "pass" || text == "good" || text == "绿" || text == "绿灯" || text == "正常" || text == "运行" ||
      text == "运行中" || text == "通过" || text == "就绪") {
    return AndonLight::Green;
  }
  if (text == "yellow" || text == "y" || text == "warn" || text == "warning" || text == "alert" || text == "wait" ||
      text == "waiting" || text == "黄" || text == "黄灯" || text == "警告" || text == "待料" || text == "等待" ||
      text == "暂停") {
    return AndonLight::Yellow;
  }
  if (text == "red" || text == "r" || text == "error" || text == "alarm" || text == "fault" || text == "fail" ||
      text == "failed" || text == "stop" || text == "stopped" || text == "红" || text == "红灯" || text == "异常" ||
      text == "故障" || text == "报警" || text == "停机") {
    return AndonLight::Red;
  }
  if (text == "off" || text == "none" || text == "idle" || text == "clear" || text == "closed" || text == "灭" ||
      text == "关" || text == "关闭" || text == "停止" || text == "无") {
    return AndonLight::Off;
  }
  return AndonLight::Unknown;
}

AndonLight lightFromNumber(long long value) {
  switch (value) {
    case 0:
      return AndonLight::Off;
    case 1:
      return AndonLight::Green;
    case 2:
      return AndonLight::Yellow;
    case 3:
      return AndonLight::Red;
    default:
      return AndonLight::Unknown;
  }
}

const nlohmann::json* findStatusValue(const nlohmann::json& root, const nlohmann::json* source) {
  static const char* keys[] = {"status", "color", "light", "state", "level"};
  for (const char* key : keys) {
    if (source && source->contains(key)) return &(*source)[key];
    if (source != &root && root.contains(key)) return &root[key];
  }
  return nullptr;
}

std::string pickText(const nlohmann::json& root, const nlohmann::json* source, std::initializer_list<const char*> keys) {
  for (const char* key : keys) {
    for (const nlohmann::json* object : {source, &root}) {
      if (!object || !object->contains(key)) continue;
      const auto& value = (*object)[key];
      if (value.is_string()) return value.get<std::string>();
      if (value.is_number_integer()) return std::to_string(value.get<long long>());
    }
  }
  return "";
}

std::string jsonMessageText(const nlohmann::json& root);

bool parseAndonBody(const std::string& body, AndonStatus& out, std::string& error) {
  nlohmann::json root;
  try {
    root = nlohmann::json::parse(body);
  } catch (...) {
    error = "返回内容不是合法 JSON";
    return false;
  }
  if (!root.is_object()) {
    error = "返回的 JSON 不是对象";
    return false;
  }
  const nlohmann::json* source = &root;
  if (root.contains("data") && root["data"].is_object()) source = &root["data"];

  const nlohmann::json* value = findStatusValue(root, source);
  if (!value) {
    std::string message = jsonMessageText(root);
    error = message.empty() ? "返回的 JSON 没有 status 字段" : message;
    return false;
  }

  AndonLight light = AndonLight::Unknown;
  std::string raw;
  if (value->is_string()) {
    raw = value->get<std::string>();
    light = lightFromText(raw);
  } else if (value->is_number_integer()) {
    light = lightFromNumber(value->get<long long>());
    raw = std::to_string(value->get<long long>());
  } else {
    error = "status 字段类型不支持";
    return false;
  }
  if (light == AndonLight::Unknown) {
    error = "无法识别的安灯状态：" + raw;
    return false;
  }

  out.light = light;
  out.message = pickText(root, source, {"message", "msg", "text", "detail", "description"});
  out.taskId = pickText(root, source, {"taskId", "task_id"});
  out.serverUpdatedAt = pickText(root, source, {"updatedAt", "updateTime", "update_time", "time", "timestamp"});
  return true;
}

std::string jsonMessageText(const nlohmann::json& root) {
  if (!root.is_object()) return "";
  for (const char* key : {"message", "msg", "error", "detail"}) {
    auto it = root.find(key);
    if (it != root.end() && it->is_string()) {
      std::string text = trimText(it->get<std::string>());
      if (!text.empty()) return text;
    }
  }
  return "";
}

// 只保留协议和主机端口，错误提示里不带一长串路径和查询参数。
std::string endpointOf(const std::string& url) {
  std::string text = url;
  size_t scheme = text.find("://");
  if (scheme != std::string::npos) text = text.substr(scheme + 3);
  size_t slash = text.find('/');
  if (slash != std::string::npos) text = text.substr(0, slash);
  return text.empty() ? url : text;
}

std::string describeHttpFailure(const HttpClientResult& http, const std::string& url) {
  if (!http.body.empty()) {
    try {
      auto root = nlohmann::json::parse(http.body);
      std::string message = jsonMessageText(root);
      if (!message.empty()) return message;
      if (root.is_object() && root.contains("code") && root["code"].is_number_integer()) {
        return "服务器返回 code " + std::to_string(root["code"].get<int>());
      }
    } catch (...) {
    }
  }
  if (http.status != 0) {
    std::string text = "服务器返回 HTTP " + std::to_string(http.status);
    std::string snippet = truncateUtf8(trimText(http.body), 120);
    if (!snippet.empty()) text += "：" + snippet;
    return text;
  }
  return http.error + "（" + endpointOf(url) + "）";
}

bool startsWithHttp(const std::string& url) {
  return url.rfind("http://", 0) == 0 || url.rfind("https://", 0) == 0;
}

std::string urlEncodeComponent(const std::string& text) {
  static const char* hex = "0123456789ABCDEF";
  std::string out;
  out.reserve(text.size());
  for (unsigned char ch : text) {
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')
        || ch == '-' || ch == '_' || ch == '.' || ch == '~') {
      out.push_back(static_cast<char>(ch));
    } else {
      out.push_back('%');
      out.push_back(hex[ch >> 4]);
      out.push_back(hex[ch & 0x0F]);
    }
  }
  return out;
}

/** 轮询 URL 自动追加 workstation_code；地址里已有 query 时用 & 连接。 */
std::string withWorkstationCode(const std::string& url, const std::string& workstationCode) {
  if (workstationCode.empty()) return url;
  std::string result = url;
  result += url.find('?') == std::string::npos ? '?' : '&';
  result += "workstation_code=";
  result += urlEncodeComponent(workstationCode);
  return result;
}

}  // namespace

AndonService::AndonService(std::string exeDir) : exeDir_(std::move(exeDir)) {
  loadConfig();
}

AndonService::~AndonService() { stop(); }

void AndonService::start() {
  if (running_.exchange(true)) return;
  loadConfig();
  worker_ = std::thread([this] { run(); });
}

void AndonService::stop() {
  if (!running_.exchange(false)) return;
  if (worker_.joinable()) worker_.join();
}

long long AndonService::nowMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

void AndonService::run() {
  while (running_.load()) {
    AndonConfig snapshot;
    {
      std::lock_guard<std::mutex> lock(mu_);
      snapshot = config_;
    }
    if (!snapshot.enabled || snapshot.apiUrl.empty()) {
      if (pendingOff_.exchange(false)) {
        std::string ignored;
        driveDevice(snapshot, AndonLight::Off, ignored);
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(250));
      continue;
    }
    long long now = nowMs();
    if (pollRequested_.exchange(false) || now >= nextPollMs_) {
      pollOnce(snapshot.apiUrl, snapshot.workstationCode, false);
      nextPollMs_ = nowMs() + static_cast<long long>(snapshot.pollSeconds) * 1000;
    } else {
      std::this_thread::sleep_for(std::chrono::milliseconds(200));
    }
  }
}

void AndonService::pollOnce(const std::string& apiUrl, const std::string& workstationCode, bool manual) {
  std::lock_guard<std::mutex> pollLock(pollMu_);
  AndonStatus parsed;
  std::string error;
  std::string body;
  bool ok = false;
  const std::string url = withWorkstationCode(apiUrl, workstationCode);
  if (apiUrl.empty()) {
    error = "API 地址为空";
  } else {
    HttpClientResult http = httpGetText(url, 5000);
    body = http.body;
    if (http.ok) {
      ok = parseAndonBody(body, parsed, error);
    } else {
      error = describeHttpFailure(http, url);
    }
  }

  bool changed = false;
  bool retry = false;
  AndonLight previous = AndonLight::Off;
  AndonConfig config;
  {
    std::lock_guard<std::mutex> lock(mu_);
    if (!manual && (!config_.enabled || config_.apiUrl != apiUrl)) return;
    previous = status_.light;
    config = config_;
    status_.lastPollAt = localClock();
    status_.pollCount++;
    status_.lastResponse = isValidUtf8(body) ? truncateUtf8(body, 240) : "(响应不是 UTF-8 文本)";
    if (ok) {
      status_.light = parsed.light;
      status_.message = parsed.message;
      status_.taskId = parsed.taskId;
      status_.serverUpdatedAt = parsed.serverUpdatedAt;
      status_.lastSuccessAt = status_.lastPollAt;
      status_.lastError.clear();
      status_.failCount = 0;
      bool forced = forceApply_.exchange(false);
      changed = status_.light != previous || forced;
      retry = !changed && !status_.deviceError.empty() && nowMs() >= nextDeviceRetryMs_;
    } else {
      status_.lastError = error;
      status_.failCount++;
    }
  }

  if (ok && (changed || retry) && config.enabled) {
    std::string deviceError;
    if (driveDevice(config, parsed.light, deviceError)) {
      std::lock_guard<std::mutex> lock(mu_);
      status_.deviceError.clear();
      nextDeviceRetryMs_ = 0;
    } else {
      std::lock_guard<std::mutex> lock(mu_);
      status_.deviceError = deviceError;
      nextDeviceRetryMs_ = nowMs() + 30000;
    }
  }
}

void AndonService::loadConfig() {
  AndonConfig config;
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto root = nlohmann::json::parse(text);
      if (root.is_object() && root.contains("andon") && root["andon"].is_object()) {
        const auto& a = root["andon"];
        if (a.contains("enabled") && a["enabled"].is_boolean()) config.enabled = a["enabled"].get<bool>();
        if (a.contains("apiUrl") && a["apiUrl"].is_string()) config.apiUrl = trimText(a["apiUrl"].get<std::string>());
        if (root.contains("workstationCode") && root["workstationCode"].is_string()) {
          config.workstationCode = trimText(root["workstationCode"].get<std::string>());
        } else if (a.contains("workstationCode") && a["workstationCode"].is_string()) {
          config.workstationCode = trimText(a["workstationCode"].get<std::string>());
        }
        if (a.contains("pollSeconds") && a["pollSeconds"].is_number_integer()) {
          int seconds = a["pollSeconds"].get<int>();
          if (seconds >= 2 && seconds <= 3600) config.pollSeconds = seconds;
        }
        if (a.contains("device") && a["device"].is_object()) {
          const auto& d = a["device"];
          if (d.contains("port") && d["port"].is_string()) config.devicePort = trimText(d["port"].get<std::string>());
          if (d.contains("baud") && d["baud"].is_number_integer()) {
            int baud = d["baud"].get<int>();
            if (baud >= 1200 && baud <= 115200) config.deviceBaud = baud;
          }
          if (d.contains("slave") && d["slave"].is_number_integer()) {
            int slave = d["slave"].get<int>();
            if (slave >= 1 && slave <= 247) config.deviceSlave = slave;
          }
          if (d.contains("greenChannel") && d["greenChannel"].is_number_integer()) {
            int channel = d["greenChannel"].get<int>();
            if (channel >= 0 && channel <= 31) config.greenChannel = channel;
          }
          if (d.contains("yellowChannel") && d["yellowChannel"].is_number_integer()) {
            int channel = d["yellowChannel"].get<int>();
            if (channel >= 0 && channel <= 31) config.yellowChannel = channel;
          }
          if (d.contains("redChannel") && d["redChannel"].is_number_integer()) {
            int channel = d["redChannel"].get<int>();
            if (channel >= 0 && channel <= 31) config.redChannel = channel;
          }
          if (d.contains("invert") && d["invert"].is_boolean()) config.invertOutputs = d["invert"].get<bool>();
        }
      }
    } catch (...) {
    }
  }

  deviceOutputEnabled_ = true;
  if (const char* env = std::getenv("MEASUREMENT_ANDON_DEVICE")) {
    if (std::string(env) == "0") deviceOutputEnabled_ = false;
  }

  std::lock_guard<std::mutex> lock(mu_);
  config_ = config;
  status_.enabled = config.enabled;
  status_.deviceOutputEnabled = deviceOutputEnabled_;
  status_.light = config.enabled ? AndonLight::Unknown : AndonLight::Off;
  status_.lastError.clear();
  status_.message.clear();
  status_.taskId.clear();
  status_.serverUpdatedAt.clear();
  status_.lastResponse.clear();
  status_.deviceError.clear();
}

void AndonService::saveConfig() const {
  AndonConfig config;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
  }
  nlohmann::json root = nlohmann::json::object();
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object()) root = std::move(parsed);
    } catch (...) {
    }
  }
  root["workstationCode"] = config.workstationCode;
  root["andon"] = {
      {"enabled", config.enabled},
      {"apiUrl", config.apiUrl},
      {"pollSeconds", config.pollSeconds},
      {"device",
       {
           {"port", config.devicePort},
           {"baud", config.deviceBaud},
           {"slave", config.deviceSlave},
           {"greenChannel", config.greenChannel},
           {"yellowChannel", config.yellowChannel},
           {"redChannel", config.redChannel},
           {"invert", config.invertOutputs},
       }},
  };
  writeTextFile(joinPath(exeDir_, "config.json"), dumpJson(root));
}

AndonConfig AndonService::config() const {
  std::lock_guard<std::mutex> lock(mu_);
  return config_;
}

AndonStatus AndonService::status() const {
  std::lock_guard<std::mutex> lock(mu_);
  return status_;
}

bool AndonService::applySettings(bool enabled, const std::string& apiUrl, int pollSeconds,
                                 const std::string& workstationCode, std::string& errorCode,
                                 std::string& errorMessage) {
  std::string url = trimText(apiUrl);
  std::string station = trimText(workstationCode);
  if (!url.empty() && !startsWithHttp(url)) {
    errorCode = "ANDON_URL_INVALID";
    errorMessage = "API 地址必须以 http:// 或 https:// 开头";
    return false;
  }
  if (pollSeconds < 2 || pollSeconds > 3600) {
    errorCode = "ANDON_POLL_RANGE";
    errorMessage = "轮询间隔必须是 2 到 3600 秒";
    return false;
  }

  {
    std::lock_guard<std::mutex> lock(mu_);
    config_.enabled = enabled;
    config_.apiUrl = url;
    config_.workstationCode = station;
    config_.pollSeconds = pollSeconds;
    status_.enabled = enabled;
    if (!enabled) {
      status_.light = AndonLight::Off;
      status_.message.clear();
      status_.taskId.clear();
      status_.lastError.clear();
    } else if (status_.light == AndonLight::Off) {
      status_.light = AndonLight::Unknown;
    }
  }
  pollRequested_ = true;
  saveConfig();
  if (!enabled) pendingOff_ = true;
  return true;
}

HttpResult AndonService::pollNow() {
  std::string url;
  std::string workstationCode;
  {
    std::lock_guard<std::mutex> lock(mu_);
    url = config_.apiUrl;
    workstationCode = config_.workstationCode;
  }
  pollOnce(url, workstationCode, true);
  HttpResult result;
  result.body = statusJson();
  return result;
}

nlohmann::json AndonService::statusJson() const {
  std::lock_guard<std::mutex> lock(mu_);
  return {
      {"enabled", status_.enabled},
      {"apiUrl", config_.apiUrl},
      {"workstationCode", config_.workstationCode},
      {"pollSeconds", config_.pollSeconds},
      {"light", lightKey(status_.light)},
      {"lightText", lightName(status_.light)},
      {"message", status_.message},
      {"taskId", status_.taskId},
      {"serverUpdatedAt", status_.serverUpdatedAt},
      {"lastPollAt", status_.lastPollAt},
      {"lastSuccessAt", status_.lastSuccessAt},
      {"lastError", status_.lastError},
      {"lastResponse", status_.lastResponse},
      {"deviceError", status_.deviceError},
      {"deviceOutputEnabled", status_.deviceOutputEnabled},
      {"pollCount", status_.pollCount},
      {"failCount", status_.failCount},
  };
}

namespace {

int colorCode(AndonLight light) {
  switch (light) {
    case AndonLight::Green:
      return 1;
    case AndonLight::Yellow:
      return 2;
    case AndonLight::Red:
      return 3;
    default:
      return 0;
  }
}

}  // namespace

std::string AndonService::resolveDevicePort(const AndonConfig& config) const {
  if (!config.devicePort.empty()) return config.devicePort;
  AndonDeviceInfo info = probeAndonDevice();
  return info.port;
}

bool AndonService::driveDevice(const AndonConfig& config, AndonLight light, std::string& error) {
  if (!deviceOutputEnabled_) return true;
  std::string port = resolveDevicePort(config);
  if (port.empty()) {
    error = "未找到安灯设备串口";
    return false;
  }
  AndonLightChannels channels{config.greenChannel, config.yellowChannel, config.redChannel};
  return andonApplyLight(port, config.deviceBaud, config.deviceSlave, channels, colorCode(light),
                         config.invertOutputs, error);
}

bool AndonService::testLight(int color, std::string& message) {
  if (color < 0 || color > 3) {
    message = "未知的灯色";
    return false;
  }
  if (!deviceOutputEnabled_) {
    message = "安灯设备输出已禁用（MEASUREMENT_ANDON_DEVICE=0）";
    return false;
  }
  forceApply_ = true;
  AndonConfig config = this->config();
  std::string port = resolveDevicePort(config);
  if (port.empty()) {
    message = "未找到安灯设备串口，请确认 CP210x 驱动和 USB 连接";
    return false;
  }
  AndonLightChannels channels{config.greenChannel, config.yellowChannel, config.redChannel};
  std::string error;
  if (!andonApplyLight(port, config.deviceBaud, config.deviceSlave, channels, color, config.invertOutputs, error)) {
    message = error.empty() ? "安灯设备无响应" : error;
    return false;
  }
  static const char* names[] = {"已全部熄灭", "绿灯已点亮", "黄灯已点亮", "红灯已点亮"};
  message = std::string(names[color]) + "（" + port + "）";
  return true;
}

std::string AndonService::lightKey(AndonLight light) {
  switch (light) {
    case AndonLight::Off:
      return "off";
    case AndonLight::Green:
      return "green";
    case AndonLight::Yellow:
      return "yellow";
    case AndonLight::Red:
      return "red";
    default:
      return "unknown";
  }
}

std::string AndonService::lightName(AndonLight light) {
  switch (light) {
    case AndonLight::Off:
      return "灭";
    case AndonLight::Green:
      return "绿";
    case AndonLight::Yellow:
      return "黄";
    case AndonLight::Red:
      return "红";
    default:
      return "未知";
  }
}
