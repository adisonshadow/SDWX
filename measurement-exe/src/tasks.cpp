#include "tasks.h"

#include "callback.h"
#include "mock_collect.h"
#include "standard.h"
#include "util.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <mutex>
#include <unordered_set>

namespace {

std::string clipText(std::string text, size_t maxLen) {
  if (text.size() <= maxLen) return text;
  return text.substr(0, maxLen) + "...";
}

std::string simulatedTaskId(const std::string& deviceType) {
  static std::atomic<int> sequence{0};
  std::string tag = "TASK";
  if (deviceType == "endoscope") tag = "ENDO";
  else if (deviceType == "handheld_cmm") tag = "CMM";
  else if (deviceType == "deflection_gauge") tag = "DEFLECT";
  else if (deviceType == "camera") tag = "CAMERA";
  else if (deviceType == "barcode") tag = "BARCODE";
  return "SIM-" + tag + "-" + std::to_string(sequence.fetch_add(1) + 1);
}

nlohmann::json simulatedParams(const std::string& deviceType) {
  using nlohmann::json;
  if (deviceType == "endoscope") {
    json snapshot = {{"code", "snapshot"}, {"requirement", {{"note", "拍一张内窥图或采用最新图，可多张"}}}};
    json report = {{"code", "report"}, {"requirement", {{"note", "设备生成 docx 报告时自动填入，没有报告可以不填"}}}};
    json qualified = {{"code", "qualified"}, {"requirement", {{"note", "由操作人员判定合格或不合格"}}}};
    return json::array({snapshot, report, qualified});
  }
  if (deviceType == "handheld_cmm") {
    json diameter = {{"code", "inner_diameter"}, {"requirement", {{"nominal", 50.0}, {"upper", 0.02}, {"lower", -0.02}}}};
    json roundness = {{"code", "roundness"}, {"requirement", {{"upper", 0.015}}}};
    json cylindricity = {{"code", "cylindricity"}, {"requirement", {{"upper", 0.02}}}};
    return json::array({diameter, roundness, cylindricity});
  }
  if (deviceType == "deflection_gauge") {
    json span = {{"code", "span"}, {"requirement", {{"nominal", 500.0}}}};
    json deflection = {{"code", "deflection"}, {"requirement", {{"nominal", 1.2}, {"upper", 0.1}, {"lower", -0.1}}}};
    json residual = {{"code", "residual_deflection"}, {"requirement", {{"upper", 0.1}}}};
    return json::array({span, deflection, residual});
  }
  if (deviceType == "camera") {
    json photo = {{"code", "photo"}, {"requirement", {{"note", "拍照后标出问题位置并填写描述"}}}};
    return json::array({photo});
  }
  if (deviceType == "barcode") {
    json barcode = {{"code", "barcode"}, {"requirement", {{"note", "扫描产品条码"}}}};
    return json::array({barcode});
  }
  return nullptr;
}

}  // namespace

TaskService::TaskService(LogStore& logs, std::string exeDir) : logs_(logs), exeDir_(std::move(exeDir)) {
  loadCallback();
  loadAppSettings();
}

void TaskService::setUiNotify(std::function<void(bool)> notify) { notify_ = std::move(notify); }

void TaskService::setConfirmTimeoutSeconds(int seconds) {
  if (seconds > 0) timeoutSeconds_ = seconds;
}

void TaskService::setCallbackRetryMs(int milliseconds) {
  if (milliseconds >= 0) retryMs_ = milliseconds;
}

std::string TaskService::defaultLogPath() const { return joinPath(exeDir_, "measurement-adapter.log"); }

void TaskService::loadAppSettings() {
  logFile_ = defaultLogPath();
  std::string configText = readTextFile(joinPath(exeDir_, "config.json"));
  if (!configText.empty()) {
    try {
      auto config = nlohmann::json::parse(configText);
      if (config.is_object()) {
        if (config.contains("confirmTimeoutSeconds") && config["confirmTimeoutSeconds"].is_number_integer()) {
          int seconds = config["confirmTimeoutSeconds"].get<int>();
          if (seconds > 0) timeoutSeconds_ = seconds;
        }
        if (config.contains("processMode") && config["processMode"].is_string()) {
          std::string mode = config["processMode"].get<std::string>();
          if (mode == "queue") mode_ = ProcessMode::Queue;
          else if (mode == "overwrite") mode_ = ProcessMode::Overwrite;
        }
        if (config.contains("mockCollect") && config["mockCollect"].is_boolean()) {
          mockCollect_ = config["mockCollect"].get<bool>();
        }
        if (config.contains("logFile") && config["logFile"].is_string() && !config["logFile"].get<std::string>().empty()) {
          logFile_ = config["logFile"].get<std::string>();
        }
      }
    } catch (...) {
    }
  }
  logs_.setFilePath(logFile_);
}

void TaskService::saveAppSettings() const {
  nlohmann::json config = nlohmann::json::object();
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object()) config = std::move(parsed);
    } catch (...) {
    }
  }
  config["processMode"] = mode_ == ProcessMode::Queue ? "queue" : "overwrite";
  config["mockCollect"] = mockCollect_;
  config["logFile"] = logFile_;
  writeTextFile(joinPath(exeDir_, "config.json"), dumpJson(config));
}

TaskService::ProcessMode TaskService::processMode() const {
  std::lock_guard<std::mutex> lock(mu_);
  return mode_;
}

void TaskService::setProcessMode(ProcessMode mode) {
  std::lock_guard<std::mutex> lock(mu_);
  mode_ = mode;
}

void TaskService::setMockCollect(bool enabled) {
  std::lock_guard<std::mutex> lock(mu_);
  mockCollect_ = enabled;
}

bool TaskService::mockCollectEnabled() const {
  std::lock_guard<std::mutex> lock(mu_);
  return mockCollect_;
}

