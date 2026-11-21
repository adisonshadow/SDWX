#pragma once

#include <string>
#include <vector>

// 基于 DirectShow 的相机采集兜底。
// Media Foundation 在 Windows 7 上拿不到某些 UVC 相机的帧时使用；
// 相机只输出 MJPG 时由 DirectShow 自带解码器转成 RGB24。
struct DshowSession;

DshowSession* dshowOpen(const std::string& deviceName, unsigned width, unsigned height, std::string& error);
bool dshowGrab(DshowSession* session, std::vector<unsigned char>& bgr, bool& bottomUp, int timeoutMs,
               std::string& error);
// 抓一帧后按新尺寸重新配置（拍照时切到最大分辨率）。
bool dshowSetSize(DshowSession* session, unsigned width, unsigned height, std::string& error);
void dshowClose(DshowSession* session);
void dshowDescribe(const DshowSession* session, unsigned& width, unsigned& height, std::string& subtype);
void dshowMaxSize(const DshowSession* session, unsigned& width, unsigned& height);
