#pragma once

#include "http_result.h"
#include "json.hpp"

#include <atomic>
#include <condition_variable>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

struct CameraDeviceInfo {
  int index = 0;
  std::string name;
  std::string link;
};

// CCD 相机的本地配置，保存到 config.json 的 camera 对象。
struct CameraConfig {
  bool enabled = false;
  std::string device;               // 友好名；空表示用枚举到的第一个
  int width = 1280;                 // 预览分辨率
  int height = 960;
  int fps = 15;
  std::string exposureMode = "auto";  // auto | manual
  int exposure = -6;                 // 手动曝光值，UVC 的 -11..-2
  bool lockWhiteBalance = false;
  int whiteBalance = 4600;           // 2800..6500
};

struct CameraStatus {
  bool enabled = false;
  bool previewing = false;
  bool deviceConnected = false;
  std::string device;
  int width = 0;
  int height = 0;
  double fps = 0;
  bool exposureLocked = false;
  int exposureValue = 0;
  int brightness = 0;
  int whiteBalanceValue = 0;
  bool whiteBalanceSettled = false;
  std::string error;
  std::string controlError;
  std::string lastFrameAt;
  long long frameCount = 0;
  std::string captureDir;
  std::string lastCapturePath;
  std::string lastCaptureAt;
};

// CCD 相机：用 Media Foundation 打开 UVC 摄像头，后台线程持续取帧供面板预览，
// 按配置调节曝光和白平衡，并把操作员拍下的画面存成 JPEG。
class CameraService {
 public:
  using UiNotify = std::function<void()>;

  explicit CameraService(std::string exeDir);
  ~CameraService();

  CameraService(const CameraService&) = delete;
  CameraService& operator=(const CameraService&) = delete;

  void setUiNotify(UiNotify notify);

  void loadConfig();
  CameraConfig config() const;
  nlohmann::json configJson() const;
  void applySettings(const CameraConfig& config);
  void setEnabled(bool enabled);

  std::vector<CameraDeviceInfo> devices();
  std::string captureDir() const;

  CameraStatus status() const;
  std::string statusText() const;
  std::string pipeline() const;
  nlohmann::json statusJson() const;

  bool startPreview(std::string& error);
  void stopPreview();
  bool previewRunning() const;
  void requestRestart();
  // 重新自动测光，稳定后再次锁定曝光。
  void requestExposureRelock();

  // 把最近一帧交给调用方；没有新帧时返回 false。
  bool latestFrame(int& width, int& height, bool& bottomUp, std::vector<unsigned char>& bgr, long long& seq) const;

  bool captureStill(std::string& path, std::string& error);
  // 拍到指定文件（目录需已存在），用于测量任务的拍照取证。
  bool captureTo(const std::string& path, std::string& error);

  HttpResult refresh();
  HttpResult capture();

 private:
  struct Session;

  void run();
  bool openSession(Session& session, const CameraConfig& config, std::string& error);
  bool fetchFrame(Session& session, std::vector<unsigned char>& bgr, bool& bottomUp, int timeoutMs,
                  std::string& error);
  bool doCapture(Session& session, const CameraConfig& config, const std::string& wantedPath, std::string& path,
                 std::string& error);
  bool doCaptureDshow(void* session, const CameraConfig& config, const std::string& wantedPath, std::string& path,
                      std::string& error);
  void runDshowLoop(const CameraConfig& config);
  void logCamera(const std::string& line) const;
  bool captureInternal(const std::string& wantedPath, std::string& path, std::string& error);
  bool grabStandalone(const CameraConfig& config, const std::string& wantedPath, std::string& path,
                      std::string& error);
  bool applyControls(Session& session, const CameraConfig& config, std::string& error);
  void setError(const std::string& error);
  void setControlError(const std::string& error);
  void saveConfig() const;
  std::string defaultCaptureDir() const;
  static std::string captureFileName();
  static bool supportedMode(int width, int height);

  mutable std::mutex mu_;
  mutable std::mutex captureMu_;
  std::condition_variable captureCv_;
  std::string exeDir_;
  CameraConfig config_;
  CameraStatus status_;
  std::vector<CameraDeviceInfo> devices_;

  std::vector<unsigned char> frame_;
  int frameW_ = 0;
  int frameH_ = 0;
  bool frameBottomUp_ = false;
  long long frameSeq_ = 0;

  std::thread worker_;
  std::atomic<bool> running_{false};
  std::atomic<bool> restart_{false};
  std::atomic<bool> captureRequest_{false};
  std::atomic<bool> relock_{false};
  bool dshowPreferred_ = false;
  std::string pipeline_ = "未启动";
  bool capturePending_ = false;
  bool captureDone_ = false;
  bool captureOk_ = false;
  std::string capturePath_;
  std::string captureError_;
  std::string captureWantedPath_;

  UiNotify uiNotify_;
};
