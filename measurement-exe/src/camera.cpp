#include "camera.h"

#include "camera_dshow.h"
#include "util.h"

#include <windows.h>
#include <winternl.h>
#include <dshow.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <ocidl.h>
#include <wincodec.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <vector>

namespace {

// MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING 只在 Windows 8 以上的头文件里开放，
// 程序要兼容 Windows 7，所以自己定义；老系统会忽略这个属性。
const GUID kEnableAdvancedVideoProcessing = {0x0f81da2c,
                                             0xb537,
                                             0x4672,
                                             {0xa8, 0xb2, 0xa6, 0x81, 0xb1, 0x73, 0x07, 0xa3}};

bool runningOnWindows7OrOlder() {
  HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
  if (!ntdll) return true;
  using RtlGetVersionFn = LONG(WINAPI*)(PRTL_OSVERSIONINFOW);
  auto fn = reinterpret_cast<RtlGetVersionFn>(GetProcAddress(ntdll, "RtlGetVersion"));
  if (!fn) return true;
  RTL_OSVERSIONINFOW info{};
  info.dwOSVersionInfoSize = sizeof(info);
  if (fn(&info) != 0) return true;
  return info.dwMajorVersion < 6 || (info.dwMajorVersion == 6 && info.dwMinorVersion <= 1);
}

bool forceDshowMode() {
  const char* env = std::getenv("MEASUREMENT_CAMERA_DSHOW");
  return env && std::string(env) == "1";
}

bool forceMfMode() {
  const char* env = std::getenv("MEASUREMENT_CAMERA_MF");
  return env && std::string(env) == "1";
}

std::string hrText(const char* prefix, HRESULT hr) {  char buffer[64];
  std::snprintf(buffer, sizeof(buffer), " (0x%08lX)", static_cast<unsigned long>(hr));
  return std::string(prefix) + buffer;
}

std::string lowerCopy(std::string text) {
  for (char& ch : text) {
    if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
  }
  return text;
}

void ensureDirectoryTree(const std::string& path) {
  if (path.empty()) return;
  std::wstring wide = utf8ToWide(path);
  for (size_t i = 0; i < wide.size(); ++i) {
    if (wide[i] != L'\\' && wide[i] != L'/') continue;
    std::wstring part = wide.substr(0, i);
    if (part.size() > 2) CreateDirectoryW(part.c_str(), nullptr);
  }
  CreateDirectoryW(wide.c_str(), nullptr);
}

bool enumerateDevices(std::vector<CameraDeviceInfo>& out, std::string& error) {
  out.clear();
  IMFAttributes* attrs = nullptr;
  HRESULT hr = MFCreateAttributes(&attrs, 1);
  if (FAILED(hr) || !attrs) {
    error = hrText("无法创建 Media Foundation 属性", hr);
    return false;
  }
  attrs->SetGUID(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE, MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID);
  IMFActivate** devices = nullptr;
  UINT32 count = 0;
  hr = MFEnumDeviceSources(attrs, &devices, &count);
  attrs->Release();
  if (FAILED(hr)) {
    error = hrText("枚举摄像头失败", hr);
    return false;
  }
  for (UINT32 i = 0; i < count; ++i) {
    CameraDeviceInfo info;
    info.index = static_cast<int>(i);
    WCHAR* name = nullptr;
    UINT32 nameLength = 0;
    if (SUCCEEDED(devices[i]->GetAllocatedString(MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME, &name, &nameLength)) && name) {
      info.name = wideToUtf8(name);
      CoTaskMemFree(name);
    }
    WCHAR* link = nullptr;
    UINT32 linkLength = 0;
    if (SUCCEEDED(devices[i]->GetAllocatedString(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK, &link,
                                                 &linkLength)) &&
        link) {
      info.link = wideToUtf8(link);
      CoTaskMemFree(link);
    }
    if (info.name.empty()) info.name = "摄像头 " + std::to_string(i + 1);
    out.push_back(std::move(info));
    devices[i]->Release();
  }
  CoTaskMemFree(devices);
  return true;
}

int findDeviceIndex(const std::vector<CameraDeviceInfo>& devices, const std::string& wanted) {
  if (devices.empty()) return -1;
  if (wanted.empty()) return 0;
  std::string target = lowerCopy(wanted);
  for (size_t i = 0; i < devices.size(); ++i) {
    if (lowerCopy(devices[i].name) == target) return static_cast<int>(i);
  }
  for (size_t i = 0; i < devices.size(); ++i) {
    if (lowerCopy(devices[i].name).find(target) != std::string::npos) return static_cast<int>(i);
  }
  return 0;
}

bool activateDevice(IMFActivate* activate, IMFMediaSource** source, std::string& error) {
  HRESULT hr = E_FAIL;
  // UVC 设备刚被上一个会话释放时，重新打开可能短暂返回失败，重试几次。
  for (int attempt = 0; attempt < 3; ++attempt) {
    hr = activate->ActivateObject(IID_PPV_ARGS(source));
    if (SUCCEEDED(hr) && *source) return true;
    *source = nullptr;
    if (attempt < 2) Sleep(250);
  }
  error = hrText("无法打开相机，可能被其他程序占用", hr);
  return false;
}

// 只支持 MJPG 的相机（例如 Windows 7 上没有 MJPG→RGB 转换组件时）直接取原始 MJPG 帧，
// 由程序自己用 WIC 解码成 BGR，避免依赖系统的视频处理 MFT。
bool decodeJpegToBgr(const BYTE* data, DWORD size, UINT32& width, UINT32& height,
                     std::vector<unsigned char>& bgr, std::string& error) {
  IWICImagingFactory* factory = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory));
  if (FAILED(hr) || !factory) {
    error = hrText("无法初始化图像解码器", hr);
    return false;
  }
  bool ok = false;
  IWICStream* stream = nullptr;
  IWICBitmapDecoder* decoder = nullptr;
  IWICBitmapFrameDecode* frame = nullptr;
  IWICFormatConverter* converter = nullptr;
  do {
    if (FAILED(factory->CreateStream(&stream)) || !stream) break;
    if (FAILED(stream->InitializeFromMemory(const_cast<BYTE*>(data), size))) break;
    if (FAILED(factory->CreateDecoderFromStream(stream, nullptr, WICDecodeMetadataCacheOnDemand, &decoder)) || !decoder) {
      break;
    }
    if (FAILED(decoder->GetFrame(0, &frame)) || !frame) break;
    UINT w = 0;
    UINT h = 0;
    if (FAILED(frame->GetSize(&w, &h)) || !w || !h) break;
    if (FAILED(factory->CreateFormatConverter(&converter)) || !converter) break;
    if (FAILED(converter->Initialize(frame, GUID_WICPixelFormat24bppBGR, WICBitmapDitherTypeNone, nullptr, 0.0,
                                     WICBitmapPaletteTypeCustom))) {
      break;
    }
    bgr.resize(static_cast<size_t>(w) * h * 3);
    const UINT stride = w * 3;
    if (FAILED(converter->CopyPixels(nullptr, stride, static_cast<UINT>(bgr.size()), bgr.data()))) break;
    width = w;
    height = h;
    ok = true;
  } while (false);
  if (converter) converter->Release();
  if (frame) frame->Release();
  if (decoder) decoder->Release();
  if (stream) stream->Release();
  factory->Release();
  if (!ok) error = "MJPG 解码失败";
  return ok;
}

