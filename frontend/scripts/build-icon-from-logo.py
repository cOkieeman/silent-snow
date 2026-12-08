"""
Builds studio-grade multi-resolution desktop, web & mobile icons for 《哀鸿 · 雪落无声》
from full-bleed portrait artwork `frontend/electron/logo-source.jpg`:
  - frontend/electron/icon.png           (512x512 RGBA rounded-squircle badge with subtle brass rim)
  - frontend/electron/icon-mac.png       (1024x1024 RGBA macOS HIG squircle with Dock bezel & soft shadow)
  - frontend/electron/icon.icns          (Apple .icns container: 128 / 256 / 512 / 1024 PNG icons)
  - frontend/electron/icon-fullbleed.png (1024x1024 RGB full-bleed square for iOS AppIcon & Android adaptive icon)
  - frontend/electron/icon.ico           (multi-size Windows ICO: 16..256px)
  - frontend/public/icon.png             (256x256 RGBA web favicon)
"""
import io
import struct
from pathlib import Path
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "electron" / "logo-source.jpg"
OUT_PNG = ROOT / "electron" / "icon.png"
OUT_MAC_PNG = ROOT / "electron" / "icon-mac.png"
OUT_ICNS = ROOT / "electron" / "icon.icns"
OUT_FULLBLEED = ROOT / "electron" / "icon-fullbleed.png"
OUT_ICO = ROOT / "electron" / "icon.ico"
OUT_FAV = ROOT / "public" / "icon.png"


def crop_portrait_square(src: Image.Image, zoom: float = 1.0, y_bias: float = 0.04) -> Image.Image:
    """
    Crops a balanced square centered on Lin Pianpian's face, golden hairpin,
    and snow-lit pine robe.
    - zoom=1.08: slightly tighter framing for crisp 16..48px desktop taskbar legibility
    - zoom=1.00: full edge-to-edge framing for Android 108dp adaptive icon safe zone
    """
    w, h = src.size
    base_side = min(w, h)
    side = max(1, int(round(base_side / zoom)))
    cx = w / 2.0
    # Anchor near upper-middle where face & hairpin sit cleanly
    max_y0 = max(0, h - side)
    y0 = int(round(max_y0 * y_bias))
    x0 = int(round(max(0.0, min(w - side, cx - side / 2.0))))
    y0 = max(0, min(max_y0, y0))
    return src.crop((x0, y0, x0 + side, y0 + side))


