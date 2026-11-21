#include "app.h"

#include "address_dialog.h"
#include "settings.h"
#include "ui.h"
#include "url.h"

#include "../resources/resource.h"

#include <commctrl.h>
#include <windowsx.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <wrl.h>

#include <WebView2.h>

#include <algorithm>
#include <functional>
#include <memory>
#include <string>
#include <vector>

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

namespace {

constexpr wchar_t kStartClass[] = L"FWStartWindow";
constexpr wchar_t kMainClass[] = L"FWMainWindow";
constexpr wchar_t kHintClass[] = L"FWFullscreenHint";

constexpr int IDC_START_EDIT = 3001;
constexpr int IDC_START_OPEN = 3002;

constexpr int IDC_BACK = 3101;
constexpr int IDC_FORWARD = 3102;
constexpr int IDC_RELOAD = 3103;
constexpr int IDC_FULLSCREEN = 3104;
constexpr int IDC_ADDRESS = 3105;
constexpr int IDC_AUTOSTART = 3106;

constexpr UINT_PTR kTimerFullscreen = 1;
constexpr UINT_PTR kEditSubclassId = 21;

constexpr UINT kMsgToggleFullscreen = WM_APP + 20;
constexpr UINT kMsgOpenAddress = WM_APP + 21;
constexpr UINT kMsgExitFullscreen = WM_APP + 22;

struct Options {
    std::wstring url;
    bool autostart = false;
    bool fullscreen = false;
    bool help = false;
};

Options ParseOptions() {
    Options options;
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argv == nullptr) {
        return options;
    }
    for (int i = 1; i < argc; ++i) {
        const std::wstring arg = argv[i];
        if (arg == L"--autostart") {
            options.autostart = true;
        } else if (arg == L"--fullscreen") {
            options.fullscreen = true;
        } else if (arg == L"--help" || arg == L"-h" || arg == L"/?") {
            options.help = true;
        } else if (arg.rfind(L"--url=", 0) == 0) {
            options.url = arg.substr(6);
        } else if (arg == L"--url" && i + 1 < argc) {
            options.url = argv[++i];
        }
    }
    LocalFree(argv);
    return options;
}

void PaintBuffered(HDC target, int width, int height,
                   const std::function<void(Gdiplus::Graphics&)>& render) {
    if (width <= 0 || height <= 0) {
        return;
    }
    HDC memory = CreateCompatibleDC(target);
    HBITMAP bitmap = CreateCompatibleBitmap(target, width, height);
    HGDIOBJ oldBitmap = SelectObject(memory, bitmap);
    {
        Gdiplus::Graphics g(memory);
        g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
        g.SetPixelOffsetMode(Gdiplus::PixelOffsetModeHighQuality);
        g.SetTextRenderingHint(Gdiplus::TextRenderingHintClearTypeGridFit);
        g.SetCompositingMode(Gdiplus::CompositingModeSourceOver);
        render(g);
    }
    BitBlt(target, 0, 0, width, height, memory, 0, 0, SRCCOPY);
    SelectObject(memory, oldBitmap);
    DeleteObject(bitmap);
    DeleteDC(memory);
}

Gdiplus::RectF ToRectF(const RECT& rect) {
    return Gdiplus::RectF(static_cast<float>(rect.left), static_cast<float>(rect.top),
                          static_cast<float>(rect.right - rect.left),
                          static_cast<float>(rect.bottom - rect.top));
}

}  // namespace

class App {
public:
    App(HINSTANCE instance, int showCommand)
        : instance_(instance),
          showCommand_(showCommand == SW_SHOWDEFAULT ? SW_SHOWNORMAL : showCommand) {}

    int Run();

private:
    static LRESULT CALLBACK StartWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
    static LRESULT CALLBACK MainWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
    static LRESULT CALLBACK HintWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
    static LRESULT CALLBACK StartEditSubclass(HWND hwnd, UINT msg, WPARAM wParam,
                                              LPARAM lParam, UINT_PTR, DWORD_PTR refData);

    LRESULT HandleStart(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
    LRESULT HandleMain(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
    LRESULT HandleHint(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);

    void RegisterWindowClasses();
    void CreateStartWindow();
    void SubmitStart();
    void LayoutStart();
    void PaintStart(HDC hdc, int width, int height);

    bool EnsureWebView2Runtime();
    bool OpenMain(const std::wstring& url, bool fullscreen);
    void InitMainControls();
    void LayoutMain();
    void LayoutWebView();
    void PaintMain(HDC hdc, int width, int height);
    void SetToolbarVisible(bool visible);
    void UpdateToolbarState();
    void UpdateAutoStartTooltip();
    void UpdateAddressTooltip();
    void UpdateWindowTitle();

    void InitWebView();
    void SetupWebView();
    void CloseWebView();
    void OnWebViewFailed(HRESULT hr, const wchar_t* stage);

    void OpenAddressDialog();
    void ToggleAutoStart();
    void ToggleFullscreen();
    void EnterFullscreen();
    void ExitFullscreen();

    void EnsureHintWindow();
    void ShowHint(int milliseconds);
    void HideHint();
    void OnFullscreenTimer();

    void UpdateUrlFromWebView();
    void UpdateUrlFrom(const std::wstring& source);
    void SetCurrentUrl(const std::wstring& source);
    void FocusWebView();

    int MessageLoop();

    HINSTANCE instance_ = nullptr;
    int showCommand_ = SW_SHOWNORMAL;

    HWND start_ = nullptr;
    HWND startEdit_ = nullptr;
    HWND startOpen_ = nullptr;
    HFONT startFont_ = nullptr;
    HBRUSH startEditBrush_ = nullptr;
    RECT startInputRect_{};
    std::wstring startInput_;
    std::wstring startError_;

    HWND main_ = nullptr;
    HWND backButton_ = nullptr;
    HWND forwardButton_ = nullptr;
    HWND reloadButton_ = nullptr;
    HWND fullscreenButton_ = nullptr;
    HWND addressButton_ = nullptr;
    HWND autoStartButton_ = nullptr;
    HWND tooltip_ = nullptr;
    RECT urlPillRect_{};
    int toolbarHeight_ = 0;

    std::wstring currentUrl_;
    std::wstring pageTitle_;
    std::wstring pendingUrl_;
    std::wstring WebView2RuntimeFolder_;
    bool webViewReady_ = false;
    bool loading_ = false;
    bool autoStartEnabled_ = false;
    bool addressOpen_ = false;
    bool openFullscreen_ = false;

    bool fullscreen_ = false;
    bool pageFullscreen_ = false;
    bool fullscreenFromPage_ = false;
    WINDOWPLACEMENT savedPlacement_{sizeof(WINDOWPLACEMENT)};
    LONG_PTR savedStyle_ = 0;
    LONG_PTR savedExStyle_ = 0;

    HWND hint_ = nullptr;
    bool hintVisible_ = false;
    bool hintArmed_ = false;
    ULONGLONG hintHideAt_ = 0;

    ComPtr<ICoreWebView2Environment> environment_;
    ComPtr<ICoreWebView2Controller> controller_;
    ComPtr<ICoreWebView2> webview_;
};

int RunApp(HINSTANCE instance, int showCommand) {
    // The App object intentionally lives for the life of the process. WebView2
    // may still deliver a callback while shutdown is in progress.
    auto* app = new App(instance, showCommand);
    return app->Run();
}

int App::Run() {
    const HRESULT com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    if (FAILED(com)) {
        MessageBoxW(nullptr, L"无法初始化 COM，程序无法启动。", L"Fullscreen Web",
                    MB_OK | MB_ICONERROR);
        return 1;
    }

    INITCOMMONCONTROLSEX controls{sizeof(controls), ICC_WIN95_CLASSES | ICC_STANDARD_CLASSES};
    InitCommonControlsEx(&controls);

    Gdiplus::GdiplusStartupInput gdiplusInput;
    ULONG_PTR gdiplusToken = 0;
    if (Gdiplus::GdiplusStartup(&gdiplusToken, &gdiplusInput, nullptr) != Gdiplus::Ok) {
        MessageBoxW(nullptr, L"无法初始化图形组件。", L"Fullscreen Web", MB_OK | MB_ICONERROR);
        CoUninitialize();
        return 1;
    }

    RegisterWindowClasses();

    const Options options = ParseOptions();
    if (options.help) {
        MessageBoxW(
            nullptr,
            L"Fullscreen Web 1.0\n\n"
            L"用法：FullscreenWeb.exe [--url <网址>] [--fullscreen]\n\n"
            L"不带参数时显示网址输入窗口。\n"
            L"F11 切换全屏，Esc 退出全屏，Ctrl+L 修改地址。",
            L"Fullscreen Web", MB_OK | MB_ICONINFORMATION);
        Gdiplus::GdiplusShutdown(gdiplusToken);
        CoUninitialize();
        return 0;
    }

    startInput_ = settings::LoadLastUrl();
    std::wstring initialUrl;

    if (!options.url.empty()) {
        const auto normalized = url::Normalize(options.url);
        if (normalized.ok) {
            initialUrl = normalized.value;
        } else {
            startInput_ = options.url;
            startError_ = normalized.error;
        }
    } else if (!startInput_.empty()) {
        // Remembered address: open it immediately instead of showing the
        // start screen again.
        const auto normalized = url::Normalize(startInput_);
        if (normalized.ok) {
            initialUrl = normalized.value;
        } else {
            startError_ = normalized.error;
        }
    }

    if (!initialUrl.empty()) {
        if (EnsureWebView2Runtime()) {
            if (!OpenMain(initialUrl, options.fullscreen)) {
                if (start_ == nullptr) {
                    CreateStartWindow();
                }
            }
        } else {
            startInput_ = initialUrl;
            startError_ = L"未找到 WebView2 运行时，请安装后重试。";
            CreateStartWindow();
        }
    } else {
        CreateStartWindow();
    }

    if (start_ == nullptr && main_ == nullptr) {
        Gdiplus::GdiplusShutdown(gdiplusToken);
        CoUninitialize();
        return 0;
    }

    const int result = MessageLoop();

    if (main_ != nullptr && IsWindow(main_)) {
        DestroyWindow(main_);
        main_ = nullptr;
    }
    if (start_ != nullptr && IsWindow(start_)) {
        DestroyWindow(start_);
        start_ = nullptr;
    }

    Gdiplus::GdiplusShutdown(gdiplusToken);
    CoUninitialize();
    return result;
}

void App::RegisterWindowClasses() {
    static bool registered = false;
    if (registered) {
        return;
    }

    WNDCLASSEXW start{};
    start.cbSize = sizeof(start);
    start.style = CS_HREDRAW | CS_VREDRAW;
    start.lpfnWndProc = StartWndProc;
    start.hInstance = instance_;
    start.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    start.hIcon = LoadIconW(instance_, MAKEINTRESOURCEW(IDI_APP));
    start.hIconSm = LoadIconW(instance_, MAKEINTRESOURCEW(IDI_APP));
    start.lpszClassName = kStartClass;
    RegisterClassExW(&start);

    WNDCLASSEXW main{};
    main.cbSize = sizeof(main);
    main.style = CS_HREDRAW | CS_VREDRAW;
    main.lpfnWndProc = MainWndProc;
    main.hInstance = instance_;
    main.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    main.hIcon = LoadIconW(instance_, MAKEINTRESOURCEW(IDI_APP));
    main.hIconSm = LoadIconW(instance_, MAKEINTRESOURCEW(IDI_APP));
    main.lpszClassName = kMainClass;
    RegisterClassExW(&main);

    WNDCLASSEXW hint{};
    hint.cbSize = sizeof(hint);
    hint.style = CS_HREDRAW | CS_VREDRAW | CS_DROPSHADOW;
    hint.lpfnWndProc = HintWndProc;
    hint.hInstance = instance_;
    hint.hCursor = LoadCursorW(nullptr, IDC_HAND);
    hint.lpszClassName = kHintClass;
    RegisterClassExW(&hint);

    registered = true;
}

int App::MessageLoop() {
    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        if (start_ != nullptr && IsWindow(start_) && IsWindowVisible(start_)) {
            // IsDialogMessage may consume Enter before the edit subclass sees it.
            if (msg.message == WM_KEYDOWN && msg.wParam == VK_RETURN) {
                HWND focus = GetFocus();
                if (focus == startEdit_ && msg.hwnd == startEdit_) {
                    SendMessageW(start_, ui::kEditSubmit, 0, 0);
                    continue;
                }
                if (focus == startOpen_ && msg.hwnd == startOpen_) {
                    SendMessageW(startOpen_, BM_CLICK, 0, 0);
                    continue;
                }
            }
            if (msg.message == WM_KEYDOWN && msg.wParam == VK_ESCAPE &&
                GetFocus() == startEdit_) {
                PostMessageW(start_, WM_CLOSE, 0, 0);
                continue;
            }
            if (IsDialogMessageW(start_, &msg)) {
                continue;
            }
        }
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    return static_cast<int>(msg.wParam);
}

// ---------------------------------------------------------------------------
// Start window
// ---------------------------------------------------------------------------

LRESULT CALLBACK App::StartWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    App* app = reinterpret_cast<App*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (msg == WM_NCCREATE) {
        auto* create = reinterpret_cast<CREATESTRUCTW*>(lParam);
        app = static_cast<App*>(create->lpCreateParams);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(app));
        if (app != nullptr) {
            app->start_ = hwnd;
        }
    }
    if (app == nullptr) {
        return DefWindowProcW(hwnd, msg, wParam, lParam);
    }
    return app->HandleStart(hwnd, msg, wParam, lParam);
}

