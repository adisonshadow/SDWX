#pragma once

#include <atomic>
#include <thread>

class AndonService;
class BarcodeService;
class CameraService;
class CmmService;
class DeflectionService;
class EndoscopeService;
class LogStore;
class TaskService;

class HttpServer {
 public:
  bool start(TaskService& tasks, EndoscopeService& endoscope, AndonService& andon, CameraService& camera,
             BarcodeService& barcode, CmmService& cmm, DeflectionService& deflection, LogStore& logs, bool autotest,
             int port);
  void stop();
  ~HttpServer();

 private:
  // Opaque so the header does not include httplib.
  struct Impl;
  Impl* impl_ = nullptr;
  std::thread thread_;
  std::atomic<bool> failed_{false};
};
