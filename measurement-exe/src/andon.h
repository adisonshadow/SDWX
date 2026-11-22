#pragma once

#include "http_result.h"
#include "json.hpp"

#include <atomic>
#include <chrono>
#include <mutex>
#include <string>
#include <thread>

enum class AndonLight { Unknown, Off, Green, Yellow, Red };

// 本地联调默认的安灯查询地址（FMMS BFF）：GET /api/andon/status?workstation_code=...
inline constexpr char kDefaultAndonApiUrl[] = "http://127.0.0.1:5180/api/andon/status";

struct AndonConfig {
  bool enabled = false;
  std::string apiUrl = kDefaultAndonApiUrl;
  std::string workstationCode;  // 工位编号；轮询时自动带 workstation_code 参数
  int pollSeconds = 5;
  std::string devicePort;   // 空表示自动找 CP210x 串口
  int deviceBaud = 9600;
  int deviceSlave = 1;
  int greenChannel = 0;
  int yellowChannel = 1;
  int redChannel = 2;
  bool invertOutputs = false;
};

struct AndonStatus {
  bool enabled = false;
  AndonLight light = AndonLight::Unknown;
  bool deviceOutputEnabled = true;
  std::string message;
  std::string taskId;
  std::string serverUpdatedAt;
  std::string lastPollAt;
  std::string lastSuccessAt;
  std::string lastError;
  std::string lastResponse;
  std::string deviceError;
  int pollCount = 0;
  int failCount = 0;
};

// 安灯信息通讯：定时 GET 本机的安灯状态查询 API，把返回的 JSON 解析成灯色。
// 灯色查询结果供面板和设置窗口展示，后续再由安灯设备驱动绿、黄、红灯。
class AndonService {
 public:
  explicit AndonService(std::string exeDir);
  ~AndonService();

  AndonService(const AndonService&) = delete;
  AndonService& operator=(const AndonService&) = delete;

  void start();
  void stop();

  void loadConfig();
  AndonConfig config() const;
  AndonStatus status() const;

  // 校验并保存。失败时 errorCode/errorMessage 可直接返回给调用方。
  bool applySettings(bool enabled, const std::string& apiUrl, int pollSeconds,
                     const std::string& workstationCode, std::string& errorCode,
                     std::string& errorMessage);

  // 立即查询一次，返回查询后的状态。
  HttpResult pollNow();

  // 设置窗口的灯色测试：color 0 熄灭、1 绿、2 黄、3 红。
  bool testLight(int color, std::string& message);

  nlohmann::json statusJson() const;

  static std::string lightKey(AndonLight light);
  static std::string lightName(AndonLight light);

 private:
  void run();
  void pollOnce(const std::string& apiUrl, const std::string& workstationCode, bool manual);
  bool driveDevice(const AndonConfig& config, AndonLight light, std::string& error);
  std::string resolveDevicePort(const AndonConfig& config) const;
  void saveConfig() const;
  static long long nowMs();

  mutable std::mutex mu_;
  std::mutex pollMu_;
  std::string exeDir_;
  AndonConfig config_;
  AndonStatus status_;
  std::thread worker_;
  std::atomic<bool> running_{false};
  std::atomic<bool> pollRequested_{false};
  std::atomic<bool> forceApply_{false};
  std::atomic<bool> pendingOff_{false};
  bool deviceOutputEnabled_ = true;
  long long nextPollMs_ = 0;
  long long nextDeviceRetryMs_ = 0;
};
