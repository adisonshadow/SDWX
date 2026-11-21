#include "endoscope.h"

#include "util.h"

#include <windows.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <map>
#include <sstream>
#include <vector>

namespace {

constexpr size_t kMaxEvents = 300;
constexpr int kMaxWatchDirs = 24;
constexpr char kTinyJpeg[] =
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBxMTEhUTExMWFRUXGBcYGBgYGBoYGBgYGBgaGBgYGBgcIS4lHB4rIRgYJjgmKy8xNTU1GiQ7QDs0Py40NTEBDAwMEA8QHhISHjQrJCs0NDQ2NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NP/AABEIAAEAAQMBIgACEQEDEQH/xAAUAAEAAAAAAAAAAAAAAAAAAAAH/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AfwD/2Q==";

std::string trim(const std::string& text) {
  size_t first = 0;
  while (first < text.size() && (text[first] == ' ' || text[first] == '\t' || text[first] == '\r' || text[first] == '\n')) ++first;
  size_t last = text.size();
  while (last > first && (text[last - 1] == ' ' || text[last - 1] == '\t' || text[last - 1] == '\r' || text[last - 1] == '\n')) --last;
  return text.substr(first, last - first);
}

std::string lowerAscii(std::string text) {
  for (char& ch : text) {
    if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
  }
  return text;
}

bool startsWith(const std::string& text, const std::string& prefix) {
  return text.size() >= prefix.size() && text.compare(0, prefix.size(), prefix) == 0;
}

bool endsWith(const std::string& text, const std::string& suffix) {
  return text.size() >= suffix.size() && text.compare(text.size() - suffix.size(), suffix.size(), suffix) == 0;
}

std::string extensionOf(const std::string& name) {
  size_t dot = name.find_last_of('.');
  if (dot == std::string::npos || dot + 1 >= name.size()) return "";
  return lowerAscii(name.substr(dot + 1));
}

std::string stemOf(const std::string& name) {
  size_t dot = name.find_last_of('.');
  return dot == std::string::npos ? name : name.substr(0, dot);
}

std::string baseNameOf(const std::string& file) {
  std::string base = stemOf(file);
  std::string lower = lowerAscii(base);
  if (endsWith(lower, "_l") || endsWith(lower, "_r")) base.resize(base.size() - 2);
  return base;
}

bool isImageName(const std::string& name) {
  std::string ext = extensionOf(name);
  return ext == "png" || ext == "jpg" || ext == "jpeg";
}

std::string kindText(const std::string& kind) {
  if (kind == "measure") return "新测量";
  if (kind == "capture") return "新拍照";
  if (kind == "freeze") return "新冻结";
  if (kind == "report") return "新报告";
  if (kind == "scan") return "手动拉取";
  return "新文件";
}

std::string formatBytes(long long bytes) {
  char buffer[64];
  if (bytes < 1024) {
    std::snprintf(buffer, sizeof(buffer), "%lld B", bytes);
  } else if (bytes < 1024LL * 1024LL) {
    std::snprintf(buffer, sizeof(buffer), "%.1f KB", static_cast<double>(bytes) / 1024.0);
  } else {
    std::snprintf(buffer, sizeof(buffer), "%.2f MB", static_cast<double>(bytes) / (1024.0 * 1024.0));
  }
  return buffer;
}

std::string shellQuote(const std::string& text) {
  std::string out = "'";
  for (char ch : text) {
    if (ch == '\'') out += "'\\''";
    else out += ch;
  }
  out += "'";
  return out;
}

std::string winQuote(const std::string& text) {
  std::string out = "\"";
  for (char ch : text) {
    if (ch == '"') out += "\\\"";
    else out += ch;
  }
  out += "\"";
  return out;
}

std::string localDateTimeText() {
  SYSTEMTIME st{};
  GetLocalTime(&st);
  char buffer[40];
  std::snprintf(buffer, sizeof(buffer), "%04u-%02u-%02u %02u:%02u:%02u", st.wYear, st.wMonth, st.wDay, st.wHour,
                st.wMinute, st.wSecond);
  return buffer;
}

std::string dateStamp() {
  SYSTEMTIME st{};
  GetLocalTime(&st);
  char buffer[16];
  std::snprintf(buffer, sizeof(buffer), "%04u%02u%02u", st.wYear, st.wMonth, st.wDay);
  return buffer;
}

std::string compactTime() {
  SYSTEMTIME st{};
  GetLocalTime(&st);
  char buffer[20];
  std::snprintf(buffer, sizeof(buffer), "%04u%02u%02u-%02u%02u%02u", st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute,
                st.wSecond);
  return buffer;
}

std::string getEnv(const wchar_t* name) {
  wchar_t buffer[MAX_PATH * 2];
  DWORD length = GetEnvironmentVariableW(name, buffer, static_cast<DWORD>(sizeof(buffer) / sizeof(buffer[0])));
  if (length == 0 || length >= sizeof(buffer) / sizeof(buffer[0])) return "";
  return wideToUtf8(std::wstring(buffer, length));
}

std::string localAppData() {
  std::string value = getEnv(L"LOCALAPPDATA");
  if (!value.empty()) return value;
  std::string profile = getEnv(L"USERPROFILE");
  return profile.empty() ? "" : joinPath(profile, "AppData\\Local");
}

bool fileExists(const std::string& path) {
  DWORD attr = GetFileAttributesW(utf8ToWide(path).c_str());
  return attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY);
}

// 取文件所在目录（不含末尾分隔符）；没有分隔符时返回空串。
std::string parentDir(const std::string& path) {
  size_t pos = path.find_last_of("\\/");
  if (pos == std::string::npos || pos == 0) return "";
  return path.substr(0, pos);
}

bool directoryExists(const std::string& path) {
  DWORD attr = GetFileAttributesW(utf8ToWide(path).c_str());
  return attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY);
}

long long fileSize(const std::string& path) {
  WIN32_FILE_ATTRIBUTE_DATA data{};
  if (!GetFileAttributesExW(utf8ToWide(path).c_str(), GetFileExInfoStandard, &data)) return -1;
  return (static_cast<long long>(data.nFileSizeHigh) << 32) | data.nFileSizeLow;
}

bool ensureDirectory(const std::string& path) {
  std::wstring wide = utf8ToWide(path);
  if (wide.empty()) return false;
  std::wstring current;
  for (size_t i = 0; i < wide.size(); ++i) {
    current += wide[i];
    if ((wide[i] == L'\\' || wide[i] == L'/') && current.size() > 3) {
      CreateDirectoryW(current.c_str(), nullptr);
    }
  }
  if (CreateDirectoryW(wide.c_str(), nullptr)) return true;
  return GetLastError() == ERROR_ALREADY_EXISTS || directoryExists(path);
}

bool directoryWritable(const std::string& path) {
  if (!ensureDirectory(path)) return false;
  std::string probe = joinPath(path, ".write-test");
  HANDLE handle = CreateFileW(utf8ToWide(probe).c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                              FILE_ATTRIBUTE_TEMPORARY, nullptr);
  if (handle == INVALID_HANDLE_VALUE) return false;
  CloseHandle(handle);
  DeleteFileW(utf8ToWide(probe).c_str());
  return true;
}

std::string readBinaryFile(const std::string& path) {
  std::ifstream in(utf8ToWide(path).c_str(), std::ios::binary);
  if (!in) return "";
  in.seekg(0, std::ios::end);
  std::streamoff size = in.tellg();
  if (size <= 0) return "";
  in.seekg(0, std::ios::beg);
  std::string data(static_cast<size_t>(size), '\0');
  in.read(&data[0], size);
  return data;
}

bool writeBinaryFile(const std::string& path, const std::string& data) {
  std::ofstream out(utf8ToWide(path).c_str(), std::ios::binary | std::ios::trunc);
  if (!out) return false;
  out.write(data.data(), static_cast<std::streamsize>(data.size()));
  return static_cast<bool>(out);
}