void App::CreateStartWindow() {
    if (start_ != nullptr && IsWindow(start_)) {
        ShowWindow(start_, SW_SHOW);
        SetForegroundWindow(start_);
        if (startEdit_ != nullptr) {
            SetFocus(startEdit_);
        }
        return;
    }
    if (startInput_.empty()) {
        startInput_ = settings::LoadLastUrl();
    }

    const UINT dpi = GetDpiForSystem();
    const DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX |
                        WS_CLIPCHILDREN;
    RECT windowRect{0, 0, MulDiv(720, dpi, 96), MulDiv(300, dpi, 96)};
    AdjustWindowRectExForDpi(&windowRect, style, FALSE, 0, dpi);

    HWND hwnd = CreateWindowExW(
        0, kStartClass, L"网页大屏专用播放器", style, CW_USEDEFAULT, CW_USEDEFAULT,
        windowRect.right - windowRect.left, windowRect.bottom - windowRect.top, nullptr,
        nullptr, instance_, this);
    if (hwnd == nullptr) {
        MessageBoxW(nullptr, L"无法创建程序窗口。", L"Fullscreen Web", MB_OK | MB_ICONERROR);
        return;
    }
    start_ = hwnd;
    ui::StyleTitleBar(hwnd);
    ui::CenterWindow(hwnd);
    ShowWindow(hwnd, showCommand_);
    UpdateWindow(hwnd);
    SetForegroundWindow(hwnd);
    if (startEdit_ != nullptr) {
        SetFocus(startEdit_);
        SendMessageW(startEdit_, EM_SETSEL, 0, 0);
    }
}

LRESULT CALLBACK App::StartEditSubclass(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam,
                                        UINT_PTR, DWORD_PTR) {
    if (msg == WM_KEYDOWN && wParam == VK_RETURN) {
        PostMessageW(GetParent(hwnd), ui::kEditSubmit, 0, 0);
        return 0;
    }
    if (msg == WM_CHAR && wParam == VK_RETURN) {
        return 0;
    }
    return DefSubclassProc(hwnd, msg, wParam, lParam);
}

