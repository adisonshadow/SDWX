#pragma once

#include <windows.h>

#include <optional>
#include <string>

std::optional<std::wstring> ShowAddressDialog(HWND owner, HINSTANCE instance,
                                               const std::wstring& currentUrl);
