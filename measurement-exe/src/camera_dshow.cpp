#include "camera_dshow.h"

#include "util.h"

#include <windows.h>
#include <dshow.h>

#include <algorithm>
#include <cstdio>
#include <cstring>

#pragma comment(lib, "strmiids.lib")

namespace {

// Windows SDK 10 去掉了 qedit.h，这里按公开的接口定义自己声明 SampleGrabber。
const CLSID kSampleGrabberClsid = {0xC1F400A0, 0x3F08, 0x11d3, {0x9F, 0x0B, 0x00, 0x60, 0x08, 0x03, 0x9E, 0x37}};
const CLSID kNullRendererClsid = {0xC1F400A4, 0x3F08, 0x11d3, {0x9F, 0x0B, 0x00, 0x60, 0x08, 0x03, 0x9E, 0x37}};
const IID kSampleGrabberIid = {0x6B652FFF, 0x11FE, 0x4fce, {0x92, 0xAD, 0x02, 0x66, 0xB5, 0xD7, 0xC7, 0x8F}};

struct ISampleGrabberCB : public IUnknown {
  virtual HRESULT STDMETHODCALLTYPE SampleCB(double sampleTime, IMediaSample* sample) = 0;
  virtual HRESULT STDMETHODCALLTYPE BufferCB(double sampleTime, BYTE* buffer, long length) = 0;
};

struct ISampleGrabber : public IUnknown {
  virtual HRESULT STDMETHODCALLTYPE SetOneShot(BOOL oneShot) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetMediaType(const AM_MEDIA_TYPE* type) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetConnectedMediaType(AM_MEDIA_TYPE* type) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetBufferSamples(BOOL bufferThem) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetCurrentBuffer(long* size, long* buffer) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetCurrentSample(IMediaSample** sample) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetCallback(ISampleGrabberCB* callback, long which) = 0;
};

std::string hrText(const char* prefix, HRESULT hr) {
  char buffer[64];
  std::snprintf(buffer, sizeof(buffer), " (0x%08lX)", static_cast<unsigned long>(hr));
  return std::string(prefix) + buffer;
}

void freeMediaType(AM_MEDIA_TYPE& type) {
  if (type.cbFormat != 0 && type.pbFormat) CoTaskMemFree(type.pbFormat);
  type.pbFormat = nullptr;
  type.cbFormat = 0;
  if (type.pUnk) {
    type.pUnk->Release();
    type.pUnk = nullptr;
  }
}

IBaseFilter* bindCaptureFilter(const std::string& wanted) {
  ICreateDevEnum* enumerator = nullptr;
  if (FAILED(CoCreateInstance(CLSID_SystemDeviceEnum, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&enumerator))) ||
      !enumerator) {
    return nullptr;
  }
  IEnumMoniker* monikers = nullptr;
  IBaseFilter* result = nullptr;
  if (SUCCEEDED(enumerator->CreateClassEnumerator(CLSID_VideoInputDeviceCategory, &monikers, 0)) && monikers) {
    std::string target = wanted;
    for (char& ch : target) ch = static_cast<char>(::tolower(static_cast<unsigned char>(ch)));
    IMoniker* moniker = nullptr;
    IBaseFilter* fallback = nullptr;
    while (monikers->Next(1, &moniker, nullptr) == S_OK) {
      IPropertyBag* bag = nullptr;
      std::string name;
      if (SUCCEEDED(moniker->BindToStorage(nullptr, nullptr, IID_PPV_ARGS(&bag))) && bag) {
        VARIANT value;
        VariantInit(&value);
        if (SUCCEEDED(bag->Read(L"FriendlyName", &value, nullptr)) && value.vt == VT_BSTR) {
          name = wideToUtf8(value.bstrVal);
        }
        VariantClear(&value);
        bag->Release();
      }
      IBaseFilter* filter = nullptr;
      if (SUCCEEDED(moniker->BindToObject(nullptr, nullptr, IID_PPV_ARGS(&filter))) && filter) {
        std::string lower = name;
        for (char& ch : lower) ch = static_cast<char>(::tolower(static_cast<unsigned char>(ch)));
        if (target.empty() || lower == target || lower.find(target) != std::string::npos) {
          result = filter;
          moniker->Release();
          break;
        }
        if (!fallback) fallback = filter;
        else filter->Release();
      }
      moniker->Release();
    }
    if (!result && fallback) result = fallback;
    monikers->Release();
  }
  enumerator->Release();
  return result;
}