LRESULT App::HandleStart(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_CREATE: {
            ui::StyleTitleBar(hwnd);
            startEditBrush_ = CreateSolidBrush(RGB(255, 255, 255));
            startFont_ = ui::CreateEditFont(hwnd);

            startEdit_ = CreateWindowExW(
                0, L"EDIT", L"",
                WS_CHILD | WS_VISIBLE | WS_TABSTOP | ES_AUTOHSCROLL | ES_LEFT, 0, 0, 0, 0,
                hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(IDC_START_EDIT)),
                instance_, nullptr);
            SendMessageW(startEdit_, WM_SETFONT, reinterpret_cast<WPARAM>(startFont_), TRUE);
            ui::SetCueBanner(startEdit_, L"输入网址，例如 example.com");
            SetWindowTextW(startEdit_, startInput_.c_str());
            SendMessageW(startEdit_, EM_SETSEL, 0, 0);
            SetWindowSubclass(startEdit_, StartEditSubclass, kEditSubclassId, 0);

            ui::CreateButton(hwnd, IDC_START_OPEN, L"打开");
            startOpen_ = GetDlgItem(hwnd, IDC_START_OPEN);

            LayoutStart();
            SetFocus(startEdit_);
            return 0;
        }
        case WM_SIZE:
            LayoutStart();
            return 0;
        case WM_DPICHANGED: {
            const RECT* suggested = reinterpret_cast<const RECT*>(lParam);
            SetWindowPos(hwnd, nullptr, suggested->left, suggested->top,
                         suggested->right - suggested->left,
                         suggested->bottom - suggested->top,
                         SWP_NOZORDER | SWP_NOACTIVATE);
            if (startFont_ != nullptr) {
                DeleteObject(startFont_);
            }
            startFont_ = ui::CreateEditFont(hwnd);
            if (startEdit_ != nullptr) {
                SendMessageW(startEdit_, WM_SETFONT, reinterpret_cast<WPARAM>(startFont_), TRUE);
            }
            LayoutStart();
            return 0;
        }
        case WM_PAINT: {
            PAINTSTRUCT ps{};
            HDC hdc = BeginPaint(hwnd, &ps);
            RECT client{};
            GetClientRect(hwnd, &client);
            PaintStart(hdc, client.right, client.bottom);
            EndPaint(hwnd, &ps);
            return 0;
        }
        case WM_ERASEBKGND:
            return 1;
        case WM_CTLCOLOREDIT: {
            HDC dc = reinterpret_cast<HDC>(wParam);
            SetTextColor(dc, RGB(24, 33, 51));
            SetBkColor(dc, RGB(255, 255, 255));
            SetBkMode(dc, OPAQUE);
            return reinterpret_cast<LRESULT>(startEditBrush_);
        }
        case WM_COMMAND: {
            const int id = LOWORD(wParam);
            const int code = HIWORD(wParam);
            if (id == IDC_START_OPEN && code == BN_CLICKED) {
                SubmitStart();
                return 0;
            }
            if (id == IDC_START_EDIT && (code == EN_SETFOCUS || code == EN_KILLFOCUS)) {
                InvalidateRect(hwnd, &startInputRect_, FALSE);
                return 0;
            }
            break;
        }
        case ui::kEditSubmit:
            SubmitStart();
            return 0;
        case WM_DRAWITEM: {
            auto* item = reinterpret_cast<DRAWITEMSTRUCT*>(lParam);
            if (item != nullptr && item->CtlID == IDC_START_OPEN) {
                ui::ButtonVisual visual;
                visual.label = L"打开";
                visual.glyph = 0xE72A;
                visual.accent = true;
                ui::DrawButton(*item, visual, ui::Dpi(hwnd));
                return TRUE;
            }
            break;
        }
        case WM_CLOSE:
            DestroyWindow(hwnd);
            return 0;
        case WM_DESTROY:
            if (startEdit_ != nullptr && IsWindow(startEdit_)) {
                RemoveWindowSubclass(startEdit_, StartEditSubclass, kEditSubclassId);
            }
            if (startFont_ != nullptr) {
                DeleteObject(startFont_);
                startFont_ = nullptr;
            }
            if (startEditBrush_ != nullptr) {
                DeleteObject(startEditBrush_);
                startEditBrush_ = nullptr;
            }
            if (main_ == nullptr || !IsWindow(main_)) {
                PostQuitMessage(0);
            }
            return 0;
        case WM_NCDESTROY:
            start_ = nullptr;
            startEdit_ = nullptr;
            startOpen_ = nullptr;
            break;
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

void App::LayoutStart() {
    if (start_ == nullptr) {
        return;
    }
    RECT client{};
    GetClientRect(start_, &client);
    const int margin = ui::S(start_, 40);
    const int inputTop = ui::S(start_, 118);
    const int inputHeight = ui::S(start_, 52);
    const int buttonWidth = ui::S(start_, 118);
    const int gap = ui::S(start_, 12);
    const int buttonX = client.right - margin - buttonWidth;
    const int inputRight = buttonX - gap;

    startInputRect_ = {margin, inputTop, inputRight, inputTop + inputHeight};

    if (startEdit_ != nullptr) {
        SetWindowPos(startEdit_, nullptr, startInputRect_.left + ui::S(start_, 16),
                     startInputRect_.top + ui::S(start_, 2),
                     (startInputRect_.right - startInputRect_.left) - ui::S(start_, 32),
                     (startInputRect_.bottom - startInputRect_.top) - ui::S(start_, 4),
                     SWP_NOZORDER | SWP_NOACTIVATE);
    }
    if (startOpen_ != nullptr) {
        SetWindowPos(startOpen_, nullptr, buttonX, inputTop, buttonWidth, inputHeight,
                     SWP_NOZORDER | SWP_NOACTIVATE);
    }
    InvalidateRect(start_, nullptr, FALSE);
}

void App::PaintStart(HDC hdc, int width, int height) {
    PaintBuffered(hdc, width, height, [&](Gdiplus::Graphics& g) {
        const Gdiplus::RectF full(0.0f, 0.0f, static_cast<float>(width),
                                  static_cast<float>(height));
        Gdiplus::LinearGradientBrush background(
            full, Gdiplus::Color(255, 248, 251, 255), Gdiplus::Color(255, 237, 242, 249),
            Gdiplus::LinearGradientModeVertical);
        g.FillRectangle(&background, full);

        ui::FillCircle(g, static_cast<float>(width) - ui::SF(start_, 20.0f),
                       ui::SF(start_, 12.0f), ui::SF(start_, 210.0f),
                       Gdiplus::Color(24, 59, 130, 246));

        const float margin = ui::SF(start_, 40.0f);
        const float logoSize = ui::SF(start_, 44.0f);
        const Gdiplus::RectF logo(margin, ui::SF(start_, 32.0f), logoSize, logoSize);
        ui::FillRoundRect(g, logo, ui::SF(start_, 12.0f), ui::kAccent);
        ui::StrokeRoundRect(g, Gdiplus::RectF(logo.X + 0.5f, logo.Y + 0.5f,
                                              logo.Width - 1.0f, logo.Height - 1.0f),
                            ui::SF(start_, 12.0f), Gdiplus::Color(110, 147, 197, 253),
                            ui::SF(start_, 1.0f));
        ui::DrawText(g, L"W", L"Segoe UI", ui::SF(start_, 22.0f),
                     Gdiplus::FontStyleBold, Gdiplus::Color(255, 255, 255, 255), logo,
                     Gdiplus::StringAlignmentCenter, Gdiplus::StringAlignmentCenter);

        const float titleX = margin + ui::SF(start_, 60.0f);
        ui::DrawText(g, L"网页大屏专用播放器", L"Microsoft YaHei UI",
                     ui::SF(start_, 23.0f), Gdiplus::FontStyleBold, ui::kText,
                     Gdiplus::RectF(titleX, ui::SF(start_, 32.0f),
                                    static_cast<float>(width) - titleX - margin,
                                    ui::SF(start_, 46.0f)));

        ui::DrawText(g, L"网页地址", L"Microsoft YaHei UI", ui::SF(start_, 12.5f),
                     Gdiplus::FontStyleRegular, ui::kTextMuted,
                     Gdiplus::RectF(margin, ui::SF(start_, 94.0f),
                                    static_cast<float>(width) - margin * 2.0f,
                                    ui::SF(start_, 20.0f)));

        const bool focused = GetFocus() == startEdit_;
        const Gdiplus::RectF input = ToRectF(startInputRect_);
        ui::FillRoundRect(g, input, ui::SF(start_, 11.0f), ui::kBgRaised);
        ui::StrokeRoundRect(g, Gdiplus::RectF(input.X + 0.5f, input.Y + 0.5f,
                                              input.Width - 1.0f, input.Height - 1.0f),
                            ui::SF(start_, 11.0f), focused ? ui::kAccent : ui::kBorder,
                            ui::SF(start_, focused ? 1.5f : 1.0f));

        const std::wstring hint =
            startError_.empty()
                ? L"支持 http / https；输入 example.com 会自动补全 https://"
                : startError_;
        ui::DrawText(g, hint, L"Microsoft YaHei UI", ui::SF(start_, 12.0f),
                     Gdiplus::FontStyleRegular,
                     startError_.empty() ? ui::kTextFaint : ui::kRed,
                     Gdiplus::RectF(margin, ui::SF(start_, 182.0f),
                                    static_cast<float>(width) - margin * 2.0f,
                                    ui::SF(start_, 22.0f)), Gdiplus::StringAlignmentNear,
                     Gdiplus::StringAlignmentCenter, true);

        const float dividerY = static_cast<float>(height) - ui::SF(start_, 56.0f);
        Gdiplus::Pen divider(ui::kBorder, ui::SF(start_, 1.0f));
        g.DrawLine(&divider, margin, dividerY, static_cast<float>(width) - margin,
                   dividerY);

        ui::DrawText(g, L"便携版 · 无需安装", L"Microsoft YaHei UI", ui::SF(start_, 11.5f),
                     Gdiplus::FontStyleRegular, ui::kTextFaint,
                     Gdiplus::RectF(margin, dividerY + ui::SF(start_, 12.0f),
                                    static_cast<float>(width) / 2.0f,
                                    ui::SF(start_, 18.0f)));
        ui::DrawText(g, L"Fang", L"Microsoft YaHei UI", ui::SF(start_, 11.5f),
                     Gdiplus::FontStyleRegular, ui::kTextFaint,
                     Gdiplus::RectF(static_cast<float>(width) / 2.0f,
                                    dividerY + ui::SF(start_, 12.0f),
                                    static_cast<float>(width) / 2.0f - margin,
                                    ui::SF(start_, 18.0f)),
                     Gdiplus::StringAlignmentFar);
    });
}