bool setReaderType(IMFSourceReader* reader, UINT32 wantW, UINT32 wantH, UINT32& outW, UINT32& outH, UINT32& bpp,
                   bool& bottomUp, bool& encoded, std::string& error) {
  encoded = false;
  bool forceMjpeg = false;
  if (const char* env = std::getenv("MEASUREMENT_CAMERA_MJPEG")) forceMjpeg = std::string(env) == "1";
  const GUID formats[3] = {MFVideoFormat_RGB24, MFVideoFormat_RGB32, MFVideoFormat_MJPG};
  const int formatCount = forceMjpeg ? 1 : 3;
  HRESULT lastHr = E_FAIL;
  for (int index = 0; index < formatCount; ++index) {
    const GUID& format = formats[forceMjpeg ? 2 : index];
    IMFMediaType* type = nullptr;
    if (FAILED(MFCreateMediaType(&type)) || !type) {
      error = "无法创建视频媒体类型";
      return false;
    }
    type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    type->SetGUID(MF_MT_SUBTYPE, format);
    type->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    type->SetUINT32(MF_MT_ALL_SAMPLES_INDEPENDENT, TRUE);
    if (wantW && wantH) MFSetAttributeSize(type, MF_MT_FRAME_SIZE, wantW, wantH);
    HRESULT hr = reader->SetCurrentMediaType(static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM), nullptr, type);
    type->Release();
    if (FAILED(hr)) {
      lastHr = hr;
      continue;
    }

    IMFMediaType* current = nullptr;
    reader->GetCurrentMediaType(static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM), &current);
    UINT32 width = 0;
    UINT32 height = 0;
    GUID got = GUID_NULL;
    UINT32 strideRaw = 0;
    if (current) {
      MFGetAttributeSize(current, MF_MT_FRAME_SIZE, &width, &height);
      current->GetGUID(MF_MT_SUBTYPE, &got);
      current->GetUINT32(MF_MT_DEFAULT_STRIDE, &strideRaw);
      current->Release();
    }
    if (!width || !height) {
      error = "相机没有返回有效分辨率";
      return false;
    }
    outW = width;
    outH = height;
    const bool mjpg = IsEqualGUID(got, MFVideoFormat_MJPG);
    encoded = mjpg;
    bpp = mjpg ? 0 : (IsEqualGUID(got, MFVideoFormat_RGB24) ? 3 : 4);
    bottomUp = !mjpg && static_cast<LONG>(strideRaw) <= 0;
    return true;
  }
  error = hrText("相机没有可用的 RGB 或 MJPG 输出格式", lastHr);
  return false;
}

bool readLargestSize(IMFMediaSource* source, UINT32& width, UINT32& height) {
  width = 0;
  height = 0;
  IMFPresentationDescriptor* descriptor = nullptr;
  if (FAILED(source->CreatePresentationDescriptor(&descriptor)) || !descriptor) return false;
  DWORD streams = 0;
  descriptor->GetStreamDescriptorCount(&streams);
  unsigned long long best = 0;
  for (DWORD i = 0; i < streams; ++i) {
    BOOL selected = FALSE;
    IMFStreamDescriptor* stream = nullptr;
    if (FAILED(descriptor->GetStreamDescriptorByIndex(i, &selected, &stream)) || !stream) continue;
    IMFMediaTypeHandler* handler = nullptr;
    if (SUCCEEDED(stream->GetMediaTypeHandler(&handler)) && handler) {
      DWORD types = 0;
      handler->GetMediaTypeCount(&types);
      for (DWORD t = 0; t < types; ++t) {
        IMFMediaType* type = nullptr;
        if (FAILED(handler->GetMediaTypeByIndex(t, &type)) || !type) continue;
        UINT32 w = 0;
        UINT32 h = 0;
        if (SUCCEEDED(MFGetAttributeSize(type, MF_MT_FRAME_SIZE, &w, &h)) && w && h) {
          unsigned long long area = static_cast<unsigned long long>(w) * h;
          if (area > best) {
            best = area;
            width = w;
            height = h;
          }
        }
        type->Release();
      }
      handler->Release();
    }
    stream->Release();
  }
  descriptor->Release();
  return width != 0 && height != 0;
}

bool encodeJpeg(const std::string& path, UINT32 width, UINT32 height, const std::vector<unsigned char>& bgr,
                std::string& error) {
  IWICImagingFactory* factory = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory));
  if (FAILED(hr) || !factory) {
    error = hrText("无法初始化图像编码器", hr);
    return false;
  }
  bool ok = false;
  IWICStream* stream = nullptr;
  IWICBitmapEncoder* encoder = nullptr;
  IWICBitmapFrameEncode* frame = nullptr;
  IPropertyBag2* options = nullptr;
  do {
    if (FAILED(factory->CreateStream(&stream)) || !stream) break;
    std::wstring widePath = utf8ToWide(path);
    if (FAILED(stream->InitializeFromFilename(widePath.c_str(), GENERIC_WRITE))) break;
    if (FAILED(factory->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, &encoder)) || !encoder) break;
    if (FAILED(encoder->Initialize(stream, WICBitmapEncoderNoCache))) break;
    if (FAILED(encoder->CreateNewFrame(&frame, &options)) || !frame) break;
    if (options) {
      PROPBAG2 option{};
      option.pstrName = const_cast<LPOLESTR>(L"ImageQuality");
      VARIANT value{};
      value.vt = VT_R4;
      value.fltVal = 0.92f;
      options->Write(1, &option, &value);
    }
    if (FAILED(frame->Initialize(options))) break;
    if (FAILED(frame->SetSize(width, height))) break;
    WICPixelFormatGUID format = GUID_WICPixelFormat24bppBGR;
    if (FAILED(frame->SetPixelFormat(&format))) break;
    size_t rowBytes = static_cast<size_t>(width) * 3;
    if (FAILED(frame->WritePixels(height, static_cast<UINT>(rowBytes), static_cast<UINT>(bgr.size()),
                                  const_cast<BYTE*>(bgr.data())))) {
      break;
    }
    if (FAILED(frame->Commit())) break;
    if (FAILED(encoder->Commit())) break;
    ok = true;
  } while (false);
  if (options) options->Release();
  if (frame) frame->Release();
  if (encoder) encoder->Release();
  if (stream) stream->Release();
  factory->Release();
  if (!ok && error.empty()) error = "写入 JPEG 失败";
  return ok;
}