std::string TaskService::logFilePath() const {
  std::lock_guard<std::mutex> lock(mu_);
  return logFile_;
}

void TaskService::updateSettings(ProcessMode mode, bool mockCollect, const std::string& logFile) {
  std::lock_guard<std::mutex> lock(mu_);
  mode_ = mode;
  mockCollect_ = mockCollect;
  logFile_ = logFile.empty() ? defaultLogPath() : logFile;
  logs_.setFilePath(logFile_);
  ensureFileExists(logFile_);
  saveAppSettings();
}

void TaskService::notify(bool focusLatest) {
  if (notify_) notify_(focusLatest);
}

void TaskService::logEvent(const std::string& outcome, const std::string& message, const std::string* taskId,
                           const std::string* deviceType, const std::string* errorCode) {
  LogEntry entry;
  entry.time = nowIso8601();
  entry.outcome = outcome;
  entry.message = message;
  if (taskId && !taskId->empty()) {
    entry.hasTaskId = true;
    entry.taskId = *taskId;
  }
  if (deviceType && !deviceType->empty()) {
    entry.hasDeviceType = true;
    entry.deviceType = *deviceType;
  }
  if (errorCode && !errorCode->empty()) {
    entry.hasErrorCode = true;
    entry.errorCode = *errorCode;
  }
  logs_.add(std::move(entry));
}

void TaskService::loadCallback() {
  std::string text = readTextFile(joinPath(exeDir_, "callback.json"));
  if (text.empty()) return;
  try {
    auto json = nlohmann::json::parse(text);
    if (json.is_object() && json.contains("callbackUrl") && json["callbackUrl"].is_string()) {
      std::string url = json["callbackUrl"].get<std::string>();
      if (!url.empty()) {
        callbackUrl_ = url;
        if (json.contains("updatedAt") && json["updatedAt"].is_string()) callbackUpdatedAt_ = json["updatedAt"].get<std::string>();
      }
    }
  } catch (...) {
  }
}

void TaskService::saveCallback() const {
  nlohmann::json json = {
      {"callbackUrl", callbackUrl_},
      {"updatedAt", callbackUpdatedAt_},
  };
  writeTextFile(joinPath(exeDir_, "callback.json"), dumpJson(json));
}

long long TaskService::nowMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

HttpResult TaskService::health() const {
  HttpResult result;
  result.body = {{"status", "ok"}, {"standardRevision", standardRevision()}};
  return result;
}

HttpResult TaskService::getCallback() const {
  std::lock_guard<std::mutex> lock(mu_);
  HttpResult result;
  result.body = {
      {"callbackUrl", callbackUrl_.empty() ? nlohmann::json(nullptr) : nlohmann::json(callbackUrl_)},
      {"updatedAt", callbackUpdatedAt_.empty() ? nlohmann::json(nullptr) : nlohmann::json(callbackUpdatedAt_)},
  };
  return result;
}

HttpResult TaskService::putCallback(const nlohmann::json& body) {
  if (!body.is_object() || !body.contains("callbackUrl") || !body["callbackUrl"].is_string() ||
      body["callbackUrl"].get<std::string>().empty()) {
    return httpError(400, "CALLBACK_URL_EMPTY", "callbackUrl 不能为空");
  }
  std::lock_guard<std::mutex> lock(mu_);
  callbackUrl_ = body["callbackUrl"].get<std::string>();
  callbackUpdatedAt_ = nowIso8601();
  saveCallback();
  HttpResult result;
  result.body = {{"callbackUrl", callbackUrl_}, {"updatedAt", callbackUpdatedAt_}};
  return result;
}

HttpResult TaskService::acceptTask(const nlohmann::json& body) { return acceptTaskInternal(body, true); }

