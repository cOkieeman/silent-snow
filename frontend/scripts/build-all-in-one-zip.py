import json
import os
import zipfile
from pathlib import Path

WORKSPACE = Path(__file__).resolve().parents[2]
FRONTEND = WORKSPACE / "frontend"
APP_VERSION = json.loads((FRONTEND / "package.json").read_text(encoding="utf-8")).get("version", "0.6.0")
OUT_ZIP = WORKSPACE / f"雪落无声_v{APP_VERSION}_完整发布与源码包.zip"
PURE_SOURCE_ZIP = WORKSPACE / f"雪落无声_v{APP_VERSION}_纯源码包.zip"

PURE_SOURCE_README = f"""《哀鸿 · 雪落无声》v{APP_VERSION} 纯源码包（零密钥 · 不含 exe / apk）
==================================================

本压缩包仅包含干净的完整项目源码、自动化测试、构建脚本、设计文档与只读原稿（默认故事基线 v24.1），
不含任何 Windows .exe、Android .apk 构建产物，也不含任何个人存档、API Key 或签名私钥库，可放心归档或分享。

已自动排除：
- node_modules/、frontend/release/、frontend/dist/、frontend/dist-android/、frontend/dist-electron/
- frontend/android/、frontend/.local-data/、frontend/.android-release/
- .env.builtin.local、builtin-model.local.json、keystore.properties、*.jks、*.keystore、*.exe、*.apk、*.zip、*.sqlite、*.db
"""

README_TEXT = f"""《哀鸿 · 雪落无声》v{APP_VERSION} 完整发布与源码包
==================================================

本压缩包包含 v{APP_VERSION} 的 Windows 与 Android 产物及完整项目源码（当前默认故事基线 v24.1）。

目录结构说明
--------------------------------------------------
1. 01_PC桌面版_双击即玩/
   - 雪落无声_{APP_VERSION}_绿色便携版.exe（单文件独立运行，无需安装 Node/Python）
   - 内含 v24.1 本地引擎、全套立绘差分、背景、CG 与配乐。
   - 注意：本 exe 内含个人内置模型配置，仅限自用或发给信任的朋友，请勿公开上传网盘。

2. 02_安卓端_直接安装APK/
   - 雪落无声_{APP_VERSION}_Android_release.apk（永久正式 Release 签名 `CN=XueLuoWuSheng`，推荐新装及从 Release 版直接覆盖升级！）
   - 雪落无声_{APP_VERSION}_Android_debug.apk（Debug 签名，用于老 Debug 玩家无缝覆盖升级并保留本地存档！）
   - 另附 android-engine.mjs 与安卓构建文档供日后二次编译使用。
   - 注意：两份 apk 同样含个人内置模型配置，仅限自用或发给信任的朋友，请勿公开上传网盘。

3. 03_完整项目源码与原稿/
   - 100% 干净零密钥的完整项目仓库（含 packages/、frontend/、tests/、scripts/、docs/、
     哀鸿·雪落无声_v24.1/、哀鸿·雪落无声_v23.4/、哀鸿·雪落无声_v23.3/、哀鸿·雪落无声_v22.8/、哀鸿·雪落无声_v22.0/、哀鸿·雪落无声_v20.0/、PRODUCT.md、DESIGN.md、AGENTS.md、README.md、CHANGELOG.md 等）。
   - 已自动排除：node_modules/、frontend/release/、frontend/.local-data/（个人测试存档）、
     frontend/.android-release/（正式签名私钥库）、frontend/.env.builtin.local（明文密钥）、
     builtin-model.local.json、.github/、.codex-attachments/ 和构建副产物。
"""

SOURCE_TOP_FILES = [
    ".gitignore",
    "00_总任务书与使用说明.md",
    "AGENTS.md",
    "CHANGELOG.md",
    "DESIGN.md",
    "PRODUCT.md",
    "README.md",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "雪落无声_开发任务书_完整版_v1.0.md",
]

SOURCE_TOP_DIRS = [
    "docs",
    "packages",
    "scripts",
    "tests",
    "哀鸿·雪落无声_v24.1",
    "哀鸿·雪落无声_v23.4",
    "哀鸿·雪落无声_v23.3",
    "哀鸿·雪落无声_v22.8",
    "哀鸿·雪落无声_v22.0",
    "哀鸿·雪落无声_v20.0",
    "frontend",
]