std::string localTimestamp() {
  std::time_t now = std::time(nullptr);
  std::tm local{};
  localtime_s(&local, &now);
  char buffer[32];
  std::snprintf(buffer, sizeof(buffer), "%04d%02d%02d-%02d%02d%02d", local.tm_year + 1900, local.tm_mon + 1,
                local.tm_mday, local.tm_hour, local.tm_min, local.tm_sec);
  return buffer;
}

}  // namespace

struct CameraService::Session {
  IMFSourceReader* reader = nullptr;
  IMFMediaSource* source = nullptr;
  IAMCameraControl* camera = nullptr;
  IAMVideoProcAmp* amp = nullptr;
  UINT32 width = 0;
  UINT32 height = 0;
  UINT32 maxWidth = 0;
  UINT32 maxHeight = 0;
  UINT32 bpp = 0;
  bool bottomUp = true;
  bool encoded = false;
  std::string device;

  ~Session() { close(); }

  void close() {
    if (reader) {
      reader->Release();
      reader = nullptr;
    }
    if (source) {
      source->Release();
      source = nullptr;
    }
    if (camera) {
      camera->Release();
      camera = nullptr;
    }
    if (amp) {
      amp->Release();
      amp = nullptr;
    }
    width = 0;
    height = 0;
    bpp = 0;
  }

  bool setExposureManual(long value) {
    if (!camera) return false;
    return SUCCEEDED(camera->Set(CameraControl_Exposure, value, CameraControl_Flags_Manual));
  }

  bool setWhiteBalanceKelvin(long value) {
    if (!amp) return false;
    return SUCCEEDED(amp->Set(VideoProcAmp_WhiteBalance, value, VideoProcAmp_Flags_Manual));
  }

  bool applyType(UINT32 wantW, UINT32 wantH, std::string& error) {
    UINT32 outW = 0;
    UINT32 outH = 0;
    UINT32 outBpp = 0;
    bool flip = true;
    bool mjpg = false;
    if (!setReaderType(reader, wantW, wantH, outW, outH, outBpp, flip, mjpg, error)) return false;
    width = outW;
    height = outH;
    bpp = outBpp;
    bottomUp = flip;
    encoded = mjpg;
    return true;
  }
};

CameraService::CameraService(std::string exeDir) : exeDir_(std::move(exeDir)) {
  loadConfig();
  status_.captureDir = defaultCaptureDir();
}

CameraService::~CameraService() { stopPreview(); }

void CameraService::setUiNotify(UiNotify notify) {
  std::lock_guard<std::mutex> lock(mu_);
  uiNotify_ = std::move(notify);
}

std::string CameraService::defaultCaptureDir() const { return joinPath(exeDir_, "camera\\captures"); }

std::string CameraService::captureDir() const { return defaultCaptureDir(); }

bool CameraService::supportedMode(int width, int height) {
  return (width == 2592 && height == 1944) || (width == 1280 && height == 960) || (width == 640 && height == 480) ||
         (width == 1920 && height == 1080) || (width == 1600 && height == 1200);
}

void CameraService::loadConfig() {
  CameraConfig config;
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto root = nlohmann::json::parse(text);
      if (root.is_object() && root.contains("camera") && root["camera"].is_object()) {
        const auto& c = root["camera"];
        if (c.contains("enabled") && c["enabled"].is_boolean()) config.enabled = c["enabled"].get<bool>();
        if (c.contains("device") && c["device"].is_string()) config.device = c["device"].get<std::string>();
        if (c.contains("width") && c["width"].is_number_integer() && c.contains("height") &&
            c["height"].is_number_integer()) {
          int width = c["width"].get<int>();
          int height = c["height"].get<int>();
          if (supportedMode(width, height)) {
            config.width = width;
            config.height = height;
          }
        }
        if (c.contains("fps") && c["fps"].is_number_integer()) {
          int fps = c["fps"].get<int>();
          if (fps >= 1 && fps <= 30) config.fps = fps;
        }
        if (c.contains("exposureMode") && c["exposureMode"].is_string()) {
          std::string mode = c["exposureMode"].get<std::string>();
          if (mode == "auto" || mode == "manual") config.exposureMode = mode;
        }
        if (c.contains("exposure") && c["exposure"].is_number_integer()) {
          int value = c["exposure"].get<int>();
          if (value >= -11 && value <= -2) config.exposure = value;
        }
        if (c.contains("lockWhiteBalance") && c["lockWhiteBalance"].is_boolean()) {
          config.lockWhiteBalance = c["lockWhiteBalance"].get<bool>();
        }
        if (c.contains("whiteBalance") && c["whiteBalance"].is_number_integer()) {
          int value = c["whiteBalance"].get<int>();
          if (value >= 2800 && value <= 6500) config.whiteBalance = value;
        }
      }
    } catch (...) {
    }
  }
  bool forced = false;
  if (const char* env = std::getenv("MEASUREMENT_CAMERA")) {
    if (std::string(env) == "0") forced = true;
  }
  if (forced) config.enabled = false;
  std::lock_guard<std::mutex> lock(mu_);
  config_ = config;
  status_.enabled = config.enabled;
  status_.captureDir = defaultCaptureDir();
  if (forced) status_.error = "相机已被 MEASUREMENT_CAMERA=0 关闭";
}

void CameraService::saveConfig() const {
  nlohmann::json root = nlohmann::json::object();
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object()) root = std::move(parsed);
    } catch (...) {
    }
  }
  root["camera"] = {
      {"enabled", config_.enabled},
      {"device", config_.device},
      {"width", config_.width},
      {"height", config_.height},
      {"fps", config_.fps},
      {"exposureMode", config_.exposureMode},
      {"exposure", config_.exposure},
      {"lockWhiteBalance", config_.lockWhiteBalance},
      {"whiteBalance", config_.whiteBalance},
  };
  writeTextFile(joinPath(exeDir_, "config.json"), dumpJson(root));
}

CameraConfig CameraService::config() const {
  std::lock_guard<std::mutex> lock(mu_);
  return config_;
}

nlohmann::json CameraService::configJson() const {
  CameraConfig config = this->config();
  return {
      {"enabled", config.enabled},
      {"device", config.device},
      {"width", config.width},
      {"height", config.height},
      {"fps", config.fps},
      {"exposureMode", config.exposureMode},
      {"exposure", config.exposure},
      {"lockWhiteBalance", config.lockWhiteBalance},
      {"whiteBalance", config.whiteBalance},
  };
}

void CameraService::applySettings(const CameraConfig& config) {
  bool wasPreviewing = previewRunning();
  UiNotify notify;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config_ = config;
    status_.enabled = config.enabled;
    if (!config.enabled) status_.error = "相机未启用";
    notify = uiNotify_;
    saveConfig();
  }
  if (wasPreviewing) requestRestart();
  if (notify) notify();
}

void CameraService::setEnabled(bool enabled) {
  CameraConfig config = this->config();
  config.enabled = enabled;
  applySettings(config);
}