HttpResult TaskService::acceptTaskInternal(const nlohmann::json& body, bool requireCallback) {
  auto reject = [&](int status, const std::string& code, const std::string& message, const std::string* taskId,
                    const std::string* deviceType) {
    logEvent("rejected", message, taskId, deviceType, &code);
    return httpError(status, code, message);
  };

  if (!body.is_object()) {
    return reject(400, "BAD_REQUEST", "报文必须是 JSON 对象", nullptr, nullptr);
  }

  std::string taskId;
  const std::string* taskIdPtr = nullptr;
  if (body.contains("taskId") && body["taskId"].is_string()) {
    taskId = body["taskId"].get<std::string>();
    taskIdPtr = taskId.empty() ? nullptr : &taskId;
  }
  if (!body.contains("taskId") || !body["taskId"].is_string() || taskId.empty()) {
    return reject(400, "TASK_ID_EMPTY", "taskId 不能为空", nullptr, nullptr);
  }

  std::string deviceType;
  const std::string* devicePtr = nullptr;
  if (body.contains("deviceType") && body["deviceType"].is_string()) {
    deviceType = body["deviceType"].get<std::string>();
    if (!deviceType.empty()) devicePtr = &deviceType;
  }

  if (requireCallback) {
    std::lock_guard<std::mutex> lock(mu_);
    if (callbackUrl_.empty()) {
      return reject(400, "CALLBACK_NOT_REGISTERED", "尚未注册回调地址", taskIdPtr, devicePtr);
    }
  }

  const DeviceDef* device = devicePtr ? findDevice(deviceType) : nullptr;
  if (!device) {
    return reject(400, "DEVICE_TYPE_UNKNOWN", "未知的设备类型", taskIdPtr, devicePtr);
  }

  // 静默模式目前只用于条码扫描枪：任务不上面板，扫码后直接回调。
  bool silent = false;
  if (body.contains("silent") && !body["silent"].is_null()) {
    if (!body["silent"].is_boolean()) {
      return reject(400, "SILENT_INVALID", "silent 必须是布尔值", taskIdPtr, devicePtr);
    }
    silent = body["silent"].get<bool>();
  }
  if (silent && deviceType != "barcode") {
    return reject(400, "SILENT_UNSUPPORTED", "静默模式目前只支持条码扫描枪任务", taskIdPtr, devicePtr);
  }

  if (!body.contains("params") || !body["params"].is_array() || body["params"].empty()) {
    return reject(400, "PARAMS_EMPTY", "params 不能为空", taskIdPtr, devicePtr);
  }

  std::vector<Item> items;
  std::unordered_set<std::string> seen;
  for (const auto& param : body["params"]) {
    if (!param.is_object() || !param.contains("code") || !param["code"].is_string() || param["code"].get<std::string>().empty()) {
      return reject(400, "PARAM_UNKNOWN", std::string(device->name) + "的标准测量参数中不存在该项", taskIdPtr, devicePtr);
    }
    std::string code = param["code"].get<std::string>();
    const ParamDef* paramDef = findParam(*device, code);
    if (!paramDef) {
      return reject(400, "PARAM_UNKNOWN", std::string(device->name) + "的标准测量参数中不存在 " + code, taskIdPtr, devicePtr);
    }
    if (!seen.insert(code).second) {
      return reject(400, "PARAM_DUPLICATED", "参数 code 重复: " + code, taskIdPtr, devicePtr);
    }
    const nlohmann::json* requirement = nullptr;
    if (param.contains("requirement") && !param["requirement"].is_null()) {
      if (!param["requirement"].is_object()) {
        return reject(400, "BAD_REQUEST", "requirement 必须是对象", taskIdPtr, devicePtr);
      }
      requirement = &param["requirement"];
    }
    Item item;
    item.code = code;
    item.requirement = requirement ? *requirement : nlohmann::json(nullptr);
    if (paramDef->hasDefault) {
      item.value = paramDef->defaultValue;
      item.collected = true;
    }
    items.push_back(std::move(item));
  }

  nlohmann::json context = nullptr;
  if (body.contains("context") && !body["context"].is_null()) {
    if (!body["context"].is_object()) {
      return reject(400, "BAD_REQUEST", "context 必须是对象", taskIdPtr, devicePtr);
    }
    context = body["context"];
  }

  std::string acceptedAt;
  bool focusLatest = true;
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (const auto& task : tasks_) {
      if (task.taskId == taskId) {
        return reject(409, "TASK_DUPLICATED", "任务号已存在", taskIdPtr, devicePtr);
      }
    }
    if (mode_ == ProcessMode::Overwrite) {
      // 静默任务和面板上的任务互不影响：新来的任务只替换同类中还没提交的。
      tasks_.erase(std::remove_if(tasks_.begin(), tasks_.end(),
                                  [silent](const Task& task) {
                                    return task.phase == Phase::Pending && task.silent == silent;
                                  }),
                   tasks_.end());
    }
    focusLatest = mode_ != ProcessMode::Queue;
    Task task;
    task.taskId = taskId;
    task.deviceType = deviceType;
    task.acceptedAt = nowIso8601();
    task.context = std::move(context);
    task.items = std::move(items);
    task.phase = Phase::Pending;
    task.silent = silent;
    task.deadlineMs = nowMs() + static_cast<long long>(timeoutSeconds_) * 1000LL;
    acceptedAt = task.acceptedAt;
    tasks_.push_back(std::move(task));
    logEvent("accepted", silent ? "已接受（静默）" : "已接受", taskIdPtr, devicePtr, nullptr);
  }
  // 静默任务不改变面板，也不把面板唤到前台。
  if (!silent) notify(focusLatest);
  HttpResult result;
  result.body = {{"taskId", taskId}, {"deviceType", deviceType}, {"acceptedAt", acceptedAt}, {"silent", silent}};
  return result;
}

bool TaskService::createSimulatedTask(const std::string& deviceType, std::string& taskId, std::string& message) {
  const DeviceDef* device = findDevice(deviceType);
  if (!device) {
    message = "未知的设备类型";
    return false;
  }
  nlohmann::json params = simulatedParams(deviceType);
  if (params.is_null() || !params.is_array() || params.empty()) {
    message = "该设备类型不支持模拟采集任务";
    return false;
  }
  taskId = simulatedTaskId(deviceType);
  nlohmann::json context = {
      {"bizObject", "模拟采集任务"},
      {"bizRef", taskId},
      {"part", device->name},
  };
  nlohmann::json body = {
      {"taskId", taskId},
      {"deviceType", deviceType},
      {"params", std::move(params)},
      {"context", std::move(context)},
  };
  HttpResult result = acceptTaskInternal(body, false);
  if (result.status < 200 || result.status >= 300) {
    message = "无法创建模拟任务";
    if (result.body.is_object() && result.body.contains("message") && result.body["message"].is_string()) {
      message = result.body["message"].get<std::string>();
    }
    return false;
  }
  message = "已创建";
  return true;
}

bool TaskService::fillItem(Item& item, const std::string& deviceType) {
  const DeviceDef* device = findDevice(deviceType);
  if (!device) return false;
  const ParamDef* param = findParam(*device, item.code);
  if (!param) return false;
  item.value = mockCollectValue(item.code, param->valueType, item.requirement);
  item.collected = true;
  return true;
}

HttpResult TaskService::mutateCollect(const nlohmann::json& body, bool retest) {
  if (!body.is_object() || !body.contains("taskId") || !body["taskId"].is_string() || !body.contains("code") ||
      !body["code"].is_string()) {
    return httpError(400, "BAD_REQUEST", "需要 taskId 和 code");
  }
  std::string taskId = body["taskId"].get<std::string>();
  std::string code = body["code"].get<std::string>();
  std::lock_guard<std::mutex> lock(mu_);
  if (!mockCollect_) return httpError(400, "MOCK_DISABLED", "未启用开发模拟采集");
  for (auto& task : tasks_) {
    if (task.taskId != taskId) continue;
    if (task.phase != Phase::Pending) return httpError(409, "DEVICE_BUSY", "任务正在提交");
    for (auto& item : task.items) {
      if (item.code != code) continue;
      if (!retest && item.collected) return httpError(400, "ALREADY_COLLECTED", "该项已采集，请使用重测");
      if (!fillItem(item, task.deviceType)) return httpError(500, "INTERNAL_ERROR", "无法采集该参数");
      notify(false);
      HttpResult result;
      result.body = {{"taskId", taskId}, {"code", code}, {"collected", true}};
      return result;
    }
    return httpError(400, "PARAM_UNKNOWN", "本次任务不包含该参数");
  }
  return httpError(404, "TASK_NOT_FOUND", "未找到任务");
}

