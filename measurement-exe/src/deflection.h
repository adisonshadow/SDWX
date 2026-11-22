#pragma once

#include "json.hpp"

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

// 挠度仪的一帧测量结果：采集项 code -> 数值（已换算成业务单位 mm）。
using DeflectionValues = std::map<std::string, double>;

// 把一帧结果交给任务服务。返回是否填入了当前任务，taskId/message 供状态行显示。
using DeflectionSink = std::function<bool(const DeflectionValues& values, const std::string& source,
                                          std::string& taskId, std::string& message)>;

// 厂商协议：Modbus TCP，Unit ID 1，功能码 04。
// 摘要区 256 起 32 字；当前/上一笔 288 起 112 字；历史第 n 笔基址 400+112*(n-1)，n=1 为最新。
struct DeflectionConfig {
  bool enabled = false;
  std::string host = "192.168.1.88";
  int port = 502;
  int unitId = 1;
  std::string source = "history";  // history = 最新历史记录；current = 当前/上一笔（288）
  int historyIndex = 1;            // 历史顺序，1 = 最新，1 到 20
  int pointIndex = 0;              // 0 = 全部七点取最不利；1 到 7 = 指定测点
  double spanMm = 500.0;           // 设备不提供测量跨距，用这个固定值填入任务；0 = 不填
  bool autoAttach = true;
  int pollMs = 1000;      // 轮询间隔，200 到 60000 毫秒
  int timeoutMs = 1500;   // 单次应答超时，200 到 10000 毫秒
};

// 挠度仪（Modbus TCP）采集服务。
// 按厂商 20 笔历史协议读取摘要和最新一笔 112 字记录，解析七点最大值/最小值/极差，
// 自动填入当前 deflection_gauge 任务。
class DeflectionService {
 public:
  explicit DeflectionService(std::string exeDir);
  ~DeflectionService();

  DeflectionService(const DeflectionService&) = delete;
  DeflectionService& operator=(const DeflectionService&) = delete;

  void start();
  void stop();

  void setUiNotify(std::function<void()> notify);
  void setSink(DeflectionSink sink);

  DeflectionConfig config() const;
  bool applySettings(const DeflectionConfig& config, std::string& code, std::string& message);
  void refresh();

  std::string statusText() const;
  nlohmann::json statusJson(size_t historyLimit = 60) const;
  bool hasLastValues() const;
  bool attachLast(std::string& message);

  // 自动化测试用：把一笔 112 字历史记录直接送进解析和填入流程，不经过网络。
  bool injectRecord(const std::vector<int>& registers, std::string& code, std::string& message);
  // 设置/测试窗口用：不连设备，造一笔模拟历史记录并填入当前任务。
  bool simulateRecord(std::string& code, std::string& message);

  // 测试窗口用：按界面上的参数试连并读一笔，不改变已保存的配置。
  bool probe(const std::string& host, int port, int unitId, const std::string& source, int historyIndex,
             int timeoutMs, std::string& message);
  // 立即读一笔并解析（已连接时复用现有连接，未连接时临时连一次）。
  bool readNow(std::string& code, std::string& message);
  void clearHistory();

 private:
  struct PointData {
    int index = 0;
    double maxMm = 0;
    double minMm = 0;
    double rangeMm = 0;
    uint32_t samples = 0;
    int result = 0;
  };

  struct RecordData {
    bool valid = false;
    int status = 0;         // 0 无记录，1 进行中，2 正常封存，3 异常保留
    int overallResult = 0;  // 0 未判，1 PASS，2 FAIL
    uint32_t validBits = 0;
    uint32_t timeFlags = 0;
    uint32_t recordNo = 0;
    uint32_t paramRevision = 0;
    double lowerLimit = 0;
    double upperLimit = 0;
    std::string startTime;
    std::string endTime;
    std::string product;
    std::string operatorName;
    uint32_t probeFailures = 0;
    uint32_t generation = 0;
    PointData points[7];
    int firstError = 0;
    int currentPoint = 0;
    int saturation = 0;
  };

  struct SummaryData {
    bool valid = false;
    uint32_t identifier = 0;
    uint32_t version = 0;
    uint32_t multiplier = 0;
    uint32_t wordsPerRecord = 0;
    uint32_t capacity = 0;
    uint32_t historyCount = 0;
    uint32_t generation = 0;
    uint32_t flags = 0;
    uint32_t currentError = 0;
    uint32_t historyError = 0;
    uint32_t newestRecordNo = 0;
    uint32_t oldestRecordNo = 0;
  };

  struct HistoryEntry {
    std::string time;
    std::string direction;
    std::string text;
    std::string parsed;
    bool ok = true;
  };

  void loadConfig();
  void saveConfigLocked() const;
  void startWorkerLocked();
  void stopWorkerLocked();
  void runWorker();
  void runClient();

  bool readBlock(std::uintptr_t socket, const DeflectionConfig& config, int start, int count,
                 std::vector<uint16_t>& registers, std::string& exchange, std::string& error, bool& connectionLost);
  bool readSummary(std::uintptr_t socket, const DeflectionConfig& config, SummaryData& summary, std::string& exchange,
                   std::string& error, bool& connectionLost);
  bool readRecordAt(std::uintptr_t socket, const DeflectionConfig& config, uint32_t base, std::string& exchange,
                    std::string& error, bool& connectionLost, RecordData& record);
  bool fetchRecord(std::uintptr_t socket, const DeflectionConfig& config, RecordData& record, SummaryData& summary,
                   std::string& exchange, std::string& error, bool& connectionLost);
  bool parseRecord(const std::vector<uint16_t>& registers, RecordData& record, std::string& error) const;
  bool parseSummary(const std::vector<uint16_t>& registers, SummaryData& summary, std::string& error) const;
  bool buildValuesLocked(const RecordData& record, DeflectionValues& values, std::string& parsed) const;
  bool emitRecord(const RecordData& record, const SummaryData& summary, const std::string& source,
                  const std::string& exchange, std::string& parsed, std::string& message);
  void rememberSummaryLocked(const SummaryData& summary);
  nlohmann::json recordJson(const RecordData& record) const;
  nlohmann::json summaryJson(const SummaryData& summary) const;

  void setConnection(bool connected, const std::string& endpoint, const std::string& error);
  void sleepFor(int milliseconds);
  void notifyUi();
  void appendHistory(const std::string& direction, const std::string& text, const std::string& parsed, bool ok);

  std::string exeDir_;
  mutable std::mutex mu_;
  DeflectionConfig config_;
  bool envDisabled_ = false;

  std::mutex lifecycleMu_;
  std::thread worker_;
  std::atomic<bool> workerRun_{false};
  std::mutex waitMu_;
  std::condition_variable waitCv_;

  // 同一时刻只允许一笔请求/应答，轮询和测试窗口读取不会互相插帧。
  std::mutex ioMu_;

  bool connected_ = false;
  std::string endpoint_;
  std::string localAddress_;
  std::string lastError_;
  std::string lastFrameAt_;
  std::string lastMessage_;
  std::string lastTaskId_;
  std::string lastRecordText_;
  RecordData lastRecord_;
  SummaryData lastSummary_;
  DeflectionValues lastValues_;
  bool hasLast_ = false;
  int frameCount_ = 0;
  int simulationCounter_ = 0;
  std::deque<HistoryEntry> history_;
  std::uintptr_t socket_ = 0;  // 当前连接句柄，0 表示没有连接
  uint16_t transactionId_ = 1;

  std::function<void()> notify_;
  DeflectionSink sink_;
};
