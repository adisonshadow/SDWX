#include "http_client.h"

#include "util.h"

#include <windows.h>
#include <winhttp.h>

#include <string>

namespace {

struct HttpHandles {
  HINTERNET session = nullptr;
  HINTERNET connect = nullptr;
  HINTERNET request = nullptr;
  ~HttpHandles() {
    if (request) WinHttpCloseHandle(request);
    if (connect) WinHttpCloseHandle(connect);
    if (session) WinHttpCloseHandle(session);
  }
};

constexpr DWORD kMaxBodyBytes = 512 * 1024;

std::string httpErrorText(DWORD code) {
  switch (code) {
    case ERROR_WINHTTP_TIMEOUT:
      return "连接服务器超时";
    case ERROR_WINHTTP_NAME_NOT_RESOLVED:
      return "无法解析服务器地址";
    case ERROR_WINHTTP_CANNOT_CONNECT:
    case ERROR_WINHTTP_CONNECTION_ERROR:
      return "无法连接服务器";
    default:
      return "网络请求失败（错误 " + std::to_string(code) + "）";
  }
}

}  // namespace

HttpClientResult httpGetText(const std::string& url, int timeoutMs) {
  HttpClientResult result;
  if (url.empty()) {
    result.error = "API 地址为空";
    return result;
  }
  if (timeoutMs < 1000) timeoutMs = 1000;

  std::wstring wurl = utf8ToWide(url);
  URL_COMPONENTS parts{};
  parts.dwStructSize = sizeof(parts);
  wchar_t host[512]{};
  wchar_t path[4096]{};
  wchar_t extra[2048]{};
  parts.lpszHostName = host;
  parts.dwHostNameLength = 512;
  parts.lpszUrlPath = path;
  parts.dwUrlPathLength = 4096;
  parts.lpszExtraInfo = extra;
  parts.dwExtraInfoLength = 2048;
  if (!WinHttpCrackUrl(wurl.c_str(), 0, 0, &parts)) {
    result.error = "API 地址格式不正确";
    return result;
  }

  HttpHandles handles;
  handles.session = WinHttpOpen(L"measurement-adapter/1.0", WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME,
                                WINHTTP_NO_PROXY_BYPASS, 0);
  if (!handles.session) {
    result.error = "无法初始化网络请求";
    return result;
  }
  WinHttpSetTimeouts(handles.session, 3000, 3000, timeoutMs, timeoutMs);

  std::wstring hostName(parts.lpszHostName, parts.dwHostNameLength);
  handles.connect = WinHttpConnect(handles.session, hostName.c_str(), parts.nPort, 0);
  if (!handles.connect) {
    result.error = httpErrorText(GetLastError());
    return result;
  }

  std::wstring objectName(parts.lpszUrlPath, parts.dwUrlPathLength);
  if (objectName.empty()) objectName = L"/";
  objectName.append(parts.lpszExtraInfo, parts.dwExtraInfoLength);
  DWORD flags = (parts.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0;
  handles.request = WinHttpOpenRequest(handles.connect, L"GET", objectName.c_str(), nullptr, WINHTTP_NO_REFERER,
                                       WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
  if (!handles.request) {
    result.error = httpErrorText(GetLastError());
    return result;
  }

  if (!WinHttpSendRequest(handles.request, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0)) {
    result.error = httpErrorText(GetLastError());
    return result;
  }
  if (!WinHttpReceiveResponse(handles.request, nullptr)) {
    result.error = httpErrorText(GetLastError());
    return result;
  }

  DWORD code = 0;
  DWORD size = sizeof(code);
  if (!WinHttpQueryHeaders(handles.request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                           WINHTTP_HEADER_NAME_BY_INDEX, &code, &size, WINHTTP_NO_HEADER_INDEX)) {
    result.error = httpErrorText(GetLastError());
    return result;
  }
  result.status = static_cast<int>(code);

  std::string body;
  while (true) {
    DWORD available = 0;
    if (!WinHttpQueryDataAvailable(handles.request, &available)) {
      result.error = httpErrorText(GetLastError());
      return result;
    }
    if (available == 0) break;
    if (body.size() + available > kMaxBodyBytes) available = kMaxBodyBytes - static_cast<DWORD>(body.size());
    if (available == 0) break;
    std::string chunk(available, '\0');
    DWORD read = 0;
    if (!WinHttpReadData(handles.request, &chunk[0], available, &read) || read == 0) {
      result.error = httpErrorText(GetLastError());
      return result;
    }
    chunk.resize(read);
    body += chunk;
  }
  result.body = std::move(body);

  if (result.status < 200 || result.status >= 300) {
    result.error = "服务器返回 HTTP " + std::to_string(result.status);
    return result;
  }
  result.ok = true;
  return result;
}