void App::SubmitStart() {
    if (startEdit_ == nullptr) {
        return;
    }
    const std::wstring raw = ui::GetWindowTextString(startEdit_);
    const auto normalized = url::Normalize(raw);
    if (!normalized.ok) {
        startError_ = normalized.error;
        InvalidateRect(start_, nullptr, FALSE);
        SetFocus(startEdit_);
        return;
    }
    if (!EnsureWebView2Runtime()) {
        startError_ = L"未找到 WebView2 运行时，请安装后重试。";
        InvalidateRect(start_, nullptr, FALSE);
        return;
    }

    startError_.clear();
    startInput_ = normalized.value;
    settings::SaveLastUrl(normalized.value);

    ShowWindow(start_, SW_HIDE);
    if (!OpenMain(normalized.value, false)) {
        ShowWindow(start_, SW_SHOW);
        SetForegroundWindow(start_);
        if (startEdit_ != nullptr) {
            SetFocus(startEdit_);
        }
    }
}

// ---------------------------------------------------------------------------
// WebView2 runtime and main window
// ---------------------------------------------------------------------------

bool App::EnsureWebView2Runtime() {
    auto check = [&](const std::wstring& folder) -> bool {
        LPWSTR version = nullptr;
        const HRESULT hr = GetAvailableCoreWebView2BrowserVersionString(
            folder.empty() ? nullptr : folder.c_str(), &version);
        if (version != nullptr) {
            CoTaskMemFree(version);
        }
        if (SUCCEEDED(hr)) {
            WebView2RuntimeFolder_ = folder;
            return true;
        }
        return false;
    };

    const std::wstring fixed = settings::FixedRuntimeFolder();
    if (!fixed.empty() && check(fixed)) {
        return true;
    }
    if (check(std::wstring())) {
        return true;
    }

    const std::wstring message =
        L"未检测到 Microsoft Edge WebView2 运行时。\n\n"
        L"Fullscreen Web 本身是绿色便携程序，无需安装；但它需要系统中存在 "
        L"WebView2 运行时来显示网页。\n\n"
        L"请下载并安装微软官方的 WebView2 Runtime（Evergreen），然后重试。\n\n"
        L"是否现在打开微软官方下载页面？";
    HWND owner = nullptr;
    if (main_ != nullptr && IsWindow(main_)) {
        owner = main_;
    } else if (start_ != nullptr && IsWindow(start_)) {
        owner = start_;
    }
    if (MessageBoxW(owner, message.c_str(), L"缺少 WebView2 运行时",
                    MB_YESNO | MB_ICONWARNING) == IDYES) {
        ui::OpenExternal(L"https://developer.microsoft.com/microsoft-edge/webview2/");
    }
    return false;
}

bool App::OpenMain(const std::wstring& url, bool fullscreen) {
    if (main_ != nullptr && IsWindow(main_)) {
        return true;
    }
    pendingUrl_ = url;
    openFullscreen_ = fullscreen;

    const UINT dpi = GetDpiForSystem();
    const DWORD style = WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN;
    RECT windowRect{0, 0, MulDiv(1200, dpi, 96), MulDiv(800, dpi, 96)};
    AdjustWindowRectExForDpi(&windowRect, style, FALSE, 0, dpi);

    // Keep the first window inside the work area on smaller displays.
    RECT work{};
    SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
    const int workWidth = work.right - work.left;
    const int workHeight = work.bottom - work.top;
    if (workWidth > 0 && workHeight > 0) {
        const int margin = MulDiv(32, dpi, 96);
        const int maxWidth =
            workWidth > MulDiv(760, dpi, 96) ? workWidth - margin : workWidth;
        const int maxHeight =
            workHeight > MulDiv(480, dpi, 96) ? workHeight - margin : workHeight;
        windowRect.right = std::min<LONG>(windowRect.right, maxWidth);
        windowRect.bottom = std::min<LONG>(windowRect.bottom, maxHeight);
    }

    HWND hwnd = CreateWindowExW(
        0, kMainClass, L"Fullscreen Web", style, CW_USEDEFAULT, CW_USEDEFAULT,
        windowRect.right - windowRect.left, windowRect.bottom - windowRect.top, nullptr,
        nullptr, instance_, this);
    if (hwnd == nullptr) {
        MessageBoxW(start_ != nullptr ? start_ : nullptr, L"无法创建主窗口。",
                    L"Fullscreen Web", MB_OK | MB_ICONERROR);
        return false;
    }
    main_ = hwnd;
    ui::StyleTitleBar(hwnd);
    ui::CenterWindow(hwnd);
    ShowWindow(hwnd, showCommand_);
    UpdateWindow(hwnd);

    if (start_ != nullptr && IsWindow(start_)) {
        ShowWindow(start_, SW_HIDE);
    }
    SetForegroundWindow(hwnd);
    InitWebView();
    return true;
}

void App::InitMainControls() {
    ui::CreateButton(main_, IDC_BACK, L"后退");
    ui::CreateButton(main_, IDC_FORWARD, L"前进");
    ui::CreateButton(main_, IDC_RELOAD, L"刷新");
    ui::CreateButton(main_, IDC_FULLSCREEN, L"全屏");
    ui::CreateButton(main_, IDC_ADDRESS, L"地址");
    ui::CreateButton(main_, IDC_AUTOSTART, L"开机自启");

    backButton_ = GetDlgItem(main_, IDC_BACK);
    forwardButton_ = GetDlgItem(main_, IDC_FORWARD);
    reloadButton_ = GetDlgItem(main_, IDC_RELOAD);
    fullscreenButton_ = GetDlgItem(main_, IDC_FULLSCREEN);
    addressButton_ = GetDlgItem(main_, IDC_ADDRESS);
    autoStartButton_ = GetDlgItem(main_, IDC_AUTOSTART);

    autoStartEnabled_ = settings::IsAutoStartEnabled();

    tooltip_ = ui::CreateTooltip(main_);
    ui::AddTooltip(tooltip_, backButton_, L"后退（Alt+←）");
    ui::AddTooltip(tooltip_, forwardButton_, L"前进（Alt+→）");
    ui::AddTooltip(tooltip_, reloadButton_, L"刷新页面");
    ui::AddTooltip(tooltip_, fullscreenButton_, L"全屏显示网页（F11，Esc 退出）");
    ui::AddTooltip(tooltip_, addressButton_, L"修改网页地址（Ctrl+L）");
    ui::AddRectTooltip(tooltip_, main_, 1, RECT{0, 0, 0, 0}, L"当前网页地址");
    UpdateAutoStartTooltip();
    UpdateToolbarState();
}

void App::UpdateAutoStartTooltip() {
    ui::UpdateTooltip(tooltip_, autoStartButton_,
                      autoStartEnabled_ ? L"开机自启动已开启\n点击关闭"
                                        : L"开机时自动打开上次网址\n点击开启");
}

void App::UpdateAddressTooltip() {
    ui::UpdateRectTooltip(tooltip_, main_, 1, urlPillRect_,
                          currentUrl_.empty() ? L"尚未打开网页" : currentUrl_);
}

void App::LayoutMain() {
    if (main_ == nullptr) {
        return;
    }
    RECT client{};
    GetClientRect(main_, &client);
    const int width = client.right;
    toolbarHeight_ = ui::S(main_, 58);
    const int buttonHeight = ui::S(main_, 38);
    const int compact = ui::S(main_, 38);
    const int top = (toolbarHeight_ - buttonHeight) / 2;
    const int gap = ui::S(main_, 7);

    int x = ui::S(main_, 56);
    const struct {
        HWND hwnd;
        int width;
    } leftButtons[] = {{backButton_, compact},
                       {forwardButton_, compact},
                       {reloadButton_, compact}};
    for (const auto& item : leftButtons) {
        if (item.hwnd != nullptr) {
            SetWindowPos(item.hwnd, nullptr, x, top, item.width, buttonHeight,
                         SWP_NOZORDER | SWP_NOACTIVATE);
            x += item.width + gap;
        }
    }

    const int margin = ui::S(main_, 16);
    const int autoWidth = ui::S(main_, 116);
    const int addressWidth = ui::S(main_, 92);
    const int fullscreenWidth = ui::S(main_, 92);
    const int spacing = ui::S(main_, 8);

    const int autoX = width - margin - autoWidth;
    const int addressX = autoX - spacing - addressWidth;
    const int fullscreenX = addressX - spacing - fullscreenWidth;

    if (autoStartButton_ != nullptr) {
        SetWindowPos(autoStartButton_, nullptr, autoX, top, autoWidth, buttonHeight,
                     SWP_NOZORDER | SWP_NOACTIVATE);
    }
    if (addressButton_ != nullptr) {
        SetWindowPos(addressButton_, nullptr, addressX, top, addressWidth, buttonHeight,
                     SWP_NOZORDER | SWP_NOACTIVATE);
    }
    if (fullscreenButton_ != nullptr) {
        SetWindowPos(fullscreenButton_, nullptr, fullscreenX, top, fullscreenWidth,
                     buttonHeight, SWP_NOZORDER | SWP_NOACTIVATE);
    }

    const int pillLeft = x + ui::S(main_, 18);
    const int pillRight = fullscreenX - ui::S(main_, 16);
    if (pillRight - pillLeft > ui::S(main_, 80)) {
        urlPillRect_ = {pillLeft, top, pillRight, top + buttonHeight};
    } else {
        urlPillRect_ = {0, 0, 0, 0};
    }

    SetToolbarVisible(!fullscreen_);
    LayoutWebView();
    UpdateAddressTooltip();
    InvalidateRect(main_, nullptr, FALSE);
}