FRONTEND_EXCLUDED_DIRS = {
    "node_modules",
    "release",
    ".local-data",
    ".writer-preview-data",
    ".android-release",
    "android",
    "ios",
    "dist",
    "dist-android",
    "dist-electron",
    ".vite",
}

SOURCE_EXCLUDED_DIRS = {"node_modules", ".git", ".github", "__pycache__", ".android-release", ".codex-attachments"}
SOURCE_EXCLUDED_FILES = {
    ".env.builtin.local",
    "builtin-model.local.json",
    "keystore.properties",
}


def is_excluded_file(fname: str) -> bool:
    low = fname.lower()
    return low in SOURCE_EXCLUDED_FILES or low.endswith(
        (".jks", ".keystore", ".exe", ".apk", ".ipa", ".dmg", ".zip", ".sqlite", ".db")
    )


def add_file(zf: zipfile.ZipFile, src: Path, arcname: str, compress_type=zipfile.ZIP_DEFLATED):
    zf.write(src, arcname, compress_type=compress_type)


def add_dir_filtered(zf: zipfile.ZipFile, src_dir: Path, arc_prefix: str, is_frontend: bool = False):
    count = 0
    for root, dirs, files in os.walk(src_dir):
        rel_root = Path(root).relative_to(src_dir)
        pruned = []
        for d in dirs:
            if d.lower() in SOURCE_EXCLUDED_DIRS:
                continue
            if is_frontend and (d in FRONTEND_EXCLUDED_DIRS):
                continue
            pruned.append(d)
        dirs[:] = sorted(pruned)

        for fname in sorted(files):
            if is_excluded_file(fname):
                continue
            full_path = Path(root) / fname
            rel_path = (rel_root / fname).as_posix() if str(rel_root) != "." else fname
            add_file(zf, full_path, f"{arc_prefix}/{rel_path}")
            count += 1
    return count


