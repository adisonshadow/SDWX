#include "http_server.h"

#include "andon.h"
#include "barcode.h"
#include "camera.h"
#include "cmm.h"
#include "deflection.h"
#include "endoscope.h"
#include "httplib.h"
#include "http_result.h"
#include "logs.h"
#include "tasks.h"
#include "util.h"

#include <windows.h>

struct HttpServer::Impl {
  httplib::Server server;
};

namespace {

void writeResult(httplib::Response& res, const HttpResult& result) {
  res.status = result.status;
  res.set_content(dumpJson(result.body), "application/json; charset=utf-8");
}

bool readJson(const httplib::Request& req, nlohmann::json& out, HttpResult& error) {
  try {
    out = nlohmann::json::parse(req.body);
  } catch (...) {
    error = httpError(400, "BAD_REQUEST", "报文不是合法 JSON");
    return false;
  }
  return true;
}

bool parseLimit(const std::string& text, int& limit) {
  if (text.empty() || text.size() > 4) return false;
  int value = 0;
  for (char ch : text) {
    if (ch < '0' || ch > '9') return false;
    value = value * 10 + (ch - '0');
  }
  if (value < 1 || value > 1000) return false;
  limit = value;
  return true;
}

void logBadJson(LogStore& logs) {
  LogEntry entry;
  entry.time = nowIso8601();
  entry.outcome = "rejected";
  entry.hasErrorCode = true;
  entry.errorCode = "BAD_REQUEST";
  entry.message = "报文不是合法 JSON";
  logs.add(std::move(entry));
}

}  // namespace

