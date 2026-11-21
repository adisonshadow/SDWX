#include "address_dialog.h"

#include "ui.h"
#include "url.h"

#include <commctrl.h>

#include <algorithm>

namespace {

constexpr int kDialogWidth = 600;
constexpr int kDialogHeight = 252;
constexpr UINT_PTR kEditSubclassId = 11;

struct DialogState {
    HWND hwnd = nullptr;
    HWND owner = nullptr;
    HWND edit = nullptr;
    HWND okButton = nullptr;
    HWND cancelButton = nullptr;
    HFONT font = nullptr;
    HBRUSH editBrush = nullptr;
    RECT inputRect{};
    std::wstring value;
    std::wstring error;
    bool accepted = false;

    int Scale(int pixels) const { return MulDiv(pixels, ui::Dpi(hwnd), 96); }
    float ScaleF(float pixels) const {
        return pixels * static_cast<float>(ui::Dpi(hwnd)) / 96.0f;
    }

    void Layout();
    void Paint(HDC hdc);
    void Submit();
    void RecreateFont();

    static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
    static LRESULT CALLBACK EditSubclass(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam,
                                         UINT_PTR, DWORD_PTR refData);
};

void DialogState::RecreateFont() {
    HFONT newFont = ui::CreateEditFont(hwnd);
    if (edit != nullptr) {
        SendMessageW(edit, WM_SETFONT, reinterpret_cast<WPARAM>(newFont), TRUE);
    }
    if (font != nullptr) {
        DeleteObject(font);
    }
    font = newFont;
}

void DialogState::Layout() {
    if (hwnd == nullptr) {
        return;
    }
    RECT client{};
    GetClientRect(hwnd, &client);
    const int margin = Scale(30);
    const int inputTop = Scale(90);
    const int inputHeight = Scale(50);
    const int buttonWidth = Scale(102);
    const int buttonHeight = Scale(40);
    const int gap = Scale(10);
    const int bottom = Scale(24);

    inputRect = {margin, inputTop, client.right - margin, inputTop + inputHeight};

    if (edit != nullptr) {
        SetWindowPos(edit, nullptr, inputRect.left + Scale(14), inputRect.top + Scale(2),
                     (inputRect.right - inputRect.left) - Scale(28),
                     (inputRect.bottom - inputRect.top) - Scale(4),
                     SWP_NOZORDER | SWP_NOACTIVATE);
    }

    const int buttonsY = client.bottom - bottom - buttonHeight;
    if (okButton != nullptr) {
        SetWindowPos(okButton, nullptr, client.right - margin - buttonWidth, buttonsY,
                     buttonWidth, buttonHeight, SWP_NOZORDER | SWP_NOACTIVATE);
    }
    if (cancelButton != nullptr) {
        SetWindowPos(cancelButton, nullptr,
                     client.right - margin - buttonWidth - gap - buttonWidth, buttonsY,
                     buttonWidth, buttonHeight, SWP_NOZORDER | SWP_NOACTIVATE);
    }
    InvalidateRect(hwnd, nullptr, FALSE);
}

void DialogState::Paint(HDC hdc) {
    RECT client{};
    GetClientRect(hwnd, &client);
    const int width = client.right;
    const int height = client.bottom;
    if (width <= 0 || height <= 0) {
        return;
    }

    HDC memory = CreateCompatibleDC(hdc);
    HBITMAP bitmap = CreateCompatibleBitmap(hdc, width, height);
    HGDIOBJ oldBitmap = SelectObject(memory, bitmap);

    {
        Gdiplus::Graphics g(memory);
        g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
        g.SetTextRenderingHint(Gdiplus::TextRenderingHintClearTypeGridFit);
        g.SetCompositingMode(Gdiplus::CompositingModeSourceOver);

        const Gdiplus::RectF full(0.0f, 0.0f, static_cast<float>(width),
                                  static_cast<float>(height));
        Gdiplus::LinearGradientBrush background(
            full, Gdiplus::Color(255, 249, 251, 255), Gdiplus::Color(255, 240, 244, 250),
            Gdiplus::LinearGradientModeVertical);
        g.FillRectangle(&background, full);

        ui::FillCircle(g, static_cast<float>(width) - ScaleF(40.0f), ScaleF(4.0f),
                       ScaleF(170.0f), Gdiplus::Color(22, 59, 130, 246));

        const float margin = ScaleF(30.0f);
        ui::DrawText(g, L"访问新地址", L"Microsoft YaHei UI", ScaleF(21.0f),
                     Gdiplus::FontStyleBold, ui::kText,
                     Gdiplus::RectF(margin, ScaleF(24.0f),
                                    static_cast<float>(width) - margin * 2.0f,
                                    ScaleF(32.0f)),
                     Gdiplus::StringAlignmentNear, Gdiplus::StringAlignmentCenter);
        ui::DrawText(g, L"输入完整网址，按 Enter 直接前往", L"Microsoft YaHei UI",
                     ScaleF(12.5f), Gdiplus::FontStyleRegular, ui::kTextMuted,
                     Gdiplus::RectF(margin, ScaleF(58.0f),
                                    static_cast<float>(width) - margin * 2.0f,
                                    ScaleF(22.0f)));

        const bool focused = GetFocus() == edit;
        Gdiplus::RectF pill(static_cast<float>(inputRect.left),
                            static_cast<float>(inputRect.top),
                            static_cast<float>(inputRect.right - inputRect.left),
                            static_cast<float>(inputRect.bottom - inputRect.top));
        ui::FillRoundRect(g, pill, ScaleF(11.0f), ui::kBgRaised);
        ui::StrokeRoundRect(g, Gdiplus::RectF(pill.X + 0.5f, pill.Y + 0.5f,
                                              pill.Width - 1.0f, pill.Height - 1.0f),
                            ScaleF(11.0f), focused ? ui::kAccent : ui::kBorder,
                            ScaleF(focused ? 1.5f : 1.0f));

        const std::wstring hint =
            error.empty() ? L"支持 http / https；输入 example.com 会自动补全 https://" : error;
        ui::DrawText(g, hint, L"Microsoft YaHei UI", ScaleF(12.0f),
                     Gdiplus::FontStyleRegular, error.empty() ? ui::kTextFaint : ui::kRed,
                     Gdiplus::RectF(margin, ScaleF(148.0f),
                                    static_cast<float>(width) - margin * 2.0f,
                                    ScaleF(20.0f)));

        const float dividerY = static_cast<float>(height) - ScaleF(72.0f);
        Gdiplus::Pen divider(ui::kBorder, ScaleF(1.0f));
        g.DrawLine(&divider, margin, dividerY, static_cast<float>(width) - margin, dividerY);
    }

    BitBlt(hdc, 0, 0, width, height, memory, 0, 0, SRCCOPY);
    SelectObject(memory, oldBitmap);
    DeleteObject(bitmap);
    DeleteDC(memory);
}

void DialogState::Submit() {
    const std::wstring raw = ui::GetWindowTextString(edit);
    const url::NormalizedUrl normalized = url::Normalize(raw);
    if (!normalized.ok) {
        error = normalized.error;
        InvalidateRect(hwnd, nullptr, FALSE);
        SetFocus(edit);
        return;
    }
    value = normalized.value;
    accepted = true;
    DestroyWindow(hwnd);
}

LRESULT CALLBACK DialogState::EditSubclass(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam,
                                           UINT_PTR, DWORD_PTR refData) {
    auto* state = reinterpret_cast<DialogState*>(refData);
    if (msg == WM_KEYDOWN && state != nullptr) {
        if (wParam == VK_RETURN) {
            PostMessageW(GetParent(hwnd), WM_COMMAND, MAKEWPARAM(IDOK, BN_CLICKED), 0);
            return 0;
        }
        if (wParam == VK_ESCAPE) {
            PostMessageW(GetParent(hwnd), WM_COMMAND, MAKEWPARAM(IDCANCEL, BN_CLICKED), 0);
            return 0;
        }
    }
    return DefSubclassProc(hwnd, msg, wParam, lParam);
}

LRESULT CALLBACK DialogState::WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    DialogState* state =
        reinterpret_cast<DialogState*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (msg == WM_NCCREATE) {
        auto* create = reinterpret_cast<CREATESTRUCTW*>(lParam);
        state = static_cast<DialogState*>(create->lpCreateParams);
        if (state != nullptr) {
            state->hwnd = hwnd;
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(state));
        }
    }
    if (state == nullptr) {
        return DefWindowProcW(hwnd, msg, wParam, lParam);
    }

    switch (msg) {
        case WM_CREATE: {
            ui::StyleTitleBar(hwnd);
            state->editBrush = CreateSolidBrush(RGB(255, 255, 255));
            state->font = ui::CreateEditFont(hwnd);

            state->edit = CreateWindowExW(
                0, L"EDIT", L"",
                WS_CHILD | WS_VISIBLE | WS_TABSTOP | ES_AUTOHSCROLL | ES_LEFT, 0, 0, 0, 0,
                hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(1001)),
                GetModuleHandleW(nullptr), nullptr);
            SendMessageW(state->edit, WM_SETFONT, reinterpret_cast<WPARAM>(state->font), TRUE);
            ui::SetCueBanner(state->edit, L"https://example.com");
            SetWindowTextW(state->edit, state->value.c_str());
            SendMessageW(state->edit, EM_SETSEL, 0, 0);
            SetWindowSubclass(state->edit, EditSubclass, kEditSubclassId,
                              reinterpret_cast<DWORD_PTR>(state));

            ui::CreateButton(hwnd, IDCANCEL, L"取消");
            ui::CreateButton(hwnd, IDOK, L"前往");
            state->cancelButton = GetDlgItem(hwnd, IDCANCEL);
            state->okButton = GetDlgItem(hwnd, IDOK);

            state->Layout();
            return 0;
        }
        case WM_SIZE:
            state->Layout();
            return 0;
        case WM_DPICHANGED: {
            const RECT* suggested = reinterpret_cast<const RECT*>(lParam);
            SetWindowPos(hwnd, nullptr, suggested->left, suggested->top,
                         suggested->right - suggested->left,
                         suggested->bottom - suggested->top,
                         SWP_NOZORDER | SWP_NOACTIVATE);
            state->RecreateFont();
            state->Layout();
            return 0;
        }
        case WM_PAINT: {
            PAINTSTRUCT ps{};
            HDC hdc = BeginPaint(hwnd, &ps);
            state->Paint(hdc);
            EndPaint(hwnd, &ps);
            return 0;
        }
        case WM_ERASEBKGND:
            return 1;
        case WM_CTLCOLOREDIT: {
            HDC dc = reinterpret_cast<HDC>(wParam);
            SetTextColor(dc, RGB(24, 33, 51));
            SetBkColor(dc, RGB(255, 255, 255));
            return reinterpret_cast<LRESULT>(state->editBrush);
        }
        case WM_COMMAND: {
            const int id = LOWORD(wParam);
            const int code = HIWORD(wParam);
            if (id == IDOK && (code == BN_CLICKED || code == 0)) {
                state->Submit();
                return 0;
            }
            if (id == IDCANCEL && (code == BN_CLICKED || code == 0)) {
                DestroyWindow(hwnd);
                return 0;
            }
            if (id == 1001 && (code == EN_SETFOCUS || code == EN_KILLFOCUS)) {
                InvalidateRect(hwnd, &state->inputRect, FALSE);
                return 0;
            }
            break;
        }
        case WM_DRAWITEM: {
            auto* item = reinterpret_cast<DRAWITEMSTRUCT*>(lParam);
            if (item != nullptr && item->CtlID == IDOK) {
                ui::ButtonVisual visual;
                visual.label = L"前往";
                visual.glyph = 0xE72A;
                visual.accent = true;
                ui::DrawButton(*item, visual, ui::Dpi(hwnd));
                return TRUE;
            }
            if (item != nullptr && item->CtlID == IDCANCEL) {
                ui::ButtonVisual visual;
                visual.label = L"取消";
                ui::DrawButton(*item, visual, ui::Dpi(hwnd));
                return TRUE;
            }
            break;
        }
        case WM_CLOSE:
            DestroyWindow(hwnd);
            return 0;
        case WM_DESTROY:
            if (state->edit != nullptr) {
                RemoveWindowSubclass(state->edit, EditSubclass, kEditSubclassId);
            }
            if (state->font != nullptr) {
                DeleteObject(state->font);
                state->font = nullptr;
            }
            if (state->editBrush != nullptr) {
                DeleteObject(state->editBrush);
                state->editBrush = nullptr;
            }
            if (state->owner != nullptr && IsWindow(state->owner)) {
                EnableWindow(state->owner, TRUE);
                SetForegroundWindow(state->owner);
            }
            return 0;
        case WM_NCDESTROY:
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            break;
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

