"""生成 Android 传统 mipmap PNG 图标（API 24/25 使用；API 26+ 使用自适应图标）。

用法：python scripts/make_icons.py
需要 Pillow 与 Windows 系统字体（Segoe UI Bold）。
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "app" / "src" / "main" / "res"
ACCENT = (47, 107, 255, 255)
WHITE = (255, 255, 255, 255)

DENSITIES = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}

FONT_CANDIDATES = [
    Path(r"C:\Windows\Fonts\segoeuib.ttf"),
    Path(r"C:\Windows\Fonts\arialbd.ttf"),
]


def load_font(size: int) -> ImageFont.FreeTypeFont:
    for candidate in FONT_CANDIDATES:
        if candidate.exists():
            return ImageFont.truetype(str(candidate), size)
    return ImageFont.load_default()


def draw_icon(size: int, round_icon: bool) -> Image.Image:
    # 以 4 倍超采样绘制后缩小，边缘更平滑。
    scale = 4
    big = size * scale
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    if round_icon:
        draw.ellipse((0, 0, big - 1, big - 1), fill=ACCENT)
    else:
        radius = int(big * 0.22)
        draw.rounded_rectangle((0, 0, big - 1, big - 1), radius=radius, fill=ACCENT)

    font = load_font(int(big * 0.62))
    text = "F"
    box = draw.textbbox((0, 0), text, font=font)
    text_w = box[2] - box[0]
    text_h = box[3] - box[1]
    x = (big - text_w) / 2 - box[0]
    y = (big - text_h) / 2 - box[1]
    draw.text((x, y), text, font=font, fill=WHITE)
    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    for density, size in DENSITIES.items():
        folder = RES / f"mipmap-{density}"
        folder.mkdir(parents=True, exist_ok=True)
        draw_icon(size, False).save(folder / "ic_launcher.png")
        draw_icon(size, True).save(folder / "ic_launcher_round.png")
    print("icons written to", RES)


if __name__ == "__main__":
    main()

