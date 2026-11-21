#pragma once

#include "json.hpp"

#include <windows.h>

#include <functional>
#include <mutex>
#include <string>
#include <vector>

struct BarcodeDeviceInfo {
  std::string id;    // VID_34EB&PID_1502，用于记住选中的设备
  std::string name;  // HID 产品名，如 HIDKeyboard
  std::string path;  // Raw Input 设备路径
  bool selected = false;
};

struct BarcodeConfig {
  bool enabled = true;
  std::string device;           // 为空时自动选择唯一的 USB HID 键盘
  std::string suffix = "enter";  // enter | tab | none
  int minLength = 1;
  int maxLength = 128;
};

// 条码扫描枪按 USB HID 键盘接入，这里用 Raw Input 只收指定键盘的按键，
// 拼成条码后交给 TaskService 自动写入条码采集任务。
class BarcodeService {
 public:
  explicit BarcodeService(std::string exeDir);
  ~BarcodeService();

  void start();
  void stop();

  void setUiNotify(std::function<void()> notify);
  void setScanSink(std::function<bool(const std::string& code, std::string& message)> sink);

  BarcodeConfig config() const;
  bool applySettings(const BarcodeConfig& config, std::string& code, std::string& message);
  void refresh();
  std::vector<BarcodeDeviceInfo> devices() const;

  std::string statusText() const;
  std::string lastCode() const;
  nlohmann::json statusJson() const;

  // 自动化测试用：把一段文本当成一次完整扫描，不经过键盘钩子。
  bool injectScan(const std::string& text, std::string& message);

 private:
  static LRESULT CALLBACK windowProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
  LRESULT handleMessage(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
  void handleRawInput(LPARAM lParam);
  void handleKey(WORD vkey, WORD scanCode, bool down);
  void pollIdle();
  void finishScan(const std::string& code);
  void completeScan(std::string code);
  void notifyUi();

  void loadConfig();
  void saveConfigLocked() const;
  void refreshDevicesLocked();
  void rebuildSelectionLocked();
  std::string selectedNameLocked() const;

  std::string exeDir_;
  bool envDisabled_ = false;
  bool allowInjected_ = false;
  mutable std::mutex mu_;

  BarcodeConfig config_;
  std::vector<BarcodeDeviceInfo> devices_;
  std::wstring selectedPath_;
  std::string selectedId_;

  HWND hwnd_ = nullptr;
  bool listening_ = false;
  std::string listenError_;
  bool idleTimer_ = false;

  std::string buffer_;
  bool overflow_ = false;
  bool shift_ = false;
  ULONGLONG lastKeyTick_ = 0;

  std::string lastCode_;
  std::string lastAt_;
  std::string lastMessage_;
  int scanCount_ = 0;

  std::function<void()> notify_;
  std::function<bool(const std::string&, std::string&)> sink_;
};