std::vector<CameraDeviceInfo> CameraService::devices() {
  std::vector<CameraDeviceInfo> devices;
  std::string error;
  bool ok = false;
  HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  bool com = SUCCEEDED(hr);
  if (SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_FULL))) {
    ok = enumerateDevices(devices, error);
    MFShutdown();
  } else {
    error = "无法初始化 Media Foundation";
  }
  if (com) CoUninitialize();
  if (!ok) {
    std::lock_guard<std::mutex> lock(mu_);
    status_.error = error;
  }
  return devices;
}

CameraStatus CameraService::status() const {
  std::lock_guard<std::mutex> lock(mu_);
  return status_;
}

std::string CameraService::statusText() const {
  std::lock_guard<std::mutex> lock(mu_);
  if (!config_.enabled) return "未启用";
  if (!status_.error.empty()) return "异常：" + status_.error;
  if (!status_.previewing) return "未预览";
  char buffer[160];
  std::snprintf(buffer, sizeof(buffer), "%s · %ux%u · %.1f fps",
                status_.device.empty() ? "相机" : status_.device.c_str(), status_.width, status_.height, status_.fps);
  return buffer;
}

std::string CameraService::pipeline() const {
  std::lock_guard<std::mutex> lock(mu_);
  return pipeline_;
}

nlohmann::json CameraService::statusJson() const {
  CameraConfig config;
  CameraStatus status;
  std::vector<CameraDeviceInfo> devices;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
    status = status_;
    devices = devices_;
  }
  nlohmann::json list = nlohmann::json::array();
  for (const auto& device : devices) {
    list.push_back({{"index", device.index}, {"name", device.name}, {"link", device.link}});
  }
  return {
      {"enabled", config.enabled},
      {"device", status.device.empty() ? config.device : status.device},
      {"configuredDevice", config.device},
      {"width", status.width},
      {"height", status.height},
      {"fps", status.fps},
      {"previewing", status.previewing},
      {"deviceConnected", status.deviceConnected},
      {"exposureLocked", status.exposureLocked},
      {"exposureValue", status.exposureValue},
      {"brightness", status.brightness},
      {"whiteBalanceValue", status.whiteBalanceValue},
      {"whiteBalanceSettled", status.whiteBalanceSettled},
      {"frameCount", status.frameCount},
      {"lastFrameAt", status.lastFrameAt},
      {"error", status.error},
      {"controlError", status.controlError},
      {"captureDir", status.captureDir},
      {"lastCapturePath", status.lastCapturePath},
      {"lastCaptureAt", status.lastCaptureAt},
      {"devices", list},
      {"pipeline", pipeline_},
      {"config", configJson()},
  };
}

void CameraService::setError(const std::string& error) {
  std::lock_guard<std::mutex> lock(mu_);
  status_.error = error;
  status_.previewing = false;
  status_.deviceConnected = false;
}

void CameraService::setControlError(const std::string& error) {
  std::lock_guard<std::mutex> lock(mu_);
  status_.controlError = error;
}

bool CameraService::openSession(Session& session, const CameraConfig& config, std::string& error) {
  session.close();
  std::vector<CameraDeviceInfo> devices;
  if (!enumerateDevices(devices, error)) return false;
  {
    std::lock_guard<std::mutex> lock(mu_);
    devices_ = devices;
    if (devices.empty()) {
      status_.error = "未找到 CCD 相机";
      return false;
    }
  }
  if (devices.empty()) {
    error = "未找到 CCD 相机";
    return false;
  }
  int index = findDeviceIndex(devices, config.device);
  if (index < 0) {
    error = "未找到指定的相机：" + config.device;
    return false;
  }

  IMFAttributes* attrs = nullptr;
  if (FAILED(MFCreateAttributes(&attrs, 1)) || !attrs) {
    error = "无法创建采集属性";
    return false;
  }
  attrs->SetGUID(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE, MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID);
  IMFActivate** activates = nullptr;
  UINT32 count = 0;
  HRESULT hr = MFEnumDeviceSources(attrs, &activates, &count);
  attrs->Release();
  if (FAILED(hr) || !activates) {
    error = hrText("枚举摄像头失败", hr);
    return false;
  }
  IMFActivate* target = nullptr;
  for (UINT32 i = 0; i < count; ++i) {
    if (static_cast<int>(i) == index) {
      target = activates[i];
      break;
    }
  }
  bool ok = false;
  if (target) {
    std::string detail;
    const bool win7 = runningOnWindows7OrOlder();
    // 两个视频处理属性同时设置会返回 E_INVALIDARG，只能二选一：
    // Windows 7 用 MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING，Windows 8 及以上用高级视频处理。
    // 都拿不到 RGB 时，重新打开设备、不设任何属性，直接取原生 MJPG 帧由程序自己解码。
    auto openWith = [&](bool useProcessing, std::string& failure) -> bool {
      if (session.source) {
        session.source->Release();
        session.source = nullptr;
      }
      if (!activateDevice(target, &session.source, failure)) return false;
      session.source->QueryInterface(IID_PPV_ARGS(&session.camera));
      session.source->QueryInterface(IID_PPV_ARGS(&session.amp));
      std::string controlError;
      if (!applyControls(session, config, controlError)) {
        setControlError(controlError);
      } else {
        setControlError("");
      }
      readLargestSize(session.source, session.maxWidth, session.maxHeight);
      IMFAttributes* readerAttrs = nullptr;
      MFCreateAttributes(&readerAttrs, 1);
      if (readerAttrs && useProcessing) {
        if (win7) {
          readerAttrs->SetUINT32(MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, TRUE);
        } else {
          readerAttrs->SetUINT32(kEnableAdvancedVideoProcessing, TRUE);
        }
      }
      HRESULT readerHr = MFCreateSourceReaderFromMediaSource(session.source, readerAttrs, &session.reader);
      if (readerAttrs) readerAttrs->Release();
      if (FAILED(readerHr) || !session.reader) {
        session.reader = nullptr;
        failure = hrText("无法创建采集会话", readerHr);
        return false;
      }
      session.reader->SetStreamSelection(static_cast<DWORD>(MF_SOURCE_READER_ALL_STREAMS), FALSE);
      session.reader->SetStreamSelection(static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM), TRUE);
      if (session.applyType(static_cast<UINT32>(config.width), static_cast<UINT32>(config.height), failure)) return true;
      if (session.applyType(0, 0, failure)) {
        setControlError("所选分辨率不可用，已改用相机默认分辨率");
        return true;
      }
      return false;
    };
    session.device = devices[static_cast<size_t>(index)].name;
    ok = openWith(true, detail);
    if (!ok) {
      session.close();
      ok = openWith(false, detail);
    }
    if (!ok) error = detail.empty() ? "打开相机失败" : detail;
  }
  for (UINT32 i = 0; i < count; ++i) activates[i]->Release();
  CoTaskMemFree(activates);

  if (!ok) {
    session.close();
    return false;
  }
  {
    std::lock_guard<std::mutex> lock(mu_);
    status_.deviceConnected = true;
    status_.device = session.device;
    status_.width = session.width;
    status_.height = session.height;
    status_.error.clear();
  }
  return true;
}