HttpResult TaskService::closeTask(const std::string& taskId) {
  bool removed = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    if (mode_ != ProcessMode::Queue) return httpError(400, "BAD_REQUEST", "仅队列模式可以关闭任务");
    for (auto it = tasks_.begin(); it != tasks_.end(); ++it) {
      if (it->taskId != taskId) continue;
      if (it->phase != Phase::Pending) return httpError(409, "DEVICE_BUSY", "任务正在提交，不能关闭");
      tasks_.erase(it);
      removed = true;
      break;
    }
  }
  if (!removed) return httpError(404, "TASK_NOT_FOUND", "未找到任务");
  notify(false);
  HttpResult result;
  result.body = {{"taskId", taskId}, {"closed", true}};
  return result;
}

HttpResult TaskService::testCollect(const nlohmann::json& body) { return mutateCollect(body, false); }

HttpResult TaskService::testRetest(const nlohmann::json& body) { return mutateCollect(body, true); }

HttpResult TaskService::testClear(const nlohmann::json& body) {
  if (!body.is_object() || !body.contains("taskId") || !body["taskId"].is_string()) {
    return httpError(400, "BAD_REQUEST", "需要 taskId");
  }
  std::string taskId = body["taskId"].get<std::string>();
  std::lock_guard<std::mutex> lock(mu_);
  for (auto& task : tasks_) {
    if (task.taskId != taskId) continue;
    if (task.phase != Phase::Pending) return httpError(409, "DEVICE_BUSY", "任务正在提交");
    for (auto& item : task.items) {
      item.collected = false;
      item.value = nullptr;
    }
    notify(false);
    HttpResult result;
    result.body = {{"taskId", taskId}, {"cleared", true}};
    return result;
  }
  return httpError(404, "TASK_NOT_FOUND", "未找到任务");
}

std::string TaskService::valueText(const Item& item, const std::string& deviceType) const {
  if (!item.collected) return "未采集";
  const DeviceDef* device = findDevice(deviceType);
  const ParamDef* param = device ? findParam(*device, item.code) : nullptr;
  if (param && param->valueType == "image" && item.value.is_array()) {
    return "已采集 " + std::to_string(item.value.size()) + " 张图片";
  }
  if (param && param->valueType == "file" && item.value.is_object() && item.value.contains("fileName") &&
      item.value["fileName"].is_string()) {
    return item.value["fileName"].get<std::string>();
  }
  if (param && param->valueType == "string" && item.value.is_string()) return item.value.get<std::string>();
  if (param && param->valueType == "boolean" && item.value.is_boolean()) {
    if (item.code == "qualified") return item.value.get<bool>() ? "合格" : "不合格";
    return item.value.get<bool>() ? "是" : "否";
  }
  return dumpJson(item.value);
}

nlohmann::json TaskService::buildResults(const Task& task) const {
  const DeviceDef* device = findDevice(task.deviceType);
  nlohmann::json results = nlohmann::json::array();
  for (const auto& item : task.items) {
    const ParamDef* param = device ? findParam(*device, item.code) : nullptr;
    nlohmann::json row;
    row["code"] = item.code;
    row["name"] = param ? param->name : "";
    row["valueType"] = param ? param->valueType : "";
    row["unit"] = (param && !param->unit.empty()) ? nlohmann::json(param->unit) : nlohmann::json(nullptr);
    row["value"] = item.value;
    row["requirement"] = item.requirement.is_null() ? nlohmann::json(nullptr) : item.requirement;
    results.push_back(std::move(row));
  }
  return results;
}

TaskService::FinishJob TaskService::makeFinishJob(Task& task, bool completed, const std::string& errorCode,
                                                  const std::string& errorMessage) {
  task.phase = Phase::Finishing;
  nlohmann::json payload;
  payload["taskId"] = task.taskId;
  payload["deviceType"] = task.deviceType;
  payload["standardRevision"] = standardRevision();
  payload["status"] = completed ? "completed" : "failed";
  payload["acceptedAt"] = task.acceptedAt;
  payload["completedAt"] = nowIso8601();
  payload["context"] = task.context.is_null() ? nlohmann::json(nullptr) : task.context;
  if (completed) {
    payload["results"] = buildResults(task);
    payload["error"] = nullptr;
  } else {
    payload["results"] = nullptr;
    payload["error"] = {{"code", errorCode}, {"message", errorMessage}};
  }
  FinishJob job;
  job.taskId = task.taskId;
  job.deviceType = task.deviceType;
  job.url = callbackUrl_;
  job.body = dumpJson(payload);
  job.deliveredOutcome = completed ? "completed" : "failed";
  job.errorCode = completed ? "" : errorCode;
  job.deliveredMessage = completed ? "测量完成，回调成功" : "测量失败，回调成功";
  job.silent = task.silent;
  return job;
}

