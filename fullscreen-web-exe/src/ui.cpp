#include "ui.h"

#include <commctrl.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>

#include <algorithm>
#include <cmath>
#include <vector>

namespace ui {
namespace {

constexpr wchar_t kHoverProp[] = L"FW_HOVER";

#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE
#define DWMWA_USE_IMMERSIVE_DARK_MODE 20
#endif
#ifndef DWMWA_WINDOW_CORNER_PREFERENCE
#define DWMWA_WINDOW_CORNER_PREFERENCE 33
#endif
#ifndef DWMWA_BORDER_COLOR
#define DWMWA_BORDER_COLOR 34
#endif
#ifndef DWMWA_CAPTION_COLOR
#define DWMWA_CAPTION_COLOR 35
#endif
#ifndef DWMWA_TEXT_COLOR
#define DWMWA_TEXT_COLOR 36
#endif

void ConfigureGraphics(Gdiplus::Graphics& g) {
    g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
    g.SetPixelOffsetMode(Gdiplus::PixelOffsetModeHighQuality);
    g.SetTextRenderingHint(Gdiplus::TextRenderingHintClearTypeGridFit);
    g.SetCompositingMode(Gdiplus::CompositingModeSourceOver);
}

void BuildRoundPath(Gdiplus::GraphicsPath& path, const Gdiplus::RectF& r, float radius) {
    const float d = std::min(radius * 2.0f, std::min(r.Width, r.Height));
    if (d <= 0.1f) {
        path.AddRectangle(r);
        return;
    }
    path.AddArc(r.X, r.Y, d, d, 180.0f, 90.0f);
    path.AddArc(r.X + r.Width - d, r.Y, d, d, 270.0f, 90.0f);
    path.AddArc(r.X + r.Width - d, r.Y + r.Height - d, d, d, 0.0f, 90.0f);
    path.AddArc(r.X, r.Y + r.Height - d, d, d, 90.0f, 90.0f);
    path.CloseFigure();
}

void UpdateButtonRegion(HWND hwnd) {
    RECT client{};
    if (!GetClientRect(hwnd, &client)) {
        return;
    }
    const int width = client.right - client.left;
    const int height = client.bottom - client.top;
    if (width <= 0 || height <= 0) {
        return;
    }
    const int radius = MulDiv(10, Dpi(hwnd), 96);
    HRGN region = CreateRoundRectRgn(0, 0, width + 1, height + 1, radius * 2, radius * 2);
    if (region != nullptr && SetWindowRgn(hwnd, region, TRUE) == 0) {
        DeleteObject(region);
    }
}

LRESULT CALLBACK ButtonSubclassProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam,
                                   UINT_PTR, DWORD_PTR) {
    switch (msg) {
        case WM_SIZE:
            UpdateButtonRegion(hwnd);
            break;
        case WM_MOUSEMOVE: {
            if (GetPropW(hwnd, kHoverProp) == nullptr) {
                SetPropW(hwnd, kHoverProp, reinterpret_cast<HANDLE>(1));
                InvalidateRect(hwnd, nullptr, TRUE);
                TRACKMOUSEEVENT tme{sizeof(tme), TME_LEAVE, hwnd, 0};
                TrackMouseEvent(&tme);
            }
            break;
        }
        case WM_MOUSELEAVE:
            RemovePropW(hwnd, kHoverProp);
            InvalidateRect(hwnd, nullptr, TRUE);
            break;
        case WM_LBUTTONDOWN:
        case WM_LBUTTONUP:
        case WM_SETFOCUS:
        case WM_KILLFOCUS:
        case WM_ENABLE:
            InvalidateRect(hwnd, nullptr, TRUE);
            break;
        case WM_SETCURSOR:
            if (LOWORD(lParam) == HTCLIENT) {
                SetCursor(LoadCursorW(nullptr, IsWindowEnabled(hwnd) ? IDC_HAND : IDC_ARROW));
                return TRUE;
            }
            break;
        case WM_NCDESTROY:
            RemovePropW(hwnd, kHoverProp);
            RemoveWindowSubclass(hwnd, ButtonSubclassProc, 1);
            break;
        default:
            break;
    }
    return DefSubclassProc(hwnd, msg, wParam, lParam);
}

Gdiplus::Color Mix(const Gdiplus::Color& a, const Gdiplus::Color& b, float t) {
    auto lerp = [t](BYTE x, BYTE y) {
        return static_cast<BYTE>(std::lround(static_cast<float>(x) +
                                           (static_cast<float>(y) - static_cast<float>(x)) * t));
    };
    return Gdiplus::Color(lerp(a.GetA(), b.GetA()), lerp(a.GetR(), b.GetR()),
                          lerp(a.GetG(), b.GetG()), lerp(a.GetB(), b.GetB()));
}

}  // namespace

