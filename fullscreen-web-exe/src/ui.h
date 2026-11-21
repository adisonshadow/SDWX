#pragma once

#include <windows.h>
#include <objidl.h>
#include <gdiplus.h>
#include <string>

namespace ui {

// Custom notification sent by line edits when Enter is pressed.
inline constexpr UINT kEditSubmit = WM_APP + 1;

// Application palette (ARGB): a soft, light browser surface. Buttons use
// slightly gray fills so they stay visible without becoming dark blocks.
inline const Gdiplus::Color kBg(255, 242, 245, 249);
inline const Gdiplus::Color kBgRaised(255, 255, 255, 255);
inline const Gdiplus::Color kSurface(255, 255, 255, 255);
inline const Gdiplus::Color kSurfaceHover(255, 238, 245, 255);
inline const Gdiplus::Color kSurfacePressed(255, 224, 236, 252);
inline const Gdiplus::Color kBorder(255, 202, 216, 232);
inline const Gdiplus::Color kBorderStrong(255, 165, 185, 210);
inline const Gdiplus::Color kText(255, 24, 33, 51);
inline const Gdiplus::Color kTextMuted(255, 87, 102, 124);
inline const Gdiplus::Color kTextFaint(255, 134, 148, 168);
inline const Gdiplus::Color kAccent(255, 47, 107, 255);
inline const Gdiplus::Color kAccentHover(255, 31, 91, 239);
inline const Gdiplus::Color kAccentPressed(255, 23, 76, 208);
inline const Gdiplus::Color kAccentSoft(255, 232, 240, 255);
inline const Gdiplus::Color kGreen(255, 15, 159, 110);
inline const Gdiplus::Color kGreenSoft(255, 231, 248, 241);
inline const Gdiplus::Color kGreenBorder(255, 190, 235, 220);
inline const Gdiplus::Color kRed(255, 216, 59, 59);
inline const Gdiplus::Color kRedSoft(255, 253, 236, 236);

struct ButtonVisual {
    std::wstring label;
    wchar_t glyph = 0;
    bool accent = false;
    bool active = false;
    bool iconOnly = false;
    bool toggle = false;
};

int Dpi(HWND hwnd);
int S(HWND hwnd, int value);
float SF(HWND hwnd, float value);

void StyleTitleBar(HWND hwnd);
void CenterWindow(HWND hwnd, HWND owner = nullptr);

std::wstring GetWindowTextString(HWND hwnd);
std::wstring GetExePath();
std::wstring GetExeDir();
std::wstring GetLocalAppData();
std::wstring FormatHResult(HRESULT hr);

bool EnsureDirectory(const std::wstring& path);
void OpenExternal(const std::wstring& url);
void SetCueBanner(HWND edit, const std::wstring& text);
HFONT CreateEditFont(HWND hwnd);
void SetEditFont(HWND edit, HFONT font);

void FillRoundRect(Gdiplus::Graphics& g, const Gdiplus::RectF& rect, float radius,
                   const Gdiplus::Color& color);
void StrokeRoundRect(Gdiplus::Graphics& g, const Gdiplus::RectF& rect, float radius,
                     const Gdiplus::Color& color, float width = 1.0f);
void FillCircle(Gdiplus::Graphics& g, float cx, float cy, float radius,
                const Gdiplus::Color& color);
void DrawText(Gdiplus::Graphics& g, const std::wstring& text,
              const std::wstring& family, float size, Gdiplus::FontStyle style,
              const Gdiplus::Color& color, const Gdiplus::RectF& rect,
              Gdiplus::StringAlignment hAlign = Gdiplus::StringAlignmentNear,
              Gdiplus::StringAlignment vAlign = Gdiplus::StringAlignmentCenter,
              bool ellipsis = false);

void DrawButton(const DRAWITEMSTRUCT& item, const ButtonVisual& visual, int dpi);
void CreateButton(HWND parent, int id, const std::wstring& text);

HWND CreateTooltip(HWND parent);
void AddTooltip(HWND tooltip, HWND tool, const std::wstring& text);
void UpdateTooltip(HWND tooltip, HWND tool, const std::wstring& text);
void AddRectTooltip(HWND tooltip, HWND parent, int id, const RECT& rect,
                    const std::wstring& text);
void UpdateRectTooltip(HWND tooltip, HWND parent, int id, const RECT& rect,
                       const std::wstring& text);

}  // namespace ui