std::string base64Encode(const std::string& data) {
  static const char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve((data.size() + 2) / 3 * 4);
  size_t i = 0;
  while (i + 2 < data.size()) {
    unsigned int value = (static_cast<unsigned char>(data[i]) << 16) |
                         (static_cast<unsigned char>(data[i + 1]) << 8) |
                         static_cast<unsigned char>(data[i + 2]);
    out += table[(value >> 18) & 0x3F];
    out += table[(value >> 12) & 0x3F];
    out += table[(value >> 6) & 0x3F];
    out += table[value & 0x3F];
    i += 3;
  }
  if (i < data.size()) {
    unsigned int value = static_cast<unsigned char>(data[i]) << 16;
    bool two = i + 1 < data.size();
    if (two) value |= static_cast<unsigned char>(data[i + 1]) << 8;
    out += table[(value >> 18) & 0x3F];
    out += table[(value >> 12) & 0x3F];
    out += two ? table[(value >> 6) & 0x3F] : '=';
    out += '=';
  }
  return out;
}

std::string base64Decode(const std::string& text) {
  auto valueOf = [](char ch) -> int {
    if (ch >= 'A' && ch <= 'Z') return ch - 'A';
    if (ch >= 'a' && ch <= 'z') return ch - 'a' + 26;
    if (ch >= '0' && ch <= '9') return ch - '0' + 52;
    if (ch == '+') return 62;
    if (ch == '/') return 63;
    return -1;
  };
  std::string out;
  int buffer = 0;
  int bits = 0;
  for (char ch : text) {
    if (ch == '=' || ch == '\r' || ch == '\n' || ch == ' ' || ch == '\t') continue;
    int value = valueOf(ch);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += static_cast<char>((buffer >> bits) & 0xFF);
    }
  }
  return out;
}

std::string mimeFor(const std::string& name) {
  std::string ext = extensionOf(name);
  if (ext == "jpg" || ext == "jpeg") return "image/jpeg";
  if (ext == "png") return "image/png";
  if (ext == "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (ext == "doc") return "application/msword";
  return "application/octet-stream";
}

std::string csvField(const std::string& text) {
  bool quote = text.find_first_of(",\"\r\n") != std::string::npos;
  if (!quote) return text;
  std::string out = "\"";
  for (char ch : text) {
    if (ch == '"') out += "\"\"";
    else out += ch;
  }
  out += "\"";
  return out;
}

std::vector<std::string> splitWhitespace(const std::string& text) {
  std::vector<std::string> parts;
  std::istringstream stream(text);
  std::string item;
  while (stream >> item) parts.push_back(item);
  return parts;
}

std::string remoteJoin(const std::string& dir, const std::string& name) {
  if (dir.empty()) return name;
  if (dir.back() == '/') return dir + name;
  return dir + "/" + name;
}

std::string baseNameOnly(const std::string& path) {
  size_t pos = path.find_last_of("\\/");
  return pos == std::string::npos ? path : path.substr(pos + 1);
}

std::string parentName(const std::string& path) {
  std::string trimmed = path;
  while (!trimmed.empty() && (trimmed.back() == '\\' || trimmed.back() == '/')) trimmed.pop_back();
  size_t pos = trimmed.find_last_of("\\/");
  return pos == std::string::npos ? trimmed : trimmed.substr(pos + 1);
}

bool samePath(const std::string& a, const std::string& b) {
  return lowerAscii(a) == lowerAscii(b);
}

}  // namespace

EndoscopeService::EndoscopeService(std::string exeDir) : exeDir_(std::move(exeDir)) {
  status_.enabled = true;
  status_.downloadDir = joinPath(exeDir_, "endoscope\\downloads");
  status_.logDir = joinPath(exeDir_, "endoscope\\logs");
  loadConfig();
}

EndoscopeService::~EndoscopeService() { stop(); }

void EndoscopeService::setUiNotify(UiNotify notify) { uiNotify_ = std::move(notify); }

void EndoscopeService::setBalloonNotify(BalloonNotify notify) { balloonNotify_ = std::move(notify); }

void EndoscopeService::setTaskSink(TaskSink sink) { taskSink_ = std::move(sink); }

void EndoscopeService::start() {
  if (running_.exchange(true)) return;
  loadConfig();
  worker_ = std::thread([this] { run(); });
}

void EndoscopeService::stop() {
  if (!running_.exchange(false)) return;
  if (worker_.joinable()) worker_.join();
  stopWatch();
}

long long EndoscopeService::nowMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

std::string EndoscopeService::localTimeText() {
  SYSTEMTIME st{};
  GetLocalTime(&st);
  char buffer[16];
  std::snprintf(buffer, sizeof(buffer), "%02u:%02u:%02u", st.wHour, st.wMinute, st.wSecond);
  return buffer;
}

std::string EndoscopeService::compactTime() {
  SYSTEMTIME st{};
  GetLocalTime(&st);
  char buffer[24];
  std::snprintf(buffer, sizeof(buffer), "%04u%02u%02u-%02u%02u%02u", st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute,
                st.wSecond);
  return buffer;
}

void EndoscopeService::loadConfig() {
  EndoscopeConfig config;
  config.downloadDir = joinPath(exeDir_, "endoscope\\downloads");
  config.logDir = joinPath(exeDir_, "endoscope\\logs");

  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto root = nlohmann::json::parse(text);
      if (root.is_object() && root.contains("endoscope") && root["endoscope"].is_object()) {
        const auto& e = root["endoscope"];
        if (e.contains("enabled") && e["enabled"].is_boolean()) config.enabled = e["enabled"].get<bool>();
        if (e.contains("autoPull") && e["autoPull"].is_boolean()) config.autoPull = e["autoPull"].get<bool>();
        if (e.contains("autoAttach") && e["autoAttach"].is_boolean()) config.autoAttach = e["autoAttach"].get<bool>();
        if (e.contains("watchExternal") && e["watchExternal"].is_boolean()) {
          config.watchExternal = e["watchExternal"].get<bool>();
        }
        if (e.contains("watchInternal") && e["watchInternal"].is_boolean()) {
          config.watchInternal = e["watchInternal"].get<bool>();
        }
        if (e.contains("debounceMs") && e["debounceMs"].is_number_integer()) {
          int ms = e["debounceMs"].get<int>();
          if (ms >= 300 && ms <= 10000) config.debounceMs = ms;
        }
        if (e.contains("adbPath") && e["adbPath"].is_string()) config.adbPath = e["adbPath"].get<std::string>();
        if (e.contains("serial") && e["serial"].is_string()) config.serial = e["serial"].get<std::string>();
        if (e.contains("storageRoot") && e["storageRoot"].is_string()) {
          config.storageRoot = e["storageRoot"].get<std::string>();
        }
        if (e.contains("downloadDir") && e["downloadDir"].is_string() && !e["downloadDir"].get<std::string>().empty()) {
          config.downloadDir = e["downloadDir"].get<std::string>();
        }
        if (e.contains("logDir") && e["logDir"].is_string() && !e["logDir"].get<std::string>().empty()) {
          config.logDir = e["logDir"].get<std::string>();
        }
      }
    } catch (...) {
    }
  }

  forceDisabled_ = false;
  if (const char* env = std::getenv("MEASUREMENT_ENDOSCOPE")) {
    if (std::string(env) == "0") forceDisabled_ = true;
  }
  if (const char* env = std::getenv("MEASUREMENT_ADB")) {
    if (*env) config.adbPath = env;
  }
  if (const char* env = std::getenv("MEASUREMENT_ENDOSCOPE_DEBOUNCE_MS")) {
    char* end = nullptr;
    long value = std::strtol(env, &end, 10);
    if (end != env && *end == '\0' && value >= 300 && value <= 10000) config.debounceMs = static_cast<int>(value);
  }

  std::lock_guard<std::mutex> lock(mu_);
  config_ = config;
  status_.enabled = config.enabled && !forceDisabled_;
  status_.autoPull = config.autoPull;
  status_.autoAttach = config.autoAttach;
  status_.downloadDir = config.downloadDir;
  status_.logDir = config.logDir;
}