struct VideoFormatOption {
  UINT32 width = 0;
  UINT32 height = 0;
  GUID subtype{};
  long long area = 0;
};

bool listFormats(IAMStreamConfig* config, std::vector<VideoFormatOption>& formats) {
  int count = 0;
  int size = 0;
  if (FAILED(config->GetNumberOfCapabilities(&count, &size))) return false;
  if (size != sizeof(VIDEO_STREAM_CONFIG_CAPS)) return false;
  formats.clear();
  for (int i = 0; i < count; ++i) {
    VIDEO_STREAM_CONFIG_CAPS caps{};
    AM_MEDIA_TYPE* type = nullptr;
    if (FAILED(config->GetStreamCaps(i, &type, reinterpret_cast<BYTE*>(&caps))) || !type) continue;
    if (type->formattype == FORMAT_VideoInfo && type->pbFormat && type->majortype == MEDIATYPE_Video) {
      auto* vih = reinterpret_cast<VIDEOINFOHEADER*>(type->pbFormat);
      VideoFormatOption option;
      option.width = static_cast<UINT32>(vih->bmiHeader.biWidth);
      option.height = static_cast<UINT32>(vih->bmiHeader.biHeight);
      option.subtype = type->subtype;
      option.area = static_cast<long long>(option.width) * option.height;
      if (option.width && option.height) formats.push_back(option);
    }
    freeMediaType(*type);
    CoTaskMemFree(type);
  }
  return !formats.empty();
}

bool applyFormat(IAMStreamConfig* config, const std::vector<VideoFormatOption>& formats, UINT32 wantW, UINT32 wantH,
                 std::string& error) {
  auto prefer = [](const GUID& subtype) {
    if (IsEqualGUID(subtype, MEDIASUBTYPE_MJPG)) return 0;
    if (IsEqualGUID(subtype, MEDIASUBTYPE_RGB24)) return 1;
    if (IsEqualGUID(subtype, MEDIASUBTYPE_YUY2)) return 2;
    return 3;
  };
  int best = -1;
  long long bestScore = -1;
  for (size_t i = 0; i < formats.size(); ++i) {
    const auto& option = formats[i];
    long long sizePenalty = (option.width == wantW && option.height == wantH) ? 0 : 1000000000LL;
    long long score = sizePenalty + static_cast<long long>(prefer(option.subtype)) * 1000000LL - option.area / 1000;
    if (best < 0 || score < bestScore) {
      best = static_cast<int>(i);
      bestScore = score;
    }
  }
  if (best < 0) {
    error = "相机没有可用的视频格式";
    return false;
  }
  const auto& chosen = formats[static_cast<size_t>(best)];
  int count = 0;
  int size = 0;
  if (FAILED(config->GetNumberOfCapabilities(&count, &size))) {
    error = "无法读取相机格式";
    return false;
  }
  for (int i = 0; i < count; ++i) {
    VIDEO_STREAM_CONFIG_CAPS caps{};
    AM_MEDIA_TYPE* type = nullptr;
    if (FAILED(config->GetStreamCaps(i, &type, reinterpret_cast<BYTE*>(&caps))) || !type) continue;
    bool match = false;
    if (type->formattype == FORMAT_VideoInfo && type->pbFormat && type->majortype == MEDIATYPE_Video) {
      auto* vih = reinterpret_cast<VIDEOINFOHEADER*>(type->pbFormat);
      match = static_cast<UINT32>(vih->bmiHeader.biWidth) == chosen.width &&
              static_cast<UINT32>(vih->bmiHeader.biHeight) == chosen.height && IsEqualGUID(type->subtype, chosen.subtype);
    }
    if (match && SUCCEEDED(config->SetFormat(type))) {
      freeMediaType(*type);
      CoTaskMemFree(type);
      return true;
    }
    freeMediaType(*type);
    CoTaskMemFree(type);
  }
  error = "无法设置相机分辨率";
  return false;
}

}  // namespace