CallbackPostResult TaskService::runFinish(FinishJob job) {
  CallbackPostResult posted;
  if (job.url.empty()) {
    posted.failure = CallbackFailure::EmptyUrl;
  } else {
    posted = postCallback(job.url, job.body, retryMs_);
  }
  std::string failMessage = callbackFailureMessage(posted, job.url);
  std::lock_guard<std::mutex> lock(mu_);
  for (auto it = tasks_.begin(); it != tasks_.end(); ++it) {
    if (it->taskId != job.taskId) continue;
    if (posted.delivered) {
      logEvent(job.deliveredOutcome, job.deliveredMessage, &job.taskId, &job.deviceType,
               job.errorCode.empty() ? nullptr : &job.errorCode);
      tasks_.erase(it);
    } else if (job.deliveredOutcome == "completed") {
      std::string code = "CALLBACK_FAILED";
      logEvent("callback_failed", failMessage, &job.taskId, &job.deviceType, &code);
      it->phase = Phase::Pending;
      it->deadlineMs = nowMs() + static_cast<long long>(timeoutSeconds_) * 1000LL;
    } else {
      std::string code = "CALLBACK_FAILED";
      logEvent("callback_failed", failMessage, &job.taskId, &job.deviceType, &code);
      tasks_.erase(it);
    }
    break;
  }
  if (!job.silent) notify(false);
  return posted;
}

HttpResult TaskService::testSubmit(const nlohmann::json& body) {
  if (!body.is_object() || !body.contains("taskId") || !body["taskId"].is_string()) {
    return httpError(400, "BAD_REQUEST", "需要 taskId");
  }
  std::string taskId = body["taskId"].get<std::string>();
  FinishJob job;
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (auto& task : tasks_) {
      if (task.taskId != taskId) continue;
      if (task.phase != Phase::Pending) return httpError(409, "DEVICE_BUSY", "任务正在提交");
      const DeviceDef* device = findDevice(task.deviceType);
      for (const auto& item : task.items) {
        if (item.collected) continue;
        const ParamDef* param = device ? findParam(*device, item.code) : nullptr;
        if (param && param->optional) continue;
        return httpError(400, "RESULTS_INCOMPLETE", "尚有参数未采集");
      }
      if (callbackUrl_.empty()) return httpError(400, "CALLBACK_NOT_REGISTERED", "尚未配置回调地址，无法提交");
      job = makeFinishJob(task, true, "", "");
      break;
    }
  }
  if (job.taskId.empty()) return httpError(404, "TASK_NOT_FOUND", "未找到任务");
  std::string callbackUrl = job.url;
  CallbackPostResult posted = runFinish(std::move(job));
  HttpResult result;
  result.body = {
      {"taskId", taskId},
      {"submitted", true},
      {"delivered", posted.delivered},
      {"message", posted.delivered ? "" : callbackFailureMessage(posted, callbackUrl)},
  };
  return result;
}

bool TaskService::attachEndoscopeFile(const std::string& code, const std::string& fileName,
                                      const std::string& mimeType, const std::string& base64,
                                      const std::string& localPath, const std::string& source, std::string& message) {
  if (fileName.empty() || base64.empty()) {
    message = "内窥镜文件为空";
    return false;
  }
  const DeviceDef* device = findDevice("endoscope");
  const ParamDef* param = device ? findParam(*device, code) : nullptr;
  if (!param) {
    message = "内窥镜任务里没有 " + code + " 采集项";
    return false;
  }
  bool imageItem = param->valueType == "image";
  bool changed = false;
  std::string taskId;
  std::string deviceType;
  bool hasEndoscopeTask = false;
  bool hasItem = false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (auto it = tasks_.rbegin(); it != tasks_.rend(); ++it) {
      if (it->deviceType != "endoscope") continue;
      hasEndoscopeTask = true;
      if (it->phase != Phase::Pending) continue;
      auto item = std::find_if(it->items.begin(), it->items.end(),
                               [&code](const Item& candidate) { return candidate.code == code; });
      if (item == it->items.end()) continue;
      hasItem = true;
      if (imageItem) {
        if (!item->value.is_array()) item->value = nlohmann::json::array();
        bool duplicate = false;
        for (const auto& image : item->value) {
          if (image.is_object() && image.contains("fileName") && image["fileName"].is_string() &&
              image["fileName"].get<std::string>() == fileName) {
            duplicate = true;
            break;
          }
        }
        if (duplicate) {
          message = "该图片已在当前任务中";
          return true;
        }
        if (item->value.size() >= 30) {
          message = "当前任务的内窥图像已满 30 张，请先提交或清除重测";
          return false;
        }
        item->value.push_back({
            {"mimeType", mimeType},
            {"fileName", fileName},
            {"contentBase64", base64},
        });
      } else {
        item->value = {
            {"mimeType", mimeType},
            {"fileName", fileName},
            {"contentBase64", base64},
        };
      }
      if (!localPath.empty()) item->localPaths[fileName] = localPath;
      item->collected = true;
      changed = true;
      taskId = it->taskId;
      deviceType = it->deviceType;
      break;
    }
  }
  if (changed) {
    // 日志只记事件，不记文件和图片内容。
    logEvent("collected", std::string(imageItem ? "内窥镜图片已填入 " : "内窥镜报告已填入 ") + source, &taskId,
             &deviceType, nullptr);
    notify(false);
    message = imageItem ? "已填入当前内窥镜任务" : "已填入当前任务的测量报告";
    return true;
  }
  if (!hasEndoscopeTask) message = "没有待处理的内窥镜任务";
  else if (!hasItem) message = "当前内窥镜任务没有请求该项";
  else message = "当前内窥镜任务正在提交，无法填入";
  return false;
}

