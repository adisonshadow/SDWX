#pragma once

#include "http_result.h"
#include "json.hpp"

#include <atomic>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

struct EndoscopeConfig {
  bool enabled = true;
  bool autoPull = true;
  bool autoAttach = true;
  bool watchExternal = true;
  bool watchInternal = true;
  int debounceMs = 1600;
  std::string adbPath;
  std::string serial;
  std::string storageRoot;
  std::string downloadDir;
  std::string logDir;
};

struct EndoscopeEvent {
  unsigned long long id = 0;
  std::string time;
  std::string kind;       // capture / measure / freeze / scan
  std::string name;       // 组名，如 camera-202611191532-0003
  std::string fileName;   // 实际采用的图片文件名
  std::string dir;        // 设备上的目录
  std::string remotePath; // 设备上的图片路径
  std::string localPath;  // 下载到本机的图片路径
  std::string note;       // 说明，如“3 个文件 · 已填入任务”
  long long size = 0;     // 图片大小
  long long totalSize = 0;
  int fileCount = 0;
  bool test = false;
};

struct EndoscopeStatus {
  bool enabled = true;
  bool autoPull = true;
  bool autoAttach = true;
  bool adbInstalled = false;
  std::string adbPath;
  std::string adbVersion;
  std::string adbError;
  bool deviceConnected = false;
  std::string deviceSerial;
  std::string deviceModel;
  std::string deviceState;
  bool watching = false;
  std::string watchError;
  std::string lastEventAt;
  std::string lastEventText;
  std::vector<std::string> watchDirs;
  std::string downloadDir;
  std::string logDir;
  int eventCount = 0;
};

// 内窥镜采集：查找随包的 platform-tools，连接 USB/ADB 设备，用 inotifyd 监听
// SD 卡上的拍照与测量文件，下载图片，并交给任务面板和当前任务。
class EndoscopeService {
 public:
  using UiNotify = std::function<void()>;
  using BalloonNotify = std::function<void(const std::string& title, const std::string& text, bool warning)>;
  using TaskSink = std::function<bool(const std::string& code, const std::string& fileName, const std::string& mimeType,
                                      const std::string& base64, const std::string& localPath,
                                      const std::string& source, std::string& message)>;

  explicit EndoscopeService(std::string exeDir);
  ~EndoscopeService();

  EndoscopeService(const EndoscopeService&) = delete;
  EndoscopeService& operator=(const EndoscopeService&) = delete;

  void setUiNotify(UiNotify notify);
  void setBalloonNotify(BalloonNotify notify);
  void setTaskSink(TaskSink sink);

  void start();
  void stop();
  void loadConfig();
  void applySettings(bool enabled, bool autoPull, bool autoAttach);
  void setEnabled(bool enabled);
  void requestRestart();

  EndoscopeConfig config() const;
  EndoscopeStatus status() const;
  std::vector<EndoscopeEvent> recentEvents(size_t limit) const;
  std::string statusText() const;
  std::string latestEventText() const;
  bool hasRecentImage() const;
  std::string downloadDir() const;
  std::string logDir() const;

  nlohmann::json statusJson() const;
  nlohmann::json eventsJson(size_t limit) const;
  HttpResult refresh();
  HttpResult installBundledAdb();
  HttpResult injectTestEvent(const nlohmann::json& body);
  bool useLatestCapture(std::string& message);
  bool pullLatestExisting(std::string& message);

 private:
  struct PendingGroup {
    std::string kind;
    std::string dir;
    std::string base;
    std::vector<std::string> names;
    std::vector<long long> sizes;
    long long firstEventMs = 0;
    long long lastEventMs = 0;
    long long lastStatMs = 0;
    bool statted = false;
  };

  struct ProcResult {
    bool launched = false;
    unsigned long exitCode = 0xFFFFFFFFu;
    std::string output;
  };

  void run();
  bool resolveAdb(std::string& error);
  void ensureInstalledAdb();
  bool probeDevice();
  std::vector<std::string> discoverWatchDirs();
  bool startWatch(const std::vector<std::string>& dirs, std::string& error);
  void stopWatch();
  bool readWatchOutput(std::string& output);
  bool watchRunning() const;
  void processWatchLine(const std::string& line);
  std::string classify(const std::string& dir, const std::string& file, std::string& base) const;
  bool remoteDirectoryExists(const std::string& dir);
  void processPending();
  void emitGroup(PendingGroup& group);
  ProcResult runProcess(const std::string& exe, const std::string& args, int timeoutMs);
  ProcResult runAdb(const std::string& args, int timeoutMs, bool withSerial);
  ProcResult adbShell(const std::string& command, int timeoutMs);
  bool statRemote(const std::string& dir, const std::vector<std::string>& names, std::vector<long long>& sizes);
  bool pullRemote(const std::string& remote, const std::string& local);
  bool copyTree(const std::string& sourceDir, const std::string& targetDir, std::string& error);
  void setStatusError(const std::string& error);
  void appendEventLog(const EndoscopeEvent& event);
  EndoscopeEvent makeEvent(const PendingGroup& group);
  void publishEvent(EndoscopeEvent event, bool balloon);
  void addEvent(const EndoscopeEvent& event);
  void saveConfig() const;
  std::string defaultDownloadDir() const;
  std::string defaultLogDir() const;
  bool ensureDirWritable(const std::string& dir, std::string& actual);
  std::string sourceLabel(const std::string& dir) const;

  static long long nowMs();
  static std::string localTimeText();
  static std::string compactTime();

  mutable std::mutex mu_;
  std::mutex adbMu_;
  std::string exeDir_;
  EndoscopeConfig config_;
  EndoscopeStatus status_;
  std::vector<EndoscopeEvent> events_;
  unsigned long long nextEventId_ = 1;
  std::atomic<bool> forceDisabled_{false};

  std::vector<std::string> watchDirs_;
  std::vector<std::string> extraWatchDirs_;  // 运行中发现的额外目录（如设备后建的 report）
  std::vector<std::string> watchDirLabels_;
  std::map<std::string, PendingGroup> pending_;
  std::string readBuffer_;
  std::string adbExecutable_;
  std::string deviceSerial_;

  std::thread worker_;
  std::atomic<bool> running_{false};
  std::atomic<bool> restart_{false};

  void* watchProcess_ = nullptr;
  void* watchRead_ = nullptr;

  UiNotify uiNotify_;
  BalloonNotify balloonNotify_;
  TaskSink taskSink_;
};