void App::SetToolbarVisible(bool visible) {
    HWND buttons[] = {backButton_, forwardButton_, reloadButton_, fullscreenButton_,
                      addressButton_, autoStartButton_};
    for (HWND button : buttons) {
        if (button != nullptr) {
            ShowWindow(button, visible ? SW_SHOW : SW_HIDE);
        }
    }
    if (!visible && tooltip_ != nullptr) {
        SendMessageW(tooltip_, TTM_POP, 0, 0);
    }
}

void App::LayoutWebView() {
    if (main_ == nullptr || controller_ == nullptr) {
        return;
    }
    RECT client{};
    GetClientRect(main_, &client);
    const LONG top = fullscreen_ ? 0 : toolbarHeight_;
    RECT bounds{0, top, client.right, client.bottom};
    if (bounds.right <= 0 || bounds.bottom <= top) {
        return;
    }
    controller_->put_Bounds(bounds);
}

void App::PaintMain(HDC hdc, int width, int height) {
    PaintBuffered(hdc, width, height, [&](Gdiplus::Graphics& g) {
        if (fullscreen_) {
            Gdiplus::SolidBrush black(Gdiplus::Color(255, 0, 0, 0));
            g.FillRectangle(&black, Gdiplus::RectF(0, 0, static_cast<float>(width),
                                                   static_cast<float>(height)));
            return;
        }

        const Gdiplus::RectF full(0.0f, 0.0f, static_cast<float>(width),
                                  static_cast<float>(height));
        Gdiplus::SolidBrush bodyBrush(ui::kBg);
        g.FillRectangle(&bodyBrush, full);

        const int toolbarH = toolbarHeight_ > 0 ? toolbarHeight_ : ui::S(main_, 58);
        const Gdiplus::RectF toolbar(0.0f, 0.0f, static_cast<float>(width),
                                     static_cast<float>(toolbarH));
        Gdiplus::LinearGradientBrush toolbarBrush(
            toolbar, Gdiplus::Color(255, 246, 249, 253), Gdiplus::Color(255, 237, 242, 248),
            Gdiplus::LinearGradientModeVertical);
        g.FillRectangle(&toolbarBrush, toolbar);
        Gdiplus::Pen border(ui::kBorder, 1.0f);
        g.DrawLine(&border, 0.0f, static_cast<float>(toolbarH) - 0.5f,
                   static_cast<float>(width), static_cast<float>(toolbarH) - 0.5f);

        const float logoSize = ui::SF(main_, 28.0f);
        const Gdiplus::RectF logo(ui::SF(main_, 16.0f),
                                  (static_cast<float>(toolbarH) - logoSize) * 0.5f,
                                  logoSize, logoSize);
        ui::FillRoundRect(g, logo, ui::SF(main_, 8.0f), ui::kAccent);
        ui::DrawText(g, L"W", L"Segoe UI", ui::SF(main_, 14.0f),
                     Gdiplus::FontStyleBold, Gdiplus::Color(255, 255, 255, 255), logo,
                     Gdiplus::StringAlignmentCenter, Gdiplus::StringAlignmentCenter);

        const Gdiplus::RectF pill = ToRectF(urlPillRect_);
        if (pill.Width > 0.0f) {
            ui::FillRoundRect(g, pill, ui::SF(main_, 9.0f), ui::kBgRaised);
            ui::StrokeRoundRect(g, Gdiplus::RectF(pill.X + 0.5f, pill.Y + 0.5f,
                                                  pill.Width - 1.0f, pill.Height - 1.0f),
                                ui::SF(main_, 9.0f), ui::kBorder, 1.0f);
            const Gdiplus::RectF iconRect(pill.X + ui::SF(main_, 12.0f), pill.Y,
                                          ui::SF(main_, 18.0f), pill.Height);
            ui::DrawText(g, std::wstring(1, static_cast<wchar_t>(0xE774)),
                         L"Segoe MDL2 Assets", ui::SF(main_, 13.5f),
                         Gdiplus::FontStyleRegular,
                         currentUrl_.empty() ? ui::kTextFaint : ui::kTextMuted, iconRect,
                         Gdiplus::StringAlignmentCenter, Gdiplus::StringAlignmentCenter);
            ui::DrawText(g,
                         currentUrl_.empty() ? L"输入网址开始浏览" : currentUrl_,
                         L"Microsoft YaHei UI", ui::SF(main_, 12.5f),
                         Gdiplus::FontStyleRegular,
                         currentUrl_.empty() ? ui::kTextFaint : ui::kTextMuted,
                         Gdiplus::RectF(pill.X + ui::SF(main_, 36.0f), pill.Y,
                                        pill.Width - ui::SF(main_, 48.0f), pill.Height),
                         Gdiplus::StringAlignmentNear, Gdiplus::StringAlignmentCenter,
                         true);
        }

        if (loading_) {
            Gdiplus::SolidBrush line(Gdiplus::Color(190, 59, 130, 246));
            g.FillRectangle(&line, Gdiplus::RectF(0.0f, static_cast<float>(toolbarH) - 2.0f,
                                                  static_cast<float>(width), 2.0f));
        }

        if (!webViewReady_) {
            Gdiplus::SolidBrush loadingBrush(ui::kBg);
            g.FillRectangle(&loadingBrush,
                            Gdiplus::RectF(0.0f, static_cast<float>(toolbarH),
                                           static_cast<float>(width),
                                           static_cast<float>(height - toolbarH)));
            const float centerY =
                static_cast<float>(toolbarH) + static_cast<float>(height - toolbarH) * 0.5f;
            ui::DrawText(g, L"正在启动 WebView2…", L"Microsoft YaHei UI",
                         ui::SF(main_, 14.0f), Gdiplus::FontStyleRegular, ui::kTextMuted,
                         Gdiplus::RectF(0.0f, centerY - ui::SF(main_, 30.0f),
                                        static_cast<float>(width), ui::SF(main_, 24.0f)),
                         Gdiplus::StringAlignmentCenter,
                         Gdiplus::StringAlignmentCenter);
            ui::DrawText(g, L"首次启动可能需要几秒钟", L"Microsoft YaHei UI",
                         ui::SF(main_, 11.5f), Gdiplus::FontStyleRegular, ui::kTextFaint,
                         Gdiplus::RectF(0.0f, centerY, static_cast<float>(width),
                                        ui::SF(main_, 22.0f)),
                         Gdiplus::StringAlignmentCenter,
                         Gdiplus::StringAlignmentCenter);
        }
    });
}

LRESULT CALLBACK App::MainWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    App* app = reinterpret_cast<App*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (msg == WM_NCCREATE) {
        auto* create = reinterpret_cast<CREATESTRUCTW*>(lParam);
        app = static_cast<App*>(create->lpCreateParams);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(app));
        if (app != nullptr) {
            app->main_ = hwnd;
        }
    }
    if (app == nullptr) {
        return DefWindowProcW(hwnd, msg, wParam, lParam);
    }
    return app->HandleMain(hwnd, msg, wParam, lParam);
}