bool TaskService::removeEndoscopeReport(std::string& removedPath, std::string& message) {
  removedPath.clear();
  bool changed = false;
  std::string taskId;
  std::string deviceType;
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (auto it = tasks_.rbegin(); it != tasks_.rend(); ++it) {
      if (it->deviceType != "endoscope") continue;
      if (it->phase != Phase::Pending) {
        message = "任务正在提交，无法删除";
        return false;
      }
      for (auto& item : it->items) {
        if (item.code != "report") continue;
        if (!item.collected) {
          message = "当前任务没有报告";
          return false;
        }
        if (item.value.is_object() && item.value.contains("fileName") && item.value["fileName"].is_string()) {
          std::string name = item.value["fileName"].get<std::string>();
          auto found = item.localPaths.find(name);
          if (found != item.localPaths.end()) {
            removedPath = found->second;
            item.localPaths.erase(found);
          }
        }
        item.value = nullptr;
        item.collected = false;
        changed = true;
        taskId = it->taskId;
        deviceType = it->deviceType;
        break;
      }
      break;
    }
  }
  if (!changed) {
    if (message.empty()) message = "没有待处理的内窥镜任务";
    return false;
  }
  logEvent("collected", "已删除测量报告", &taskId, &deviceType, nullptr);
  notify(false);
  message = "已删除报告";
  return true;
}

bool TaskService::removeEndoscopeImage(const std::string& fileName, std::string& removedPath, std::string& message) {
  removedPath.clear();
  if (fileName.empty()) {
    message = "文件名为空";
    return false;
  }
  bool changed = false;
  std::string taskId;
  std::string deviceType;
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (auto it = tasks_.rbegin(); it != tasks_.rend(); ++it) {
      if (it->deviceType != "endoscope") continue;
      if (it->phase != Phase::Pending) {
        message = "任务正在提交，无法删除";
        return false;
      }
      for (auto& item : it->items) {
        if (item.code != "snapshot" || !item.value.is_array()) continue;
        for (auto image = item.value.begin(); image != item.value.end(); ++image) {
          if (!image->is_object() || !image->contains("fileName") || !(*image)["fileName"].is_string()) continue;
          if ((*image)["fileName"].get<std::string>() != fileName) continue;
          item.value.erase(image);
          auto found = item.localPaths.find(fileName);
          if (found != item.localPaths.end()) {
            removedPath = found->second;
            item.localPaths.erase(found);
          }
          if (item.value.empty()) item.collected = false;
          changed = true;
          break;
        }
        taskId = it->taskId;
        deviceType = it->deviceType;
        break;
      }
      break;
    }
  }
  if (!changed) {
    if (message.empty()) message = "没有找到这张图片";
    return false;
  }
  logEvent("collected", "已删除一张内窥图片", &taskId, &deviceType, nullptr);
  notify(false);
  message = "已删除图片";
  return true;
}

bool TaskService::setTaskBool(const std::string& taskId, const std::string& code, bool value, std::string& message) {
  bool changed = false;
  std::string deviceType;
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (auto& task : tasks_) {
      if (task.taskId != taskId) continue;
      if (task.phase != Phase::Pending) {
        message = "任务正在提交，无法修改";
        return false;
      }
      const DeviceDef* device = findDevice(task.deviceType);
      for (auto& item : task.items) {
        if (item.code != code) continue;
        const ParamDef* param = device ? findParam(*device, item.code) : nullptr;
        if (!param || param->valueType != "boolean") {
          message = "该采集项不是是否类";
          return false;
        }
        item.value = value;
        item.collected = true;
        changed = true;
        deviceType = task.deviceType;
        break;
      }
      break;
    }
  }
  if (!changed) {
    if (message.empty()) message = "未找到该采集项";
    return false;
  }
  logEvent("collected", std::string("操作人员判定：") + (value ? "合格" : "不合格"), &taskId, &deviceType, nullptr);
  notify(false);
  message = value ? "已标记为合格" : "已标记为不合格";
  return true;
}

bool TaskService::attachCmmValues(const std::map<std::string, double>& values, const std::string& source,
                                  std::string& taskId, std::string& message) {
  if (values.empty()) {
    message = "本次测量没有可用的采集项";
    return false;
  }
  bool filled = false;
  int matched = 0;
  std::string id;
  std::string deviceType;
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (auto it = tasks_.rbegin(); it != tasks_.rend(); ++it) {
      if (it->deviceType != "handheld_cmm") continue;
      if (it->phase != Phase::Pending) {
        message = "当前三坐标任务正在提交，无法写入";
        return false;
      }
      for (auto& item : it->items) {
        auto found = values.find(item.code);
        if (found == values.end()) continue;
        item.value = found->second;
        item.collected = true;
        ++matched;
      }
      id = it->taskId;
      deviceType = it->deviceType;
      break;
    }
    if (id.empty()) {
      message = "没有待处理的三坐标采集任务";
      return false;
    }
    if (matched == 0) {
      message = "本次测量没有包含当前任务的采集项";
      return false;
    }
    filled = true;
    taskId = id;
  }
  if (filled) {
    // 日志只记事件，不记测量值。
    logEvent("collected", "三坐标测量结果已填入（" + source + "）", &taskId, &deviceType, nullptr);
    notify(false);
    message = "已填入当前三坐标任务";
  }
  return filled;
}

bool TaskService::attachDeflectionValues(const std::map<std::string, double>& values, const std::string& source,
                                         std::string& taskId, std::string& message) {
  if (values.empty()) {
    message = "本次测量没有可用的采集项";
    return false;
  }
  bool filled = false;
  bool changed = false;
  int matched = 0;
  std::string id;
  std::string deviceType;
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (auto it = tasks_.rbegin(); it != tasks_.rend(); ++it) {
      if (it->deviceType != "deflection_gauge") continue;
      if (it->phase != Phase::Pending) {
        message = "当前挠度任务正在提交，无法写入";
        return false;
      }
      for (auto& item : it->items) {
        auto found = values.find(item.code);
        if (found == values.end()) continue;
        bool same = item.collected && item.value.is_number() && item.value.get<double>() == found->second;
        if (!same) changed = true;
        item.value = found->second;
        item.collected = true;
        ++matched;
      }
      id = it->taskId;
      deviceType = it->deviceType;
      break;
    }
    if (id.empty()) {
      message = "没有待处理的挠度采集任务";
      return false;
    }
    if (matched == 0) {
      message = "本次测量没有包含当前任务的采集项";
      return false;
    }
    filled = true;
    taskId = id;
  }
  if (filled) {
    if (changed) {
      // 日志只记事件，不记测量值。
      logEvent("collected", "挠度仪测量结果已填入（" + source + "）", &taskId, &deviceType, nullptr);
      notify(false);
      message = "已填入当前挠度任务";
    } else {
      message = "挠度测量值未变化";
    }
  }
  return filled;
}

