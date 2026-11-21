cmake_minimum_required(VERSION 3.21)

project(FullscreenWeb VERSION 1.0.0 LANGUAGES CXX)

if(NOT WIN32)
  message(FATAL_ERROR "FullscreenWeb targets Windows 10 and later.")
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

set(WEBVIEW2_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/third_party/webview2")
set(WEBVIEW2_INCLUDE "${WEBVIEW2_ROOT}/build/native/include")
set(WEBVIEW2_LIB "${WEBVIEW2_ROOT}/build/native/x64/WebView2LoaderStatic.lib")

if(NOT EXISTS "${WEBVIEW2_LIB}")
  message(FATAL_ERROR
    "WebView2 SDK was not found at ${WEBVIEW2_ROOT}.\n"
    "Run: pwsh -File scripts/fetch_webview2.ps1")
endif()

add_executable(FullscreenWeb WIN32
  src/main.cpp
  src/app.cpp
  src/app.h
  src/address_dialog.cpp
  src/address_dialog.h
  src/settings.cpp
  src/settings.h
  src/ui.cpp
  src/ui.h
  src/url.cpp
  src/url.h
  resources/app.rc
  resources/app.manifest
  resources/app.ico
)

target_include_directories(FullscreenWeb PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}/src"
  "${WEBVIEW2_INCLUDE}"
)

target_compile_definitions(FullscreenWeb PRIVATE
  UNICODE
  _UNICODE
  WIN32_LEAN_AND_MEAN
  NOMINMAX
  _WIN32_WINNT=0x0A00
  WINVER=0x0A00
)

target_compile_options(FullscreenWeb PRIVATE
  /utf-8
  /W4
  /permissive-
  /EHsc
  /Zc:__cplusplus
)

set_property(TARGET FullscreenWeb PROPERTY
  MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

set_property(SOURCE resources/app.rc PROPERTY COMPILE_FLAGS "/c 65001")

target_link_libraries(FullscreenWeb PRIVATE
  "${WEBVIEW2_LIB}"
  advapi32
  comctl32
  dwmapi
  gdiplus
  ole32
  oleaut32
  shell32
  shlwapi
  user32
  gdi32
)

target_link_options(FullscreenWeb PRIVATE
  /MANIFEST:NO
  /OPT:REF
  /OPT:ICF
)

set_target_properties(FullscreenWeb PROPERTIES
  OUTPUT_NAME "FullscreenWeb"
  VS_DEBUGGER_WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
)

# Keep the executable next to a stable name in the build tree.
add_custom_command(TARGET FullscreenWeb POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_CURRENT_SOURCE_DIR}/dist"
  COMMAND ${CMAKE_COMMAND} -E copy_if_different
          "$<TARGET_FILE:FullscreenWeb>"
          "${CMAKE_CURRENT_SOURCE_DIR}/dist/FullscreenWeb.exe"
  COMMENT "Copying FullscreenWeb.exe to dist/"
)
