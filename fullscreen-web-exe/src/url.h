#pragma once

#include <string>

namespace url {

struct NormalizedUrl {
    bool ok = false;
    std::wstring value;
    std::wstring error;
};

NormalizedUrl Normalize(const std::wstring& input);

// True only for http, https, about, file and data URLs that are safe to hand to
// WebView2 or the shell.
bool IsWebUrl(const std::wstring& value);

}  // namespace url