int Dpi(HWND hwnd) {
    if (hwnd != nullptr) {
        const UINT dpi = GetDpiForWindow(hwnd);
        if (dpi != 0) {
            return static_cast<int>(dpi);
        }
    }
    return 96;
}

int S(HWND hwnd, int value) {
    return MulDiv(value, Dpi(hwnd), 96);
}

float SF(HWND hwnd, float value) {
    return value * static_cast<float>(Dpi(hwnd)) / 96.0f;
}

void StyleTitleBar(HWND hwnd) {
    BOOL dark = FALSE;
    if (FAILED(DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof(dark)))) {
        DwmSetWindowAttribute(hwnd, 19, &dark, sizeof(dark));
    }

    const int corner = 2;  // DWMWCP_ROUND
    DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &corner, sizeof(corner));

    const COLORREF caption = RGB(247, 249, 252);
    const COLORREF border = RGB(216, 224, 235);
    const COLORREF text = RGB(24, 33, 51);
    DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR, &caption, sizeof(caption));
    DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, &border, sizeof(border));
    DwmSetWindowAttribute(hwnd, DWMWA_TEXT_COLOR, &text, sizeof(text));
}

void CenterWindow(HWND hwnd, HWND owner) {
    RECT rc{};
    if (!GetWindowRect(hwnd, &rc)) {
        return;
    }
    const int width = rc.right - rc.left;
    const int height = rc.bottom - rc.top;

    RECT area{};
    if (owner != nullptr && IsWindowVisible(owner)) {
        RECT ownerRect{};
        if (GetWindowRect(owner, &ownerRect)) {
            area = ownerRect;
            HMONITOR monitor = MonitorFromWindow(owner, MONITOR_DEFAULTTONEAREST);
            MONITORINFO mi{sizeof(mi)};
            if (monitor != nullptr && GetMonitorInfoW(monitor, &mi)) {
                area = mi.rcWork;
            }
        }
    } else {
        POINT cursor{};
        GetCursorPos(&cursor);
        HMONITOR monitor = MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST);
        MONITORINFO mi{sizeof(mi)};
        if (monitor != nullptr && GetMonitorInfoW(monitor, &mi)) {
            area = mi.rcWork;
        } else {
            SystemParametersInfoW(SPI_GETWORKAREA, 0, &area, 0);
        }
    }

    int x = area.left + ((area.right - area.left) - width) / 2;
    int y = area.top + ((area.bottom - area.top) - height) / 2;
    x = std::max(static_cast<int>(area.left),
                 std::min(x, static_cast<int>(area.right) - width));
    y = std::max(static_cast<int>(area.top),
                 std::min(y, static_cast<int>(area.bottom) - height));
    SetWindowPos(hwnd, nullptr, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
}

std::wstring GetWindowTextString(HWND hwnd) {
    const int length = GetWindowTextLengthW(hwnd);
    if (length <= 0) {
        return {};
    }
    std::wstring text(static_cast<size_t>(length) + 1, L'\0');
    const int copied = GetWindowTextW(hwnd, text.data(), length + 1);
    text.resize(static_cast<size_t>(std::max(0, copied)));
    return text;
}

