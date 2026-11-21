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

// 挠度仪的一帧测量结果：采集项 code -> 数值（已按 scale 换算成业务单位）。
using DeflectionValues = std::map<std::string, double>;

// 把一帧结果交给任务服务。返回是否填入了当前任务，taskId/message 供状态行显示。
using DeflectionSink = std::function<bool(const DeflectionValues& values, const std::string& source,
                                          std::string& taskId, std::string& message)>;

// 挠度测量工装用网线接入，协议是 Modbus TCP：本机作为客户端，定时读仪表的寄存器。
struct DeflectionConfig {
  bool enabled = false;
  std::string host = "192.168.1.100";
  int port = 502;
  int unitId = 1;                 // 从站地址 / 单元标识
  int function = 3;               // 3 = 读保持寄存器，4 = 读输入寄存器
  int startRegister = 0;          // 起始寄存器地址，按仪表手册填写
  int registerCount = 10;         // 每次读取的寄存器数量，1 到 125
  std::string dataType = "float32";  // int16 | uint16 | int32 | uint32 | float32
  std::string byteOrder = "ABCD";    // 32 位的字节序：ABCD | CDAB | BADC | DCBA
  // code=寄存器偏移[:类型]，多条用 ; 或 , 分开；偏移相对起始寄存器，类型省略时用 dataType。
  std::string mapping;
  double scale = 1.0;  // 数值换算系数，仪表返回 µm 时填 0.001
  int pollMs = 500;    // 轮询间隔，100 到 60000 毫秒
  int timeoutMs = 1000;  // 单次应答超时，200 到 10000 毫秒
  bool autoAttach = true;
};

// 挠度仪（Modbus TCP）采集服务。
// 定时读寄存器，按字段映射解析成测量跨距、挠度、残余挠度，自动填入当前 deflection_gauge 任务。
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

  // 自动化测试用：直接把一帧寄存器值送进解析和填入流程，不经过网络。
  bool injectRegisters(const std::vector<int>& registers, std::string& code, std::string& message);

  // 测试窗口用：按界面上的参数试连并读一次，不改变已保存的配置。
  bool probe(const std::string& host, int port, int unitId, int function, int startRegister, int registerCount,
             int timeoutMs, std::string& message);
  // 立即读一次并解析（已连接时复用现有连接，未连接时临时连一次）。
  bool readNow(std::string& code, std::string& message);
  void clearHistory();

  // 字段映射的一条：采集项 code、相对起始寄存器的偏移、数据类型。
  struct MappingEntry {
    std::string code;
    int offset = 0;
    std::string type;
  };

 private:
  struct HistoryEntry {
    std::string time;
    std::string direction;  // tx / rx / info / err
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

  bool readFrame(std::uintptr_t socket, const DeflectionConfig& config, std::vector<uint16_t>& registers,
                 std::string& txHex, std::string& rxHex, std::string& error, bool& connectionLost);
  bool handleFrame(const std::vector<uint16_t>& registers, const std::string& source, std::string& parsed,
                   std::string& message);
  bool parseRegistersLocked(const std::vector<uint16_t>& registers, DeflectionValues& values,
                            std::string& parsed) const;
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
  std::string lastRaw_;
  std::string lastRegisterText_;
  std::string lastFrameAt_;
  std::string lastMessage_;
  std::string lastTaskId_;
  std::vector<uint16_t> lastRegisters_;
  DeflectionValues lastValues_;
  bool hasLast_ = false;
  int frameCount_ = 0;
  std::deque<HistoryEntry> history_;
  std::uintptr_t socket_ = 0;  // 当前连接句柄，0 表示没有连接
  uint16_t transactionId_ = 1;

  std::function<void()> notify_;
  DeflectionSink sink_;
};