bool HttpServer::start(TaskService& tasks, EndoscopeService& endoscope, AndonService& andon, CameraService& camera,
                       BarcodeService& barcode, CmmService& cmm, DeflectionService& deflection, LogStore& logs,
                       bool autotest, int port) {
  impl_ = new Impl();
  auto& server = impl_->server;

  server.Get("/api/measurement/health", [&tasks](const httplib::Request&, httplib::Response& res) {
    writeResult(res, tasks.health());
  });

  server.Get("/api/measurement/callback", [&tasks](const httplib::Request&, httplib::Response& res) {
    writeResult(res, tasks.getCallback());
  });

  server.Put("/api/measurement/callback", [&tasks](const httplib::Request& req, httplib::Response& res) {
    nlohmann::json body;
    HttpResult error;
    if (!readJson(req, body, error)) {
      writeResult(res, error);
      return;
    }
    writeResult(res, tasks.putCallback(body));
  });

  server.Post("/api/measurement/tasks", [&tasks, &logs](const httplib::Request& req, httplib::Response& res) {
    nlohmann::json body;
    HttpResult error;
    if (!readJson(req, body, error)) {
      logBadJson(logs);
      writeResult(res, error);
      return;
    }
    writeResult(res, tasks.acceptTask(body));
  });

  server.Get("/api/measurement/endoscope", [&endoscope](const httplib::Request&, httplib::Response& res) {
    HttpResult result;
    result.body = endoscope.statusJson();
    writeResult(res, result);
  });

  server.Get("/api/measurement/endoscope/events", [&endoscope](const httplib::Request& req, httplib::Response& res) {
    int limit = 50;
    if (req.has_param("limit")) {
      if (!parseLimit(req.get_param_value("limit"), limit)) {
        writeResult(res, httpError(400, "LIMIT_OUT_OF_RANGE", "limit 必须是 1 到 1000 的整数"));
        return;
      }
    }
    HttpResult result;
    result.body = {{"events", endoscope.eventsJson(static_cast<size_t>(limit))}};
    writeResult(res, result);
  });

  server.Post("/api/measurement/endoscope/refresh", [&endoscope](const httplib::Request&, httplib::Response& res) {
    writeResult(res, endoscope.refresh());
  });

  server.Post("/api/measurement/endoscope/install", [&endoscope](const httplib::Request&, httplib::Response& res) {
    writeResult(res, endoscope.installBundledAdb());
  });

  server.Get("/api/measurement/andon", [&andon](const httplib::Request&, httplib::Response& res) {
    HttpResult result;
    result.body = andon.statusJson();
    writeResult(res, result);
  });

  server.Put("/api/measurement/andon/config", [&andon](const httplib::Request& req, httplib::Response& res) {
    nlohmann::json body;
    HttpResult error;
    if (!readJson(req, body, error)) {
      writeResult(res, error);
      return;
    }
    if (!body.is_object()) {
      writeResult(res, httpError(400, "BAD_REQUEST", "报文必须是 JSON 对象"));
      return;
    }
    AndonConfig current = andon.config();
    bool enabled = current.enabled;
    if (body.contains("enabled")) {
      if (!body["enabled"].is_boolean()) {
        writeResult(res, httpError(400, "ANDON_ENABLED_INVALID", "enabled 必须是布尔值"));
        return;
      }
      enabled = body["enabled"].get<bool>();
    }
    std::string apiUrl = current.apiUrl;
    if (body.contains("apiUrl")) {
      if (!body["apiUrl"].is_string()) {
        writeResult(res, httpError(400, "ANDON_URL_INVALID", "apiUrl 必须是字符串"));
        return;
      }
      apiUrl = body["apiUrl"].get<std::string>();
    }
    int pollSeconds = current.pollSeconds;
    if (body.contains("pollSeconds")) {
      if (!body["pollSeconds"].is_number_integer() && !body["pollSeconds"].is_number_unsigned()) {
        writeResult(res, httpError(400, "ANDON_POLL_RANGE", "轮询间隔必须是 2 到 3600 秒"));
        return;
      }
      pollSeconds = static_cast<int>(body["pollSeconds"].get<long long>());
    }
    std::string workstationCode = current.workstationCode;
    if (body.contains("workstationCode")) {
      if (!body["workstationCode"].is_string()) {
        writeResult(res, httpError(400, "ANDON_WORKSTATION_INVALID", "workstationCode 必须是字符串"));
        return;
      }
      workstationCode = body["workstationCode"].get<std::string>();
    }
    std::string code;
    std::string message;
    if (!andon.applySettings(enabled, apiUrl, pollSeconds, workstationCode, code, message)) {
      writeResult(res, httpError(400, code, message));
      return;
    }
    HttpResult result;
    result.body = andon.statusJson();
    writeResult(res, result);
  });

  server.Post("/api/measurement/andon/refresh", [&andon](const httplib::Request&, httplib::Response& res) {
    writeResult(res, andon.pollNow());
  });

  server.Get("/api/measurement/camera", [&camera](const httplib::Request&, httplib::Response& res) {
    HttpResult result;
    result.body = camera.statusJson();
    writeResult(res, result);
  });

  server.Put("/api/measurement/camera/config", [&camera](const httplib::Request& req, httplib::Response& res) {
    nlohmann::json body;
    HttpResult error;
    if (!readJson(req, body, error)) {
      writeResult(res, error);
      return;
    }
    if (!body.is_object()) {
      writeResult(res, httpError(400, "BAD_REQUEST", "报文必须是 JSON 对象"));
      return;
    }
    CameraConfig config = camera.config();
    if (body.contains("enabled")) {
      if (!body["enabled"].is_boolean()) {
        writeResult(res, httpError(400, "CAMERA_ENABLED_INVALID", "enabled 必须是布尔值"));
        return;
      }
      config.enabled = body["enabled"].get<bool>();
    }
    if (body.contains("device")) {
      if (!body["device"].is_string()) {
        writeResult(res, httpError(400, "CAMERA_DEVICE_INVALID", "device 必须是字符串"));
        return;
      }
      config.device = body["device"].get<std::string>();
    }
    if (body.contains("width") || body.contains("height")) {
      if (!body.contains("width") || !body.contains("height") || !body["width"].is_number_integer() ||
          !body["height"].is_number_integer()) {
        writeResult(res, httpError(400, "CAMERA_MODE_INVALID", "width 和 height 必须同时给出整数"));
        return;
      }
      config.width = body["width"].get<int>();
      config.height = body["height"].get<int>();
    }
    if (body.contains("fps")) {
      if (!body["fps"].is_number_integer()) {
        writeResult(res, httpError(400, "CAMERA_FPS_RANGE", "fps 必须是 1 到 30 的整数"));
        return;
      }
      config.fps = body["fps"].get<int>();
    }
    if (body.contains("exposureMode")) {
      if (!body["exposureMode"].is_string()) {
        writeResult(res, httpError(400, "CAMERA_EXPOSURE_MODE_INVALID", "exposureMode 必须是 auto 或 manual"));
        return;
      }
      config.exposureMode = body["exposureMode"].get<std::string>();
    }
    if (body.contains("exposure")) {
      if (!body["exposure"].is_number_integer()) {
        writeResult(res, httpError(400, "CAMERA_EXPOSURE_RANGE", "exposure 必须是 -11 到 -2 的整数"));
        return;
      }
      config.exposure = body["exposure"].get<int>();
    }
    if (body.contains("lockWhiteBalance")) {
      if (!body["lockWhiteBalance"].is_boolean()) {
        writeResult(res, httpError(400, "CAMERA_WB_INVALID", "lockWhiteBalance 必须是布尔值"));
        return;
      }
      config.lockWhiteBalance = body["lockWhiteBalance"].get<bool>();
    }
    if (body.contains("whiteBalance")) {
      if (!body["whiteBalance"].is_number_integer()) {
        writeResult(res, httpError(400, "CAMERA_WB_RANGE", "whiteBalance 必须是 2800 到 6500 的整数"));
        return;
      }
      config.whiteBalance = body["whiteBalance"].get<int>();
    }
    if (config.width < 320 || config.width > 4096 || config.height < 240 || config.height > 4096) {
      writeResult(res, httpError(400, "CAMERA_MODE_INVALID", "分辨率超出范围"));
      return;
    }
    if (config.fps < 1 || config.fps > 30) {
      writeResult(res, httpError(400, "CAMERA_FPS_RANGE", "fps 必须是 1 到 30 的整数"));
      return;
    }
    if (config.exposureMode != "auto" && config.exposureMode != "manual") {
      writeResult(res, httpError(400, "CAMERA_EXPOSURE_MODE_INVALID", "exposureMode 必须是 auto 或 manual"));
      return;
    }
    if (config.exposure < -11 || config.exposure > -2) {
      writeResult(res, httpError(400, "CAMERA_EXPOSURE_RANGE", "exposure 必须是 -11 到 -2 的整数"));
      return;
    }
    if (config.whiteBalance < 2800 || config.whiteBalance > 6500) {
      writeResult(res, httpError(400, "CAMERA_WB_RANGE", "whiteBalance 必须是 2800 到 6500 的整数"));
      return;
    }
    camera.applySettings(config);
    HttpResult result;
    result.body = camera.statusJson();
    writeResult(res, result);
  });

  server.Post("/api/measurement/camera/refresh", [&camera](const httplib::Request&, httplib::Response& res) {
    writeResult(res, camera.refresh());
  });

  server.Post("/api/measurement/camera/capture", [&camera](const httplib::Request&, httplib::Response& res) {
    writeResult(res, camera.capture());
  });

  server.Get("/api/measurement/barcode", [&barcode](const httplib::Request&, httplib::Response& res) {
    HttpResult result;
    result.body = barcode.statusJson();
    writeResult(res, result);
  });

  server.Put("/api/measurement/barcode/config", [&barcode](const httplib::Request& req, httplib::Response& res) {
    nlohmann::json body;
    HttpResult error;
    if (!readJson(req, body, error)) {
      writeResult(res, error);
      return;
    }
    if (!body.is_object()) {
      writeResult(res, httpError(400, "BAD_REQUEST", "报文必须是 JSON 对象"));
      return;
    }
    BarcodeConfig config = barcode.config();
    if (body.contains("enabled")) {
      if (!body["enabled"].is_boolean()) {
        writeResult(res, httpError(400, "BARCODE_ENABLED_INVALID", "enabled 必须是布尔值"));
        return;
      }
      config.enabled = body["enabled"].get<bool>();
    }
    if (body.contains("device")) {
      if (!body["device"].is_string()) {
        writeResult(res, httpError(400, "BARCODE_DEVICE_INVALID", "device 必须是字符串"));
        return;
      }
      config.device = body["device"].get<std::string>();
    }
    if (body.contains("suffix")) {
      if (!body["suffix"].is_string()) {
        writeResult(res, httpError(400, "BARCODE_SUFFIX_INVALID", "suffix 必须是 enter、tab 或 none"));
        return;
      }
      config.suffix = body["suffix"].get<std::string>();
    }
    if (body.contains("minLength")) {
      if (!body["minLength"].is_number_integer()) {
        writeResult(res, httpError(400, "BARCODE_MIN_LENGTH_RANGE", "minLength 必须是 1 到 64"));
        return;
      }
      long long value = body["minLength"].get<long long>();
      if (value < 1 || value > 64) {
        writeResult(res, httpError(400, "BARCODE_MIN_LENGTH_RANGE", "minLength 必须是 1 到 64"));
        return;
      }
      config.minLength = static_cast<int>(value);
    }
    if (body.contains("maxLength")) {
      if (!body["maxLength"].is_number_integer()) {
        writeResult(res, httpError(400, "BARCODE_MAX_LENGTH_RANGE", "maxLength 必须是 1 到 512"));
        return;
      }
      long long value = body["maxLength"].get<long long>();
      if (value < 1 || value > 512) {
        writeResult(res, httpError(400, "BARCODE_MAX_LENGTH_RANGE", "maxLength 必须是 1 到 512"));
        return;
      }
      config.maxLength = static_cast<int>(value);
    }
    std::string code;
    std::string message;
    if (!barcode.applySettings(config, code, message)) {
      writeResult(res, httpError(400, code, message));
      return;
    }
    HttpResult result;
    result.body = barcode.statusJson();
    writeResult(res, result);
  });

  server.Post("/api/measurement/barcode/refresh", [&barcode](const httplib::Request&, httplib::Response& res) {
    barcode.refresh();
    HttpResult result;
    result.body = barcode.statusJson();
    writeResult(res, result);
  });

  server.Get("/api/measurement/cmm", [&cmm](const httplib::Request&, httplib::Response& res) {
    HttpResult result;
    result.body = cmm.statusJson();
    writeResult(res, result);
  });

  server.Put("/api/measurement/cmm/config", [&cmm](const httplib::Request& req, httplib::Response& res) {
    nlohmann::json body;
    HttpResult error;
    if (!readJson(req, body, error)) {
      writeResult(res, error);
      return;
    }
    if (!body.is_object()) {
      writeResult(res, httpError(400, "BAD_REQUEST", "报文必须是 JSON 对象"));
      return;
    }
    CmmConfig config = cmm.config();
    if (body.contains("enabled")) {
      if (!body["enabled"].is_boolean()) {
        writeResult(res, httpError(400, "CMM_ENABLED_INVALID", "enabled 必须是布尔值"));
        return;
      }
      config.enabled = body["enabled"].get<bool>();
    }
    if (body.contains("transport")) {
      if (!body["transport"].is_string()) {
        writeResult(res, httpError(400, "CMM_TRANSPORT_INVALID", "transport 必须是 tcp-server、tcp-client、serial 或 file"));
        return;
      }
      config.transport = body["transport"].get<std::string>();
    }
    if (body.contains("host")) {
      if (!body["host"].is_string()) {
        writeResult(res, httpError(400, "CMM_HOST_REQUIRED", "host 必须是字符串"));
        return;
      }
      config.host = body["host"].get<std::string>();
    }
    if (body.contains("port")) {
      if (!body["port"].is_number_integer()) {
        writeResult(res, httpError(400, "CMM_PORT_RANGE", "端口必须是 1 到 65535 的整数"));
        return;
      }
      config.port = body["port"].get<int>();
    }
    if (body.contains("serialPort")) {
      if (!body["serialPort"].is_string()) {
        writeResult(res, httpError(400, "CMM_SERIAL_REQUIRED", "serialPort 必须是字符串"));
        return;
      }
      config.serialPort = body["serialPort"].get<std::string>();
    }
    if (body.contains("baud")) {
      if (!body["baud"].is_number_integer()) {
        writeResult(res, httpError(400, "CMM_BAUD_RANGE", "波特率必须是 1200 到 115200"));
        return;
      }
      config.baud = body["baud"].get<int>();
    }
    if (body.contains("format")) {
      if (!body["format"].is_string()) {
        writeResult(res, httpError(400, "CMM_FORMAT_INVALID", "format 必须是 keyvalue、csv 或 json"));
        return;
      }
      config.format = body["format"].get<std::string>();
    }
    if (body.contains("mapping")) {
      if (!body["mapping"].is_string()) {
        writeResult(res, httpError(400, "CMM_MAPPING_INVALID", "mapping 必须是字符串"));
        return;
      }
      config.mapping = body["mapping"].get<std::string>();
    }
    if (body.contains("csvHeader")) {
      if (!body["csvHeader"].is_boolean()) {
        writeResult(res, httpError(400, "CMM_FORMAT_INVALID", "csvHeader 必须是布尔值"));
        return;
      }
      config.csvHeader = body["csvHeader"].get<bool>();
    }
    if (body.contains("scale")) {
      if (!body["scale"].is_number()) {
        writeResult(res, httpError(400, "CMM_SCALE_RANGE", "单位换算系数必须是数字"));
        return;
      }
      config.scale = body["scale"].get<double>();
    }
    if (body.contains("trigger")) {
      if (!body["trigger"].is_string()) {
        writeResult(res, httpError(400, "BAD_REQUEST", "trigger 必须是字符串"));
        return;
      }
      config.trigger = body["trigger"].get<std::string>();
    }
    if (body.contains("autoAttach")) {
      if (!body["autoAttach"].is_boolean()) {
        writeResult(res, httpError(400, "BAD_REQUEST", "autoAttach 必须是布尔值"));
        return;
      }
      config.autoAttach = body["autoAttach"].get<bool>();
    }
    if (body.contains("filePath")) {
      if (!body["filePath"].is_string()) {
        writeResult(res, httpError(400, "CMM_FILE_REQUIRED", "filePath 必须是字符串"));
        return;
      }
      config.filePath = body["filePath"].get<std::string>();
    }
    std::string code;
    std::string message;
    if (!cmm.applySettings(config, code, message)) {
      writeResult(res, httpError(400, code, message));
      return;
    }
    HttpResult result;
    result.body = cmm.statusJson();
    writeResult(res, result);
  });

  server.Post("/api/measurement/cmm/refresh", [&cmm](const httplib::Request&, httplib::Response& res) {
    cmm.refresh();
    HttpResult result;
    result.body = cmm.statusJson();
    writeResult(res, result);
  });

  server.Get("/api/measurement/deflection", [&deflection](const httplib::Request&, httplib::Response& res) {
    HttpResult result;
    result.body = deflection.statusJson();
    writeResult(res, result);
  });

  server.Put("/api/measurement/deflection/config", [&deflection](const httplib::Request& req,
                                                                httplib::Response& res) {
    nlohmann::json body;
    HttpResult error;
    if (!readJson(req, body, error)) {
      writeResult(res, error);
      return;
    }
    if (!body.is_object()) {
      writeResult(res, httpError(400, "BAD_REQUEST", "报文必须是 JSON 对象"));
      return;
    }
    DeflectionConfig config = deflection.config();
    auto reject = [&res](const char* code, const char* message) {
      writeResult(res, httpError(400, code, message));
    };
    if (body.contains("enabled")) {
      if (!body["enabled"].is_boolean()) {
        reject("DEFLECTION_ENABLED_INVALID", "enabled 必须是布尔值");
        return;
      }
      config.enabled = body["enabled"].get<bool>();
    }
    if (body.contains("host")) {
      if (!body["host"].is_string()) {
        reject("DEFLECTION_HOST_REQUIRED", "host 必须是字符串");
        return;
      }
      config.host = body["host"].get<std::string>();
    }
    if (body.contains("port")) {
      if (!body["port"].is_number_integer()) {
        reject("DEFLECTION_PORT_RANGE", "端口必须是 1 到 65535 的整数");
        return;
      }
      config.port = body["port"].get<int>();
    }
    if (body.contains("unitId")) {
      if (!body["unitId"].is_number_integer()) {
        reject("DEFLECTION_UNIT_RANGE", "从站地址必须是 1 到 247");
        return;
      }
      config.unitId = body["unitId"].get<int>();
    }
    if (body.contains("source")) {
      if (!body["source"].is_string()) {
        reject("DEFLECTION_SOURCE_INVALID", "读取内容必须是 history 或 current");
        return;
      }
      config.source = body["source"].get<std::string>();
    }
    if (body.contains("historyIndex")) {
      if (!body["historyIndex"].is_number_integer()) {
        reject("DEFLECTION_INDEX_RANGE", "历史序号必须是 1 到 20");
        return;
      }
      config.historyIndex = body["historyIndex"].get<int>();
    }
    if (body.contains("pointIndex")) {
      if (!body["pointIndex"].is_number_integer()) {
        reject("DEFLECTION_POINT_RANGE", "测点必须是 0（全部）到 7");
        return;
      }
      config.pointIndex = body["pointIndex"].get<int>();
    }
    if (body.contains("spanMm")) {
      if (!body["spanMm"].is_number()) {
        reject("DEFLECTION_SPAN_RANGE", "测量跨距必须是 0 到 100000 mm");
        return;
      }
      config.spanMm = body["spanMm"].get<double>();
    }
    if (body.contains("pollMs")) {
      if (!body["pollMs"].is_number_integer()) {
        reject("DEFLECTION_POLL_RANGE", "轮询间隔必须是 200 到 60000 毫秒");
        return;
      }
      config.pollMs = body["pollMs"].get<int>();
    }
    if (body.contains("timeoutMs")) {
      if (!body["timeoutMs"].is_number_integer()) {
        reject("DEFLECTION_TIMEOUT_RANGE", "应答超时必须是 200 到 10000 毫秒");
        return;
      }
      config.timeoutMs = body["timeoutMs"].get<int>();
    }
    if (body.contains("autoAttach")) {
      if (!body["autoAttach"].is_boolean()) {
        reject("DEFLECTION_AUTOATTACH_INVALID", "autoAttach 必须是布尔值");
        return;
      }
      config.autoAttach = body["autoAttach"].get<bool>();
    }
    std::string code;
    std::string message;
    if (!deflection.applySettings(config, code, message)) {
      writeResult(res, httpError(400, code, message));
      return;
    }
    HttpResult result;
    result.body = deflection.statusJson();
    writeResult(res, result);
  });

  server.Post("/api/measurement/deflection/refresh", [&deflection](const httplib::Request&, httplib::Response& res) {
    deflection.refresh();
    HttpResult result;
    result.body = deflection.statusJson();
    writeResult(res, result);
  });

  server.Post("/api/measurement/deflection/read", [&deflection](const httplib::Request&, httplib::Response& res) {
    std::string code;
    std::string message;
    if (!deflection.readNow(code, message)) {
      writeResult(res, httpError(400, code, message));
      return;
    }
    HttpResult result;
    result.body = deflection.statusJson();
    result.body["message"] = message;
    writeResult(res, result);
  });


  server.Get("/api/measurement/logs", [&logs](const httplib::Request& req, httplib::Response& res) {
    int limit = 100;
    if (req.has_param("limit")) {
      if (!parseLimit(req.get_param_value("limit"), limit)) {
        writeResult(res, httpError(400, "LIMIT_OUT_OF_RANGE", "limit 必须是 1 到 1000 的整数"));
        return;
      }
    }
    HttpResult result;
    result.body = logs.query(limit);
    writeResult(res, result);
  });

  if (autotest) {
    server.Post("/api/measurement/test/collect", [&tasks](const httplib::Request& req, httplib::Response& res) {
      nlohmann::json body;
      HttpResult error;
      if (!readJson(req, body, error)) {
        writeResult(res, error);
        return;
      }
      writeResult(res, tasks.testCollect(body));
    });
    server.Post("/api/measurement/test/retest", [&tasks](const httplib::Request& req, httplib::Response& res) {
      nlohmann::json body;
      HttpResult error;
      if (!readJson(req, body, error)) {
        writeResult(res, error);
        return;
      }
      writeResult(res, tasks.testRetest(body));
    });
    server.Post("/api/measurement/test/clear", [&tasks](const httplib::Request& req, httplib::Response& res) {
      nlohmann::json body;
      HttpResult error;
      if (!readJson(req, body, error)) {
        writeResult(res, error);
        return;
      }
      writeResult(res, tasks.testClear(body));
    });
    server.Post("/api/measurement/test/submit", [&tasks](const httplib::Request& req, httplib::Response& res) {
      nlohmann::json body;
      HttpResult error;
      if (!readJson(req, body, error)) {
        writeResult(res, error);
        return;
      }
      writeResult(res, tasks.testSubmit(body));
    });
    server.Get("/api/measurement/test/task", [&tasks](const httplib::Request& req, httplib::Response& res) {
      writeResult(res, tasks.testGet(req.get_param_value("taskId")));
    });
    server.Post("/api/measurement/test/endoscope/event", [&endoscope](const httplib::Request& req, httplib::Response& res) {
      nlohmann::json body;
      HttpResult error;
      if (!readJson(req, body, error)) {
        writeResult(res, error);
        return;
      }
      writeResult(res, endoscope.injectTestEvent(body));
    });
    server.Post("/api/measurement/test/barcode/scan", [&barcode](const httplib::Request& req, httplib::Response& res) {
      nlohmann::json body;
      HttpResult error;
      if (!readJson(req, body, error)) {
        writeResult(res, error);
        return;
      }
      if (!body.is_object() || !body.contains("text") || !body["text"].is_string() ||
          body["text"].get<std::string>().empty()) {
        writeResult(res, httpError(400, "BARCODE_SCAN_INVALID", "需要非空的 text"));
        return;
      }
      std::string message;
      if (!barcode.injectScan(body["text"].get<std::string>(), message)) {
        writeResult(res, httpError(400, "BARCODE_SCAN_INVALID", message));
        return;
      }
      HttpResult result;
      result.body = barcode.statusJson();
      result.body["scanned"] = true;
      writeResult(res, result);
    });
    server.Post("/api/measurement/test/task/bool", [&tasks](const httplib::Request& req, httplib::Response& res) {
      nlohmann::json body;
      HttpResult error;
      if (!readJson(req, body, error)) {
        writeResult(res, error);
        return;
      }
      if (!body.is_object() || !body.contains("taskId") || !body["taskId"].is_string() ||
          !body.contains("code") || !body["code"].is_string() ||
          !body.contains("value") || !body["value"].is_boolean()) {
        writeResult(res, httpError(400, "BAD_REQUEST", "需要 taskId、code 和布尔 value"));
        return;
      }
      std::string message;
      std::string taskId = body["taskId"].get<std::string>();
      std::string code = body["code"].get<std::string>();
      bool value = body["value"].get<bool>();
      if (!tasks.setTaskBool(taskId, code, value, message)) {
        writeResult(res, httpError(400, "TASK_VALUE_INVALID", message));
        return;
      }
      HttpResult result;
      result.body = {{"taskId", taskId}, {"code", code}, {"value", value}, {"message", message}};
      writeResult(res, result);
    });
    server.Post("/api/measurement/test/cmm/frame", [&cmm](const httplib::Request& req, httplib::Response& res) {      nlohmann::json body;
      HttpResult error;
      if (!readJson(req, body, error)) {
        writeResult(res, error);
        return;
      }
      if (!body.is_object() || !body.contains("line") || !body["line"].is_string() ||
          body["line"].get<std::string>().empty()) {
        writeResult(res, httpError(400, "CMM_FRAME_INVALID", "需要非空的 line"));
        return;
      }
      std::string code;
      std::string message;
      bool ok = cmm.injectLine(body["line"].get<std::string>(), code, message);
      if (!ok) {
        writeResult(res, httpError(400, code, message));
        return;
      }
      HttpResult result;
      result.body = cmm.statusJson();
      result.body["injected"] = true;
      result.body["message"] = message;
      writeResult(res, result);
    });
    server.Post("/api/measurement/test/deflection/registers", [&deflection](const httplib::Request& req,
                                                                           httplib::Response& res) {
      nlohmann::json body;
      HttpResult error;
      if (!readJson(req, body, error)) {
        writeResult(res, error);
        return;
      }
      if (!body.is_object() || !body.contains("registers") || !body["registers"].is_array() ||
          body["registers"].empty()) {
        writeResult(res, httpError(400, "DEFLECTION_FRAME_INVALID", "需要 112 个寄存器的 registers 数组"));
        return;
      }
      std::vector<int> registers;
      registers.reserve(body["registers"].size());
      for (const auto& item : body["registers"]) {
        if (!item.is_number_integer()) {
          writeResult(res, httpError(400, "DEFLECTION_FRAME_INVALID", "寄存器值必须是整数"));
          return;
        }
        registers.push_back(item.get<int>());
      }
      std::string code;
      std::string message;
      if (!deflection.injectRecord(registers, code, message)) {
        writeResult(res, httpError(400, code, message));
        return;
      }
      HttpResult result;
      result.body = deflection.statusJson();
      result.body["injected"] = true;
      result.body["message"] = message;
      writeResult(res, result);
    });
    server.Post("/api/measurement/test/deflection/simulate", [&deflection](const httplib::Request&,
                                                                          httplib::Response& res) {
      std::string code;
      std::string message;
      if (!deflection.simulateRecord(code, message)) {
        writeResult(res, httpError(400, code, message));
        return;
      }
      HttpResult result;
      result.body = deflection.statusJson();
      result.body["simulated"] = true;
      result.body["message"] = message;
      writeResult(res, result);
    });
  }

  failed_ = false;
  thread_ = std::thread([this, port] {
    if (!impl_->server.listen("0.0.0.0", port)) failed_ = true;
  });

  for (int i = 0; i < 50; ++i) {
    if (impl_->server.is_running()) return true;
    if (failed_) break;
    Sleep(100);
  }
  if (impl_->server.is_running()) return true;
  impl_->server.stop();
  if (thread_.joinable()) thread_.join();
  delete impl_;
  impl_ = nullptr;
  return false;
}

HttpServer::~HttpServer() { stop(); }

void HttpServer::stop() {
  if (!impl_) return;
  impl_->server.stop();
  if (thread_.joinable()) thread_.join();
  delete impl_;
  impl_ = nullptr;
}
