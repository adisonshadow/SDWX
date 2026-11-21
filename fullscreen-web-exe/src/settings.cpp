#include "settings.h"

#include "ui.h"

#include <windows.h>

#include <algorithm>
#include <vector>

namespace settings {
namespace {

constexpr wchar_t kAppKey[] = L"Software\\FullscreenWeb";
constexpr wchar_t kRunKey[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
constexpr wchar_t kAutoStartValue[] = L"FullscreenWeb";
constexpr wchar_t kLastUrlValue[] = L"LastUrl";

std::wstring ReadString(HKEY root, const wchar_t* subKey, const wchar_t* valueName) {
    DWORD type = 0;
    DWORD bytes = 0;
    if (RegGetValueW(root, subKey, valueName, RRF_RT_REG_SZ, &type, nullptr, &bytes) !=
            ERROR_SUCCESS ||
        bytes < sizeof(wchar_t)) {
        return {};
    }
    std::vector<wchar_t> buffer(bytes / sizeof(wchar_t) + 1, L'\0');
    DWORD size = static_cast<DWORD>(buffer.size() * sizeof(wchar_t));
    if (RegGetValueW(root, subKey, valueName, RRF_RT_REG_SZ, &type, buffer.data(), &size) !=
        ERROR_SUCCESS) {
        return {};
    }
    return std::wstring(buffer.data());
}

bool WriteString(HKEY root, const wchar_t* subKey, const wchar_t* valueName,
                 const std::wstring& value) {
    HKEY key = nullptr;
    if (RegCreateKeyExW(root, subKey, 0, nullptr, 0, KEY_SET_VALUE, nullptr, &key, nullptr) !=
        ERROR_SUCCESS) {
        return false;
    }
    const DWORD bytes = static_cast<DWORD>((value.size() + 1) * sizeof(wchar_t));
    const LSTATUS status =
        RegSetValueExW(key, valueName, 0, REG_SZ, reinterpret_cast<const BYTE*>(value.c_str()),
                       bytes);
    RegCloseKey(key);
    return status == ERROR_SUCCESS;
}

bool DeleteValue(HKEY root, const wchar_t* subKey, const wchar_t* valueName) {
    HKEY key = nullptr;
    if (RegOpenKeyExW(root, subKey, 0, KEY_SET_VALUE, &key) != ERROR_SUCCESS) {
        return true;
    }
    const LSTATUS status = RegDeleteValueW(key, valueName);
    RegCloseKey(key);
    return status == ERROR_SUCCESS || status == ERROR_FILE_NOT_FOUND;
}

std::wstring CommandExecutablePath(const std::wstring& command) {
    if (command.empty()) {
        return {};
    }
    if (command.front() == L'"') {
        const size_t end = command.find(L'"', 1);
        if (end != std::wstring::npos) {
            return command.substr(1, end - 1);
        }
        return command.substr(1);
    }
    const size_t space = command.find(L' ');
    return space == std::wstring::npos ? command : command.substr(0, space);
}

}  // namespace

std::wstring LoadLastUrl() {
    return ReadString(HKEY_CURRENT_USER, kAppKey, kLastUrlValue);
}

void SaveLastUrl(const std::wstring& value) {
    if (!value.empty()) {
        WriteString(HKEY_CURRENT_USER, kAppKey, kLastUrlValue, value);
    }
}

bool IsAutoStartEnabled() {
    const std::wstring command = ReadString(HKEY_CURRENT_USER, kRunKey, kAutoStartValue);
    if (command.empty()) {
        return false;
    }
    const std::wstring registered = CommandExecutablePath(command);
    const std::wstring current = ui::GetExePath();
    if (registered.empty() || current.empty()) {
        return false;
    }
    return CompareStringOrdinal(registered.c_str(), -1, current.c_str(), -1, TRUE) ==
           CSTR_EQUAL;
}

std::wstring AutoStartCommand() {
    return L"\"" + ui::GetExePath() + L"\" --autostart";
}

bool SetAutoStart(bool enabled) {
    if (!enabled) {
        return DeleteValue(HKEY_CURRENT_USER, kRunKey, kAutoStartValue);
    }
    return WriteString(HKEY_CURRENT_USER, kRunKey, kAutoStartValue, AutoStartCommand());
}

std::wstring WebViewUserDataFolder() {
    std::wstring base = ui::GetLocalAppData();
    std::wstring folder = base + L"\\FullscreenWeb\\WebView2";
    if (ui::EnsureDirectory(folder)) {
        return folder;
    }
    folder = ui::GetExeDir() + L"\\FullscreenWebData\\WebView2";
    if (ui::EnsureDirectory(folder)) {
        return folder;
    }
    return {};
}

std::wstring FixedRuntimeFolder() {
    const std::wstring folder = ui::GetExeDir() + L"\\WebView2Runtime";
    const std::wstring exe = folder + L"\\msedgewebview2.exe";
    const DWORD attributes = GetFileAttributesW(exe.c_str());
    if (attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_DIRECTORY) == 0) {
        return folder;
    }
    return {};
}

}  // namespace settings
