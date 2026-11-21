#pragma once

#include <string>

struct HttpClientResult {
  bool ok = false;
  int status = 0;
  std::string body;
  std::string error;
};

// 用 WinHTTP 发起 GET 请求。ok 表示拿到 2xx 响应；失败时 error 是可直接展示的中文原因。
HttpClientResult httpGetText(const std::string& url, int timeoutMs);