void EndoscopeService::saveConfig() const {
  nlohmann::json root = nlohmann::json::object();
  std::string text = readTextFile(joinPath(exeDir_, "config.json"));
  if (!text.empty()) {
    try {
      auto parsed = nlohmann::json::parse(text);
      if (parsed.is_object()) root = std::move(parsed);
    } catch (...) {
    }
  }
  root["endoscope"] = {
      {"enabled", config_.enabled},
      {"autoPull", config_.autoPull},
      {"autoAttach", config_.autoAttach},
      {"watchExternal", config_.watchExternal},
      {"watchInternal", config_.watchInternal},
      {"debounceMs", config_.debounceMs},
      {"adbPath", config_.adbPath},
      {"serial", config_.serial},
      {"storageRoot", config_.storageRoot},
      {"downloadDir", config_.downloadDir},
      {"logDir", config_.logDir},
  };
  writeTextFile(joinPath(exeDir_, "config.json"), dumpJson(root));
}

EndoscopeConfig EndoscopeService::config() const {
  std::lock_guard<std::mutex> lock(mu_);
  return config_;
}

void EndoscopeService::applySettings(bool enabled, bool autoPull, bool autoAttach) {
  {
    std::lock_guard<std::mutex> lock(mu_);
    config_.enabled = enabled;
    config_.autoPull = autoPull;
    config_.autoAttach = autoAttach;
    forceDisabled_ = false;
    status_.enabled = enabled;
    status_.autoPull = autoPull;
    status_.autoAttach = autoAttach;
    saveConfig();
  }
  restart_ = true;
  if (uiNotify_) uiNotify_();
}

void EndoscopeService::setEnabled(bool enabled) {
  EndoscopeConfig current = config();
  applySettings(enabled, current.autoPull, current.autoAttach);
}

void EndoscopeService::requestRestart() { restart_ = true; }

void EndoscopeService::setStatusError(const std::string& error) {
  std::lock_guard<std::mutex> lock(mu_);
  status_.watchError = error;
}

EndoscopeService::ProcResult EndoscopeService::runProcess(const std::string& exe, const std::string& args, int timeoutMs) {
  ProcResult result;
  if (exe.empty()) return result;
  std::wstring wexe = utf8ToWide(exe);
  std::wstring wargs = utf8ToWide(args);
  std::wstring command = L"\"" + wexe + L"\"";
  if (!wargs.empty()) {
    command += L" ";
    command += wargs;
  }

  wchar_t tempPath[MAX_PATH]{};
  wchar_t tempFile[MAX_PATH]{};
  DWORD tempLength = GetTempPathW(MAX_PATH, tempPath);
  if (tempLength == 0 || tempLength >= MAX_PATH) return result;
  if (GetTempFileNameW(tempPath, L"sdw", 0, tempFile) == 0) return result;

  SECURITY_ATTRIBUTES sa{};
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;
  HANDLE output = CreateFileW(tempFile, GENERIC_WRITE | GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa,
                              CREATE_ALWAYS, FILE_ATTRIBUTE_TEMPORARY, nullptr);
  if (output == INVALID_HANDLE_VALUE) {
    DeleteFileW(tempFile);
    return result;
  }

  HANDLE input = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);

  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES;
  si.wShowWindow = SW_HIDE;
  si.hStdOutput = output;
  si.hStdError = output;
  si.hStdInput = input;

  PROCESS_INFORMATION pi{};
  BOOL started = CreateProcessW(wexe.c_str(), command.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr,
                                &si, &pi);
  CloseHandle(output);
  if (input != INVALID_HANDLE_VALUE) CloseHandle(input);
  if (!started) {
    DeleteFileW(tempFile);
    return result;
  }
  result.launched = true;
  DWORD wait = WaitForSingleObject(pi.hProcess, static_cast<DWORD>(timeoutMs > 0 ? timeoutMs : 10000));
  if (wait == WAIT_TIMEOUT) {
    TerminateProcess(pi.hProcess, 1);
    WaitForSingleObject(pi.hProcess, 2000);
  }
  DWORD code = 0;
  if (GetExitCodeProcess(pi.hProcess, &code)) result.exitCode = code;
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);

  std::ifstream in(tempFile, std::ios::binary);
  if (in) {
    std::ostringstream stream;
    stream << in.rdbuf();
    result.output = stream.str();
  }
  DeleteFileW(tempFile);
  return result;
}

EndoscopeService::ProcResult EndoscopeService::runAdb(const std::string& args, int timeoutMs, bool withSerial) {
  std::lock_guard<std::mutex> lock(adbMu_);
  std::string full;
  if (withSerial && !deviceSerial_.empty()) {
    full = "-s ";
    full += deviceSerial_;
    full += " ";
  }
  full += args;
  return runProcess(adbExecutable_, full, timeoutMs);
}

EndoscopeService::ProcResult EndoscopeService::adbShell(const std::string& command, int timeoutMs) {
  return runAdb("shell " + winQuote(command), timeoutMs, true);
}

void EndoscopeService::ensureInstalledAdb() {
  std::string local = localAppData();
  if (local.empty()) return;
  std::string target = joinPath(local, "SDWX\\platform-tools");
  std::string source = joinPath(exeDir_, "platform-tools");
  if (!fileExists(joinPath(source, "adb.exe")) || samePath(source, target)) return;
  // 随包 ADB 换过版本（例如 Windows 7 兼容版）时刷新用户目录里的旧副本。
  std::string sourceRevision = trim(readTextFile(joinPath(source, "source.properties")));
  std::string targetRevision = trim(readTextFile(joinPath(target, "source.properties")));
  bool installed = fileExists(joinPath(target, "adb.exe"));
  if (installed) {
    if (!sourceRevision.empty() && sourceRevision == targetRevision) return;
    if (sourceRevision.empty() && fileSize(joinPath(source, "adb.exe")) == fileSize(joinPath(target, "adb.exe"))) {
      return;
    }
  }
  std::string error;
  copyTree(source, target, error);
}

bool EndoscopeService::resolveAdb(std::string& error) {
  ensureInstalledAdb();
  std::vector<std::string> candidates;
  std::string local = localAppData();
  std::string localAdbDir = local.empty() ? "" : joinPath(local, "SDWX\\platform-tools");
  std::string sourceRevision = trim(readTextFile(joinPath(exeDir_, "platform-tools\\source.properties")));
  // 用户目录里的副本没刷新成功时（比如 adb 还在运行），宁可用程序目录里的新版本，
  // 也不要用旧版本；否则 Windows 7 上会弹 KERNEL32 入口点错误。
  auto isStaleInstalledCopy = [&](const std::string& adbPath) {
    if (localAdbDir.empty() || sourceRevision.empty()) return false;
    std::string dir = parentDir(adbPath);
    if (!samePath(dir, localAdbDir)) return false;
    return trim(readTextFile(joinPath(dir, "source.properties"))) != sourceRevision;
  };
  auto addCandidate = [&](const std::string& path) {
    if (path.empty()) return;
    std::string candidate = path;
    if (directoryExists(candidate)) candidate = joinPath(candidate, "adb.exe");
    if (!fileExists(candidate) || isStaleInstalledCopy(candidate)) return;
    candidates.push_back(candidate);
  };

  EndoscopeConfig settings = this->config();
  addCandidate(settings.adbPath);
  if (!local.empty()) {
    addCandidate(localAdbDir);
  }
  // 随包 ADB 优先于用户目录里的 SDK 副本，保证 Windows 7 上不会跑到不兼容的 adb。
  addCandidate(joinPath(exeDir_, "platform-tools"));
  if (!local.empty()) {
    addCandidate(joinPath(local, "Android\\Sdk\\platform-tools"));
  }
  std::string profile = getEnv(L"USERPROFILE");
  if (!profile.empty()) addCandidate(joinPath(profile, "platform-tools"));
  addCandidate(joinPath(exeDir_, "adb.exe"));

  std::string chosen;
  for (const auto& candidate : candidates) {
    if (fileExists(candidate)) {
      chosen = candidate;
      break;
    }
  }
  if (chosen.empty()) {
    wchar_t found[MAX_PATH * 2]{};
    if (SearchPathW(nullptr, L"adb.exe", nullptr, static_cast<DWORD>(sizeof(found) / sizeof(found[0])), found, nullptr) > 0) {
      chosen = wideToUtf8(found);
    }
  }
  if (chosen.empty()) {
    error = "未找到 adb.exe。可点击“安装 ADB”使用随程序附带的 platform-tools。";
    std::lock_guard<std::mutex> lock(mu_);
    status_.adbInstalled = false;
    status_.adbPath.clear();
    status_.adbVersion.clear();
    status_.adbError = error;
    return false;
  }

  std::lock_guard<std::mutex> lock(adbMu_);
  adbExecutable_ = chosen;
  ProcResult version = runProcess(adbExecutable_, "version", 8000);
  std::string versionText;
  std::string bridgeVersion;
  std::istringstream stream(version.output);
  std::string line;
  while (std::getline(stream, line)) {
    line = trim(line);
    if (line.empty()) continue;
    if (startsWith(line, "Android Debug Bridge")) {
      bridgeVersion = line;
      size_t pos = line.find("version ");
      if (pos != std::string::npos) bridgeVersion = line.substr(pos + 8);
      continue;
    }
    // 新版 adb 第二行是 "Version 37.0.1-..."; 用它便于分辨随包版本（Windows 7 用 34.0.4）。
    if (startsWith(line, "Version ")) {
      versionText = line.substr(8);
      break;
    }
  }
  if (versionText.empty()) versionText = bridgeVersion;
  {
    std::lock_guard<std::mutex> statusLock(mu_);
    status_.adbInstalled = true;
    status_.adbPath = chosen;
    status_.adbVersion = versionText;
    status_.adbError.clear();
  }
  return true;
}

