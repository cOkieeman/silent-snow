"""Generate Android legacy + full-bleed adaptive launcher mipmap icons for 《哀鸿 · 雪落无声》."""
from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw

FRONTEND_ROOT = Path(__file__).resolve().parent.parent
SRC_BADGE = FRONTEND_ROOT / "electron" / "icon.png"
SRC_FULLBLEED = FRONTEND_ROOT / "electron" / "icon-fullbleed.png"
RES_DIR = FRONTEND_ROOT / "android" / "app" / "src" / "main" / "res"

LEGACY_SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

FOREGROUND_SIZES = {
    "mipmap-mdpi": 108,
    "mipmap-hdpi": 162,
    "mipmap-xhdpi": 216,
    "mipmap-xxhdpi": 324,
    "mipmap-xxxhdpi": 432,
}


def make_round_icon(fullbleed: Image.Image, size: int) -> Image.Image:
    ss = size * 2
    img = fullbleed.resize((ss, ss), Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", (ss, ss), 0)
    draw = ImageDraw.Draw(mask)
    draw.ellipse([2, 2, ss - 3, ss - 3], fill=255)
    out = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    if not SRC_BADGE.exists() or not RES_DIR.exists():
        print("[stage-android-icons] Skipped (missing icon or android res dir).")
        return

    fullbleed_path = SRC_FULLBLEED if SRC_FULLBLEED.exists() else SRC_BADGE
    with Image.open(SRC_BADGE).convert("RGBA") as badge, Image.open(fullbleed_path).convert("RGBA") as fullbleed:
        # 1. Legacy squircle & round launcher icons
        for folder, size in LEGACY_SIZES.items():
            out_dir = RES_DIR / folder
            out_dir.mkdir(parents=True, exist_ok=True)
            badge.resize((size, size), Image.Resampling.LANCZOS).save(out_dir / "ic_launcher.png", "PNG")
            make_round_icon(fullbleed, size).save(out_dir / "ic_launcher_round.png", "PNG")

        # 2. Full-bleed Adaptive Icon foreground (fills 108dp canvas edge-to-edge so any OEM mask frames cleanly)
        for folder, canvas_size in FOREGROUND_SIZES.items():
            out_dir = RES_DIR / folder
            out_dir.mkdir(parents=True, exist_ok=True)
            fg = fullbleed.resize((canvas_size, canvas_size), Image.Resampling.LANCZOS)
            fg.save(out_dir / "ic_launcher_foreground.png", "PNG")

    # 3. Match adaptive icon background color to 《雪落无声》 Ink-Pine (#15231B)
    bg_xml = RES_DIR / "values" / "ic_launcher_background.xml"
    if bg_xml.parent.exists():
        bg_xml.write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            "<resources>\n"
            '    <color name="ic_launcher_background">#15231B</color>\n'
            "</resources>\n",
            encoding="utf-8",
        )

    print(
        f"[stage-android-icons] Generated all mipmap legacy & full-bleed adaptive icons "
        f"from {fullbleed_path.name}"
    )


if __name__ == "__main__":
    main()
