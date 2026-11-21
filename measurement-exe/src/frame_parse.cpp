#include "frame_parse.h"

#include "json.hpp"

#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace frameparse {
namespace {

std::string trimText(const std::string& text) {
  size_t begin = 0;
  size_t end = text.size();
  while (begin < end && static_cast<unsigned char>(text[begin]) <= ' ') ++begin;
  while (end > begin && static_cast<unsigned char>(text[end - 1]) <= ' ') --end;
  return text.substr(begin, end - begin);
}

std::string lowerText(const std::string& text) {
  std::string out = text;
  for (char& ch : out) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
  return out;
}

bool isIdentifierChar(char ch) { return std::isalnum(static_cast<unsigned char>(ch)) || ch == '_'; }

bool allDigits(const std::string& text) {
  if (text.empty()) return false;
  for (char ch : text) {
    if (ch < '0' || ch > '9') return false;
  }
  return true;
}

// 从 text 开头读一个数值，允许后面跟单位（mm、µm、°）和空白。
bool numberPrefix(const char* text, double& out) {
  while (*text == ' ' || *text == '\t') ++text;
  if (*text == '\0') return false;
  char* end = nullptr;
  double value = std::strtod(text, &end);
  if (end == text) return false;
  out = value;
  return true;
}

bool toNumber(const std::string& text, double& out) {
  std::string trimmed = trimText(text);
  if (trimmed.empty()) return false;
  char* end = nullptr;
  double value = std::strtod(trimmed.c_str(), &end);
  if (end == trimmed.c_str()) return false;
  const char* cursor = end;
  while (*cursor == ' ' || *cursor == '\t') ++cursor;
  while (*cursor != '\0') {
    unsigned char ch = static_cast<unsigned char>(*cursor);
    if (!std::isalpha(ch) && ch < 0x80) return false;
    ++cursor;
  }
  out = value;
  return true;
}

// 在一行文本里找 "D=50.001" / "D:50.001" / "D 50.001" 这类字段。
bool findValueByField(const std::string& line, const std::string& field, double& out) {
  if (field.empty()) return false;
  size_t pos = 0;
  while ((pos = line.find(field, pos)) != std::string::npos) {
    size_t after = pos + field.size();
    bool leftOk = pos == 0 || !isIdentifierChar(line[pos - 1]);
    bool rightOk = after >= line.size() || !isIdentifierChar(line[after]);
    if (leftOk && rightOk) {
      size_t cursor = after;
      while (cursor < line.size() && (line[cursor] == ' ' || line[cursor] == '\t')) ++cursor;
      bool separator = false;
      if (cursor < line.size() && (line[cursor] == '=' || line[cursor] == ':')) {
        separator = true;
        ++cursor;
        while (cursor < line.size() && (line[cursor] == ' ' || line[cursor] == '\t')) ++cursor;
      } else if (cursor < line.size() &&
                 (line[cursor] == ' ' || line[cursor] == '\t' || line[cursor] == ',' || line[cursor] == ';')) {
        separator = true;
      }
      if (separator) {
        double value = 0;
        if (cursor < line.size() && numberPrefix(line.c_str() + cursor, value)) {
          out = value;
          return true;
        }
      }
    }
    pos = after;
  }
  return false;
}

// 取出整行里的数值（按出现顺序，跳过字段名里的数字，例如 "D1=50" 里的 1）。
std::vector<double> extractNumbers(const std::string& line) {
  std::vector<double> numbers;
  size_t index = 0;
  while (index < line.size()) {
    char ch = line[index];
    bool startsNumber = (ch >= '0' && ch <= '9') || ch == '.' || ch == '-' || ch == '+';
    bool boundary = index == 0 || !isIdentifierChar(line[index - 1]);
    if (!startsNumber || !boundary) {
      ++index;
      continue;
    }
    char* end = nullptr;
    double value = std::strtod(line.c_str() + index, &end);
    if (end == line.c_str() + index) {
      ++index;
      continue;
    }
    numbers.push_back(value);
    index = static_cast<size_t>(end - line.c_str());
  }
  return numbers;
}

std::vector<std::string> splitCsv(const std::string& line) {
  char delimiter = ',';
  if (line.find(',') == std::string::npos) {
    if (line.find(';') != std::string::npos) delimiter = ';';
    else if (line.find('\t') != std::string::npos) delimiter = '\t';
  }
  std::vector<std::string> cells;
  std::string cell;
  for (char ch : line) {
    if (ch == delimiter) {
      cells.push_back(trimText(cell));
      cell.clear();
    } else {
      cell.push_back(ch);
    }
  }
  cells.push_back(trimText(cell));
  for (std::string& value : cells) {
    if (value.size() >= 2 && value.front() == '"' && value.back() == '"') value = value.substr(1, value.size() - 2);
  }
  return cells;
}

bool jsonNumber(const nlohmann::json& node, double& out) {
  if (node.is_number()) {
    out = node.get<double>();
    return true;
  }
  if (node.is_string()) return toNumber(node.get<std::string>(), out);
  return false;
}

bool jsonLookup(const nlohmann::json& root, const std::string& path, double& out) {
  const nlohmann::json* node = &root;
  size_t start = 0;
  while (true) {
    size_t dot = path.find('.', start);
    std::string segment = path.substr(start, dot == std::string::npos ? std::string::npos : dot - start);
    if (segment.empty()) return false;
    if (node->is_object()) {
      if (!node->contains(segment)) return false;
      node = &(*node)[segment];
    } else if (node->is_array() && allDigits(segment)) {
      size_t index = static_cast<size_t>(std::strtoul(segment.c_str(), nullptr, 10));
      if (index >= node->size()) return false;
      node = &(*node)[index];
    } else {
      return false;
    }
    if (dot == std::string::npos) break;
    start = dot + 1;
  }
  return jsonNumber(*node, out);
}

bool isNumericLine(const std::vector<std::string>& cells) {
  for (const auto& cell : cells) {
    double value = 0;
    if (toNumber(cell, value)) return true;
  }
  return false;
}

}  // namespace

