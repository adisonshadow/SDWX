#pragma once

#include <string>
#include <vector>

// 标注用的椭圆，坐标是原始图片的像素坐标。
struct ShotEllipse {
  double cx = 0;
  double cy = 0;
  double rx = 0;
  double ry = 0;
};

// 一次拍照：原图、标注图和标注信息的文件路径。
struct CameraShot {
  std::string taskId;
  std::string code;
  std::string basePath;
  std::string originalPath;
  std::string markedPath;
  std::string metaPath;
  std::string fileName;  // 提交用文件名：有标注用标注图，否则用原图
  std::string description;
  bool marked = false;
  std::vector<ShotEllipse> marks;
};

namespace shot {

std::string directory(const std::string& exeDir, const std::string& taskId);

// 生成一条新拍照记录并建好目录，原图由调用方写到 originalPath。
bool create(const std::string& exeDir, const std::string& taskId, CameraShot& record);

// 按 marks 渲染标注图（没有标注时删掉标注图），并写入标注信息文件。
bool save(CameraShot& record, std::string& error);

bool load(CameraShot& record);
bool remove(const CameraShot& record);

std::string baseNameOf(const std::string& path);

}  // namespace shot