LRESULT App::HandleMain(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_CREATE:
            ui::StyleTitleBar(hwnd);
            InitMainControls();
            LayoutMain();
            return 0;
        case WM_SIZE:
            LayoutMain();
            return 0;
        case WM_DPICHANGED: {
            const RECT* suggested = reinterpret_cast<const RECT*>(lParam);
            SetWindowPos(hwnd, nullptr, suggested->left, suggested->top,
                         suggested->right - suggested->left,
                         suggested->bottom - suggested->top,
                         SWP_NOZORDER | SWP_NOACTIVATE);
            if (controller_ != nullptr) {
                ComPtr<ICoreWebView2Controller3> controller3;
                if (SUCCEEDED(controller_.As(&controller3)) && controller3 != nullptr) {
                    controller3->put_RasterizationScale(
                        static_cast<double>(ui::Dpi(hwnd)) / 96.0);
                }
            }
            LayoutMain();
            return 0;
        }
        case WM_GETMINMAXINFO: {
            if (!fullscreen_) {
                auto* info = reinterpret_cast<MINMAXINFO*>(lParam);
                info->ptMinTrackSize.x = ui::S(hwnd, 760);
                info->ptMinTrackSize.y = ui::S(hwnd, 480);
            }
            return 0;
        }
        case WM_PAINT: {
            PAINTSTRUCT ps{};
            HDC hdc = BeginPaint(hwnd, &ps);
            RECT client{};
            GetClientRect(hwnd, &client);
            PaintMain(hdc, client.right, client.bottom);
            EndPaint(hwnd, &ps);
            return 0;
        }
        case WM_ERASEBKGND:
            return 1;
        case WM_COMMAND: {
            if (HIWORD(wParam) != BN_CLICKED) {
                break;
            }
            switch (LOWORD(wParam)) {
                case IDC_BACK:
                    if (webview_ != nullptr) {
                        webview_->GoBack();
                    }
                    return 0;
                case IDC_FORWARD:
                    if (webview_ != nullptr) {
                        webview_->GoForward();
                    }
                    return 0;
                case IDC_RELOAD:
                    if (webview_ != nullptr) {
                        webview_->Reload();
                    }
                    return 0;
                case IDC_FULLSCREEN:
                    ToggleFullscreen();
                    return 0;
                case IDC_ADDRESS:
                    OpenAddressDialog();
                    return 0;
                case IDC_AUTOSTART:
                    ToggleAutoStart();
                    return 0;
                default:
                    break;
            }
            break;
        }
        case WM_DRAWITEM: {
            auto* item = reinterpret_cast<DRAWITEMSTRUCT*>(lParam);
            if (item == nullptr) {
                break;
            }
            ui::ButtonVisual visual;
            switch (item->CtlID) {
                case IDC_BACK:
                    visual.glyph = 0xE72B;
                    visual.iconOnly = true;
                    break;
                case IDC_FORWARD:
                    visual.glyph = 0xE72A;
                    visual.iconOnly = true;
                    break;
                case IDC_RELOAD:
                    visual.glyph = 0xE72C;
                    visual.iconOnly = true;
                    break;
                case IDC_FULLSCREEN:
                    visual.label = L"全屏";
                    visual.glyph = 0xE740;
                    break;
                case IDC_ADDRESS:
                    visual.label = L"地址";
                    visual.glyph = 0xE71B;
                    break;
                case IDC_AUTOSTART:
                    visual.label = L"开机自启";
                    visual.glyph = 0xE7E8;
                    visual.active = autoStartEnabled_;
                    visual.toggle = true;
                    break;
                default:
                    break;
            }
            if (visual.glyph != 0) {
                ui::DrawButton(*item, visual, ui::Dpi(hwnd));
                return TRUE;
            }
            break;
        }
        case WM_SETCURSOR: {
            if (LOWORD(lParam) == HTCLIENT && !fullscreen_) {
                POINT point{};
                GetCursorPos(&point);
                ScreenToClient(hwnd, &point);
                if (PtInRect(&urlPillRect_, point)) {
                    SetCursor(LoadCursorW(nullptr, IDC_HAND));
                    return TRUE;
                }
            }
            break;
        }
        case WM_LBUTTONUP: {
            if (!fullscreen_) {
                POINT point{GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam)};
                if (PtInRect(&urlPillRect_, point)) {
                    OpenAddressDialog();
                    return 0;
                }
            }
            break;
        }
        case WM_KEYDOWN:
            if (wParam == VK_F11) {
                ToggleFullscreen();
                return 0;
            }
            if (wParam == VK_ESCAPE && fullscreen_ && !pageFullscreen_) {
                ExitFullscreen();
                return 0;
            }
            break;
        case WM_TIMER:
            if (wParam == kTimerFullscreen) {
                OnFullscreenTimer();
                return 0;
            }
            break;
        case kMsgToggleFullscreen:
            ToggleFullscreen();
            return 0;
        case kMsgOpenAddress:
            OpenAddressDialog();
            return 0;
        case kMsgExitFullscreen:
            ExitFullscreen();
            return 0;
        case WM_CLOSE:
            if (start_ != nullptr && IsWindow(start_) && !webViewReady_) {
                ShowWindow(start_, SW_SHOW);
                SetForegroundWindow(start_);
                if (startEdit_ != nullptr) {
                    SetFocus(startEdit_);
                }
                DestroyWindow(hwnd);
                return 0;
            }
            DestroyWindow(hwnd);
            return 0;
        case WM_DESTROY:
            KillTimer(hwnd, kTimerFullscreen);
            HideHint();
            if (hint_ != nullptr && IsWindow(hint_)) {
                DestroyWindow(hint_);
                hint_ = nullptr;
            }
            if (tooltip_ != nullptr && IsWindow(tooltip_)) {
                DestroyWindow(tooltip_);
                tooltip_ = nullptr;
            }
            CloseWebView();
            if (start_ == nullptr || !IsWindow(start_)) {
                PostQuitMessage(0);
            }
            return 0;
        case WM_NCDESTROY:
            main_ = nullptr;
            break;
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

void App::UpdateToolbarState() {
    const bool ready = webview_ != nullptr && webViewReady_;
    BOOL canGoBack = FALSE;
    BOOL canGoForward = FALSE;
    if (ready) {
        webview_->get_CanGoBack(&canGoBack);
        webview_->get_CanGoForward(&canGoForward);
    }
    if (backButton_ != nullptr) {
        EnableWindow(backButton_, canGoBack);
    }
    if (forwardButton_ != nullptr) {
        EnableWindow(forwardButton_, canGoForward);
    }
    if (reloadButton_ != nullptr) {
        EnableWindow(reloadButton_, ready);
    }
    if (fullscreenButton_ != nullptr) {
        EnableWindow(fullscreenButton_, ready);
    }
    if (addressButton_ != nullptr) {
        EnableWindow(addressButton_, ready);
    }
}

void App::UpdateWindowTitle() {
    if (main_ == nullptr) {
        return;
    }
    std::wstring title = pageTitle_;
    if (title.empty()) {
        title = L"Fullscreen Web";
    } else {
        if (title.size() > 120) {
            title.resize(120);
            title += L"…";
        }
        title += L"  —  Fullscreen Web";
    }
    SetWindowTextW(main_, title.c_str());
}

// ---------------------------------------------------------------------------
// WebView2
// ---------------------------------------------------------------------------

void App::InitWebView() {
    const std::wstring userData = settings::WebViewUserDataFolder();
    const std::wstring folder =
        WebView2RuntimeFolder_.empty() ? std::wstring() : WebView2RuntimeFolder_;

    HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
        folder.empty() ? nullptr : folder.c_str(),
        userData.empty() ? nullptr : userData.c_str(), nullptr,
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
            [this](HRESULT result, ICoreWebView2Environment* environment) -> HRESULT {
                if (main_ == nullptr || !IsWindow(main_)) {
                    return S_OK;
                }
                if (FAILED(result) || environment == nullptr) {
                    OnWebViewFailed(result, L"创建 WebView2 环境");
                    return S_OK;
                }
                environment_ = environment;
                environment_->CreateCoreWebView2Controller(
                    main_,
                    Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                        [this](HRESULT controllerResult,
                               ICoreWebView2Controller* controller) -> HRESULT {
                            if (main_ == nullptr || !IsWindow(main_)) {
                                return S_OK;
                            }
                            if (FAILED(controllerResult) || controller == nullptr) {
                                OnWebViewFailed(controllerResult,
                                                L"创建 WebView2 控制器");
                                return S_OK;
                            }
                            controller_ = controller;
                            if (FAILED(controller_->get_CoreWebView2(
                                    webview_.ReleaseAndGetAddressOf())) ||
                                webview_ == nullptr) {
                                OnWebViewFailed(E_FAIL, L"获取 WebView2 页面");
                                return S_OK;
                            }
                            SetupWebView();
                            return S_OK;
                        })
                        .Get());
                return S_OK;
            })
            .Get());

    if (FAILED(hr)) {
        OnWebViewFailed(hr, L"启动 WebView2");
    }
}

