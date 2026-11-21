#pragma once

#include <string>

namespace settings {

std::wstring LoadLastUrl();
void SaveLastUrl(const std::wstring& url);

bool IsAutoStartEnabled();
bool SetAutoStart(bool enabled);
std::wstring AutoStartCommand();

std::wstring WebViewUserDataFolder();
std::wstring FixedRuntimeFolder();

}  // namespace settings