void EnsureClass(HINSTANCE instance) {
    static bool registered = false;
    if (registered) {
        return;
    }
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.style = CS_DROPSHADOW;
    wc.lpfnWndProc = DialogState::WndProc;
    wc.hInstance = instance;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(101));
    wc.lpszClassName = L"FWAddressDialog";
    RegisterClassExW(&wc);
    registered = true;
}

}  // namespace

std::optional<std::wstring> ShowAddressDialog(HWND owner, HINSTANCE instance,
                                               const std::wstring& currentUrl) {
    EnsureClass(instance);

    DialogState state;
    state.owner = owner;
    state.value = currentUrl;

    const DWORD style = WS_POPUP | WS_CAPTION | WS_SYSMENU;
    const DWORD exStyle = WS_EX_TOOLWINDOW | WS_EX_CONTROLPARENT;
    const UINT dpi = GetDpiForSystem();
    RECT windowRect{0, 0, MulDiv(kDialogWidth, dpi, 96), MulDiv(kDialogHeight, dpi, 96)};
    AdjustWindowRectExForDpi(&windowRect, style, FALSE, exStyle, dpi);

    HWND dialog = CreateWindowExW(
        exStyle, L"FWAddressDialog", L"更改网页地址", style, CW_USEDEFAULT, CW_USEDEFAULT,
        windowRect.right - windowRect.left, windowRect.bottom - windowRect.top, owner,
        nullptr, instance, &state);
    if (dialog == nullptr) {
        return std::nullopt;
    }

    if (owner != nullptr) {
        EnableWindow(owner, FALSE);
    }
    ui::CenterWindow(dialog, owner);
    ShowWindow(dialog, SW_SHOW);
    SetForegroundWindow(dialog);
    SetFocus(state.edit);
    SendMessageW(state.edit, EM_SETSEL, 0, 0);

    MSG msg{};
    while (IsWindow(dialog) && GetMessageW(&msg, nullptr, 0, 0) > 0) {
        if (msg.message == WM_QUIT) {
            PostQuitMessage(static_cast<int>(msg.wParam));
            break;
        }
        // Keep Enter and Esc reliable even though this is a custom window and
        // IsDialogMessage does not know about a default button.
        if (msg.message == WM_KEYDOWN && msg.wParam == VK_RETURN) {
            HWND focus = GetFocus();
            if (focus == state.edit) {
                SendMessageW(dialog, WM_COMMAND, MAKEWPARAM(IDOK, BN_CLICKED), 0);
                continue;
            }
            if (focus == state.okButton || focus == state.cancelButton) {
                SendMessageW(focus, BM_CLICK, 0, 0);
                continue;
            }
        }
        if (msg.message == WM_KEYDOWN && msg.wParam == VK_ESCAPE) {
            SendMessageW(dialog, WM_COMMAND, MAKEWPARAM(IDCANCEL, BN_CLICKED), 0);
            continue;
        }
        if (!IsDialogMessageW(dialog, &msg)) {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    if (IsWindow(dialog)) {
        DestroyWindow(dialog);
    }
    if (owner != nullptr && IsWindow(owner)) {
        EnableWindow(owner, TRUE);
        SetForegroundWindow(owner);
    }

    if (state.accepted) {
        return state.value;
    }
    return std::nullopt;
}