bool CameraService::applyControls(Session& session, const CameraConfig& config, std::string& error) {
  // 这台 UVC 相机在自动曝光下回报的曝光值不可信，所以不用相机自带的自动曝光，
  // 统一用手动曝光 + 我们自己按画面亮度测光（见 run()）。
  if (!session.camera) {
    error = "相机没有暴露曝光控制，画面亮度可能不稳定";
  } else if (!session.setExposureManual(config.exposure)) {
    error = "相机不支持手动曝光，画面亮度可能不稳定";
  }
  if (session.amp) {
    if (config.lockWhiteBalance) {
      if (FAILED(session.amp->Set(VideoProcAmp_WhiteBalance, config.whiteBalance, VideoProcAmp_Flags_Manual))) {
        if (error.empty()) error = "相机不支持手动白平衡";
      }
    } else if (!session.setWhiteBalanceKelvin(config.whiteBalance)) {
      // 相机不支持手动色温就退回自动白平衡，只是颜色可能慢慢漂。
      session.amp->Set(VideoProcAmp_WhiteBalance, 0, VideoProcAmp_Flags_Auto);
    }
  }
  return error.empty();
}

bool CameraService::fetchFrame(Session& session, std::vector<unsigned char>& bgr, bool& bottomUp, int timeoutMs,
                               std::string& error) {
  ULONGLONG deadline = GetTickCount64() + static_cast<ULONGLONG>(timeoutMs);
  while (GetTickCount64() < deadline) {
    DWORD flags = 0;
    LONGLONG timestamp = 0;
    IMFSample* sample = nullptr;
    HRESULT hr = session.reader->ReadSample(static_cast<DWORD>(MF_SOURCE_READER_FIRST_VIDEO_STREAM), 0, nullptr, &flags,
                                            &timestamp, &sample);
    if (FAILED(hr)) {
      error = hrText("读取视频帧失败", hr);
      return false;
    }
    if (flags & MF_SOURCE_READERF_ENDOFSTREAM) {
      error = "相机视频流已结束";
      return false;
    }
    if (!sample) continue;

    bool ok = false;
    IMFMediaBuffer* buffer = nullptr;
    if (SUCCEEDED(sample->ConvertToContiguousBuffer(&buffer)) && buffer) {
      BYTE* data = nullptr;
      LONG stride = 0;
      DWORD length = 0;
      IMF2DBuffer* twoD = nullptr;
      bool locked2d = false;
      if (!session.encoded && SUCCEEDED(buffer->QueryInterface(IID_PPV_ARGS(&twoD))) && twoD) {
        if (SUCCEEDED(twoD->Lock2D(&data, &stride))) locked2d = true;
      }
      bool locked1d = false;
      if (!data) {
        if (SUCCEEDED(buffer->Lock(&data, nullptr, &length)) && data) {
          stride = static_cast<LONG>(session.width) * static_cast<LONG>(session.bpp);
          locked1d = true;
        }
      }
      if (data && session.encoded) {
        // MJPG 原始帧：直接用 WIC 解码，不依赖系统的视频处理 MFT（Windows 7 上可能没有）。
        std::vector<unsigned char> decoded;
        UINT32 decodedW = 0;
        UINT32 decodedH = 0;
        std::string decodeError;
        if (decodeJpegToBgr(data, length, decodedW, decodedH, decoded, decodeError)) {
          session.width = decodedW;
          session.height = decodedH;
          bgr.swap(decoded);
          bottomUp = false;
          ok = true;
        } else {
          error = decodeError;
        }
      } else if (data && session.width && session.height) {
        UINT32 width = session.width;
        UINT32 height = session.height;
        bgr.resize(static_cast<size_t>(width) * height * 3);
        for (UINT32 y = 0; y < height; ++y) {
          const unsigned char* src = data + static_cast<ptrdiff_t>(y) * stride;
          unsigned char* dst = bgr.data() + static_cast<size_t>(y) * width * 3;
          if (session.bpp == 3) {
            std::memcpy(dst, src, static_cast<size_t>(width) * 3);
          } else {
            for (UINT32 x = 0; x < width; ++x) {
              dst[x * 3 + 0] = src[x * 4 + 0];
              dst[x * 3 + 1] = src[x * 4 + 1];
              dst[x * 3 + 2] = src[x * 4 + 2];
            }
          }
        }
        bottomUp = stride < 0;
        ok = true;
      }
      if (locked2d) twoD->Unlock2D();
      else if (locked1d) buffer->Unlock();
      if (twoD) twoD->Release();
      buffer->Release();
    }
    sample->Release();
    if (ok) return true;
  }
  error = "等待视频帧超时";
  return false;
}

void CameraService::logCamera(const std::string& line) const {
  SYSTEMTIME st{};
  GetLocalTime(&st);
  char stamp[40];
  std::snprintf(stamp, sizeof(stamp), "%04u-%02u-%02u %02u:%02u:%02u ", st.wYear, st.wMonth, st.wDay, st.wHour,
                st.wMinute, st.wSecond);
  std::string dir = joinPath(exeDir_, "camera");
  CreateDirectoryW(utf8ToWide(dir).c_str(), nullptr);
  std::string file = joinPath(dir, "camera.log");
  // Windows 7 的记事本靠 BOM 识别 UTF-8，新建文件时先写一个。
  if (GetFileAttributesW(utf8ToWide(file).c_str()) == INVALID_FILE_ATTRIBUTES) {
    appendTextFile(file, "\xEF\xBB\xBF");
  }
  appendTextFile(file, std::string(stamp) + line + "\r\n");
}

bool CameraService::doCapture(Session& session, const CameraConfig& config, const std::string& wantedPath,
                              std::string& path, std::string& error) {
  (void)config;
  UINT32 savedWidth = session.width;
  UINT32 savedHeight = session.height;
  bool switched = false;
  if (session.maxWidth && session.maxHeight && (session.maxWidth != savedWidth || session.maxHeight != savedHeight)) {
    std::string switchError;
    if (session.applyType(session.maxWidth, session.maxHeight, switchError)) switched = true;
  }
  std::vector<unsigned char> frame;
  bool bottomUp = false;
  bool ok = false;
  // 切到高分辨率后先丢几帧，等自动曝光和画面稳定。
  for (int attempt = 0; attempt < 4 && !ok; ++attempt) {
    std::string frameError;
    if (!fetchFrame(session, frame, bottomUp, 2500, frameError)) {
      error = frameError;
      break;
    }
    ok = attempt >= 2;
  }
  if (ok) {
    if (bottomUp) {
      std::vector<unsigned char> flipped(frame.size());
      size_t rowBytes = static_cast<size_t>(session.width) * 3;
      for (UINT32 y = 0; y < session.height; ++y) {
        std::memcpy(flipped.data() + static_cast<size_t>(y) * rowBytes,
                    frame.data() + static_cast<size_t>(session.height - 1 - y) * rowBytes, rowBytes);
      }
      frame.swap(flipped);
    }
    if (wantedPath.empty()) {
      ensureDirectoryTree(defaultCaptureDir());
      path = joinPath(defaultCaptureDir(), captureFileName());
    } else {
      path = wantedPath;
    }
    ok = encodeJpeg(path, session.width, session.height, frame, error);
  }
  if (switched) {
    std::string restoreError;
    if (!session.applyType(savedWidth, savedHeight, restoreError)) {
      error = restoreError.empty() ? "恢复预览分辨率失败" : "恢复预览分辨率失败：" + restoreError;
      ok = false;
    }
    // 切回预览分辨率后丢掉过渡帧。
    std::vector<unsigned char> discard;
    bool discardFlip = false;
    for (int i = 0; i < 2; ++i) {
      std::string frameError;
      fetchFrame(session, discard, discardFlip, 1500, frameError);
    }
  }
  return ok;
}