bool TaskService::attachBarcode(const std::string& value, std::string& message) {
  if (value.empty()) {
    message = "条码为空";
    return false;
  }
  bool filled = false;
  bool changed = false;
  bool silent = false;
  std::string taskId;
  std::string deviceType;
  {
    std::lock_guard<std::mutex> lock(mu_);
    Task* silentTask = nullptr;
    Task* visibleTask = nullptr;
    bool finishingBarcode = false;
    for (auto it = tasks_.rbegin(); it != tasks_.rend(); ++it) {
      if (it->deviceType != "barcode") continue;
      if (it->phase != Phase::Pending) {
        finishingBarcode = true;
        continue;
      }
      auto item = std::find_if(it->items.begin(), it->items.end(),
                               [](const Item& candidate) { return candidate.code == "barcode"; });
      if (item == it->items.end()) continue;
      // 静默任务优先消费扫码：扫码后直接回调，不要求操作员再点提交。
      if (it->silent) {
        silentTask = &*it;
        break;
      }
      if (!visibleTask) visibleTask = &*it;
    }
    Task* task = silentTask ? silentTask : visibleTask;
    if (!task) {
      message = finishingBarcode ? "当前条码任务正在提交，无法写入" : "没有待处理的条码采集任务";
      return false;
    }
    auto item = std::find_if(task->items.begin(), task->items.end(),
                             [](const Item& candidate) { return candidate.code == "barcode"; });
    if (item == task->items.end()) {
      message = "当前条码任务没有条码采集项";
      return false;
    }
    changed = !(item->collected && item->value.is_string() && item->value.get<std::string>() == value);
    item->value = value;
    item->collected = true;
    taskId = task->taskId;
    deviceType = task->deviceType;
    silent = task->silent;
    filled = true;
    if (silent) {
      finishQueue_.push_back(makeFinishJob(*task, true, "", ""));
      message = "已识别，正在回调";
    } else {
      message = changed ? "已填入条码" : "条码未变化";
    }
  }
  if (filled) {
    // 日志只记事件，不记条码内容。
    logEvent("collected", silent ? "静默条码已识别，直接回调" : "条码已自动填入", &taskId, &deviceType, nullptr);
    if (!silent) notify(false);
  }
  return filled;
}

bool TaskService::attachCameraShot(const std::string& taskId, const std::string& fileName,
                                   const std::string& mimeType, const std::string& base64,
                                   const std::string& description, std::string& code, std::string& message) {
  if (fileName.empty() || base64.empty()) {
    message = "拍照为空";
    return false;
  }
  bool changed = false;
  std::string deviceType;
  std::string itemName;
  {
    std::lock_guard<std::mutex> lock(mu_);
    Task* task = nullptr;
    for (auto& candidate : tasks_) {
      if (candidate.taskId == taskId) {
        task = &candidate;
        break;
      }
    }
    if (!task) {
      message = "未找到任务";
      return false;
    }
    if (task->deviceType != "camera") {
      message = "当前任务不是拍照任务";
      return false;
    }
    if (task->phase != Phase::Pending) {
      message = "任务正在提交，无法修改图片";
      return false;
    }
    const DeviceDef* device = findDevice(task->deviceType);
    auto isImageItem = [&](const Item& item) {
      const ParamDef* param = device ? findParam(*device, item.code) : nullptr;
      return param && param->valueType == "image";
    };
    Item* target = nullptr;
    // 同名图片已经在任务里：就地更新，保持原来填的采集项不变（再次编辑保存走这里）。
    for (auto& item : task->items) {
      if (!isImageItem(item) || !item.value.is_array()) continue;
      for (const auto& image : item.value) {
        if (image.is_object() && image.contains("fileName") && image["fileName"].is_string() &&
            image["fileName"].get<std::string>() == fileName) {
          target = &item;
          break;
        }
      }
      if (target) break;
    }
    if (!target) {
      for (auto& item : task->items) {
        if (isImageItem(item) && !item.collected) {
          target = &item;
          break;
        }
      }
    }
    if (!target) {
      for (auto it = task->items.rbegin(); it != task->items.rend(); ++it) {
        if (isImageItem(*it)) {
          target = &*it;
          break;
        }
      }
    }
    if (!target) {
      message = "当前任务没有图片项";
      return false;
    }
    if (!target->value.is_array()) target->value = nlohmann::json::array();
    bool replaced = false;
    for (auto& image : target->value) {
      if (image.is_object() && image.contains("fileName") && image["fileName"].is_string() &&
          image["fileName"].get<std::string>() == fileName) {
        image = {{"mimeType", mimeType},
                 {"fileName", fileName},
                 {"contentBase64", base64},
                 {"description", description}};
        replaced = true;
        break;
      }
    }
    if (!replaced) {
      if (target->value.size() >= 30) {
        message = "当前任务的图片已满 30 张，请先提交或清除重测";
        return false;
      }
      target->value.push_back({{"mimeType", mimeType},
                               {"fileName", fileName},
                               {"contentBase64", base64},
                               {"description", description}});
    }
    target->collected = true;
    code = target->code;
    const ParamDef* param = device ? findParam(*device, code) : nullptr;
    itemName = param ? param->name : code;
    deviceType = task->deviceType;
    message = "已填入" + itemName;
    changed = true;
  }
  if (changed) {
    logEvent("collected", "拍照已填入 " + itemName, &taskId, &deviceType, nullptr);
    notify(false);
  }
  return changed;
}