def make_desktop_badge(size: int) -> Image.Image:
    """Full-bleed rounded-squircle icon with delicate antique-brass rim."""
    ss = size * 2
    src = Image.open(SRC).convert("RGBA")
    cropped = crop_portrait_square(src, zoom=1.08, y_bias=0.06)
    art = cropped.resize((ss, ss), Image.Resampling.LANCZOS)
    # Tiny crispness boost so eyes & hairpin shine at small taskbar sizes
    art = ImageEnhance.Sharpness(art).enhance(1.12)

    canvas = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    margin = int(ss * 0.025)
    radius = int(ss * 0.215)

    clip_mask = Image.new("L", (ss, ss), 0)
    draw_mask = ImageDraw.Draw(clip_mask)
    draw_mask.rounded_rectangle(
        [margin, margin, ss - margin - 1, ss - margin - 1],
        radius=radius,
        fill=255,
    )
    canvas.paste(art, (0, 0), clip_mask)

    # Subtle antique-brass hairline rim (#C6A468) so icon separates cleanly on light & dark taskbars
    rim = ImageDraw.Draw(canvas)
    stroke_w = max(2, int(ss * 0.014))
    rim.rounded_rectangle(
        [
            margin + stroke_w // 2,
            margin + stroke_w // 2,
            ss - margin - stroke_w // 2 - 1,
            ss - margin - stroke_w // 2 - 1,
        ],
        radius=max(4, radius - stroke_w // 2),
        outline=(198, 164, 104, 210),
        width=stroke_w,
    )

    return canvas.resize((size, size), Image.Resampling.LANCZOS)


def make_fullbleed_square(size: int) -> Image.Image:
    """Full-bleed square for iOS AppIcon (1024x1024) & Android Adaptive Icon foreground."""
    src = Image.open(SRC).convert("RGB")
    cropped = crop_portrait_square(src, zoom=1.0, y_bias=0.0)
    out = cropped.resize((size, size), Image.Resampling.LANCZOS)
    return ImageEnhance.Sharpness(out).enhance(1.08)


def make_macos_dock_icon(size: int = 1024) -> Image.Image:
    """Apple HIG Big Sur+ squircle with ~10% transparent bezel & soft Dock shadow."""
    ss = size
    src = Image.open(SRC).convert("RGBA")
    cropped = crop_portrait_square(src, zoom=1.08, y_bias=0.06)

    margin = int(round(ss * 0.097))
    inner = ss - margin * 2
    radius = int(round(inner * 0.2237))

    art = cropped.resize((inner, inner), Image.Resampling.LANCZOS)
    art = ImageEnhance.Sharpness(art).enhance(1.10)

    # Soft Apple Dock drop shadow behind the squircle
    shadow_mask = Image.new("L", (ss, ss), 0)
    sdraw = ImageDraw.Draw(shadow_mask)
    sdraw.rounded_rectangle(
        [margin, margin + int(ss * 0.014), ss - margin - 1, ss - margin - 1 + int(ss * 0.014)],
        radius=radius,
        fill=95,
    )
    shadow_mask = shadow_mask.filter(ImageFilter.GaussianBlur(radius=ss * 0.022))
    canvas = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    shadow_layer = Image.new("RGBA", (ss, ss), (8, 14, 10, 255))
    canvas.paste(shadow_layer, (0, 0), shadow_mask)

    clip_mask = Image.new("L", (inner, inner), 0)
    ImageDraw.Draw(clip_mask).rounded_rectangle(
        [0, 0, inner - 1, inner - 1],
        radius=radius,
        fill=255,
    )
    tile = Image.new("RGBA", (inner, inner), (0, 0, 0, 0))
    tile.paste(art, (0, 0), clip_mask)

    rim = ImageDraw.Draw(tile)
    stroke_w = max(3, int(round(inner * 0.013)))
    rim.rounded_rectangle(
        [stroke_w // 2, stroke_w // 2, inner - stroke_w // 2 - 1, inner - stroke_w // 2 - 1],
        radius=max(6, radius - stroke_w // 2),
        outline=(198, 164, 104, 215),
        width=stroke_w,
    )

    canvas.alpha_composite(tile, (margin, margin))
    return canvas


def write_icns(mac_icon_1024: Image.Image, out_path: Path) -> None:
    """Writes a standard Apple .icns bundle containing PNG blocks for macOS."""
    entries: list[tuple[bytes, int]] = [
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic09", 512),
        (b"ic10", 1024),
        (b"ic12", 128),
        (b"ic13", 512),
        (b"ic14", 1024),
    ]
    chunks: list[bytes] = []
    for ostype, px in entries:
        img = mac_icon_1024 if px == mac_icon_1024.size[0] else mac_icon_1024.resize((px, px), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="PNG", optimize=True)
        payload = buf.getvalue()
        chunks.append(ostype + struct.pack(">I", 8 + len(payload)) + payload)

    body = b"".join(chunks)
    out_path.write_bytes(b"icns" + struct.pack(">I", 8 + len(body)) + body)


def main() -> None:
    if not SRC.exists():
        raise SystemExit(f"Missing logo source: {SRC}")

    icon_512 = make_desktop_badge(512)
    icon_512.save(OUT_PNG, format="PNG", optimize=True)

    mac_1024 = make_macos_dock_icon(1024)
    mac_1024.save(OUT_MAC_PNG, format="PNG", optimize=True)
    write_icns(mac_1024, OUT_ICNS)

    fullbleed_1024 = make_fullbleed_square(1024)
    fullbleed_1024.save(OUT_FULLBLEED, format="PNG", optimize=True)

    icon_256 = make_desktop_badge(256)
    OUT_FAV.parent.mkdir(parents=True, exist_ok=True)
    icon_256.save(OUT_FAV, format="PNG", optimize=True)

    # Multi-size ICO for Windows Explorer, Taskbar, Alt+Tab & Start Menu
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    icon_512.save(OUT_ICO, format="ICO", sizes=ico_sizes)
    print(
        f"[icon] built {OUT_PNG} ({OUT_PNG.stat().st_size} B), "
        f"{OUT_ICNS} ({OUT_ICNS.stat().st_size} B), "
        f"{OUT_FULLBLEED} ({OUT_FULLBLEED.stat().st_size} B), "
        f"{OUT_ICO} ({OUT_ICO.stat().st_size} B), {OUT_FAV}"
    )


if __name__ == "__main__":
    main()