bool CameraService::doCaptureDshow(void* opaque, const CameraConfig& config, const std::string& wantedPath,
                                   std::string& path, std::string& error) {
  (void)config;
  auto* session = static_cast<DshowSession*>(opaque);
  if (!session) {
    error = "DirectShow 采集链路未打开";
    return false;
  }
  unsigned savedW = 0;
  unsigned savedH = 0;
  std::string subtype;
  dshowDescribe(session, savedW, savedH, subtype);
  unsigned maxW = 0;
  unsigned maxH = 0;
  dshowMaxSize(session, maxW, maxH);
  bool switched = false;
  if (maxW && maxH && (maxW != savedW || maxH != savedH)) {
    if (dshowSetSize(session, maxW, maxH, error)) switched = true;
  }
  unsigned outW = 0;
  unsigned outH = 0;
  dshowDescribe(session, outW, outH, subtype);
  std::vector<unsigned char> frame;
  bool bottomUp = false;
  bool ok = false;
  for (int attempt = 0; attempt < 4 && !ok; ++attempt) {
    std::string frameError;
    if (!dshowGrab(session, frame, bottomUp, 2500, frameError)) {
      error = frameError;
      break;
    }
    ok = attempt >= 2;
  }
  if (ok) {
    if (bottomUp) {
      std::vector<unsigned char> flipped(frame.size());
      size_t rowBytes = static_cast<size_t>(outW) * 3;
      for (unsigned y = 0; y < outH; ++y) {
        std::memcpy(flipped.data() + static_cast<size_t>(y) * rowBytes,
                    frame.data() + static_cast<size_t>(outH - 1 - y) * rowBytes, rowBytes);
      }
      frame.swap(flipped);
    }
    if (wantedPath.empty()) {
      ensureDirectoryTree(defaultCaptureDir());
      path = joinPath(defaultCaptureDir(), captureFileName());
    } else {
      path = wantedPath;
    }
    ok = encodeJpeg(path, outW, outH, frame, error);
    logCamera("DirectShow 拍照 " + std::to_string(outW) + "x" + std::to_string(outH) + (ok ? " 成功" : " 失败"));
  }
  if (switched) {
    std::string restoreError;
    if (!dshowSetSize(session, savedW, savedH, restoreError)) {
      logCamera("DirectShow 恢复预览分辨率失败：" + restoreError);
    }
    std::vector<unsigned char> discard;
    bool discardFlip = false;
    for (int i = 0; i < 2; ++i) {
      std::string frameError;
      dshowGrab(session, discard, discardFlip, 1500, frameError);
    }
  }
  return ok;
}

void CameraService::runDshowLoop(const CameraConfig& config) {
  std::string error;
  DshowSession* session = dshowOpen(config.device, config.width, config.height, error);
  if (!session) {
    logCamera("DirectShow 打开失败：" + error);
    setError(error);
    for (int i = 0; i < 10 && running_.load() && !restart_.load(); ++i) Sleep(100);
    restart_ = false;
    return;
  }
  unsigned width = 0;
  unsigned height = 0;
  std::string subtype;
  dshowDescribe(session, width, height, subtype);
  logCamera("DirectShow 打开成功 " + std::to_string(width) + "x" + std::to_string(height) + " " + subtype);
  {
    std::lock_guard<std::mutex> lock(mu_);
    status_.previewing = true;
    status_.device = config.device;
    status_.width = static_cast<int>(width);
    status_.height = static_cast<int>(height);
    status_.error.clear();
    status_.exposureValue = 0;
    status_.exposureLocked = false;
    status_.brightness = 0;
    pipeline_ = "DirectShow";
  }

  ULONGLONG lastFrameTick = GetTickCount64();
  double measuredFps = 0;
  while (running_.load() && !restart_.load()) {
    if (captureRequest_.exchange(false)) {
      std::string path;
      std::string captureError;
      std::string wanted;
      {
        std::lock_guard<std::mutex> lock(captureMu_);
        wanted = captureWantedPath_;
      }
      bool ok = doCaptureDshow(session, config, wanted, path, captureError);
      {
        std::lock_guard<std::mutex> lock(captureMu_);
        capturePath_ = path;
        captureError_ = captureError;
        captureOk_ = ok;
        captureDone_ = true;
      }
      captureCv_.notify_all();
      {
        std::lock_guard<std::mutex> lock(mu_);
        if (ok) {
          status_.lastCapturePath = path;
          status_.lastCaptureAt = nowIso8601();
        }
      }
      lastFrameTick = GetTickCount64();
      continue;
    }

    std::vector<unsigned char> frame;
    bool bottomUp = false;
    std::string frameError;
    if (!dshowGrab(session, frame, bottomUp, 2000, frameError)) {
      logCamera("DirectShow 取帧失败：" + frameError);
      setError(frameError);
      break;
    }
    ULONGLONG now = GetTickCount64();
    ULONGLONG delta = now - lastFrameTick;
    lastFrameTick = now;
    if (delta > 0 && delta < 5000) {
      double instant = 1000.0 / static_cast<double>(delta);
      measuredFps = measuredFps == 0 ? instant : measuredFps * 0.8 + instant * 0.2;
    }
    int brightness = 0;
    {
      long long sum = 0;
      size_t count = 0;
      const unsigned char* data = frame.data();
      for (size_t i = 0; i + 2 < frame.size(); i += 3 * 16) {
        sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
        ++count;
      }
      if (count) brightness = static_cast<int>(sum / static_cast<long long>(count));
    }
    UiNotify notify;
    long long seq = 0;
    {
      std::lock_guard<std::mutex> lock(mu_);
      frame_.swap(frame);
      frameW_ = static_cast<int>(width);
      frameH_ = static_cast<int>(height);
      frameBottomUp_ = bottomUp;
      ++frameSeq_;
      seq = frameSeq_;
      ++status_.frameCount;
      status_.lastFrameAt = nowIso8601();
      status_.fps = measuredFps;
      status_.brightness = brightness;
      notify = uiNotify_;
    }
    if (notify && (seq % 5) == 0) notify();
    int target = config.fps > 0 ? 1000 / config.fps : 0;
    if (target > 0) {
      ULONGLONG spent = GetTickCount64() - now;
      if (spent < static_cast<ULONGLONG>(target)) Sleep(static_cast<DWORD>(target - spent));
    }
  }
  dshowClose(session);
  {
    std::lock_guard<std::mutex> lock(mu_);
    status_.previewing = false;
    status_.deviceConnected = false;
  }
  restart_ = false;
}

