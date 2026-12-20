"""生成魅魔大仙桌面应用图标（多尺寸 ICO + PNG）。"""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
ASSETS.mkdir(exist_ok=True)

SIZE = 1024
canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))

# 竖向暖粉渐变
gradient = Image.new("RGBA", (SIZE, SIZE))
top = (247, 231, 232)
bottom = (226, 196, 205)
pix = gradient.load()
for y in range(SIZE):
    t = y / (SIZE - 1)
    r = round(top[0] + (bottom[0] - top[0]) * t)
    g = round(top[1] + (bottom[1] - top[1]) * t)
    b = round(top[2] + (bottom[2] - top[2]) * t)
    for x in range(SIZE):
        pix[x, y] = (r, g, b, 255)

mask = Image.new("L", (SIZE, SIZE), 0)
draw_mask = ImageDraw.Draw(mask)
draw_mask.rounded_rectangle((36, 36, SIZE - 36, SIZE - 36), radius=232, fill=255)
canvas.paste(gradient, (0, 0), mask)

# 内描边与柔光
draw = ImageDraw.Draw(canvas)
draw.rounded_rectangle((36, 36, SIZE - 36, SIZE - 36), radius=232, outline=(216, 184, 191, 190), width=16)
draw.rounded_rectangle((82, 82, SIZE - 82, SIZE - 82), radius=190, outline=(255, 255, 255, 115), width=10)

highlight = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
hdraw = ImageDraw.Draw(highlight)
hdraw.ellipse((-180, -260, 720, 430), fill=(255, 255, 255, 72))
highlight = highlight.filter(ImageFilter.GaussianBlur(80))
highlight.putalpha(Image.composite(highlight.getchannel("A"), Image.new("L", (SIZE, SIZE), 0), mask))
canvas = Image.alpha_composite(canvas, highlight)

# 中央「魅」字
font_path = Path(r"C:\Windows\Fonts\msyhbd.ttc")
if not font_path.exists():
    font_path = Path(r"C:\Windows\Fonts\simhei.ttf")
font = ImageFont.truetype(str(font_path), 594)

text_layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
tdraw = ImageDraw.Draw(text_layer)
bbox = tdraw.textbbox((0, 0), "魅", font=font)
tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
tx = (SIZE - tw) // 2 - bbox[0]
ty = (SIZE - th) // 2 - bbox[1] - 18

# 柔和投影
shadow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
sdraw = ImageDraw.Draw(shadow)
sdraw.text((tx + 10, ty + 20), "魅", font=font, fill=(86, 18, 33, 80))
shadow = shadow.filter(ImageFilter.GaussianBlur(18))
canvas = Image.alpha_composite(canvas, shadow)

tdraw = ImageDraw.Draw(text_layer)
tdraw.text((tx, ty), "魅", font=font, fill=(127, 24, 40, 255))
# 轻微描边增强小尺寸可读性
tdraw.text((tx, ty), "魅", font=font, fill=(127, 24, 40, 255), stroke_width=5, stroke_fill=(127, 24, 40, 255))
canvas = Image.alpha_composite(canvas, text_layer)

# 右下角 PRO 小徽标（仅大尺寸可辨，细节装饰）
badge_box = (648, 684, 928, 800)
draw = ImageDraw.Draw(canvas)
draw.rounded_rectangle(badge_box, radius=58, fill=(127, 24, 40, 235))
try:
    badge_font = ImageFont.truetype(str(font_path), 68)
except OSError:
    badge_font = ImageFont.load_default()
b = draw.textbbox((0, 0), "PRO", font=badge_font)
bx = (badge_box[0] + badge_box[2]) // 2 - (b[2] + b[0]) // 2
by = (badge_box[1] + badge_box[3]) // 2 - (b[3] + b[1]) // 2
draw.text((bx, by), "PRO", font=badge_font, fill=(250, 240, 241, 255))

canvas.resize((512, 512), Image.LANCZOS).save(ASSETS / "icon.png")
canvas.resize((256, 256), Image.LANCZOS).save(ASSETS / "icon-256.png")
canvas.save(
    ASSETS / "icon.ico",
    format="ICO",
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)
print("icon generated:", ASSETS / "icon.ico")