bool EndoscopeService::probeDevice() {
  {
    std::lock_guard<std::mutex> lock(mu_);
    status_.deviceConnected = false;
    status_.deviceSerial.clear();
    status_.deviceModel.clear();
    status_.deviceState.clear();
    status_.watchError.clear();
  }
  runAdb("start-server", 15000, false);
  ProcResult devices = runAdb("devices -l", 10000, false);
  if (!devices.launched) {
    setStatusError("无法运行 adb devices");
    return false;
  }

  EndoscopeConfig settings = this->config();
  std::string chosen;
  std::string chosenModel;
  std::string stateHint;
  std::istringstream stream(devices.output);
  std::string line;
  while (std::getline(stream, line)) {
    line = trim(line);
    if (line.empty() || startsWith(line, "List of devices") || startsWith(line, "*")) continue;
    std::vector<std::string> parts = splitWhitespace(line);
    if (parts.size() < 2) continue;
    const std::string& serial = parts[0];
    const std::string& state = parts[1];
    std::string model;
    for (size_t i = 2; i < parts.size(); ++i) {
      if (startsWith(parts[i], "model:")) model = parts[i].substr(6);
    }
    if (state == "unauthorized") stateHint = "设备未授权，请在设备屏幕上允许 USB 调试";
    else if (state == "offline") stateHint = "设备离线，请重新插拔 USB";
    if (state != "device") continue;
    if (!settings.serial.empty() && serial != settings.serial) continue;
    if (chosen.empty()) {
      chosen = serial;
      chosenModel = model;
    }
  }

  if (chosen.empty()) {
    std::lock_guard<std::mutex> lock(mu_);
    status_.deviceState = stateHint.empty() ? "disconnected" : "unauthorized";
    status_.watchError = stateHint.empty() ? "未连接 USB 设备" : stateHint;
    return false;
  }

  std::string model = chosenModel;
  if (model.empty()) {
    ProcResult prop = runAdb("shell getprop ro.product.model", 6000, true);
    model = trim(prop.output);
  }
  {
    std::lock_guard<std::mutex> lock(mu_);
    deviceSerial_ = chosen;
    status_.deviceConnected = true;
    status_.deviceSerial = chosen;
    status_.deviceModel = model;
    status_.deviceState = "device";
    status_.watchError.clear();
  }
  return true;
}

bool EndoscopeService::remoteDirectoryExists(const std::string& dir) {
  ProcResult result = adbShell("[ -d " + shellQuote(dir) + " ] && echo 1 || echo 0", 6000);
  return trim(result.output).find('1') != std::string::npos;
}

std::vector<std::string> EndoscopeService::discoverWatchDirs() {
  EndoscopeConfig settings = this->config();
  std::vector<std::string> dirs;
  auto add = [&](const std::string& dir) {
    if (dir.empty()) return;
    for (const auto& existing : dirs) {
      if (samePath(existing, dir)) return;
    }
    if (remoteDirectoryExists(dir)) dirs.push_back(dir);
  };

  std::string root = settings.storageRoot;
  if (settings.watchExternal) {
    if (root.empty() || !remoteDirectoryExists(root)) {
      root.clear();
      ProcResult volumes = adbShell("ls -1 /storage", 8000);
      std::istringstream stream(volumes.output);
      std::string line;
      while (std::getline(stream, line)) {
        line = trim(line);
        if (line.size() < 8 || line.size() > 12) continue;
        bool match = true;
        int dashes = 0;
        for (size_t i = 0; i < line.size(); ++i) {
          char ch = line[i];
          if (ch == '-') {
            ++dashes;
            continue;
          }
          bool hex = (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
          if (!hex) {
            match = false;
            break;
          }
        }
        if (match && dashes == 1) {
          root = "/storage/" + line;
          break;
        }
      }
    }
    if (!root.empty()) {
      // 报告目录可能还没被设备创建，先建出来再监听，避免第一次出报告时漏掉。
      adbShell("mkdir -p " + shellQuote(root + "/report"), 5000);
      add(root);
      add(root + "/capture");
      add(root + "/freeze");
      add(root + "/measure");
      add(root + "/report");
    }
  }

  if (settings.watchInternal) {
    adbShell("mkdir -p /sdcard/endoscope/report", 5000);
    add("/sdcard");
    add("/sdcard/endoscope");
    add("/sdcard/endoscope/capture");
    add("/sdcard/endoscope/freeze");
    add("/sdcard/endoscope/measure");
    add("/sdcard/endoscope/report");
    add("/storage/emulated/0/endoscope/capture");
    add("/storage/emulated/0/endoscope/measure");
    add("/storage/emulated/0/endoscope/report");
    adbShell("mkdir -p /storage/emulated/0/report", 5000);
    add("/storage/emulated/0/report");
    // 没识别出外置卡卷标时，/sdcard 就是外置卡，报告目录按 /sdcard/report 兜底。
    if (settings.watchExternal && root.empty()) {
      adbShell("mkdir -p /sdcard/report", 5000);
      add("/sdcard/report");
    }
  }

  {
    std::lock_guard<std::mutex> lock(mu_);
    for (const auto& extra : extraWatchDirs_) {
      bool exists = false;
      for (const auto& existing : dirs) {
        if (samePath(existing, extra)) {
          exists = true;
          break;
        }
      }
      if (!exists) dirs.push_back(extra);
    }
  }

  if (dirs.size() > static_cast<size_t>(kMaxWatchDirs)) dirs.resize(kMaxWatchDirs);
  return dirs;
}

bool EndoscopeService::startWatch(const std::vector<std::string>& dirs, std::string& error) {
  if (dirs.empty()) {
    error = "没有可监听的目录";
    return false;
  }
  std::string command = "inotifyd -";
  for (const auto& dir : dirs) command += " " + shellQuote(dir);

  std::string args;
  if (!deviceSerial_.empty()) args = "-s " + deviceSerial_ + " ";
  args += "shell " + winQuote(command);

  SECURITY_ATTRIBUTES sa{};
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;
  HANDLE read = nullptr;
  HANDLE write = nullptr;
  if (!CreatePipe(&read, &write, &sa, 0)) {
    error = "无法创建监听管道";
    return false;
  }
  SetHandleInformation(read, HANDLE_FLAG_INHERIT, 0);

  HANDLE input = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);

  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES;
  si.wShowWindow = SW_HIDE;
  si.hStdOutput = write;
  si.hStdError = write;
  si.hStdInput = input;

  PROCESS_INFORMATION pi{};
  std::wstring wexe = utf8ToWide(adbExecutable_);
  std::wstring wargs = utf8ToWide(args);
  std::wstring full = L"\"" + wexe + L"\" " + wargs;
  BOOL started = CreateProcessW(wexe.c_str(), full.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr,
                                &si, &pi);
  CloseHandle(write);
  if (input != INVALID_HANDLE_VALUE) CloseHandle(input);
  if (!started) {
    CloseHandle(read);
    error = "无法启动 inotifyd";
    return false;
  }

  watchProcess_ = pi.hProcess;
  watchRead_ = read;
  CloseHandle(pi.hThread);
  Sleep(300);
  DWORD code = 0;
  if (GetExitCodeProcess(pi.hProcess, &code) && code != STILL_ACTIVE) {
    std::string output;
    readWatchOutput(output);
    stopWatch();
    error = trim(output);
    if (error.empty()) error = "inotifyd 启动后立即退出";
    return false;
  }
  return true;
}