std::wstring GetExePath() {
    std::vector<wchar_t> buffer(32768);
    const DWORD length =
        GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
    if (length == 0) {
        return {};
    }
    return std::wstring(buffer.data(), length);
}

std::wstring GetExeDir() {
    std::wstring path = GetExePath();
    const size_t slash = path.find_last_of(L"\\/");
    if (slash == std::wstring::npos) {
        return path;
    }
    return path.substr(0, slash);
}

std::wstring GetLocalAppData() {
    PWSTR raw = nullptr;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, &raw)) &&
        raw != nullptr) {
        std::wstring result(raw);
        CoTaskMemFree(raw);
        return result;
    }
    if (raw != nullptr) {
        CoTaskMemFree(raw);
    }
    return GetExeDir();
}

std::wstring FormatHResult(HRESULT hr) {
    LPWSTR buffer = nullptr;
    const DWORD flags = FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM |
                        FORMAT_MESSAGE_IGNORE_INSERTS;
    const DWORD length = FormatMessageW(flags, nullptr, static_cast<DWORD>(hr),
                                        MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT),
                                        reinterpret_cast<LPWSTR>(&buffer), 0, nullptr);
    std::wstring message;
    if (length != 0 && buffer != nullptr) {
        message.assign(buffer, length);
        while (!message.empty() &&
               (message.back() == L'\r' || message.back() == L'\n' || message.back() == L' ')) {
            message.pop_back();
        }
    }
    if (buffer != nullptr) {
        LocalFree(buffer);
    }
    if (message.empty()) {
        message = L"未知错误";
    }
    wchar_t code[32]{};
    swprintf_s(code, L" (0x%08X)", static_cast<unsigned>(hr));
    return message + code;
}

bool EnsureDirectory(const std::wstring& path) {
    if (path.empty()) {
        return false;
    }
    const int result = SHCreateDirectoryExW(nullptr, path.c_str(), nullptr);
    return result == ERROR_SUCCESS || result == ERROR_ALREADY_EXISTS ||
           result == ERROR_FILE_EXISTS;
}

void OpenExternal(const std::wstring& url) {
    if (url.empty()) {
        return;
    }
    std::wstring lower = url;
    std::transform(lower.begin(), lower.end(), lower.begin(),
                   [](wchar_t c) { return static_cast<wchar_t>(towlower(c)); });
    if (lower.rfind(L"http://", 0) != 0 && lower.rfind(L"https://", 0) != 0 &&
        lower.rfind(L"mailto:", 0) != 0) {
        return;
    }
    const HINSTANCE result =
        ShellExecuteW(nullptr, L"open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    if (reinterpret_cast<INT_PTR>(result) <= 32) {
        MessageBoxW(nullptr, L"无法打开链接，请检查默认浏览器设置。", L"Fullscreen Web",
                    MB_OK | MB_ICONWARNING);
    }
}

void SetCueBanner(HWND edit, const std::wstring& text) {
    SendMessageW(edit, EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(text.c_str()));
}

HFONT CreateEditFont(HWND hwnd) {
    LOGFONTW lf{};
    lf.lfHeight = -MulDiv(11, Dpi(hwnd), 72);
    lf.lfWeight = FW_NORMAL;
    lf.lfCharSet = DEFAULT_CHARSET;
    lf.lfQuality = CLEARTYPE_QUALITY;
    wcscpy_s(lf.lfFaceName, L"Microsoft YaHei UI");
    return CreateFontIndirectW(&lf);
}

void SetEditFont(HWND edit, HFONT font) {
    SendMessageW(edit, WM_SETFONT, reinterpret_cast<WPARAM>(font), TRUE);
}

void FillRoundRect(Gdiplus::Graphics& g, const Gdiplus::RectF& rect, float radius,
                   const Gdiplus::Color& color) {
    Gdiplus::GraphicsPath path;
    BuildRoundPath(path, rect, radius);
    Gdiplus::SolidBrush brush(color);
    g.FillPath(&brush, &path);
}

