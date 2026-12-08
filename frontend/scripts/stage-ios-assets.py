"""Generate iOS 1024x1024 AppIcon & branded Ink-Pine 2732x2732 LaunchScreen Splash assets."""
from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

FRONTEND_DIR = Path(__file__).resolve().parent.parent
IOS_ASSETS = FRONTEND_DIR / "ios" / "App" / "App" / "Assets.xcassets"
ICON_SRC = FRONTEND_DIR / "electron" / "icon-fullbleed.png"
ICON_FALLBACK = FRONTEND_DIR / "electron" / "icon.png"
HERO_ART = FRONTEND_DIR / "public" / "media" / "v0.1" / "cg_01.webp"

FONT_CANDIDATES = [
    # macOS system CJK Serif / Regular fonts
    Path("/System/Library/Fonts/Supplemental/Songti.ttc"),
    Path("/System/Library/Fonts/STHeiti Medium.ttc"),
    Path("/System/Library/Fonts/PingFang.ttc"),
    Path("/Library/Fonts/Songti.ttc"),
    # Linux CI Noto fonts
    Path("/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc"),
    Path("/usr/share/fonts/truetype/noto/NotoSerifSC-Regular.otf"),
    # Windows local fonts
    Path(r"C:\Windows\Fonts\NotoSerifSC-VF.ttf"),
    Path(r"C:\Windows\Fonts\simsun.ttc"),
    Path(r"C:\Windows\Fonts\msyh.ttc"),
]

INK_PINE = (19, 32, 24)
BRASS = (223, 196, 146)
CREAM = (244, 239, 228)
CINNABAR = (156, 62, 42)


def load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for fp in FONT_CANDIDATES:
        if fp.exists():
            try:
                return ImageFont.truetype(str(fp), size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def render_ios_splash(size: int = 2732) -> Image.Image:
    """
    Renders a 2732x2732 universal LaunchScreen artwork with all typography centered inside
    the middle 38% safe square so `scaleAspectFill` never clips on narrow iPhones or iPads.
    """
    base = Image.new("RGBA", (size, size), (*INK_PINE, 255))

    if HERO_ART.exists():
        hero = Image.open(HERO_ART).convert("RGBA")
        hw, hh = hero.size
        scale = max(size / hw, size / hh)
        nw, nh = int(hw * scale) + 2, int(hh * scale) + 2
        resized = hero.resize((nw, nh), Image.Resampling.LANCZOS)
        crop_x = int(max(0, min(nw - size, (nw - size) * 0.62)))
        crop_y = int(max(0, min(nh - size, (nh - size) * 0.34)))
        cropped = resized.crop((crop_x, crop_y, crop_x + size, crop_y + size))
        cropped = cropped.filter(ImageFilter.GaussianBlur(radius=10))
        veil = Image.new("RGBA", (size, size), (*INK_PINE, 212))
        base = Image.alpha_composite(base, Image.alpha_composite(cropped, veil))

    draw = ImageDraw.Draw(base)
    cx = size // 2
    safe_side = int(size * 0.36)
    line_w = max(2, int(size / 700))

    title_size = int(safe_side * 0.145)
    sub_size = int(safe_side * 0.044)
    seal_size = int(safe_side * 0.105)

    title_font = load_font(title_size)
    sub_font = load_font(sub_size)
    seal_font = load_font(max(18, int(seal_size * 0.42)))

    chars = list("雪落无声")
    char_step = int(title_size * 1.24)
    total_title_h = char_step * len(chars)
    start_y = int(size * 0.5 - total_title_h * 0.52)

    seal_y = start_y - int(seal_size * 1.48)
    sx0 = cx - seal_size // 2
    sy0 = seal_y
    sx1 = sx0 + seal_size
    sy1 = sy0 + seal_size
    draw.rounded_rectangle([sx0, sy0, sx1, sy1], radius=max(4, seal_size // 10), fill=(*CINNABAR, 232))
    draw.rounded_rectangle(
        [sx0 + 4, sy0 + 4, sx1 - 4, sy1 - 4],
        radius=max(2, seal_size // 12),
        outline=(244, 232, 212, 160),
        width=line_w,
    )
    for idx, ch in enumerate("哀鸿"):
        bbox = draw.textbbox((0, 0), ch, font=seal_font)
        tw = bbox[2] - bbox[0]
        tx = cx - tw // 2 - bbox[0]
        ty = sy0 + int(seal_size * (0.14 if idx == 0 else 0.53)) - bbox[1]
        draw.text((tx, ty), ch, font=seal_font, fill=(248, 241, 229, 245))

    for i, ch in enumerate(chars):
        bbox = draw.textbbox((0, 0), ch, font=title_font)
        tw = bbox[2] - bbox[0]
        tx = cx - tw // 2 - bbox[0]
        ty = start_y + i * char_step - bbox[1]
        draw.text((tx, ty + line_w), ch, font=title_font, fill=(8, 14, 10, 140))
        draw.text((tx, ty), ch, font=title_font, fill=(*CREAM, 248))

    rule_y = start_y + total_title_h + int(safe_side * 0.065)
    rule_half = int(safe_side * 0.095)
    draw.line([(cx - rule_half, rule_y), (cx + rule_half, rule_y)], fill=(*BRASS, 130), width=line_w)

    caption = "顺治六年 · 早春北京"
    cbbox = draw.textbbox((0, 0), caption, font=sub_font)
    ctw = cbbox[2] - cbbox[0]
    draw.text(
        (cx - ctw // 2 - cbbox[0], rule_y + int(safe_side * 0.045) - cbbox[1]),
        caption,
        font=sub_font,
        fill=(*BRASS, 214),
    )

    return base.convert("RGB")


def main() -> None:
    if not IOS_ASSETS.exists():
        print("[stage-ios-assets] iOS Assets.xcassets not found yet; skipping.")
        return

    # 1. Universal 1024x1024 RGB iOS AppIcon (Apple forbids transparency in AppIcon)
    appicon_dir = IOS_ASSETS / "AppIcon.appiconset"
    src_icon = ICON_SRC if ICON_SRC.exists() else ICON_FALLBACK
    if appicon_dir.exists() and src_icon.exists():
        with Image.open(src_icon) as im:
            rgb = Image.new("RGB", im.size, INK_PINE)
            if im.mode in ("RGBA", "LA"):
                rgb.paste(im, mask=im.split()[-1])
            else:
                rgb = im.convert("RGB")
            rgb_1024 = rgb.resize((1024, 1024), Image.Resampling.LANCZOS)
            rgb_1024.save(appicon_dir / "AppIcon-512@2x.png", format="PNG", optimize=True)
        print(f"[stage-ios-assets] Staged 1024x1024 AppIcon from {src_icon.name}")

    # 2. Branded Ink-Pine LaunchScreen Splash imageset
    splash_dir = IOS_ASSETS / "Splash.imageset"
    if splash_dir.exists():
        splash = render_ios_splash(2732)
        for name in ("splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"):
            splash.save(splash_dir / name, format="PNG", optimize=True)
        print("[stage-ios-assets] Staged 2732x2732 branded Ink-Pine iOS Splash imageset.")


if __name__ == "__main__":
    main()