def main():
    if OUT_ZIP.exists():
        OUT_ZIP.unlink()
    if PURE_SOURCE_ZIP.exists():
        PURE_SOURCE_ZIP.unlink()

    portable_exe = FRONTEND / "release" / f"雪落无声_{APP_VERSION}_绿色便携版.exe"
    android_release_apk = FRONTEND / "release" / f"雪落无声_{APP_VERSION}_Android_release.apk"
    android_debug_apk = FRONTEND / "release" / f"雪落无声_{APP_VERSION}_Android_debug.apk"
    android_engine = FRONTEND / "dist-android" / "android-engine.mjs"
    dist_dir = FRONTEND / "dist"
    icon_png = FRONTEND / "electron" / "icon.png"

    assert portable_exe.exists(), f"Missing {portable_exe}"
    assert android_release_apk.exists(), f"Missing {android_release_apk}"
    assert android_debug_apk.exists(), f"Missing {android_debug_apk}"
    assert android_engine.exists(), f"Missing {android_engine}"
    assert dist_dir.exists(), f"Missing {dist_dir}"

    stats = {"pc": 0, "android": 0, "source": 0}

    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        zf.writestr("README_压缩包说明.txt", README_TEXT.encode("utf-8"))

        # 1. PC Desktop Portable EXE
        add_file(zf, portable_exe, f"01_PC桌面版_双击即玩/{portable_exe.name}", compress_type=zipfile.ZIP_STORED)
        stats["pc"] += 1

        # 2. Android Installable APKs (Release + Debug) + Engine & Guides
        add_file(zf, android_release_apk, f"02_安卓端_直接安装APK/{android_release_apk.name}", compress_type=zipfile.ZIP_STORED)
        add_file(zf, android_debug_apk, f"02_安卓端_直接安装APK/{android_debug_apk.name}", compress_type=zipfile.ZIP_STORED)
        add_file(zf, android_engine, "02_安卓端_直接安装APK/android-engine.mjs")
        stats["android"] += 3

        for guide in ["ANDROID_APK_BUILD_GUIDE.md", "BUILD_AND_RELEASE_GUIDE.md"]:
            gp = WORKSPACE / "docs" / "handoff" / guide
            if gp.exists():
                add_file(zf, gp, f"02_安卓端_直接安装APK/{guide}")
                stats["android"] += 1

        if icon_png.exists():
            add_file(zf, icon_png, "02_安卓端_直接安装APK/android-launcher-icon-512.png")
            stats["android"] += 1

        # 3. Clean full project source & original manuscript (ZERO personal saves / ZERO plaintext secrets / ZERO keystores)
        for fname in SOURCE_TOP_FILES:
            fp = WORKSPACE / fname
            if fp.exists():
                add_file(zf, fp, f"03_完整项目源码与原稿/{fname}")
                stats["source"] += 1

        for dname in SOURCE_TOP_DIRS:
            dp = WORKSPACE / dname
            if dp.exists():
                stats["source"] += add_dir_filtered(
                    zf, dp, f"03_完整项目源码与原稿/{dname}", is_frontend=(dname == "frontend")
                )

    with zipfile.ZipFile(OUT_ZIP, "r") as zf:
        bad = zf.testzip()
        assert bad is None, f"Corrupt entry in zip: {bad}"
        names = zf.namelist()
        leaks = []
        for name in names:
            parts = name.lower().split("/")
            if SOURCE_EXCLUDED_DIRS.intersection(parts[:-1]) or parts[-1] in SOURCE_EXCLUDED_FILES:
                leaks.append(name)
            elif parts[0] == "03_完整项目源码与原稿" and (
                is_excluded_file(parts[-1]) or (parts[1] == "frontend" and FRONTEND_EXCLUDED_DIRS.intersection(parts[2:-1]))
            ):
                leaks.append(name)
        assert not leaks, f"Hygiene leak in zip: {leaks}"

    size_mb = OUT_ZIP.stat().st_size / (1024 * 1024)
    print(f"CREATED: {OUT_ZIP}")
    print(f"SIZE: {size_mb:.2f} MB ({OUT_ZIP.stat().st_size} bytes)")
    print(f"ENTRIES: total={len(names)} (pc={stats['pc']}, android={stats['android']}, source={stats['source']})")
    print("INTEGRITY_TESTZIP: OK (0 corrupt files, 0 leaks in 03_完整项目源码与原稿/)")

    # 4. Pure clean source-only ZIP (ZERO binaries .exe/.apk, ZERO keys/keystores/personal saves)
    pure_count = 0
    with zipfile.ZipFile(PURE_SOURCE_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as pzf:
        pzf.writestr("README_纯源码包说明.txt", PURE_SOURCE_README.encode("utf-8"))
        for fname in SOURCE_TOP_FILES:
            fp = WORKSPACE / fname
            if fp.exists():
                add_file(pzf, fp, fname)
                pure_count += 1
        for dname in SOURCE_TOP_DIRS:
            dp = WORKSPACE / dname
            if dp.exists():
                pure_count += add_dir_filtered(
                    pzf, dp, dname, is_frontend=(dname == "frontend")
                )

    with zipfile.ZipFile(PURE_SOURCE_ZIP, "r") as pzf:
        bad_pure = pzf.testzip()
        assert bad_pure is None, f"Corrupt entry in pure source zip: {bad_pure}"
        pure_names = pzf.namelist()
        pure_leaks = []
        for name in pure_names:
            parts = name.lower().split("/")
            if (
                SOURCE_EXCLUDED_DIRS.intersection(parts[:-1])
                or is_excluded_file(parts[-1])
                or (parts[0] == "frontend" and FRONTEND_EXCLUDED_DIRS.intersection(parts[1:-1]))
            ):
                pure_leaks.append(name)
        assert not pure_leaks, f"Hygiene leak in pure source zip: {pure_leaks}"

    pure_mb = PURE_SOURCE_ZIP.stat().st_size / (1024 * 1024)
    print(f"CREATED_PURE_SOURCE: {PURE_SOURCE_ZIP}")
    print(f"PURE_SOURCE_SIZE: {pure_mb:.2f} MB ({PURE_SOURCE_ZIP.stat().st_size} bytes)")
    print(f"PURE_SOURCE_ENTRIES: total={len(pure_names)} (files={pure_count})")
    print("PURE_SOURCE_INTEGRITY: OK (0 corrupt files, 0 binaries, 0 leaks)")


if __name__ == "__main__":
    main()
