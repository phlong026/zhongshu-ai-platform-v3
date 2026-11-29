# -*- coding: utf-8 -*-
"""生成门店地图的品牌彩色图钉 PNG（水滴形 + 白色圆孔，与原 pin.jpg 同形）。

用法: python -I gen-store-map-pins.py
输出: miniprogram/pages/account/store-map/pin-<name>.png（80x100，4x 抗锯齿）

色板与 miniprogram/pages/account/store-map/model.js 中 BRAND_PALETTE 保持一致。
"""
from pathlib import Path
from PIL import Image, ImageDraw

PAGE_DIR = Path(__file__).resolve().parents[1] / "miniprogram" / "pages" / "account" / "store-map"

PINS = [
    ("blue", "#2f6fed"),
    ("red", "#e64340"),
    ("gold", "#d9a013"),
    ("green", "#2ea36b"),
    ("purple", "#7c5cd6"),
    ("orange", "#e67e22"),
    ("teal", "#16a3a3"),
    ("pink", "#d64f8e"),
]

SCALE = 8           # 8x 超采样再缩小，保证边缘平滑
W, H = 80, 100      # 输出尺寸（marker 显示 20x25 逻辑像素的 4 倍）


def draw_pin(rgb):
    canvas = Image.new("RGBA", (W * SCALE, H * SCALE), (0, 0, 0, 0))
    d = ImageDraw.Draw(canvas)
    s = SCALE
    # 头部圆 + 尾部收拢为水滴形
    cx, cy, r = 40 * s, 34 * s, 28 * s
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=rgb)
    tail = [(cx - r * 0.62, cy + r * 0.62), (cx + r * 0.62, cy + r * 0.62), (cx, 97 * s)]
    d.polygon(tail, fill=rgb)
    # 白色圆孔
    hole_r = 11 * s
    d.ellipse([cx - hole_r, cy - hole_r, cx + hole_r, cy + hole_r], fill=(255, 255, 255, 255))
    return canvas.resize((W, H), Image.LANCZOS)


def hex_rgb(value):
    value = value.lstrip("#")
    return tuple(int(value[i:i + 2], 16) for i in (0, 2, 4)) + (255,)


def main():
    PAGE_DIR.mkdir(parents=True, exist_ok=True)
    for name, hexvalue in PINS:
        out = PAGE_DIR / ("pin-%s.png" % name)
        draw_pin(hex_rgb(hexvalue)).save(out)
        print("生成", out.relative_to(PAGE_DIR.parents[2]))


if __name__ == "__main__":
    main()
