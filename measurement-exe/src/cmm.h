#pragma once

#include "json.hpp"

#include <atomic>
#include <condition_variable>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>

// 三坐标测量仪的一帧测量结果：采集项 code -> 数值（已按 scale 换算成业务单位）。
using CmmValues = std::map<std::string, double>;

// 把一帧结果交给任务服务。返回是否填入了当前任务，taskId/message 供状态行显示。
using CmmSink = std::function<bool(const CmmValues& values, const std::string& source, std::string& taskId,
                                   std::string& message)>;

struct CmmConfig {
  bool enabled = false;
  // tcp-server：本程序监听端口，三坐标软件把结果发过来；
  // tcp-client：本程序连到三坐标软件或控制器；
  // serial：RS-232C / USB 转串口；
  // file：三坐标软件自动保存的结果文件（CSV/文本）。
  std::string transport = "tcp-server";
  std::string host = "192.168.1.10";
  int port = 5600;
  std::string serialPort;  // COM3
  int baud = 9600;
  std::string format = "keyvalue";  // keyvalue | csv | json
  // code=字段 的映射，多条用 ; 或 , 分开；字段是纯数字时表示第几个数值（从 1 开始）。
  std::string mapping;
  bool csvHeader = true;
  double scale = 1.0;  // 数值换算系数，µm -> mm 填 0.001
  std::string trigger;  // 连接成功后发给设备的指令，支持 \r \n \t 转义
  bool autoAttach = true;
  std::string filePath;  // file 方式监视的结果文件
};

// 三坐标仪（基恩士 XM 系列等手持式探针三坐标）采集服务。
// 按行接收测量结果，解析成采集项数值后自动填入当前的 handheld_cmm 任务。
class CmmService {
 public:
  explicit CmmService(std::string exeDir);
  ~CmmService();

  CmmService(const CmmService&) = delete;
  CmmService& operator=(const CmmService&) = delete;

  void start();
  void stop();

  void setUiNotify(std::function<void()> notify);
  void setSink(CmmSink sink);

  CmmConfig config() const;
  bool applySettings(const CmmConfig& config, std::string& code, std::string& message);
  void refresh();

  std::string statusText() const;
  nlohmann::json statusJson() const;
  bool hasLastValues() const;
  bool attachLast(std::string& message);
  // 自动化测试用：把一段原始报文直接送进解析和填入流程，不经过传输层。
  bool injectLine(const std::string& line, std::string& code, std::string& message);

 private:
  void loadConfig();
  void saveConfigLocked() const;
  void startWorkerLocked();
  void stopWorkerLocked();
  void runWorker();
  void runTcpServer(const CmmConfig& config);
  void runTcpClient(const CmmConfig& config);
  void runSerial(const CmmConfig& config);
  void runFile(const CmmConfig& config);

  bool processLine(const std::string& line, std::string& message, std::string& taskId);
  CmmValues parseLocked(const std::string& line);
  void setConnection(bool connected, const std::string& endpoint, const std::string& error);
  void sleepFor(int milliseconds);
  void notifyUi();

  std::string exeDir_;
  mutable std::mutex mu_;
  CmmConfig config_;
  bool envDisabled_ = false;

  std::mutex lifecycleMu_;
  std::thread worker_;
  std::atomic<bool> workerRun_{false};
  std::mutex waitMu_;
  std::condition_variable waitCv_;

  bool connected_ = false;
  std::string endpoint_;
  std::string lastError_;
  std::string lastRaw_;
  std::string lastFrameAt_;
  std::string lastMessage_;
  std::string lastTaskId_;
  CmmValues lastValues_;
  bool hasLast_ = false;
  int frameCount_ = 0;
  std::string csvHeader_;
  bool headerLine_ = false;

  std::function<void()> notify_;
  CmmSink sink_;
};