void EndoscopeService::stopWatch() {
  HANDLE process = static_cast<HANDLE>(watchProcess_);
  HANDLE read = static_cast<HANDLE>(watchRead_);
  watchProcess_ = nullptr;
  watchRead_ = nullptr;
  if (process) {
    TerminateProcess(process, 0);
    WaitForSingleObject(process, 2000);
    CloseHandle(process);
  }
  if (read) CloseHandle(read);
  readBuffer_.clear();
  pending_.clear();
  std::lock_guard<std::mutex> lock(mu_);
  status_.watching = false;
}

bool EndoscopeService::readWatchOutput(std::string& output) {
  HANDLE read = static_cast<HANDLE>(watchRead_);
  if (!read) return false;
  DWORD available = 0;
  if (!PeekNamedPipe(read, nullptr, 0, nullptr, &available, nullptr)) return false;
  if (available == 0) return true;
  char buffer[8192];
  DWORD readBytes = 0;
  if (!ReadFile(read, buffer, std::min<DWORD>(available, static_cast<DWORD>(sizeof(buffer))), &readBytes, nullptr)) {
    return false;
  }
  if (readBytes > 0) output.assign(buffer, readBytes);
  return true;
}

bool EndoscopeService::watchRunning() const {
  HANDLE process = static_cast<HANDLE>(watchProcess_);
  if (!process) return false;
  DWORD code = 0;
  if (!GetExitCodeProcess(process, &code)) return false;
  return code == STILL_ACTIVE;
}

std::string EndoscopeService::classify(const std::string& dir, const std::string& file, std::string& base) const {
  std::string lowerDir = lowerAscii(dir);
  std::string lowerFile = lowerAscii(file);
  std::string ext = extensionOf(lowerFile);
  bool measureDir = endsWith(lowerDir, "/measure") || endsWith(lowerDir, "\\measure");
  bool captureDir = endsWith(lowerDir, "/capture") || endsWith(lowerDir, "\\capture");
  bool freezeDir = endsWith(lowerDir, "/freeze") || endsWith(lowerDir, "\\freeze");
  if (ext == "docx" || ext == "doc") {
    // 设备生成的测量报告：不参与图片合并，单独作为一条报告事件。
    base = baseNameOf(file);
    if (base.empty()) return "";
    return "report";
  }
  if (ext != "png" && ext != "jpg" && ext != "jpeg" && ext != "dat" && ext != "ply") return "";
  if (!startsWith(lowerFile, "camera-") && !measureDir && !captureDir && !freezeDir) return "";
  base = baseNameOf(file);
  if (base.empty()) return "";
  if (ext == "dat" || ext == "ply" || measureDir) return "measure";
  if (freezeDir) return "freeze";
  return "capture";
}

void EndoscopeService::processWatchLine(const std::string& rawLine) {
  std::string line = trim(rawLine);
  if (line.empty()) return;
  size_t first = line.find('\t');
  if (first == std::string::npos) return;
  size_t second = line.find('\t', first + 1);
  if (second == std::string::npos) return;
  std::string events = line.substr(0, first);
  std::string dir = line.substr(first + 1, second - first - 1);
  std::string file = trim(line.substr(second + 1));
  if (file.empty() || file[0] == '.') return;

  // 设备可能在上电后才创建 report 目录。看到它出现就重新发现一次监听目录。
  {
    std::string lowerFile = lowerAscii(file);
    if (lowerFile == "report" || lowerFile == "reports") {
      std::string candidate = remoteJoin(dir, file);
      if (remoteDirectoryExists(candidate)) {
        bool watched = false;
        {
          std::lock_guard<std::mutex> lock(mu_);
          for (const auto& watchedDir : watchDirs_) {
            if (samePath(watchedDir, candidate)) {
              watched = true;
              break;
            }
          }
          if (!watched) {
            for (const auto& extra : extraWatchDirs_) {
              if (samePath(extra, candidate)) {
                watched = true;
                break;
              }
            }
          }
          if (!watched) extraWatchDirs_.push_back(candidate);
        }
        if (!watched) restart_ = true;
      }
      return;
    }
  }

  bool interesting = events.find('n') != std::string::npos || events.find('w') != std::string::npos ||
                     events.find('m') != std::string::npos;
  if (!interesting) return;
  std::string base;
  std::string kind = classify(dir, file, base);
  if (kind.empty()) return;

  std::string key = dir + "|" + base + "|" + kind;
  PendingGroup& group = pending_[key];
  if (group.names.empty()) group.firstEventMs = nowMs();
  group.kind = kind;
  group.dir = dir;
  group.base = base;
  if (std::find(group.names.begin(), group.names.end(), file) == group.names.end()) {
    if (group.names.size() >= 48) return;
    group.names.push_back(file);
  }
  group.lastEventMs = nowMs();
  if (pending_.size() > 500) {
    auto it = pending_.begin();
    pending_.erase(it);
  }
}

bool EndoscopeService::statRemote(const std::string& dir, const std::vector<std::string>& names,
                                  std::vector<long long>& sizes) {
  if (names.empty()) return false;
  std::string command = "stat -c '%n|%s'";
  for (const auto& name : names) command += " " + shellQuote(remoteJoin(dir, name));
  ProcResult result = adbShell(command, 12000);
  if (!result.launched) return false;
  std::map<std::string, long long> found;
  std::istringstream stream(result.output);
  std::string line;
  while (std::getline(stream, line)) {
    line = trim(line);
    size_t bar = line.find_last_of('|');
    if (bar == std::string::npos) continue;
    std::string path = line.substr(0, bar);
    std::string number = line.substr(bar + 1);
    if (number.empty()) continue;
    bool digits = true;
    for (char ch : number) {
      if (ch < '0' || ch > '9') {
        digits = false;
        break;
      }
    }
    if (!digits) continue;
    found[baseNameOnly(path)] = std::atoll(number.c_str());
  }
  sizes.clear();
  sizes.reserve(names.size());
  bool any = false;
  for (const auto& name : names) {
    auto it = found.find(name);
    if (it == found.end()) {
      sizes.push_back(-1);
    } else {
      sizes.push_back(it->second);
      any = true;
    }
  }
  return any;
}

