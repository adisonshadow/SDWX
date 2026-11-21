#pragma once

#include <map>
#include <string>
#include <vector>

// 测量设备按行上报结果的通用解析：三坐标仪、挠度仪等网络/串口文本协议共用。
// 支持键值对（D=50.001、R:0.008）、CSV（逗号/分号/制表符）、JSON 三种格式，
// 以及「采集项=报文字段」的字段映射和单位换算。
namespace frameparse {

struct MappingEntry {
  std::string code;
  std::string field;
};

// 解析 "inner_diameter=D;roundness=R" 这样的映射；字段留空时按采集项 code 匹配。
std::vector<MappingEntry> parseMapping(const std::string& text);

std::string formatNumber(double value);

class FrameParser {
 public:
  // defaultCodes：没有配置映射时，按这些采集项 code 直接匹配报文里的同名字段。
  FrameParser(std::string format, bool csvHeader, std::string mapping, double scale,
              std::vector<std::string> defaultCodes);

  // 解析一行。headerLine 为 true 表示这一行被当作 CSV 表头记录，返回值为空。
  std::map<std::string, double> parse(const std::string& line, bool& headerLine);

  // CSV 表头在多次解析之间保持，由调用方保存和恢复。
  const std::string& header() const { return headerLine_; }
  void setHeader(const std::string& text) { headerLine_ = text; }
  void resetHeader() { headerLine_.clear(); }

 private:
  std::string format_;
  bool csvHeader_ = true;
  double scale_ = 1.0;
  std::vector<MappingEntry> entries_;
  std::string headerLine_;
};

}  // namespace frameparse