void StrokeRoundRect(Gdiplus::Graphics& g, const Gdiplus::RectF& rect, float radius,
                     const Gdiplus::Color& color, float width) {
    Gdiplus::GraphicsPath path;
    BuildRoundPath(path, rect, radius);
    Gdiplus::Pen pen(color, width);
    pen.SetLineJoin(Gdiplus::LineJoinRound);
    g.DrawPath(&pen, &path);
}

void FillCircle(Gdiplus::Graphics& g, float cx, float cy, float radius,
                const Gdiplus::Color& color) {
    Gdiplus::SolidBrush brush(color);
    g.FillEllipse(&brush, cx - radius, cy - radius, radius * 2.0f, radius * 2.0f);
}

void DrawText(Gdiplus::Graphics& g, const std::wstring& text, const std::wstring& family,
              float size, Gdiplus::FontStyle style, const Gdiplus::Color& color,
              const Gdiplus::RectF& rect, Gdiplus::StringAlignment hAlign,
              Gdiplus::StringAlignment vAlign, bool ellipsis) {
    if (text.empty()) {
        return;
    }
    Gdiplus::FontFamily requested(family.c_str());
    Gdiplus::FontFamily fallback(L"Segoe UI");
    Gdiplus::FontFamily* fontFamily = requested.IsAvailable() ? &requested : &fallback;
    Gdiplus::Font font(fontFamily, size, style, Gdiplus::UnitPixel);
    Gdiplus::SolidBrush brush(color);
    Gdiplus::StringFormat format;
    format.SetAlignment(hAlign);
    format.SetLineAlignment(vAlign);
    format.SetFormatFlags(Gdiplus::StringFormatFlagsNoWrap);
    format.SetTrimming(ellipsis ? Gdiplus::StringTrimmingEllipsisCharacter
                                : Gdiplus::StringTrimmingNone);
    g.DrawString(text.c_str(), static_cast<INT>(text.size()), &font, rect, &format, &brush);
}