std::vector<MappingEntry> parseMapping(const std::string& text) {
  std::vector<MappingEntry> entries;
  std::string item;
  auto flush = [&]() {
    std::string entry = trimText(item);
    item.clear();
    if (entry.empty()) return;
    size_t equals = entry.find('=');
    MappingEntry mapped;
    if (equals == std::string::npos) {
      mapped.code = entry;
      mapped.field = entry;
    } else {
      mapped.code = trimText(entry.substr(0, equals));
      mapped.field = trimText(entry.substr(equals + 1));
    }
    if (mapped.code.empty()) return;
    if (mapped.field.empty()) mapped.field = mapped.code;
    for (const auto& existing : entries) {
      if (existing.code == mapped.code) return;
    }
    entries.push_back(std::move(mapped));
  };
  for (char ch : text) {
    if (ch == ';' || ch == ',' || ch == '\n' || ch == '\r') {
      flush();
    } else {
      item.push_back(ch);
    }
  }
  flush();
  return entries;
}

std::string formatNumber(double value) {
  char buffer[64];
  std::snprintf(buffer, sizeof(buffer), "%.6g", value);
  return buffer;
}

FrameParser::FrameParser(std::string format, bool csvHeader, std::string mapping, double scale,
                         std::vector<std::string> defaultCodes)
    : format_(std::move(format)), csvHeader_(csvHeader), scale_(scale > 0 ? scale : 1.0) {
  entries_ = parseMapping(mapping);
  if (entries_.empty()) {
    for (const auto& code : defaultCodes) {
      if (code.empty()) continue;
      entries_.push_back({code, code});
    }
  }
}

std::map<std::string, double> FrameParser::parse(const std::string& line, bool& headerLine) {
  headerLine = false;
  std::map<std::string, double> values;
  if (entries_.empty()) return values;
  const std::string raw = trimText(line);
  if (raw.empty()) return values;

  if (format_ == "json") {
    nlohmann::json root;
    try {
      root = nlohmann::json::parse(raw);
    } catch (...) {
      return values;
    }
    for (const auto& entry : entries_) {
      double value = 0;
      bool found = false;
      if (allDigits(entry.field) && root.is_array()) {
        size_t index = static_cast<size_t>(std::strtoul(entry.field.c_str(), nullptr, 10));
        if (index < root.size()) found = jsonNumber(root[index], value);
      } else {
        std::string path = entry.field == entry.code ? entry.code : entry.field;
        found = jsonLookup(root, path, value);
      }
      if (found) values[entry.code] = value * scale_;
    }
    return values;
  }

  if (format_ == "csv") {
    std::vector<std::string> cells = splitCsv(raw);
    if (csvHeader_ && !isNumericLine(cells)) {
      headerLine_ = raw;
      headerLine = true;
      return values;
    }
    std::vector<std::string> header;
    if (!headerLine_.empty()) header = splitCsv(headerLine_);
    for (const auto& entry : entries_) {
      double value = 0;
      bool found = false;
      if (allDigits(entry.field)) {
        size_t index = static_cast<size_t>(std::strtoul(entry.field.c_str(), nullptr, 10));
        if (index >= 1 && index <= cells.size()) found = toNumber(cells[index - 1], value);
      } else if (!header.empty()) {
        for (size_t index = 0; index < header.size() && index < cells.size(); ++index) {
          if (lowerText(trimText(header[index])) == lowerText(entry.field)) {
            found = toNumber(cells[index], value);
            break;
          }
        }
      }
      if (found) values[entry.code] = value * scale_;
    }
    return values;
  }

  std::vector<double> numbers = extractNumbers(raw);
  for (const auto& entry : entries_) {
    double value = 0;
    bool found = false;
    if (allDigits(entry.field)) {
      size_t index = static_cast<size_t>(std::strtoul(entry.field.c_str(), nullptr, 10));
      if (index >= 1 && index <= numbers.size()) {
        value = numbers[index - 1];
        found = true;
      }
    } else {
      found = findValueByField(raw, entry.field, value);
    }
    if (found) values[entry.code] = value * scale_;
  }
  return values;
}

}  // namespace frameparse
