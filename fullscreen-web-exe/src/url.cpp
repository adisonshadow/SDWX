#include "url.h"

#include <windows.h>

#include <algorithm>
#include <cwctype>
#include <string_view>

namespace url {
namespace {

std::wstring Trim(std::wstring value) {
    auto isSpace = [](wchar_t c) {
        return std::iswspace(static_cast<wint_t>(c)) != 0 || c == 0x3000;
    };
    while (!value.empty() && isSpace(value.front())) {
        value.erase(value.begin());
    }
    while (!value.empty() && isSpace(value.back())) {
        value.pop_back();
    }
    return value;
}

std::wstring Lower(std::wstring value) {
    std::transform(value.begin(), value.end(), value.begin(),
                   [](wchar_t c) { return static_cast<wchar_t>(std::towlower(c)); });
    return value;
}

bool StartsWith(const std::wstring& value, std::wstring_view prefix) {
    return value.size() >= prefix.size() &&
           CompareStringOrdinal(value.c_str(), static_cast<int>(prefix.size()), prefix.data(),
                                static_cast<int>(prefix.size()), TRUE) == CSTR_EQUAL;
}

bool LooksLikeOtherScheme(const std::wstring& lower) {
    static constexpr std::wstring_view kSchemes[] = {
        L"mailto:", L"ftp:", L"ftps:", L"file:", L"javascript:", L"data:",
        L"about:",  L"chrome:", L"edge:", L"ws:", L"wss:", L"view-source:"};
    for (const auto scheme : kSchemes) {
        if (StartsWith(lower, scheme)) {
            return true;
        }
    }
    return false;
}

}  // namespace

NormalizedUrl Normalize(const std::wstring& input) {
    NormalizedUrl result;
    std::wstring value = Trim(input);

    if (value.size() >= 2) {
        const wchar_t first = value.front();
        const wchar_t last = value.back();
        if ((first == L'"' && last == L'"') || (first == L'\'' && last == L'\'')) {
            value = Trim(value.substr(1, value.size() - 2));
        }
    }

    if (value.empty()) {
        result.error = L"请输入网页地址。";
        return result;
    }
    if (value.size() > 8192) {
        result.error = L"网址过长。";
        return result;
    }

    for (wchar_t c : value) {
        if (c < 0x20 || c == 0x7F) {
            result.error = L"网址中包含无效字符。";
            return result;
        }
        if (std::iswspace(static_cast<wint_t>(c)) != 0 || c == 0x3000) {
            result.error = L"网址不能包含空格。";
            return result;
        }
    }

    const std::wstring lower = Lower(value);
    if (LooksLikeOtherScheme(lower)) {
        result.error = L"仅支持 http 或 https 网页。";
        return result;
    }

    const bool hasHttp = StartsWith(lower, L"http://");
    const bool hasHttps = StartsWith(lower, L"https://");
    if (!hasHttp && !hasHttps) {
        if (value.rfind(L"//", 0) == 0) {
            value = L"https:" + value;
        } else {
            const bool loopback = StartsWith(lower, L"localhost") ||
                                  StartsWith(lower, L"127.0.0.1") ||
                                  StartsWith(lower, L"[::1]") ||
                                  StartsWith(lower, L"0.0.0.0");
            value = (loopback ? L"http://" : L"https://") + value;
        }
    }

    const size_t schemeEnd = value.find(L"://");
    if (schemeEnd == std::wstring::npos) {
        result.error = L"网址格式不正确。";
        return result;
    }
    std::wstring authority = value.substr(schemeEnd + 3);
    const size_t authorityEnd = authority.find_first_of(L"/?#");
    if (authorityEnd != std::wstring::npos) {
        authority.resize(authorityEnd);
    }
    if (authority.empty()) {
        result.error = L"请输入完整的网址，例如 https://www.example.com。";
        return result;
    }
    const size_t at = authority.find_last_of(L'@');
    std::wstring hostPort = at == std::wstring::npos ? authority : authority.substr(at + 1);
    if (hostPort.empty() || hostPort.front() == L':' || hostPort.front() == L'.' ||
        hostPort.find(L'\\') != std::wstring::npos) {
        result.error = L"网址格式不正确，请检查域名。";
        return result;
    }

    result.ok = true;
    result.value = std::move(value);
    return result;
}

bool IsWebUrl(const std::wstring& value) {
    const std::wstring lower = Lower(value);
    return StartsWith(lower, L"http://") || StartsWith(lower, L"https://") ||
           StartsWith(lower, L"about:") || StartsWith(lower, L"file://") ||
           StartsWith(lower, L"data:");
}

}  // namespace url