EndoscopeEvent EndoscopeService::makeEvent(const PendingGroup& group) {
  EndoscopeEvent event;
  event.time = localDateTimeText();
  event.kind = group.kind;
  event.name = group.base;
  event.dir = group.dir;
  event.fileCount = static_cast<int>(group.names.size());
  for (size_t i = 0; i < group.names.size(); ++i) {
    if (i < group.sizes.size() && group.sizes[i] > 0) event.totalSize += group.sizes[i];
  }
  event.note = std::to_string(event.fileCount) + " 个文件";

  std::string image;
  if (group.kind == "report") {
    for (const auto& name : group.names) {
      std::string reportExt = extensionOf(lowerAscii(name));
      if (reportExt != "docx" && reportExt != "doc") continue;
      image = name;
      break;
    }
  } else {
    for (const auto& name : group.names) {
      if (!isImageName(name)) continue;
      std::string stem = lowerAscii(stemOf(name));
      if (endsWith(stem, "_l")) {
        image = name;
        break;
      }
      if (image.empty()) image = name;
    }
  }
  if (!image.empty()) {
    event.fileName = image;
    event.remotePath = remoteJoin(group.dir, image);
    for (size_t i = 0; i < group.names.size(); ++i) {
      if (group.names[i] == image) {
        if (i < group.sizes.size()) event.size = std::max<long long>(0, group.sizes[i]);
        break;
      }
    }
  }
  return event;
}

bool EndoscopeService::pullRemote(const std::string& remote, const std::string& local) {
  ProcResult result = runAdb("pull " + winQuote(remote) + " " + winQuote(local), 60000, true);
  return result.launched && result.exitCode == 0 && fileExists(local) && fileSize(local) > 0;
}

void EndoscopeService::emitGroup(PendingGroup& group) {
  EndoscopeConfig settings = this->config();
  EndoscopeEvent event = makeEvent(group);
  if (!event.fileName.empty() && settings.autoPull) {
    std::string actual;
    if (ensureDirWritable(downloadDir(), actual)) {
      std::string local = joinPath(actual, compactTime() + "_" + event.kind + "_" + event.fileName);
      if (pullRemote(event.remotePath, local)) {
        event.localPath = local;
        long long size = fileSize(local);
        if (size > 0) event.size = size;
      } else {
        event.note += event.kind == "report" ? " · 报告下载失败" : " · 图片下载失败";
      }
    } else {
      event.note += " · 下载目录不可写";
    }
  } else if (!event.fileName.empty()) {
    event.note += event.kind == "report" ? " · 未下载报告" : " · 未下载图片";
  } else {
    event.note += event.kind == "report" ? " · 无报告文件" : " · 无截图";
  }

  if (!event.localPath.empty() && settings.autoAttach && taskSink_) {
    std::string data = readBinaryFile(event.localPath);
    if (!data.empty()) {
      std::string message;
      std::string code = event.kind == "report" ? "report" : "snapshot";
      if (taskSink_(code, event.fileName, mimeFor(event.fileName), base64Encode(data), event.localPath, event.name,
                    message)) {
        event.note += " · 已填入任务";
      } else if (!message.empty() && message != "没有待处理的内窥镜任务") {
        event.note += " · " + message;
      }
    }
  }
  publishEvent(std::move(event), true);
}

void EndoscopeService::processPending() {
  if (pending_.empty()) return;
  EndoscopeConfig settings = this->config();
  long long now = nowMs();
  std::vector<std::string> finished;
  for (auto& pair : pending_) {
    PendingGroup& group = pair.second;
    if (group.names.empty()) {
      finished.push_back(pair.first);
      continue;
    }
    if (now - group.lastEventMs < settings.debounceMs) continue;
    if (now - group.lastStatMs < 250) continue;
    if (group.kind == "measure" && now - group.firstEventMs < 2500) continue;
    std::vector<long long> sizes;
    if (!statRemote(group.dir, group.names, sizes)) {
      if (now - group.firstEventMs > 20000) finished.push_back(pair.first);
      continue;
    }
    group.lastStatMs = now;
    if (sizes.size() != group.names.size()) continue;
    bool missing = false;
    for (long long size : sizes) {
      if (size < 0) missing = true;
    }
    if (missing) {
      if (now - group.firstEventMs > 5000) finished.push_back(pair.first);
      continue;
    }
    if (group.kind == "measure") {
      bool hasImage = false;
      for (const auto& name : group.names) {
        if (isImageName(name)) {
          hasImage = true;
          break;
        }
      }
      if (!hasImage) {
        if (now - group.firstEventMs <= 20000) continue;
      }
    }
    if (!group.statted) {
      group.sizes = sizes;
      group.statted = true;
      continue;
    }
    if (group.sizes != sizes) {
      group.sizes = sizes;
      group.lastEventMs = now;
      continue;
    }
    emitGroup(group);
    finished.push_back(pair.first);
  }
  for (const auto& key : finished) pending_.erase(key);
}

void EndoscopeService::addEvent(const EndoscopeEvent& event) {
  std::lock_guard<std::mutex> lock(mu_);
  events_.insert(events_.begin(), event);
  if (events_.size() > kMaxEvents) events_.resize(kMaxEvents);
  ++status_.eventCount;
  status_.lastEventAt = event.time;
  status_.lastEventText = kindText(event.kind) + " " + (event.fileName.empty() ? event.name : event.fileName);
}

void EndoscopeService::publishEvent(EndoscopeEvent event, bool balloon) {
  if (event.time.empty()) event.time = localDateTimeText();
  {
    std::lock_guard<std::mutex> lock(mu_);
    event.id = nextEventId_++;
  }
  addEvent(event);
  appendEventLog(event);
  if (uiNotify_) uiNotify_();
  if (balloon && balloonNotify_) {
    std::string text = kindText(event.kind) + " " + (event.fileName.empty() ? event.name : event.fileName);
    if (event.size > 0) text += " · " + formatBytes(event.size);
    if (!event.note.empty()) text += " · " + event.note;
    balloonNotify_("内窥镜采集", text, false);
  }
}

void EndoscopeService::appendEventLog(const EndoscopeEvent& event) {
  std::string dir = logDir();
  if (!directoryWritable(dir)) return;
  std::string date = event.time.size() >= 10 ? event.time.substr(0, 10) : dateStamp();
  std::string plainDate;
  for (char ch : date) {
    if (ch >= '0' && ch <= '9') plainDate += ch;
  }
  if (plainDate.size() != 8) plainDate = dateStamp();

  std::string csvPath = joinPath(dir, "events_" + plainDate + ".csv");
  if (fileSize(csvPath) <= 0) {
    writeTextFile(csvPath,
                  "\xEF\xBB\xBF时间,类型,名称,图像,文件数,大小,目录,本地文件,说明\r\n");
  }
  std::string csv = csvField(event.time) + "," + csvField(kindText(event.kind)) + "," + csvField(event.name) + "," +
                    csvField(event.fileName) + "," + std::to_string(event.fileCount) + "," +
                    csvField(formatBytes(event.totalSize)) + "," + csvField(event.dir) + "," +
                    csvField(event.localPath) + "," + csvField(event.note) + "\r\n";
  appendTextFile(csvPath, csv);

  nlohmann::json row = {
      {"time", event.time},
      {"kind", event.kind},
      {"name", event.name},
      {"file", event.fileName},
      {"dir", event.dir},
      {"remote", event.remotePath},
      {"local", event.localPath},
      {"fileCount", event.fileCount},
      {"size", event.size},
      {"totalSize", event.totalSize},
      {"note", event.note},
      {"test", event.test},
  };
  appendTextFile(joinPath(dir, "events_" + plainDate + ".jsonl"), dumpJson(row) + "\n");

  std::string log = "[" + event.time + "] " + kindText(event.kind) + " " + event.name;
  if (!event.fileName.empty()) log += " " + event.fileName;
  if (!event.note.empty()) log += " (" + event.note + ")";
  appendTextFile(joinPath(dir, "watch.log"), log + "\r\n");
}

EndoscopeStatus EndoscopeService::status() const {
  std::lock_guard<std::mutex> lock(mu_);
  EndoscopeStatus copy = status_;
  copy.enabled = status_.enabled && !forceDisabled_.load();
  copy.autoPull = config_.autoPull;
  copy.autoAttach = config_.autoAttach;
  copy.downloadDir = config_.downloadDir;
  copy.logDir = config_.logDir;
  return copy;
}

std::vector<EndoscopeEvent> EndoscopeService::recentEvents(size_t limit) const {
  std::lock_guard<std::mutex> lock(mu_);
  std::vector<EndoscopeEvent> out;
  for (size_t i = 0; i < events_.size() && i < limit; ++i) out.push_back(events_[i]);
  return out;
}