std::string CameraService::captureFileName() { return "ccd-" + localTimestamp() + ".jpg"; }

bool CameraService::grabStandalone(const CameraConfig& config, const std::string& wantedPath, std::string& path,
                                   std::string& error) {
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  bool com = SUCCEEDED(hr);
  if (FAILED(MFStartup(MF_VERSION, MFSTARTUP_FULL))) {
    error = "无法初始化 Media Foundation";
    if (com) CoUninitialize();
    return false;
  }
  bool ok = false;
  {
    Session session;
    std::string openError;
    if (openSession(session, config, openError)) {
      ok = doCapture(session, config, wantedPath, path, error);
    } else {
      error = openError;
    }
  }
  MFShutdown();
  if (com) CoUninitialize();
  return ok;
}

bool CameraService::captureInternal(const std::string& wantedPath, std::string& path, std::string& error) {
  CameraConfig config;
  bool previewing = previewRunning();
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
  }
  if (!config.enabled) {
    error = "相机未启用";
    return false;
  }
  if (!previewing) {
    if (!grabStandalone(config, wantedPath, path, error)) return false;
    std::lock_guard<std::mutex> lock(mu_);
    status_.lastCapturePath = path;
    status_.lastCaptureAt = nowIso8601();
    return true;
  }

  {
    std::lock_guard<std::mutex> lock(captureMu_);
    if (capturePending_) {
      error = "正在拍照，请稍候";
      return false;
    }
    capturePending_ = true;
    captureDone_ = false;
    captureOk_ = false;
    capturePath_.clear();
    captureError_.clear();
    captureWantedPath_ = wantedPath;
  }
  captureRequest_ = true;
  std::unique_lock<std::mutex> lock(captureMu_);
  if (!captureCv_.wait_for(lock, std::chrono::seconds(12), [this] { return captureDone_; })) {
    capturePending_ = false;
    captureWantedPath_.clear();
    error = "拍照超时";
    return false;
  }
  capturePending_ = false;
  captureDone_ = false;
  captureWantedPath_.clear();
  path = capturePath_;
  error = captureError_;
  return captureOk_;
}

bool CameraService::captureStill(std::string& path, std::string& error) {
  return captureInternal(std::string(), path, error);
}

bool CameraService::captureTo(const std::string& path, std::string& error) {
  std::string saved;
  return captureInternal(path, saved, error);
}