void DrawButton(const DRAWITEMSTRUCT& item, const ButtonVisual& visual, int dpi) {
    if (item.hDC == nullptr) {
        return;
    }
    const float scale = static_cast<float>(dpi) / 96.0f;
    const bool hover = GetPropW(item.hwndItem, kHoverProp) != nullptr;
    const bool pressed = (item.itemState & ODS_SELECTED) != 0;
    const bool disabled = (item.itemState & ODS_DISABLED) != 0;
    const bool focused = (item.itemState & ODS_FOCUS) != 0;

    const Gdiplus::RectF rc(static_cast<float>(item.rcItem.left),
                            static_cast<float>(item.rcItem.top),
                            static_cast<float>(item.rcItem.right - item.rcItem.left),
                            static_cast<float>(item.rcItem.bottom - item.rcItem.top));

    Gdiplus::Graphics g(item.hDC);
    ConfigureGraphics(g);
    g.SetClip(rc, Gdiplus::CombineModeReplace);

    Gdiplus::Color fill;
    Gdiplus::Color border;
    Gdiplus::Color foreground;

    if (disabled) {
        fill = Gdiplus::Color(255, 243, 246, 250);
        border = Gdiplus::Color(255, 226, 232, 240);
        foreground = Gdiplus::Color(255, 166, 177, 194);
    } else if (visual.accent) {
        fill = pressed ? kAccentPressed : (hover ? kAccentHover : kAccent);
        border = Mix(kAccent, Gdiplus::Color(255, 255, 255, 255), 0.18f);
        foreground = Gdiplus::Color(255, 255, 255, 255);
    } else if (visual.active) {
        fill = pressed ? Gdiplus::Color(255, 209, 242, 230)
                       : (hover ? Gdiplus::Color(255, 219, 246, 236) : kGreenSoft);
        border = kGreenBorder;
        foreground = kGreen;
    } else {
        fill = pressed ? kSurfacePressed : (hover ? kSurfaceHover : kSurface);
        border = hover ? kBorderStrong : kBorder;
        foreground = kText;
    }

    const float radius = 10.0f * scale;
    FillRoundRect(g, rc, radius, fill);
    if (border.GetA() != 0) {
        StrokeRoundRect(g, Gdiplus::RectF(rc.X + 0.5f, rc.Y + 0.5f, rc.Width - 1.0f,
                                          rc.Height - 1.0f),
                        radius, border, std::max(1.0f, scale));
    }
    if (focused && !disabled) {
        Gdiplus::Color ring = visual.accent ? Gdiplus::Color(180, 255, 255, 255)
                                            : Gdiplus::Color(190, 96, 165, 250);
        StrokeRoundRect(g, Gdiplus::RectF(rc.X + 2.0f * scale, rc.Y + 2.0f * scale,
                                          rc.Width - 4.0f * scale, rc.Height - 4.0f * scale),
                        std::max(2.0f, radius - 2.0f * scale), ring,
                        std::max(1.0f, scale));
    }

    const std::wstring family = L"Microsoft YaHei UI";
    const std::wstring glyphFamily = L"Segoe MDL2 Assets";
    const float labelSize = 13.0f * scale;
    const float glyphSize = 16.0f * scale;
    const float gap = 7.0f * scale;
    const float glyphWidth = 18.0f * scale;

    Gdiplus::FontFamily requestedLabelFamily(family.c_str());
    Gdiplus::FontFamily fallbackLabelFamily(L"Segoe UI");
    Gdiplus::FontFamily* labelFamily =
        requestedLabelFamily.IsAvailable() ? &requestedLabelFamily : &fallbackLabelFamily;
    Gdiplus::Font labelFont(labelFamily, labelSize, Gdiplus::FontStyleRegular,
                            Gdiplus::UnitPixel);
    Gdiplus::StringFormat measure;
    measure.SetFormatFlags(Gdiplus::StringFormatFlagsNoWrap);

    if (visual.iconOnly || visual.label.empty()) {
        if (visual.glyph != 0) {
            DrawText(g, std::wstring(1, visual.glyph), glyphFamily, glyphSize * 1.1f,
                     Gdiplus::FontStyleRegular, foreground, rc, Gdiplus::StringAlignmentCenter,
                     Gdiplus::StringAlignmentCenter);
        }
    } else {
        float labelWidth = 0.0f;
        Gdiplus::RectF bounds;
        g.MeasureString(visual.label.c_str(), static_cast<INT>(visual.label.size()),
                        &labelFont, Gdiplus::PointF(0.0f, 0.0f), &measure, &bounds);
        labelWidth = bounds.Width;
        const float total = (visual.glyph != 0 ? glyphWidth + gap : 0.0f) + labelWidth;
        float x = rc.X + (rc.Width - total) * 0.5f;
        if (visual.glyph != 0) {
            Gdiplus::RectF glyphRect(x, rc.Y, glyphWidth, rc.Height);
            DrawText(g, std::wstring(1, visual.glyph), glyphFamily, glyphSize,
                     Gdiplus::FontStyleRegular, foreground, glyphRect,
                     Gdiplus::StringAlignmentCenter, Gdiplus::StringAlignmentCenter);
            x += glyphWidth + gap;
        }
        Gdiplus::RectF labelRect(x, rc.Y, labelWidth + 2.0f * scale, rc.Height);
        DrawText(g, visual.label, family, labelSize, Gdiplus::FontStyleRegular, foreground,
                 labelRect, Gdiplus::StringAlignmentNear, Gdiplus::StringAlignmentCenter);
    }

    if (visual.active && visual.toggle && !disabled) {
        FillCircle(g, rc.X + rc.Width - 10.0f * scale, rc.Y + 10.0f * scale,
                   3.2f * scale, kGreen);
    }
}

void CreateButton(HWND parent, int id, const std::wstring& text) {
    HWND button = CreateWindowExW(
        0, L"BUTTON", text.c_str(),
        WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_OWNERDRAW, 0, 0, 0, 0, parent,
        reinterpret_cast<HMENU>(static_cast<INT_PTR>(id)), GetModuleHandleW(nullptr), nullptr);
    if (button != nullptr) {
        SetWindowSubclass(button, ButtonSubclassProc, 1, 0);
    }
}