std::string EndoscopeService::statusText() const {
  EndoscopeStatus s = status();
  if (!s.enabled) return "内窥镜采集已关闭";
  if (!s.adbInstalled) return "内窥镜：未检测到 ADB，可在设置中安装";
  if (!s.deviceConnected) {
    if (!s.watchError.empty()) return "内窥镜：ADB 已就绪，" + s.watchError;
    return "内窥镜：ADB 已就绪，等待设备连接";
  }
  std::string model = s.deviceModel.empty() ? s.deviceSerial : s.deviceModel;
  if (s.watching) {
    if (s.lastEventAt.size() >= 19) {
      return "内窥镜：监听中 · " + model + " · 最近 " + s.lastEventAt.substr(11, 8) + " " +
             (s.lastEventText.empty() ? "等待拍照/测量" : s.lastEventText);
    }
    return "内窥镜：监听中 · " + model + " · 等待拍照/测量";
  }
  if (!s.watchError.empty()) return "内窥镜：" + s.watchError;
  return "内窥镜：正在启动监听";
}

std::string EndoscopeService::latestEventText() const {
  std::lock_guard<std::mutex> lock(mu_);
  if (events_.empty()) return "暂无";
  const EndoscopeEvent& event = events_.front();
  std::string clock = event.time.size() >= 19 ? event.time.substr(11, 8) : event.time;
  return clock + " " + kindText(event.kind) + " " + (event.fileName.empty() ? event.name : event.fileName);
}

bool EndoscopeService::hasRecentImage() const {
  std::lock_guard<std::mutex> lock(mu_);
  for (const auto& event : events_) {
    if (!event.localPath.empty() || !event.remotePath.empty()) return true;
  }
  return false;
}

std::string EndoscopeService::downloadDir() const {
  std::lock_guard<std::mutex> lock(mu_);
  return config_.downloadDir.empty() ? joinPath(exeDir_, "endoscope\\downloads") : config_.downloadDir;
}

std::string EndoscopeService::logDir() const {
  std::lock_guard<std::mutex> lock(mu_);
  return config_.logDir.empty() ? joinPath(exeDir_, "endoscope\\logs") : config_.logDir;
}

bool EndoscopeService::ensureDirWritable(const std::string& dir, std::string& actual) {
  if (directoryWritable(dir)) {
    actual = dir;
    return true;
  }
  std::string fallback = joinPath(localAppData(), "SDWX\\measurement-adapter\\endoscope\\" + parentName(dir));
  if (directoryWritable(fallback)) {
    actual = fallback;
    return true;
  }
  actual = dir;
  return false;
}

nlohmann::json EndoscopeService::eventsJson(size_t limit) const {
  std::lock_guard<std::mutex> lock(mu_);
  nlohmann::json rows = nlohmann::json::array();
  for (size_t i = 0; i < events_.size() && i < limit; ++i) {
    const auto& event = events_[i];
    rows.push_back({
        {"id", event.id},
        {"time", event.time},
        {"kind", event.kind},
        {"name", event.name},
        {"file", event.fileName},
        {"dir", event.dir},
        {"remote", event.remotePath},
        {"local", event.localPath},
        {"fileCount", event.fileCount},
        {"size", event.size},
        {"totalSize", event.totalSize},
        {"note", event.note},
    });
  }
  return rows;
}

nlohmann::json EndoscopeService::statusJson() const {
  EndoscopeStatus s = status();
  nlohmann::json dirs = nlohmann::json::array();
  for (const auto& dir : s.watchDirs) dirs.push_back(dir);
  return {
      {"enabled", s.enabled},
      {"adb",
       {
           {"installed", s.adbInstalled},
           {"path", s.adbPath},
           {"version", s.adbVersion},
           {"error", s.adbError},
       }},
      {"device",
       {
           {"connected", s.deviceConnected},
           {"serial", s.deviceSerial},
           {"model", s.deviceModel},
           {"state", s.deviceState},
       }},
      {"monitor",
       {
           {"watching", s.watching},
           {"watchDirs", dirs},
           {"error", s.watchError},
           {"lastEventAt", s.lastEventAt},
           {"lastEvent", s.lastEventText},
           {"eventCount", s.eventCount},
           {"autoPull", s.autoPull},
           {"autoAttach", s.autoAttach},
           {"downloadDir", s.downloadDir},
           {"logDir", s.logDir},
       }},
      {"recent", eventsJson(20)},
  };
}

HttpResult EndoscopeService::refresh() {
  restart_ = true;
  if (uiNotify_) uiNotify_();
  HttpResult result;
  result.body = {
      {"restarting", true},
      {"status", statusJson()},
  };
  return result;
}

bool EndoscopeService::copyTree(const std::string& sourceDir, const std::string& targetDir, std::string& error) {
  if (!ensureDirectory(targetDir)) {
    error = "无法创建目录 " + targetDir;
    return false;
  }
  std::wstring pattern = utf8ToWide(joinPath(sourceDir, "*"));
  WIN32_FIND_DATAW data{};
  HANDLE find = FindFirstFileW(pattern.c_str(), &data);
  if (find == INVALID_HANDLE_VALUE) {
    error = "无法读取 " + sourceDir;
    return false;
  }
  bool ok = true;
  do {
    if (wcscmp(data.cFileName, L".") == 0 || wcscmp(data.cFileName, L"..") == 0) continue;
    std::string name = wideToUtf8(data.cFileName);
    std::string source = joinPath(sourceDir, name);
    std::string target = joinPath(targetDir, name);
    if (data.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
      if (!copyTree(source, target, error)) {
        ok = false;
        break;
      }
    } else if (!CopyFileW(utf8ToWide(source).c_str(), utf8ToWide(target).c_str(), FALSE)) {
      error = "无法复制 " + name;
      ok = false;
      break;
    }
  } while (FindNextFileW(find, &data));
  FindClose(find);
  return ok;
}

HttpResult EndoscopeService::installBundledAdb() {
  std::string source = joinPath(exeDir_, "platform-tools");
  if (!fileExists(joinPath(source, "adb.exe"))) {
    return httpError(400, "ADB_BUNDLE_MISSING", "程序目录下没有随包 ADB（platform-tools\\adb.exe）。");
  }
  std::string local = localAppData();
  if (local.empty()) return httpError(500, "ADB_INSTALL_FAILED", "无法确定本机用户目录。");
  std::string target = joinPath(local, "SDWX\\platform-tools");
  std::string error;
  if (!samePath(source, target)) {
    if (!copyTree(source, target, error)) {
      return httpError(500, "ADB_INSTALL_FAILED", error.empty() ? "复制 ADB 失败。" : error);
    }
  }
  std::string adbPath = joinPath(target, "adb.exe");
  {
    std::lock_guard<std::mutex> lock(mu_);
    config_.adbPath = adbPath;
    saveConfig();
    status_.adbError.clear();
  }
  restart_ = true;
  if (uiNotify_) uiNotify_();
  HttpResult result;
  result.body = {
      {"installed", true},
      {"adbPath", adbPath},
      {"message", "ADB 已安装到 " + target},
  };
  return result;
}

