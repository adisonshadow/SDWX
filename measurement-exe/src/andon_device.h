#pragma once

#include <string>
#include <vector>

struct AndonDeviceInfo {
  bool driverInstalled = false;  // CP210x 驱动包或服务已安装
  bool devicePresent = false;    // 本机已插入 CP210x 设备
  bool deviceReady = false;      // 设备已绑定驱动并正常启动
  int problemCode = 0;           // Windows 设备问题代码，0 表示正常
  std::string port;              // 安灯设备使用的串口，如 COM3
  std::vector<std::string> ports;  // 本机所有串口
};

// 检测 CP210x USB 转串口驱动和安灯设备。设备没插时也能判断驱动是否装过。
AndonDeviceInfo probeAndonDevice();

struct AndonLightChannels {
  int green = 0;
  int yellow = 1;
  int red = 2;
};

// 通过 Modbus RTU 控制安灯。color：0 熄灭、1 绿、2 黄、3 红。
// port 为空时不做任何事并返回 false。invertOutputs 用于继电器逻辑取反的接法。
bool andonApplyLight(const std::string& port, int baud, int slave, const AndonLightChannels& channels, int color,
                     bool invertOutputs, std::string& error);

// 单独点亮或熄灭某个输出通道，供设置窗口的灯色测试使用。
bool andonTestChannel(const std::string& port, int baud, int slave, int channel, bool on, bool invertOutputs,
                      std::string& error);
