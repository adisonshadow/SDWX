#pragma once

#include "callback.h"
#include "http_result.h"
#include "logs.h"

#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <vector>

struct FieldView {
  std::string label;
  std::string value;
};

struct ImageRef {
  std::string fileName;
  std::string path;  // 本机文件路径，空表示没有下载到本地
};

struct RowView {
  std::string code;
  std::string title;
  std::string requirementText;
  std::string valueText;
  bool collected = false;
  bool image = false;
  bool file = false;
  std::vector<ImageRef> images;
  ImageRef report;  // file 类型采集项（目前是测量报告）
  std::vector<FieldView> requirements;
};

struct TaskView {
  std::string taskId;
  std::string deviceType;
  std::string deviceName;
  std::string contextText;
  bool allCollected = false;
  bool pending = false;
  bool endoscope = false;
  bool camera = false;
  bool barcode = false;
  std::vector<FieldView> targets;
  std::vector<RowView> rows;
};

class TaskService {
 public:
  TaskService(LogStore& logs, std::string exeDir);

  enum class ProcessMode { Overwrite, Queue };

  void setUiNotify(std::function<void(bool focusLatest)> notify);
  void setConfirmTimeoutSeconds(int seconds);
  void setCallbackRetryMs(int milliseconds);
  ProcessMode processMode() const;
  void setProcessMode(ProcessMode mode);
  void setMockCollect(bool enabled);
  bool mockCollectEnabled() const;
  std::string logFilePath() const;
  void updateSettings(ProcessMode mode, bool mockCollect, const std::string& logFile);
  HttpResult closeTask(const std::string& taskId);

  HttpResult getCallback() const;
  HttpResult putCallback(const nlohmann::json& body);
  HttpResult acceptTask(const nlohmann::json& body);
  bool createSimulatedTask(const std::string& deviceType, std::string& taskId, std::string& message);
  HttpResult health() const;

  HttpResult testCollect(const nlohmann::json& body);
  HttpResult testRetest(const nlohmann::json& body);
  HttpResult testClear(const nlohmann::json& body);
  HttpResult testSubmit(const nlohmann::json& body);
  HttpResult testGet(const std::string& taskId) const;
  bool attachEndoscopeFile(const std::string& code, const std::string& fileName, const std::string& mimeType,
                           const std::string& base64, const std::string& localPath, const std::string& source,
                           std::string& message);
  bool removeEndoscopeReport(std::string& removedPath, std::string& message);
  bool removeEndoscopeImage(const std::string& fileName, std::string& removedPath, std::string& message);
  bool setTaskBool(const std::string& taskId, const std::string& code, bool value, std::string& message);
  // 静默条码任务只写内存、不出现在面板；扫码识别后自动回调。
  bool attachBarcode(const std::string& value, std::string& message);
  bool attachCmmValues(const std::map<std::string, double>& values, const std::string& source, std::string& taskId,
                       std::string& message);
  bool attachDeflectionValues(const std::map<std::string, double>& values, const std::string& source,
                              std::string& taskId, std::string& message);
  bool attachCameraShot(const std::string& taskId, const std::string& fileName, const std::string& mimeType,
                        const std::string& base64, const std::string& description, std::string& code,
                        std::string& message);
  bool detachCameraShot(const std::string& taskId, const std::string& fileName, std::string& message);

  std::vector<TaskView> views() const;
  void tick();

 private:
  struct Item {
    std::string code;
    nlohmann::json requirement = nullptr;
    bool collected = false;
    nlohmann::json value = nullptr;
    // 内窥图像/报告文件名 -> 本机下载路径，只用于面板显示，不随结果回调。
    std::map<std::string, std::string> localPaths;
  };

  enum class Phase { Pending, Finishing };

  struct Task {
    std::string taskId;
    std::string deviceType;
    std::string acceptedAt;
    nlohmann::json context = nullptr;
    std::vector<Item> items;
    Phase phase = Phase::Pending;
    long long deadlineMs = 0;
    // 静默任务不参与面板显示，也不会挤掉面板上已有的任务。
    bool silent = false;
  };

  struct FinishJob {
    std::string taskId;
    std::string deviceType;
    std::string url;
    std::string body;
    std::string deliveredOutcome;
    std::string errorCode;
    std::string deliveredMessage;
    bool silent = false;
  };

  void notify(bool focusLatest);
  void logEvent(const std::string& outcome, const std::string& message, const std::string* taskId,
                const std::string* deviceType, const std::string* errorCode);
  void loadCallback();
  void saveCallback() const;
  void loadAppSettings();
  void saveAppSettings() const;
  std::string defaultLogPath() const;
  HttpResult acceptTaskInternal(const nlohmann::json& body, bool requireCallback);
  HttpResult mutateCollect(const nlohmann::json& body, bool retest);
  bool fillItem(Item& item, const std::string& deviceType);
  std::string valueText(const Item& item, const std::string& deviceType) const;
  nlohmann::json buildResults(const Task& task) const;
  FinishJob makeFinishJob(Task& task, bool completed, const std::string& errorCode, const std::string& errorMessage);
  CallbackPostResult runFinish(FinishJob job);
  static long long nowMs();

  LogStore& logs_;
  std::string exeDir_;
  mutable std::mutex mu_;
  std::string callbackUrl_;
  std::string callbackUpdatedAt_;
  std::vector<Task> tasks_;
  // 扫码触发的静默提交先入队，由 tick 线程串行回调，避免阻塞界面线程。
  std::vector<FinishJob> finishQueue_;
  ProcessMode mode_ = ProcessMode::Overwrite;
  bool mockCollect_ = false;
  std::string logFile_;
  int timeoutSeconds_ = 1800;
  int retryMs_ = 5000;
  std::function<void(bool)> notify_;
};