HWND CreateTooltip(HWND parent) {
    HWND tooltip = CreateWindowExW(
        WS_EX_TOPMOST, TOOLTIPS_CLASSW, nullptr,
        WS_POPUP | TTS_ALWAYSTIP | TTS_NOPREFIX, CW_USEDEFAULT, CW_USEDEFAULT,
        CW_USEDEFAULT, CW_USEDEFAULT, parent, nullptr, GetModuleHandleW(nullptr), nullptr);
    if (tooltip != nullptr) {
        SetWindowPos(tooltip, HWND_TOPMOST, 0, 0, 0, 0,
                     SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        SendMessageW(tooltip, TTM_SETMAXTIPWIDTH, 0, 560);
        SendMessageW(tooltip, TTM_SETDELAYTIME, TTDT_INITIAL, 450);
        SendMessageW(tooltip, TTM_SETDELAYTIME, TTDT_AUTOPOP, 12000);
    }
    return tooltip;
}

void AddTooltip(HWND tooltip, HWND tool, const std::wstring& text) {
    if (tooltip == nullptr || tool == nullptr) {
        return;
    }
    TOOLINFOW ti{};
    ti.cbSize = sizeof(ti);
    ti.uFlags = TTF_IDISHWND | TTF_SUBCLASS;
    ti.hwnd = GetParent(tool);
    ti.uId = reinterpret_cast<UINT_PTR>(tool);
    ti.lpszText = const_cast<LPWSTR>(text.c_str());
    SendMessageW(tooltip, TTM_ADDTOOLW, 0, reinterpret_cast<LPARAM>(&ti));
}

void UpdateTooltip(HWND tooltip, HWND tool, const std::wstring& text) {
    if (tooltip == nullptr || tool == nullptr) {
        return;
    }
    TOOLINFOW ti{};
    ti.cbSize = sizeof(ti);
    ti.uFlags = TTF_IDISHWND | TTF_SUBCLASS;
    ti.hwnd = GetParent(tool);
    ti.uId = reinterpret_cast<UINT_PTR>(tool);
    ti.lpszText = const_cast<LPWSTR>(text.c_str());
    SendMessageW(tooltip, TTM_UPDATETIPTEXTW, 0, reinterpret_cast<LPARAM>(&ti));
}

void AddRectTooltip(HWND tooltip, HWND parent, int id, const RECT& rect,
                    const std::wstring& text) {
    if (tooltip == nullptr || parent == nullptr) {
        return;
    }
    TOOLINFOW ti{};
    ti.cbSize = sizeof(ti);
    ti.uFlags = TTF_SUBCLASS;
    ti.hwnd = parent;
    ti.uId = static_cast<UINT_PTR>(id);
    ti.rect = rect;
    ti.lpszText = const_cast<LPWSTR>(text.c_str());
    SendMessageW(tooltip, TTM_ADDTOOLW, 0, reinterpret_cast<LPARAM>(&ti));
}

void UpdateRectTooltip(HWND tooltip, HWND parent, int id, const RECT& rect,
                       const std::wstring& text) {
    if (tooltip == nullptr || parent == nullptr) {
        return;
    }
    TOOLINFOW ti{};
    ti.cbSize = sizeof(ti);
    ti.uFlags = TTF_SUBCLASS;
    ti.hwnd = parent;
    ti.uId = static_cast<UINT_PTR>(id);
    ti.rect = rect;
    ti.lpszText = const_cast<LPWSTR>(text.c_str());
    SendMessageW(tooltip, TTM_NEWTOOLRECTW, 0, reinterpret_cast<LPARAM>(&ti));
    SendMessageW(tooltip, TTM_UPDATETIPTEXTW, 0, reinterpret_cast<LPARAM>(&ti));
}

}  // namespace ui