void CameraService::run() {
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  bool com = SUCCEEDED(hr);
  if (FAILED(MFStartup(MF_VERSION, MFSTARTUP_FULL))) {
    setError("无法初始化 Media Foundation");
    if (com) CoUninitialize();
    return;
  }
  if (forceDshowMode()) dshowPreferred_ = true;
  logCamera(std::string("相机线程启动，系统 ") + (runningOnWindows7OrOlder() ? "Windows 7" : "Windows 8+") +
            (dshowPreferred_ ? "，指定 DirectShow" : "，优先 Media Foundation"));

  Session session;
  while (running_.load()) {
    CameraConfig config;
    {
      std::lock_guard<std::mutex> lock(mu_);
      config = config_;
    }
    if (!config.enabled) {
      setError("相机未启用");
      for (int i = 0; i < 5 && running_.load() && !restart_.load(); ++i) Sleep(100);
      restart_ = false;
      continue;
    }

    if (dshowPreferred_) {
      runDshowLoop(config);
      continue;
    }

    std::string error;
    if (!openSession(session, config, error)) {
      logCamera("Media Foundation 打开失败：" + error + "，改用 DirectShow");
      setError(error.empty() ? "打开相机失败" : error);
      if (!forceMfMode()) dshowPreferred_ = true;
      for (int i = 0; i < 10 && running_.load() && !restart_.load(); ++i) Sleep(100);
      restart_ = false;
      continue;
    }
    logCamera("Media Foundation 打开成功 " + std::to_string(session.width) + "x" + std::to_string(session.height) +
              (session.encoded ? " MJPG" : " RGB"));
    {
      std::lock_guard<std::mutex> lock(mu_);
      pipeline_ = session.encoded ? "Media Foundation/MJPG" : "Media Foundation/RGB";
    }
    int exposure = config.exposure;
    bool exposureSettled = config.exposureMode != "auto";
    ULONGLONG lastAdjust = 0;
    long whiteBalance = config.whiteBalance;
    bool whiteBalanceSettled = config.lockWhiteBalance;
    ULONGLONG lastWbAdjust = 0;
    {
      std::lock_guard<std::mutex> lock(mu_);
      status_.previewing = true;
      status_.error.clear();
      status_.exposureValue = exposure;
      status_.exposureLocked = exposureSettled;
      status_.whiteBalanceValue = static_cast<int>(whiteBalance);
      status_.whiteBalanceSettled = whiteBalanceSettled;
      status_.brightness = 0;
    }

    ULONGLONG lastFrameTick = GetTickCount64();
    double measuredFps = 0;
    bool gotAnyFrame = false;
    while (running_.load() && !restart_.load()) {
      if (captureRequest_.exchange(false)) {
        std::string path;
        std::string captureError;
        std::string wanted;
        {
          std::lock_guard<std::mutex> lock(captureMu_);
          wanted = captureWantedPath_;
        }
        bool ok = doCapture(session, config, wanted, path, captureError);
        {
          std::lock_guard<std::mutex> lock(captureMu_);
          capturePath_ = path;
          captureError_ = captureError;
          captureOk_ = ok;
          captureDone_ = true;
        }
        captureCv_.notify_all();
        {
          std::lock_guard<std::mutex> lock(mu_);
          if (ok) {
            status_.lastCapturePath = path;
            status_.lastCaptureAt = nowIso8601();
          }
        }
        lastFrameTick = GetTickCount64();
        continue;
      }

      std::vector<unsigned char> frame;
      bool bottomUp = false;
      std::string frameError;
      if (!fetchFrame(session, frame, bottomUp, 2000, frameError)) {
        logCamera("Media Foundation 取帧失败：" + frameError);
        setError(frameError);
        // 一帧都没拿到就认为这条路在这台机器上不可用，改用 DirectShow。
        if (!gotAnyFrame && !forceMfMode()) {
          dshowPreferred_ = true;
          session.close();
        }
        break;
      }
      gotAnyFrame = true;
      ULONGLONG now = GetTickCount64();
      ULONGLONG delta = now - lastFrameTick;
      lastFrameTick = now;
      if (delta > 0 && delta < 5000) {
        double instant = 1000.0 / static_cast<double>(delta);
        measuredFps = measuredFps == 0 ? instant : measuredFps * 0.8 + instant * 0.2;
      }
      int brightness = 0;
      int meanRed = 0;
      int meanBlue = 0;
      {
        long long sum = 0;
        long long sumRed = 0;
        long long sumBlue = 0;
        size_t count = 0;
        const unsigned char* data = frame.data();
        for (size_t i = 0; i + 2 < frame.size(); i += 3 * 16) {
          const int blue = data[i];
          const int green = data[i + 1];
          const int red = data[i + 2];
          sum += (red + green + blue) / 3;
          sumRed += red;
          sumBlue += blue;
          ++count;
        }
        if (count) {
          brightness = static_cast<int>(sum / static_cast<long long>(count));
          meanRed = static_cast<int>(sumRed / static_cast<long long>(count));
          meanBlue = static_cast<int>(sumBlue / static_cast<long long>(count));
        }
      }
      UiNotify notify;
      long long seq = 0;
      {
        std::lock_guard<std::mutex> lock(mu_);
        frame_.swap(frame);
        frameW_ = static_cast<int>(session.width);
        frameH_ = static_cast<int>(session.height);
        frameBottomUp_ = bottomUp;
        ++frameSeq_;
        seq = frameSeq_;
        ++status_.frameCount;
        status_.lastFrameAt = nowIso8601();
        status_.fps = measuredFps;
        status_.brightness = brightness;
        notify = uiNotify_;
      }
      if (notify && (seq % 5) == 0) notify();

      bool relock = relock_.exchange(false);
      if (relock) {
        exposure = config.exposure;
        exposureSettled = config.exposureMode != "auto";
        lastAdjust = 0;
        session.setExposureManual(exposure);
        if (!config.lockWhiteBalance) {
          whiteBalance = config.whiteBalance;
          whiteBalanceSettled = false;
          lastWbAdjust = 0;
          session.setWhiteBalanceKelvin(whiteBalance);
        }
        std::lock_guard<std::mutex> lock(mu_);
        status_.exposureValue = exposure;
        status_.exposureLocked = exposureSettled;
        status_.whiteBalanceValue = static_cast<int>(whiteBalance);
        status_.whiteBalanceSettled = whiteBalanceSettled;
      } else {
        if (config.exposureMode == "auto" && session.camera && now - lastAdjust >= 700) {
          // 用我们自己的画面亮度做测光：偏暗就加大曝光，偏亮就减小，进入死区后不再动，
          // 所以不会像相机自带的自动曝光那样来回跳。
          int deltaExposure = 0;
          if (brightness < 96) deltaExposure = 1;
          else if (brightness > 170) deltaExposure = -1;
          if (deltaExposure != 0) {
            int next = exposure + deltaExposure;
            if (next < -11) next = -11;
            if (next > -2) next = -2;
            if (next != exposure && session.setExposureManual(next)) {
              exposure = next;
              exposureSettled = false;
            } else {
              exposureSettled = true;
            }
            lastAdjust = now;
          } else {
            exposureSettled = true;
          }
          std::lock_guard<std::mutex> lock(mu_);
          status_.exposureValue = exposure;
          status_.exposureLocked = exposureSettled;
        }
        if (!config.lockWhiteBalance && session.amp && meanRed > 8 && meanBlue > 8 && now - lastWbAdjust >= 1200) {
          // 白平衡同样按画面 R/B 慢慢调色温，进死区后停住，避免颜色一直漂。
          double ratio = static_cast<double>(meanRed) / static_cast<double>(meanBlue);
          long delta = 0;
          if (ratio < 0.92) delta = 250;
          else if (ratio > 1.08) delta = -250;
          if (delta != 0) {
            long next = whiteBalance + delta;
            if (next < 2800) next = 2800;
            if (next > 6500) next = 6500;
            if (next != whiteBalance && session.setWhiteBalanceKelvin(next)) {
              whiteBalance = next;
              whiteBalanceSettled = false;
            } else {
              whiteBalanceSettled = true;
            }
            lastWbAdjust = now;
          } else {
            whiteBalanceSettled = true;
          }
          std::lock_guard<std::mutex> lock(mu_);
          status_.whiteBalanceValue = static_cast<int>(whiteBalance);
          status_.whiteBalanceSettled = whiteBalanceSettled;
        }
      }

      int target = config.fps > 0 ? 1000 / config.fps : 0;
      if (target > 0) {
        ULONGLONG spent = GetTickCount64() - now;
        if (spent < static_cast<ULONGLONG>(target)) Sleep(static_cast<DWORD>(target - spent));
      }
    }
    session.close();
    {
      std::lock_guard<std::mutex> lock(mu_);
      status_.previewing = false;
      status_.deviceConnected = false;
    }
    restart_ = false;
  }
  session.close();
  MFShutdown();
  if (com) CoUninitialize();
  std::lock_guard<std::mutex> lock(mu_);
  status_.previewing = false;
  status_.deviceConnected = false;
}

bool CameraService::startPreview(std::string& error) {
  CameraConfig config;
  {
    std::lock_guard<std::mutex> lock(mu_);
    config = config_;
  }
  if (!config.enabled) {
    error = "相机未启用，请先在设置里勾选「启用 CCD 相机」";
    return false;
  }
  if (running_.load()) {
    restart_ = true;
    return true;
  }
  running_ = true;
  restart_ = false;
  worker_ = std::thread([this] { run(); });
  return true;
}

void CameraService::stopPreview() {
  running_ = false;
  restart_ = false;
  if (worker_.joinable()) worker_.join();
}

bool CameraService::previewRunning() const { return running_.load(); }

void CameraService::requestRestart() { restart_ = true; }

void CameraService::requestExposureRelock() { relock_ = true; }

bool CameraService::latestFrame(int& width, int& height, bool& bottomUp, std::vector<unsigned char>& bgr,
                                long long& seq) const {
  std::lock_guard<std::mutex> lock(mu_);
  if (frame_.empty() || frameSeq_ == seq) return false;
  bgr = frame_;
  width = frameW_;
  height = frameH_;
  bottomUp = frameBottomUp_;
  seq = frameSeq_;
  return true;
}

HttpResult CameraService::refresh() {
  std::vector<CameraDeviceInfo> devices;
  std::string error;
  HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  bool com = SUCCEEDED(hr);
  if (SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_FULL))) {
    enumerateDevices(devices, error);
    MFShutdown();
  } else {
    error = "无法初始化 Media Foundation";
  }
  if (com) CoUninitialize();
  {
    std::lock_guard<std::mutex> lock(mu_);
    devices_ = devices;
  }
  if (previewRunning()) requestRestart();
  HttpResult result;
  result.body = statusJson();
  return result;
}

HttpResult CameraService::capture() {
  std::string path;
  std::string error;
  if (!captureStill(path, error)) {
    return httpError(400, "CAMERA_CAPTURE_FAILED", error.empty() ? "拍照失败" : error);
  }
  HttpResult result;
  result.body = {
      {"path", path},
      {"savedAt", nowIso8601()},
  };
  return result;
}