struct DshowSession {
  IGraphBuilder* graph = nullptr;
  ICaptureGraphBuilder2* builder = nullptr;
  IBaseFilter* capture = nullptr;
  IBaseFilter* grabberFilter = nullptr;
  IBaseFilter* nullRenderer = nullptr;
  ISampleGrabber* grabber = nullptr;
  IMediaControl* control = nullptr;
  IAMStreamConfig* config = nullptr;
  std::vector<VideoFormatOption> formats;
  UINT32 width = 0;
  UINT32 height = 0;
  bool running = false;
  std::vector<unsigned char> buffer;
};

namespace {

bool buildGraph(DshowSession* session, const std::string& device, UINT32 wantW, UINT32 wantH, std::string& error) {
  HRESULT hr = CoCreateInstance(CLSID_FilterGraph, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&session->graph));
  if (FAILED(hr) || !session->graph) {
    error = hrText("无法创建 DirectShow 图表", hr);
    return false;
  }
  hr = CoCreateInstance(CLSID_CaptureGraphBuilder2, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&session->builder));
  if (FAILED(hr) || !session->builder) {
    error = hrText("无法创建采集图表构建器", hr);
    return false;
  }
  session->builder->SetFiltergraph(session->graph);

  session->capture = bindCaptureFilter(device);
  if (!session->capture) {
    error = "DirectShow 找不到指定相机";
    return false;
  }
  session->graph->AddFilter(session->capture, L"capture");

  hr = session->builder->FindInterface(&PIN_CATEGORY_CAPTURE, &MEDIATYPE_Video, session->capture,
                                       IID_PPV_ARGS(&session->config));
  if (FAILED(hr) || !session->config) {
    error = hrText("相机的采集引脚不可用", hr);
    return false;
  }
  if (!listFormats(session->config, session->formats)) {
    error = "相机没有可用的视频格式";
    return false;
  }
  if (!applyFormat(session->config, session->formats, wantW, wantH, error)) return false;

  hr = CoCreateInstance(kSampleGrabberClsid, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&session->grabberFilter));
  if (FAILED(hr) || !session->grabberFilter) {
    error = hrText("无法创建取图组件", hr);
    return false;
  }
  session->grabberFilter->QueryInterface(kSampleGrabberIid, reinterpret_cast<void**>(&session->grabber));
  if (!session->grabber) {
    error = "取图组件接口不可用";
    return false;
  }
  AM_MEDIA_TYPE wanted{};
  wanted.majortype = MEDIATYPE_Video;
  wanted.subtype = MEDIASUBTYPE_RGB24;
  wanted.formattype = FORMAT_VideoInfo;
  session->grabber->SetMediaType(&wanted);
  session->grabber->SetBufferSamples(TRUE);
  session->graph->AddFilter(session->grabberFilter, L"grabber");

  hr = CoCreateInstance(kNullRendererClsid, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&session->nullRenderer));
  if (FAILED(hr) || !session->nullRenderer) {
    error = hrText("无法创建输出组件", hr);
    return false;
  }
  session->graph->AddFilter(session->nullRenderer, L"nullrenderer");

  hr = session->builder->RenderStream(&PIN_CATEGORY_CAPTURE, &MEDIATYPE_Video, session->capture, session->grabberFilter,
                                      session->nullRenderer);
  if (FAILED(hr)) {
    error = hrText("无法连接相机采集链路", hr);
    return false;
  }

  AM_MEDIA_TYPE connected{};
  if (SUCCEEDED(session->grabber->GetConnectedMediaType(&connected))) {
    if (connected.formattype == FORMAT_VideoInfo && connected.pbFormat) {
      auto* vih = reinterpret_cast<VIDEOINFOHEADER*>(connected.pbFormat);
      session->width = static_cast<UINT32>(vih->bmiHeader.biWidth);
      session->height = static_cast<UINT32>(vih->bmiHeader.biHeight);
    }
    if (!IsEqualGUID(connected.subtype, MEDIASUBTYPE_RGB24)) {
      freeMediaType(connected);
      error = "相机没有输出 RGB24（DirectShow 解码不可用）";
      return false;
    }
    freeMediaType(connected);
  }
  if (!session->width || !session->height) {
    error = "相机没有返回有效分辨率";
    return false;
  }

  hr = session->graph->QueryInterface(IID_PPV_ARGS(&session->control));
  if (FAILED(hr) || !session->control) {
    error = hrText("无法控制采集链路", hr);
    return false;
  }
  hr = session->control->Run();
  if (FAILED(hr)) {
    error = hrText("无法启动相机采集", hr);
    return false;
  }
  session->running = true;
  return true;
}