void App::SetupWebView() {
    if (controller_ == nullptr || webview_ == nullptr) {
        return;
    }

    ComPtr<ICoreWebView2Controller2> controller2;
    if (SUCCEEDED(controller_.As(&controller2)) && controller2 != nullptr) {
        const COREWEBVIEW2_COLOR background{255, 255, 255, 255};
        controller2->put_DefaultBackgroundColor(background);
    }
    ComPtr<ICoreWebView2Controller3> controller3;
    if (SUCCEEDED(controller_.As(&controller3)) && controller3 != nullptr) {
        controller3->put_RasterizationScale(static_cast<double>(ui::Dpi(main_)) / 96.0);
        controller3->put_ShouldDetectMonitorScaleChanges(TRUE);
    }

    ComPtr<ICoreWebView2Settings> webSettings;
    if (SUCCEEDED(webview_->get_Settings(webSettings.GetAddressOf())) &&
        webSettings != nullptr) {
        webSettings->put_IsStatusBarEnabled(FALSE);
        webSettings->put_AreDevToolsEnabled(FALSE);
        webSettings->put_AreDefaultContextMenusEnabled(TRUE);
        webSettings->put_IsZoomControlEnabled(TRUE);
        webSettings->put_IsBuiltInErrorPageEnabled(TRUE);
        ComPtr<ICoreWebView2Settings3> settings3;
        if (SUCCEEDED(webSettings.As(&settings3)) && settings3 != nullptr) {
            settings3->put_AreBrowserAcceleratorKeysEnabled(TRUE);
        }
    }

    EventRegistrationToken token{};
    webview_->add_NavigationStarting(
        Callback<ICoreWebView2NavigationStartingEventHandler>(
            [this](ICoreWebView2*,
                   ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                if (args != nullptr) {
                    LPWSTR uri = nullptr;
                    if (SUCCEEDED(args->get_Uri(&uri)) && uri != nullptr) {
                        SetCurrentUrl(uri);
                        CoTaskMemFree(uri);
                    }
                }
                loading_ = true;
                InvalidateRect(main_, nullptr, FALSE);
                return S_OK;
            })
            .Get(),
        &token);

    webview_->add_NavigationCompleted(
        Callback<ICoreWebView2NavigationCompletedEventHandler>(
            [this](ICoreWebView2*,
                   ICoreWebView2NavigationCompletedEventArgs* args) -> HRESULT {
                loading_ = false;
                (void)args;
                UpdateToolbarState();
                InvalidateRect(main_, nullptr, FALSE);
                return S_OK;
            })
            .Get(),
        &token);

    webview_->add_SourceChanged(
        Callback<ICoreWebView2SourceChangedEventHandler>(
            [this](ICoreWebView2*, ICoreWebView2SourceChangedEventArgs*) -> HRESULT {
                UpdateUrlFromWebView();
                return S_OK;
            })
            .Get(),
        &token);

    webview_->add_HistoryChanged(
        Callback<ICoreWebView2HistoryChangedEventHandler>(
            [this](ICoreWebView2*, IUnknown*) -> HRESULT {
                UpdateToolbarState();
                return S_OK;
            })
            .Get(),
        &token);

    webview_->add_DocumentTitleChanged(
        Callback<ICoreWebView2DocumentTitleChangedEventHandler>(
            [this](ICoreWebView2*, IUnknown*) -> HRESULT {
                if (webview_ == nullptr) {
                    return S_OK;
                }
                LPWSTR title = nullptr;
                if (SUCCEEDED(webview_->get_DocumentTitle(&title)) && title != nullptr) {
                    pageTitle_ = title;
                    CoTaskMemFree(title);
                    UpdateWindowTitle();
                }
                return S_OK;
            })
            .Get(),
        &token);

    webview_->add_NewWindowRequested(
        Callback<ICoreWebView2NewWindowRequestedEventHandler>(
            [this](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                if (args == nullptr) {
                    return S_OK;
                }
                LPWSTR uri = nullptr;
                if (SUCCEEDED(args->get_Uri(&uri)) && uri != nullptr) {
                    const std::wstring target = uri;
                    CoTaskMemFree(uri);
                    args->put_Handled(TRUE);
                    if (url::IsWebUrl(target)) {
                        if (webview_ != nullptr) {
                            webview_->Navigate(target.c_str());
                        }
                    } else {
                        ui::OpenExternal(target);
                    }
                }
                return S_OK;
            })
            .Get(),
        &token);

    controller_->add_AcceleratorKeyPressed(
        Callback<ICoreWebView2AcceleratorKeyPressedEventHandler>(
            [this](ICoreWebView2Controller*,
                   ICoreWebView2AcceleratorKeyPressedEventArgs* args) -> HRESULT {
                if (args == nullptr) {
                    return S_OK;
                }
                COREWEBVIEW2_KEY_EVENT_KIND kind{};
                UINT key = 0;
                args->get_KeyEventKind(&kind);
                args->get_VirtualKey(&key);
                if (kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN &&
                    kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN) {
                    return S_OK;
                }
                const bool ctrl = (GetKeyState(VK_CONTROL) & 0x8000) != 0;
                if (key == VK_F11) {
                    args->put_Handled(TRUE);
                    PostMessageW(main_, kMsgToggleFullscreen, 0, 0);
                } else if (key == VK_ESCAPE && fullscreen_ && !pageFullscreen_) {
                    args->put_Handled(TRUE);
                    PostMessageW(main_, kMsgExitFullscreen, 0, 0);
                } else if (ctrl && key == 'L') {
                    args->put_Handled(TRUE);
                    PostMessageW(main_, kMsgOpenAddress, 0, 0);
                }
                return S_OK;
            })
            .Get(),
        &token);

    webview_->add_ContainsFullScreenElementChanged(
        Callback<ICoreWebView2ContainsFullScreenElementChangedEventHandler>(
            [this](ICoreWebView2*, IUnknown*) -> HRESULT {
                if (webview_ == nullptr) {
                    return S_OK;
                }
                BOOL contains = FALSE;
                webview_->get_ContainsFullScreenElement(&contains);
                pageFullscreen_ = contains != FALSE;
                if (pageFullscreen_) {
                    if (!fullscreen_) {
                        fullscreenFromPage_ = true;
                        EnterFullscreen();
                    }
                } else if (fullscreenFromPage_ && fullscreen_) {
                    ExitFullscreen();
                }
                return S_OK;
            })
            .Get(),
        &token);

    webViewReady_ = true;
    UpdateToolbarState();
    LayoutMain();
    UpdateWindowTitle();
    FocusWebView();
    if (start_ != nullptr && IsWindow(start_)) {
        DestroyWindow(start_);
    }
    if (!pendingUrl_.empty()) {
        webview_->Navigate(pendingUrl_.c_str());
        settings::SaveLastUrl(pendingUrl_);
    }
    if (openFullscreen_) {
        openFullscreen_ = false;
        EnterFullscreen();
    }
}

void App::CloseWebView() {
    webViewReady_ = false;
    if (controller_ != nullptr) {
        controller_->Close();
        controller_.Reset();
    }
    webview_.Reset();
    environment_.Reset();
}

void App::OnWebViewFailed(HRESULT hr, const wchar_t* stage) {
    webViewReady_ = false;
    CloseWebView();

    const std::wstring message = std::wstring(stage != nullptr ? stage : L"WebView2") +
                                 L"失败。\n\n" + ui::FormatHResult(hr) +
                                 L"\n\n请确认 WebView2 Runtime 已正确安装。";
    MessageBoxW(main_ != nullptr && IsWindow(main_) ? main_ : nullptr, message.c_str(),
                L"Fullscreen Web", MB_OK | MB_ICONERROR);

    if (main_ == nullptr || !IsWindow(main_)) {
        return;
    }
    startError_ = L"WebView2 初始化失败，请查看错误提示。";
    if (start_ == nullptr || !IsWindow(start_)) {
        CreateStartWindow();
    } else {
        ShowWindow(start_, SW_SHOW);
        SetForegroundWindow(start_);
    }
    DestroyWindow(main_);
    main_ = nullptr;
}

void App::FocusWebView() {
    if (controller_ != nullptr) {
        controller_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
    }
}

void App::SetCurrentUrl(const std::wstring& source) {
    if (source == currentUrl_) {
        return;
    }
    currentUrl_ = source;
    if (url::IsWebUrl(currentUrl_) && currentUrl_.rfind(L"http", 0) == 0) {
        settings::SaveLastUrl(currentUrl_);
    }
    UpdateAddressTooltip();
    InvalidateRect(main_, nullptr, FALSE);
}

void App::UpdateUrlFromWebView() {
    if (webview_ == nullptr) {
        return;
    }
    LPWSTR source = nullptr;
    if (SUCCEEDED(webview_->get_Source(&source)) && source != nullptr) {
        SetCurrentUrl(source);
        CoTaskMemFree(source);
    }
}