bool TaskService::detachCameraShot(const std::string& taskId, const std::string& fileName, std::string& message) {
  if (fileName.empty()) {
    message = "文件名为空";
    return false;
  }
  bool changed = false;
  std::string deviceType;
  {
    std::lock_guard<std::mutex> lock(mu_);
    Task* task = nullptr;
    for (auto& candidate : tasks_) {
      if (candidate.taskId == taskId) {
        task = &candidate;
        break;
      }
    }
    if (!task) {
      message = "未找到任务";
      return false;
    }
    if (task->phase != Phase::Pending) {
      message = "任务正在提交，无法修改图片";
      return false;
    }
    for (auto& item : task->items) {
      if (!item.value.is_array()) continue;
      for (auto image = item.value.begin(); image != item.value.end(); ++image) {
        if (image->is_object() && image->contains("fileName") && (*image)["fileName"].is_string() &&
            (*image)["fileName"].get<std::string>() == fileName) {
          item.value.erase(image);
          if (item.value.empty()) item.collected = false;
          changed = true;
          deviceType = task->deviceType;
          break;
        }
      }
      if (changed) break;
    }
  }
  if (!changed) {
    message = "任务里没有这张照片";
    return false;
  }
  logEvent("collected", "删除一张拍照", &taskId, &deviceType, nullptr);
  notify(false);
  message = "已删除";
  return true;
}

HttpResult TaskService::testGet(const std::string& taskId) const {
  std::lock_guard<std::mutex> lock(mu_);
  for (const auto& task : tasks_) {
    if (task.taskId != taskId) continue;
    nlohmann::json items = nlohmann::json::array();
    for (const auto& item : task.items) {
      items.push_back({
          {"code", item.code},
          {"collected", item.collected},
          {"value", item.collected ? item.value : nlohmann::json(nullptr)},
      });
    }
    // 测试接口顺便回传面板会显示的测量目标，便于自动化校验字段名、顺序和隐藏规则。
    nlohmann::json targets = nlohmann::json::array();
    for (const auto& field : listContextFields(task.context)) {
      targets.push_back({{"label", field.label}, {"value", field.value}});
    }
    HttpResult result;
    result.body = {{"taskId", task.taskId},
                   {"deviceType", task.deviceType},
                   {"silent", task.silent},
                   {"items", std::move(items)},
                   {"targets", std::move(targets)}};
    return result;
  }
  return httpError(404, "TASK_NOT_FOUND", "未找到任务");
}

std::vector<TaskView> TaskService::views() const {
  std::lock_guard<std::mutex> lock(mu_);
  std::vector<TaskView> views;
  views.reserve(tasks_.size());
  for (auto it = tasks_.rbegin(); it != tasks_.rend(); ++it) {
    // 静默任务不在主面板显示，也不参与切换和关闭。
    if (it->silent) continue;
    const DeviceDef* device = findDevice(it->deviceType);
    TaskView view;
    view.taskId = it->taskId;
    view.deviceType = it->deviceType;
    view.deviceName = device ? device->name : it->deviceType;
    view.endoscope = it->deviceType == "endoscope";
    view.camera = it->deviceType == "camera";
    view.barcode = it->deviceType == "barcode";
    view.contextText = clipText(formatContextText(it->context), 480);
    for (const auto& field : listContextFields(it->context)) view.targets.push_back({field.label, field.value});
    view.pending = it->phase == Phase::Pending;
    view.allCollected = true;
    for (const auto& item : it->items) {
      const ParamDef* param = device ? findParam(*device, item.code) : nullptr;
      RowView row;
      row.code = item.code;
      std::string name = param ? param->name : item.code;
      if (param && !param->unit.empty()) row.title = name + " (" + param->unit + ")";
      else row.title = name;
      row.requirementText = clipText(formatRequirementText(item.requirement, param ? param->unit : ""), 320);
      for (const auto& field : listRequirementFields(item.requirement, param ? param->unit : "")) {
        row.requirements.push_back({field.label, field.value});
      }
      row.valueText = valueText(item, it->deviceType);
      row.collected = item.collected;
      row.image = param && param->valueType == "image";
      row.file = param && param->valueType == "file";
      if (row.image && item.value.is_array()) {
        for (const auto& image : item.value) {
          if (!image.is_object() || !image.contains("fileName") || !image["fileName"].is_string()) continue;
          std::string name = image["fileName"].get<std::string>();
          ImageRef ref;
          ref.fileName = name;
          auto found = item.localPaths.find(name);
          if (found != item.localPaths.end()) ref.path = found->second;
          row.images.push_back(std::move(ref));
        }
      }
      if (row.file && item.value.is_object() && item.value.contains("fileName") && item.value["fileName"].is_string()) {
        row.report.fileName = item.value["fileName"].get<std::string>();
        auto found = item.localPaths.find(row.report.fileName);
        if (found != item.localPaths.end()) row.report.path = found->second;
      }
      if (!item.collected) {
        if (!(param && param->optional)) view.allCollected = false;
      }
      view.rows.push_back(std::move(row));
    }
    views.push_back(std::move(view));
  }
  return views;
}

void TaskService::tick() {
  std::vector<FinishJob> jobs;
  {
    std::lock_guard<std::mutex> lock(mu_);
    long long now = nowMs();
    for (auto& task : tasks_) {
      if (task.phase == Phase::Pending && now >= task.deadlineMs) {
        jobs.push_back(makeFinishJob(task, false, "TIMEOUT", "等待操作员在设备上确认结果超时"));
      }
    }
    // 扫码触发的静默提交在这里串行发出，不占用界面线程。
    for (auto& job : finishQueue_) jobs.push_back(std::move(job));
    finishQueue_.clear();
  }
  for (auto& job : jobs) runFinish(std::move(job));
}
