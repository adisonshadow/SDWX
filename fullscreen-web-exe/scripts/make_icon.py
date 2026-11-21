from PIL import Image, ImageDraw, ImageFilter, ImageFont
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "resources", "app.ico")
S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

# Rounded-square gradient tile.
grad = Image.new("RGBA", (S, S), (0, 0, 0, 0))
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = y / (S - 1)
    r = int(24 + (10 - 24) * t)
    g = int(45 + (18 - 45) * t)
    b = int(96 + (38 - 96) * t)
    gd.line([(0, y), (S, y)], fill=(r, g, b, 255))
mask = Image.new("L", (S, S), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle([24, 24, S - 24, S - 24], radius=224, fill=255)
img.paste(grad, (0, 0), mask)

d = ImageDraw.Draw(img)

# Soft inner highlight along the top edge.
d.rounded_rectangle([34, 34, S - 34, S - 34], radius=214, outline=(96, 145, 255, 120), width=8)

# Fullscreen corner brackets.
blue = (96, 165, 250, 255)
inset = 168
arm = 178
w = 54
for x_sign, y_sign in ((1, 1), (-1, 1), (1, -1), (-1, -1)):
    x = inset if x_sign > 0 else S - inset
    y = inset if y_sign > 0 else S - inset
    # horizontal
    x2 = x + arm * x_sign
    d.line([(x, y), (x2, y)], fill=blue, width=w)
    # vertical
    y2 = y + arm * y_sign
    d.line([(x, y), (x, y2)], fill=blue, width=w)
    # rounded caps
    r = w // 2
    for (cx, cy) in ((x, y), (x2, y), (x, y2)):
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=blue)

# White W monogram.
font_path = r"C:\Windows\Fonts\segoeuib.ttf"
font = ImageFont.truetype(font_path, 448)
text = "W"
bbox = d.textbbox((0, 0), text, font=font, stroke_width=0)
tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
tx = (S - tw) / 2 - bbox[0]
ty = (S - th) / 2 - bbox[1] + 18
# subtle shadow
shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
sd = ImageDraw.Draw(shadow)
sd.text((tx + 8, ty + 14), text, font=font, fill=(0, 0, 0, 110))
shadow = shadow.filter(ImageFilter.GaussianBlur(18))
img.alpha_composite(shadow)
d = ImageDraw.Draw(img)
d.text((tx, ty), text, font=font, fill=(247, 250, 255, 255))

sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)]
img.save(OUT, format="ICO", sizes=sizes, bitmap_format="png")
print(OUT)