void releaseGraph(DshowSession* session) {
  if (session->control) {
    if (session->running) session->control->Stop();
    session->control->Release();
    session->control = nullptr;
  }
  session->running = false;
  if (session->config) {
    session->config->Release();
    session->config = nullptr;
  }
  if (session->grabber) {
    session->grabber->Release();
    session->grabber = nullptr;
  }
  if (session->grabberFilter) {
    session->grabberFilter->Release();
    session->grabberFilter = nullptr;
  }
  if (session->nullRenderer) {
    session->nullRenderer->Release();
    session->nullRenderer = nullptr;
  }
  if (session->capture) {
    session->capture->Release();
    session->capture = nullptr;
  }
  if (session->builder) {
    session->builder->Release();
    session->builder = nullptr;
  }
  if (session->graph) {
    session->graph->Release();
    session->graph = nullptr;
  }
  session->formats.clear();
  session->width = 0;
  session->height = 0;
}

}  // namespace

DshowSession* dshowOpen(const std::string& deviceName, unsigned width, unsigned height, std::string& error) {
  auto* session = new DshowSession();
  if (!buildGraph(session, deviceName, width, height, error)) {
    releaseGraph(session);
    delete session;
    return nullptr;
  }
  return session;
}

bool dshowGrab(DshowSession* session, std::vector<unsigned char>& bgr, bool& bottomUp, int timeoutMs,
               std::string& error) {
  if (!session || !session->grabber) {
    error = "采集链路未打开";
    return false;
  }
  ULONGLONG deadline = GetTickCount64() + static_cast<ULONGLONG>(timeoutMs);
  while (GetTickCount64() < deadline) {
    long size = 0;
    HRESULT hr = session->grabber->GetCurrentBuffer(&size, nullptr);
    if (FAILED(hr) || size <= 0) {
      Sleep(10);
      continue;
    }
    session->buffer.resize(static_cast<size_t>(size));
    hr = session->grabber->GetCurrentBuffer(&size, reinterpret_cast<long*>(session->buffer.data()));
    if (FAILED(hr) || size <= 0) {
      Sleep(10);
      continue;
    }
    const size_t rowBytes = static_cast<size_t>(session->width) * 3;
    if (session->buffer.size() < rowBytes * session->height) {
      Sleep(10);
      continue;
    }
    bgr.resize(rowBytes * session->height);
    std::memcpy(bgr.data(), session->buffer.data(), bgr.size());
    bottomUp = true;  // DirectShow RGB24 自下而上
    return true;
  }
  error = "等待 DirectShow 画面超时";
  return false;
}

bool dshowSetSize(DshowSession* session, unsigned width, unsigned height, std::string& error) {
  if (!session || !session->config) {
    error = "采集链路未打开";
    return false;
  }
  if (session->control && session->running) {
    session->control->Stop();
    session->running = false;
  }
  if (!applyFormat(session->config, session->formats, width, height, error)) return false;
  AM_MEDIA_TYPE connected{};
  if (SUCCEEDED(session->grabber->GetConnectedMediaType(&connected))) {
    if (connected.formattype == FORMAT_VideoInfo && connected.pbFormat) {
      auto* vih = reinterpret_cast<VIDEOINFOHEADER*>(connected.pbFormat);
      session->width = static_cast<UINT32>(vih->bmiHeader.biWidth);
      session->height = static_cast<UINT32>(vih->bmiHeader.biHeight);
    }
    freeMediaType(connected);
  }
  if (session->control && FAILED(session->control->Run())) {
    error = "无法重新启动相机采集";
    return false;
  }
  session->running = true;
  return true;
}

void dshowClose(DshowSession* session) {
  if (!session) return;
  releaseGraph(session);
  delete session;
}

void dshowDescribe(const DshowSession* session, unsigned& width, unsigned& height, std::string& subtype) {
  width = session ? session->width : 0;
  height = session ? session->height : 0;
  subtype = "RGB24";
}

void dshowMaxSize(const DshowSession* session, unsigned& width, unsigned& height) {
  width = 0;
  height = 0;
  if (!session) return;
  long long best = 0;
  for (const auto& option : session->formats) {
    if (option.area > best) {
      best = option.area;
      width = option.width;
      height = option.height;
    }
  }
}
