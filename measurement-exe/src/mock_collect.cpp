#include "mock_collect.h"

#include <atomic>
#include <cmath>
#include <cstdio>
#include <string>

namespace {

const char* kTinyJpeg =
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBxMTEhUTExMWFRUXGBcYGBgYGBoYGBgYGBgaGBgYGBgcIS4lHB4rIRgYJjgmKy8xNTU1GiQ7QDs0Py40NTEBDAwMEA8QHhISHjQrJCs0NDQ2NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NP/AABEIAAEAAQMBIgACEQEDEQH/xAAUAAEAAAAAAAAAAAAAAAAAAAAH/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AfwD/2Q==";

// 一个最小的合法 docx（测量报告模拟值），Word/WPS 能直接打开。
const char* kTinyDocx =
    "UEsDBBQAAAAIANtydF0XmADX6wAAALIBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbH1QyU4DMQy98xWRr2gmAweEUKc9"
    "sByBQ/kAK/HMRM2mOC3t3+NpoQdUONpvs99itQ9e7aiwS7GHm7YDRdEk6+LYw8f6pbkHxRWjRZ8i9XAghtXyarE+ZGIl4sg9"
    "TLXmB63ZTBSQ25QpCjKkErDKWEad0WxwJH3bdXfapFgp1qbOHiBmTzTg1lf1vJf96ZJCnkE9nphzWA+Ys3cGq+B6F+2vmOY7"
    "ohXlkcOTy3wtBNCXI2bo74Qf4ZuUU5wl9Y6lvmIQmv5MxWqbzDaItP3f58KlaRicobN+dsslGWKW1oNvz0hAF88f6GPlyy9QSw"
    "MEFAAAAAgA23J0XT+t/vqvAAAALAEAAAsAAABfcmVscy8ucmVsc43POw7CMAwA0J1TRN5pWgaEUEMXhNQVlQNEiZtWNB/F4dPb"
    "k4EBKgZG/57tunnaid0x0uidgKoogaFTXo/OCLh0p/UOGCXptJy8QwEzEjSHVX3GSaY8Q8MYiGXEkYAhpbDnnNSAVlLhA7pc6X20"
    "MuUwGh6kukqDfFOWWx4/DVigrNUCYqsrYN0c8B/c9/2o8OjVzaJLP3YsOrIso8Ek4OGj5vqdLjILPJ/Dv548vABQSwMEFAAAAAgA"
    "23J0XZ1z+Xj+AAAAPwEAABEAAAB3b3JkL2RvY3VtZW50LnhtbLOxr8jNUShLLSrOzM+zVTLUM1BSSM1Lzk/JzEu3VQoNcdO1UFIo"
    "LknMS0nMyc9LtVWqTC1Wsrfjsim3SslPLs1NzStRAJqQV2xVbquUUVJSYKWvX5yckZqbWKyXX5CaB5RLyy/KTSwBcovS9cvzi1IK"
    "ivKTU4uLgRbk5ugbGRiY6ecmZuYp2QGNTMpPqQTRBSCiCESU2D3b2v2yvf9Z19KnE7ve7+l4tmLhs+757/d02uiDZEFkEZgswNA4"
    "Z82zae1Pdm97PmUjxJCXDU0vW3ufr+h+uqv/+ayWp3sanvZPhBj4sr395ey251PmP+uY8LihCYvh+jDn6SO8bgcAUEsBAhQAFAAA"
    "AAgA23J0XReYANfrAAAAsgEAABMAAAAAAAAAAAAAAIABAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAAUAAAACADbcnRdP63+"
    "+q8AAAAsAQAACwAAAAAAAAAAAAAAgAEcAQAAX3JlbHMvLnJlbHNQSwECFAAUAAAACADbcnRdnXP5eP4AAAA/AQAAEQAAAAAAAAAA"
    "AAAAgAH0AQAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAMAAwC5AAAAIQMAAAAA";

std::atomic<int> gSeq{0};

double baseFor(const std::string& code) {
  if (code == "inner_diameter") return 49.998;
  if (code == "roundness") return 0.008;
  if (code == "cylindricity") return 0.011;
  if (code == "guide_wear") return 0.050;
  if (code == "coaxiality") return 0.010;
  if (code == "outer_diameter") return 24.200;
  if (code == "length") return 100.0;
  if (code == "thickness") return 2.0;
  if (code == "span") return 500.0;
  if (code == "deflection") return 1.2;
  if (code == "residual_deflection") return 0.05;
  return 1.0;
}

std::string textFor(const std::string& code) {
  if (code == "observation") return "无异常";
  if (code == "defect_location") return "未见缺陷";
  if (code == "remark") return "现场拍摄";
  return "已采集";
}

double round3(double value) {
  return std::round(value * 1000.0) / 1000.0;
}

}  // namespace

nlohmann::json mockCollectValue(const std::string& code, const std::string& valueType, const nlohmann::json& requirement) {
  int seq = gSeq.fetch_add(1) + 1;
  if (valueType == "number") {
    double base = baseFor(code);
    if (requirement.is_object() && requirement.contains("nominal") && requirement["nominal"].is_number()) {
      base = requirement["nominal"].get<double>();
    }
    return round3(base + seq * 0.001);
  }
  if (valueType == "string") {
    if (code == "barcode") {
      char buffer[32];
      std::snprintf(buffer, sizeof(buffer), "BC20261120%04d", seq % 10000);
      return std::string(buffer);
    }
    return textFor(code) + "#" + std::to_string(seq);
  }
  if (valueType == "boolean") return true;
  if (valueType == "file") {
    return {
        {"mimeType", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
        {"fileName", "mock-report.docx"},
        {"contentBase64", kTinyDocx},
    };
  }
  nlohmann::json image = {
      {"mimeType", "image/jpeg"},
      {"fileName", code + ".jpg"},
      {"contentBase64", kTinyJpeg},
  };
  return nlohmann::json::array({image});
}
