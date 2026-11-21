#include "shot.h"

#include "json.hpp"
#include "util.h"

#include <windows.h>
#include <objidl.h>
#include <gdiplus.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <mutex>

namespace {

void ensureGdiplus() {
  static std::once_flag once;
  std::call_once(once, [] {
    Gdiplus::GdiplusStartupInput input;
    ULONG_PTR token = 0;
    Gdiplus::GdiplusStartup(&token, &input, nullptr);
  });
}

int jpegEncoderClsid(CLSID* clsid) {
  UINT count = 0;
  UINT size = 0;
  Gdiplus::GetImageEncodersSize(&count, &size);
  if (size == 0) return -1;
  auto* codecs = static_cast<Gdiplus::ImageCodecInfo*>(std::malloc(size));
  if (!codecs) return -1;
  Gdiplus::GetImageEncoders(count, size, codecs);
  int found = -1;
  for (UINT i = 0; i < count; ++i) {
    if (std::wcscmp(codecs[i].MimeType, L"image/jpeg") == 0) {
      *clsid = codecs[i].Clsid;
      found = static_cast<int>(i);
      break;
    }
  }
  std::free(codecs);
  return found;
}

std::string sanitize(const std::string& text) {
  std::string out = text;
  for (char& ch : out) {
    if (ch == '<' || ch == '>' || ch == ':' || ch == '"' || ch == '/' || ch == '\\' || ch == '|' || ch == '?' ||
        ch == '*' || static_cast<unsigned char>(ch) < 32) {
      ch = '_';
    }
  }
  if (out.empty()) out = "task";
  return out;
}

bool renderMarks(const std::string& original, const std::vector<ShotEllipse>& marks, const std::string& out,
                 std::string& error) {
  ensureGdiplus();
  Gdiplus::Bitmap source(utf8ToWide(original).c_str());
  if (source.GetLastStatus() != Gdiplus::Ok) {
    error = "无法读取原始图片";
    return false;
  }
  UINT width = source.GetWidth();
  UINT height = source.GetHeight();
  if (!width || !height) {
    error = "原始图片尺寸无效";
    return false;
  }
  Gdiplus::Bitmap canvas(width, height, PixelFormat32bppARGB);
  if (canvas.GetLastStatus() != Gdiplus::Ok) {
    error = "无法创建标注图片";
    return false;
  }
  {
    Gdiplus::Graphics graphics(&canvas);
    graphics.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
    graphics.DrawImage(&source, Gdiplus::Rect(0, 0, static_cast<INT>(width), static_cast<INT>(height)), 0, 0,
                       static_cast<INT>(width), static_cast<INT>(height), Gdiplus::UnitPixel);
    Gdiplus::REAL penWidth = static_cast<Gdiplus::REAL>(std::max(3.0, static_cast<double>(width) / 500.0));
    Gdiplus::Pen pen(Gdiplus::Color(255, 226, 32, 32), penWidth);
    for (const auto& mark : marks) {
      graphics.DrawEllipse(&pen, static_cast<Gdiplus::REAL>(mark.cx - mark.rx),
                           static_cast<Gdiplus::REAL>(mark.cy - mark.ry),
                           static_cast<Gdiplus::REAL>(mark.rx * 2.0), static_cast<Gdiplus::REAL>(mark.ry * 2.0));
    }
  }
  CLSID clsid{};
  if (jpegEncoderClsid(&clsid) < 0) {
    error = "系统缺少 JPEG 编码器";
    return false;
  }
  Gdiplus::EncoderParameters params{};
  ULONG quality = 92;
  params.Count = 1;
  params.Parameter[0].Guid = Gdiplus::EncoderQuality;
  params.Parameter[0].Type = Gdiplus::EncoderParameterValueTypeLong;
  params.Parameter[0].NumberOfValues = 1;
  params.Parameter[0].Value = &quality;
  if (canvas.Save(utf8ToWide(out).c_str(), &clsid, &params) != Gdiplus::Ok) {
    error = "写入标注图片失败";
    return false;
  }
  return true;
}

}  // namespace

namespace shot {

std::string directory(const std::string& exeDir, const std::string& taskId) {
  return joinPath(joinPath(exeDir, "camera\\shots"), sanitize(taskId));
}

bool create(const std::string& exeDir, const std::string& taskId, CameraShot& record) {
  std::string dir = directory(exeDir, taskId);
  if (!ensureDirectoryExists(dir)) return false;
  SYSTEMTIME st{};
  GetLocalTime(&st);
  char base[64];
  std::snprintf(base, sizeof(base), "shot-%04u%02u%02u-%02u%02u%02u-%03u", st.wYear, st.wMonth, st.wDay, st.wHour,
                st.wMinute, st.wSecond, st.wMilliseconds);
  record = CameraShot{};
  record.taskId = taskId;
  record.basePath = joinPath(dir, base);
  record.originalPath = record.basePath + ".jpg";
  record.markedPath = record.basePath + ".mark.jpg";
  record.metaPath = record.basePath + ".json";
  record.fileName = std::string(base) + ".jpg";
  return true;
}

bool save(CameraShot& record, std::string& error) {
  if (record.marks.empty()) {
    DeleteFileW(utf8ToWide(record.markedPath).c_str());
    record.marked = false;
    record.fileName = baseNameOf(record.originalPath);
  } else {
    if (!renderMarks(record.originalPath, record.marks, record.markedPath, error)) return false;
    record.marked = true;
    record.fileName = baseNameOf(record.markedPath);
  }
  nlohmann::json meta = nlohmann::json::object();
  meta["taskId"] = record.taskId;
  meta["code"] = record.code;
  meta["marked"] = record.marked;
  meta["fileName"] = record.fileName;
  meta["description"] = record.description;
  meta["savedAt"] = nowIso8601();
  meta["marks"] = nlohmann::json::array();
  for (const auto& mark : record.marks) {
    meta["marks"].push_back({{"cx", mark.cx}, {"cy", mark.cy}, {"rx", mark.rx}, {"ry", mark.ry}});
  }
  if (!writeTextFile(record.metaPath, meta.dump(2))) {
    error = "写入标注信息失败";
    return false;
  }
  return true;
}

bool load(CameraShot& record) {
  std::string text = readTextFile(record.metaPath);
  if (text.empty()) return false;
  try {
    auto meta = nlohmann::json::parse(text);
    if (!meta.is_object()) return false;
    record.code = meta.value("code", std::string());
    record.marked = meta.value("marked", false);
    record.fileName = meta.value("fileName", baseNameOf(record.originalPath));
    record.description = meta.value("description", std::string());
    record.marks.clear();
    if (meta.contains("marks") && meta["marks"].is_array()) {
      for (const auto& item : meta["marks"]) {
        if (!item.is_object()) continue;
        ShotEllipse mark;
        mark.cx = item.value("cx", 0.0);
        mark.cy = item.value("cy", 0.0);
        mark.rx = item.value("rx", 0.0);
        mark.ry = item.value("ry", 0.0);
        record.marks.push_back(mark);
      }
    }
  } catch (...) {
    return false;
  }
  return true;
}

bool remove(const CameraShot& record) {
  bool ok = true;
  for (const auto& path : {record.originalPath, record.markedPath, record.metaPath}) {
    if (path.empty()) continue;
    if (DeleteFileW(utf8ToWide(path).c_str()) == FALSE && GetLastError() != ERROR_FILE_NOT_FOUND) ok = false;
  }
  return ok;
}

std::string baseNameOf(const std::string& path) {
  size_t pos = path.find_last_of("\\/");
  return pos == std::string::npos ? path : path.substr(pos + 1);
}

}  // namespace shot