HttpResult EndoscopeService::injectTestEvent(const nlohmann::json& body) {
  if (!body.is_object()) return httpError(400, "BAD_REQUEST", "报文必须是 JSON 对象");
  std::string name = body.contains("name") && body["name"].is_string() ? body["name"].get<std::string>() : "camera-test.png";
  name = baseNameOnly(name);
  if (name.empty()) name = "camera-test.png";
  std::string kind = body.contains("kind") && body["kind"].is_string() ? body["kind"].get<std::string>() : "capture";
  std::string nameExt = extensionOf(lowerAscii(name));
  if (kind == "report" || nameExt == "docx" || nameExt == "doc") kind = "report";
  else if (kind != "capture" && kind != "measure" && kind != "freeze") kind = "capture";
  std::string encoded = body.contains("base64") && body["base64"].is_string() ? body["base64"].get<std::string>() : "";
  std::string data = encoded.empty() ? base64Decode(kTinyJpeg) : base64Decode(encoded);
  if (data.empty()) return httpError(400, "BAD_REQUEST", "base64 为空或无法解码");

  std::string actual;
  if (!ensureDirWritable(downloadDir(), actual)) {
    return httpError(500, "DOWNLOAD_DIR_FAILED", "内窥镜下载目录不可写");
  }
  std::string local = joinPath(actual, "test_" + compactTime() + "_" + name);
  if (!writeBinaryFile(local, data)) return httpError(500, "WRITE_FAILED", "无法写入测试图片");

  EndoscopeEvent event;
  event.time = localDateTimeText();
  event.kind = kind;
  event.name = baseNameOf(name);
  event.fileName = name;
  event.dir = "test";
  event.localPath = local;
  event.size = static_cast<long long>(data.size());
  event.totalSize = event.size;
  event.fileCount = 1;
  event.note = "测试事件";
  event.test = true;
  if (config().autoAttach && taskSink_) {
    std::string message;
    std::string code = kind == "report" ? "report" : "snapshot";
    if (taskSink_(code, event.fileName, mimeFor(event.fileName), base64Encode(data), local, event.name, message)) {
      event.note += " · 已填入任务";
    } else if (!message.empty() && message != "没有待处理的内窥镜任务") {
      event.note += " · " + message;
    }
  }
  publishEvent(event, true);
  HttpResult result;
  result.body = {{"injected", true}, {"event", eventsJson(1).front()}};
  return result;
}

bool EndoscopeService::pullLatestExisting(std::string& message) {
  std::string error;
  if (!resolveAdb(error)) {
    message = error;
    return false;
  }
  if (!probeDevice()) {
    message = "未连接内窥镜设备";
    return false;
  }
  std::vector<std::string> dirs = discoverWatchDirs();
  if (dirs.empty()) {
    message = "没有找到可读取的目录";
    return false;
  }
  std::sort(dirs.begin(), dirs.end(), [](const std::string& a, const std::string& b) {
    bool am = endsWith(lowerAscii(a), "measure");
    bool bm = endsWith(lowerAscii(b), "measure");
    return am != bm ? am : a < b;
  });
  for (const auto& dir : dirs) {
    ProcResult listing = adbShell("ls -1t " + shellQuote(dir), 8000);
    if (!listing.launched) continue;
    std::istringstream stream(listing.output);
    std::string name;
    while (std::getline(stream, name)) {
      name = trim(name);
      if (name.empty() || name[0] == '.') continue;
      std::string base;
      std::string kind = classify(dir, name, base);
      if (kind.empty() || !isImageName(name)) continue;
      std::string remote = remoteJoin(dir, name);
      std::string actual;
      if (!ensureDirWritable(downloadDir(), actual)) {
        message = "下载目录不可写";
        return false;
      }
      std::string local = joinPath(actual, compactTime() + "_" + kind + "_" + name);
      if (!pullRemote(remote, local)) {
        message = "下载 " + name + " 失败";
        return false;
      }
      EndoscopeEvent event;
      event.time = localDateTimeText();
      event.kind = kind;
      event.name = base;
      event.fileName = name;
      event.dir = dir;
      event.remotePath = remote;
      event.localPath = local;
      event.size = fileSize(local);
      event.totalSize = event.size;
      event.fileCount = 1;
      event.note = "手动拉取最近文件";
      publishEvent(event, false);
      message = "已拉取 " + name;
      return true;
    }
  }
  message = "没有找到可拉取的拍照或测量截图";
  return false;
}

bool EndoscopeService::useLatestCapture(std::string& message) {
  EndoscopeEvent event;
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (const auto& item : events_) {
      if (!item.localPath.empty() || !item.remotePath.empty()) {
        event = item;
        break;
      }
    }
  }
  if (event.id == 0) {
    message = "暂无内窥镜图片，请先在设备上拍照或测量";
    return false;
  }
  if (event.localPath.empty()) {
    std::string actual;
    if (!ensureDirWritable(downloadDir(), actual)) {
      message = "下载目录不可写";
      return false;
    }
    std::string local = joinPath(actual, compactTime() + "_" + event.kind + "_" + event.fileName);
    if (!pullRemote(event.remotePath, local)) {
      message = "图片下载失败";
      return false;
    }
    event.localPath = local;
  }
  std::string data = readBinaryFile(event.localPath);
  if (data.empty()) {
    message = "图片文件为空或不存在";
    return false;
  }
  if (!taskSink_) {
    message = "任务模块未就绪";
    return false;
  }
  std::string sinkMessage;
  bool attached = taskSink_("snapshot", event.fileName, mimeFor(event.fileName), base64Encode(data), event.localPath, event.name,
                            sinkMessage);
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (auto& item : events_) {
      if (item.id != event.id) continue;
      if (attached) item.note += " · 已填入任务";
      else if (!sinkMessage.empty()) item.note += " · " + sinkMessage;
      break;
    }
  }
  if (uiNotify_) uiNotify_();
  message = attached ? "已把最新内窥图填入当前任务" : sinkMessage;
  return attached;
}

std::string EndoscopeService::sourceLabel(const std::string& dir) const {
  std::string lower = lowerAscii(dir);
  std::string label = (lower.find("/sdcard") != std::string::npos || lower.find("emulated") != std::string::npos)
                          ? "内置存储"
                          : "外置SD";
  if (endsWith(lower, "/measure") || endsWith(lower, "\\measure")) label += "/measure";
  else if (endsWith(lower, "/capture") || endsWith(lower, "\\capture")) label += "/capture";
  else if (endsWith(lower, "/freeze") || endsWith(lower, "\\freeze")) label += "/freeze";
  else if (endsWith(lower, "/report") || endsWith(lower, "\\report")) label += "/report";
  return label;
}

void EndoscopeService::run() {
  while (running_.load()) {
    EndoscopeConfig settings = this->config();
    if (forceDisabled_.load() || !settings.enabled) {
      stopWatch();
      {
        std::lock_guard<std::mutex> lock(mu_);
        status_.enabled = false;
        status_.watching = false;
        status_.watchError = "内窥镜采集已关闭";
      }
      Sleep(400);
      continue;
    }
    if (restart_.exchange(false)) {
      stopWatch();
    }

    if (!watchRunning()) {
      stopWatch();
      std::string error;
      if (!resolveAdb(error)) {
        setStatusError(error);
        Sleep(3000);
        continue;
      }
      if (!probeDevice()) {
        Sleep(3000);
        continue;
      }
      std::vector<std::string> dirs = discoverWatchDirs();
      if (dirs.empty()) {
        setStatusError("未找到拍照或测量目录，请确认 SD 卡已挂载");
        Sleep(3000);
        continue;
      }
      std::string watchError;
      if (!startWatch(dirs, watchError)) {
        setStatusError(watchError.empty() ? "监听启动失败" : watchError);
        Sleep(2000);
        continue;
      }
      {
        std::lock_guard<std::mutex> lock(mu_);
        watchDirs_ = dirs;
        status_.watching = true;
        status_.watchDirs = dirs;
        status_.watchError.clear();
        status_.enabled = true;
      }
      if (uiNotify_) uiNotify_();
      continue;
    }

    std::string chunk;
    while (readWatchOutput(chunk) && !chunk.empty()) {
      readBuffer_ += chunk;
      chunk.clear();
    }
    size_t newline = 0;
    while ((newline = readBuffer_.find('\n')) != std::string::npos) {
      std::string line = readBuffer_.substr(0, newline);
      readBuffer_.erase(0, newline + 1);
      processWatchLine(line);
    }
    if (readBuffer_.size() > 65536) readBuffer_.clear();
    processPending();

    if (restart_.exchange(false)) {
      stopWatch();
      continue;
    }
    if (!watchRunning()) {
      stopWatch();
      setStatusError("监听断开，正在重连");
      if (uiNotify_) uiNotify_();
      Sleep(1500);
      continue;
    }
    Sleep(100);
  }
  stopWatch();
}
