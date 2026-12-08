"""
Generates iOS/Safari-compatible AAC (.m4a) companion audio files for every .ogg
in `frontend/public/media/v0.1/audio/` so iOS WKWebView & macOS Safari play all
BGM, ambience, and SFX identically to Electron and Android.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

AUDIO_DIR = Path(__file__).resolve().parents[1] / "public" / "media" / "v0.1" / "audio"


def find_ffmpeg() -> str | None:
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def main() -> None:
    if not AUDIO_DIR.exists():
        raise SystemExit(f"Audio directory not found: {AUDIO_DIR}")

    ogg_files = sorted(AUDIO_DIR.glob("*.ogg"))
    missing_or_stale = [
        p
        for p in ogg_files
        if not p.with_suffix(".m4a").exists()
        or p.stat().st_mtime > p.with_suffix(".m4a").stat().st_mtime
    ]
    if not missing_or_stale:
        print(f"[audio-m4a] All {len(ogg_files)} .m4a companions are up to date.")
        return

    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        raise SystemExit(
            "[audio-m4a] ffmpeg not found (install ffmpeg or python imageio-ffmpeg)."
        )

    converted = 0
    for src in missing_or_stale:
        dst = src.with_suffix(".m4a")
        bitrate = "96k" if src.name.startswith("sfx_") else "128k"
        cmd = [
            ffmpeg,
            "-y",
            "-v",
            "error",
            "-i",
            str(src),
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            bitrate,
            "-ar",
            "44100",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            str(dst),
        ]
        subprocess.run(cmd, check=True)
        converted += 1
        print(f"[audio-m4a] {src.name} -> {dst.name} ({dst.stat().st_size} B)")

    print(f"[audio-m4a] Converted {converted} track(s).")


if __name__ == "__main__":
    main()