void App::UpdateUrlFrom(const std::wstring& source) {
    SetCurrentUrl(source);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

void App::OpenAddressDialog() {
    if (addressOpen_ || main_ == nullptr || !webViewReady_) {
        return;
    }
    addressOpen_ = true;
    const auto result = ShowAddressDialog(main_, instance_, currentUrl_);
    addressOpen_ = false;
    if (result.has_value() && webview_ != nullptr) {
        settings::SaveLastUrl(*result);
        webview_->Navigate(result->c_str());
        FocusWebView();
    }
}

void App::ToggleAutoStart() {
    const bool target = !settings::IsAutoStartEnabled();
    if (!settings::SetAutoStart(target)) {
        MessageBoxW(main_, L"无法修改开机自启动设置，请检查当前用户的注册表权限。",
                    L"Fullscreen Web", MB_OK | MB_ICONWARNING);
        return;
    }
    autoStartEnabled_ = settings::IsAutoStartEnabled();
    UpdateAutoStartTooltip();
    if (autoStartButton_ != nullptr) {
        InvalidateRect(autoStartButton_, nullptr, TRUE);
    }
}

// ---------------------------------------------------------------------------
// Fullscreen
// ---------------------------------------------------------------------------

void App::ToggleFullscreen() {
    if (fullscreen_) {
        ExitFullscreen();
    } else {
        fullscreenFromPage_ = false;
        EnterFullscreen();
    }
}

void App::EnterFullscreen() {
    if (fullscreen_ || main_ == nullptr) {
        return;
    }
    savedPlacement_.length = sizeof(WINDOWPLACEMENT);
    GetWindowPlacement(main_, &savedPlacement_);
    savedStyle_ = GetWindowLongPtrW(main_, GWL_STYLE);
    savedExStyle_ = GetWindowLongPtrW(main_, GWL_EXSTYLE);

    if (IsZoomed(main_)) {
        ShowWindow(main_, SW_RESTORE);
    }

    HMONITOR monitor = MonitorFromWindow(main_, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info{sizeof(info)};
    if (monitor == nullptr || !GetMonitorInfoW(monitor, &info)) {
        return;
    }

    fullscreen_ = true;
    LONG_PTR style = savedStyle_;
    style &= ~(WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU |
               WS_BORDER | WS_DLGFRAME);
    style |= WS_POPUP;
    SetWindowLongPtrW(main_, GWL_STYLE, style);
    SetWindowLongPtrW(main_, GWL_EXSTYLE, savedExStyle_ & ~WS_EX_DLGMODALFRAME);
    SetWindowPos(main_, HWND_TOP, info.rcMonitor.left, info.rcMonitor.top,
                 info.rcMonitor.right - info.rcMonitor.left,
                 info.rcMonitor.bottom - info.rcMonitor.top,
                 SWP_FRAMECHANGED | SWP_NOOWNERZORDER | SWP_SHOWWINDOW);
    LayoutMain();
    SetForegroundWindow(main_);
    FocusWebView();
    SetTimer(main_, kTimerFullscreen, 160, nullptr);
    hintArmed_ = false;
    ShowHint(3000);
}

void App::ExitFullscreen() {
    if (!fullscreen_ || main_ == nullptr) {
        return;
    }
    fullscreen_ = false;
    KillTimer(main_, kTimerFullscreen);
    HideHint();

    SetWindowLongPtrW(main_, GWL_STYLE, savedStyle_);
    SetWindowLongPtrW(main_, GWL_EXSTYLE, savedExStyle_);
    SetWindowPlacement(main_, &savedPlacement_);
    SetWindowPos(main_, nullptr, 0, 0, 0, 0,
                 SWP_FRAMECHANGED | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOMOVE |
                     SWP_NOSIZE);
    fullscreenFromPage_ = false;
    LayoutMain();
    SetForegroundWindow(main_);
    FocusWebView();
}

// ---------------------------------------------------------------------------
// Fullscreen hint overlay
// ---------------------------------------------------------------------------

LRESULT CALLBACK App::HintWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    App* app = reinterpret_cast<App*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (msg == WM_NCCREATE) {
        auto* create = reinterpret_cast<CREATESTRUCTW*>(lParam);
        app = static_cast<App*>(create->lpCreateParams);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(app));
        if (app != nullptr) {
            app->hint_ = hwnd;
        }
    }
    if (app == nullptr) {
        return DefWindowProcW(hwnd, msg, wParam, lParam);
    }
    return app->HandleHint(hwnd, msg, wParam, lParam);
}

void App::EnsureHintWindow() {
    if (hint_ != nullptr && IsWindow(hint_)) {
        return;
    }
    hint_ = CreateWindowExW(
        WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE, kHintClass, L"退出全屏",
        WS_POPUP, 0, 0, 0, 0, main_, nullptr, instance_, this);
}

void App::ShowHint(int milliseconds) {
    if (!fullscreen_ || main_ == nullptr) {
        return;
    }
    EnsureHintWindow();
    if (hint_ == nullptr) {
        return;
    }
    const int dpi = ui::Dpi(main_);
    const int width = MulDiv(196, dpi, 96);
    const int height = MulDiv(46, dpi, 96);
    HMONITOR monitor = MonitorFromWindow(main_, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info{sizeof(info)};
    if (monitor == nullptr || !GetMonitorInfoW(monitor, &info)) {
        return;
    }
    const int x = info.rcMonitor.left + (info.rcMonitor.right - info.rcMonitor.left - width) / 2;
    const int y = info.rcMonitor.top + MulDiv(16, dpi, 96);
    const int radius = MulDiv(14, dpi, 96);
    HRGN region = CreateRoundRectRgn(0, 0, width + 1, height + 1, radius * 2, radius * 2);
    if (region != nullptr) {
        if (SetWindowRgn(hint_, region, TRUE) == 0) {
            DeleteObject(region);
        }
    }
    SetWindowPos(hint_, HWND_TOPMOST, x, y, width, height,
                 SWP_NOACTIVATE | SWP_SHOWWINDOW);
    ShowWindow(hint_, SW_SHOWNOACTIVATE);
    hintVisible_ = true;
    hintArmed_ = false;
    hintHideAt_ = GetTickCount64() + static_cast<ULONGLONG>(std::max(0, milliseconds));
    InvalidateRect(hint_, nullptr, FALSE);
}

void App::HideHint() {
    if (hint_ != nullptr && IsWindow(hint_)) {
        ShowWindow(hint_, SW_HIDE);
    }
    hintVisible_ = false;
}

void App::OnFullscreenTimer() {
    if (!fullscreen_ || main_ == nullptr) {
        return;
    }
    POINT cursor{};
    GetCursorPos(&cursor);
    HMONITOR monitor = MonitorFromWindow(main_, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info{sizeof(info)};
    if (monitor == nullptr || !GetMonitorInfoW(monitor, &info)) {
        return;
    }
    const int hotZone = ui::S(main_, 3);
    const bool atTop = cursor.y <= info.rcMonitor.top + hotZone;
    if (!atTop) {
        hintArmed_ = true;
    } else if (hintArmed_ && !hintVisible_) {
        ShowHint(2500);
    }

    // The hint is deliberately time-limited. Hovering it must not keep it on
    // screen forever; moving the pointer to the top edge can reveal it again.
    if (hintVisible_ && GetTickCount64() >= hintHideAt_) {
        HideHint();
    }
}

LRESULT App::HandleHint(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_PAINT: {
            PAINTSTRUCT ps{};
            HDC hdc = BeginPaint(hwnd, &ps);
            RECT client{};
            GetClientRect(hwnd, &client);
            PaintBuffered(hdc, client.right, client.bottom,
                          [&](Gdiplus::Graphics& g) {
                              const Gdiplus::RectF full(0.0f, 0.0f,
                                                        static_cast<float>(client.right),
                                                        static_cast<float>(client.bottom));
                              Gdiplus::SolidBrush hintBackground(ui::kAccent);
                              g.FillRectangle(&hintBackground, full);
                              Gdiplus::Pen border(Gdiplus::Color(150, 255, 255, 255),
                                                  1.0f);
                              g.DrawRectangle(&border, 0, 0, client.right - 1,
                                              client.bottom - 1);
                              const Gdiplus::RectF icon(
                                  ui::SF(hwnd, 16.0f), 0.0f, ui::SF(hwnd, 22.0f),
                                  static_cast<float>(client.bottom));
                              ui::DrawText(g, std::wstring(1, static_cast<wchar_t>(0xE73F)),
                                           L"Segoe MDL2 Assets", ui::SF(hwnd, 15.0f),
                                           Gdiplus::FontStyleRegular,
                                           Gdiplus::Color(255, 255, 255, 255), icon,
                                           Gdiplus::StringAlignmentCenter,
                                           Gdiplus::StringAlignmentCenter);
                              ui::DrawText(g, L"退出全屏", L"Microsoft YaHei UI",
                                           ui::SF(hwnd, 13.0f), Gdiplus::FontStyleRegular,
                                           Gdiplus::Color(255, 255, 255, 255),
                                           Gdiplus::RectF(ui::SF(hwnd, 44.0f), 0.0f,
                                                          ui::SF(hwnd, 70.0f),
                                                          static_cast<float>(client.bottom)));
                              const Gdiplus::RectF escBadge(
                                  static_cast<float>(client.right) - ui::SF(hwnd, 50.0f),
                                  (static_cast<float>(client.bottom) -
                                   ui::SF(hwnd, 22.0f)) /
                                      2.0f,
                                  ui::SF(hwnd, 36.0f), ui::SF(hwnd, 22.0f));
                              ui::FillRoundRect(g, escBadge, ui::SF(hwnd, 6.0f),
                                                Gdiplus::Color(55, 255, 255, 255));
                              ui::DrawText(g, L"Esc", L"Segoe UI", ui::SF(hwnd, 10.5f),
                                           Gdiplus::FontStyleRegular,
                                           Gdiplus::Color(255, 255, 255, 255),
                                           escBadge, Gdiplus::StringAlignmentCenter,
                                           Gdiplus::StringAlignmentCenter);
                          });
            EndPaint(hwnd, &ps);
            return 0;
        }
        case WM_ERASEBKGND:
            return 1;
        case WM_MOUSEACTIVATE:
            return MA_NOACTIVATE;
        case WM_SETCURSOR:
            if (LOWORD(lParam) == HTCLIENT) {
                SetCursor(LoadCursorW(nullptr, IDC_HAND));
                return TRUE;
            }
            break;
        case WM_LBUTTONUP:
            ExitFullscreen();
            return 0;
        case WM_NCHITTEST:
            return HTCLIENT;
        case WM_CLOSE:
            HideHint();
            return 0;
        case WM_NCDESTROY:
            hint_ = nullptr;
            break;
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}
