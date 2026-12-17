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

本压缩包仅包含干净的完整项目源码、自动化测试、构建脚本、设计文档与只读原稿（默认故事基线 v26.5），
不含任何 Windows .exe、Android .apk 构建产物，也不含任何个人存档、API Key 或签名私钥库，可放心归档或分享。

已自动排除：
- node_modules/、frontend/release/、frontend/dist/、frontend/dist-android/、frontend/dist-electron/
- frontend/android/、frontend/.local-data/、frontend/.android-release/
- .env.builtin.local、builtin-model.local.json、keystore.properties、*.jks、*.keystore、*.exe、*.apk、*.zip、*.sqlite、*.db
"""

README_TEXT = f"""《哀鸿 · 雪落无声》v{APP_VERSION} 完整发布与源码包（开发者归档）
==================================================

本压缩包包含 v{APP_VERSION} 的 Windows 与 Android 产物及完整项目源码（当前默认故事基线 v26.5）。
注意：源码目录含完整只读原稿与主持用图，仅供开发归档或协作者使用，请勿作为无剧透玩家包分享；
安装包的洁净/私测模式以对应构建记录（.release-provenance.json）及验包结果为准。

目录结构说明
--------------------------------------------------
1. 01_PC桌面版_双击即玩/
   - 雪落无声_{APP_VERSION}_绿色便携版.exe（单文件独立运行，无需安装 Node/Python）
   - 内含 v26.5 本地引擎、全套立绘差分、背景、CG 与配乐。

2. 02_安卓端_直接安装APK/
   - 雪落无声_{APP_VERSION}_Android_release.apk（正式 Release 签名 `CN=XueLuoWuSheng`）
   - 雪落无声_{APP_VERSION}_Android_debug.apk（Debug 签名，用于老 Debug 玩家无缝覆盖升级并保留本地存档）
   - 另附 android-engine.mjs 与安卓构建文档供日后二次编译使用。

3. 03_完整项目源码与原稿/
   - 完整项目仓库（含 packages/、frontend/、tests/、scripts/、docs/、
     哀鸿·雪落无声_v26.5/、哀鸿·雪落无声_v25.1/、哀鸿·雪落无声_v24.5/、哀鸿·雪落无声_v24.1/、v23.4/、v23.3/、v22.8/、v22.0/、v20.0/、v19.0/ 及核心文档）。
   - 已自动排除：node_modules/、frontend/release/、frontend/.local-data/、
     frontend/.android-release/、所有非示例 .env* 文件、builtin-model.local.json、
     runtime-preset.*、.github/、.codex-attachments/ 和构建副产物。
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
    "哀鸿·雪落无声_v26.5",
    "哀鸿·雪落无声_v25.1",
    "哀鸿·雪落无声_v24.5",
    "哀鸿·雪落无声_v24.1",
    "哀鸿·雪落无声_v23.4",
    "哀鸿·雪落无声_v23.3",
    "哀鸿·雪落无声_v22.8",
    "哀鸿·雪落无声_v22.0",
    "哀鸿·雪落无声_v20.0",
    "哀鸿·雪落无声_v19.0",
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
    ".env",
    ".env.builtin.local",
    "builtin-model.local.json",
    "runtime-preset.bin",
    "runtime-preset.dat",
    "keystore.properties",
}
ALLOWED_ENV_TEMPLATES = {
    ".env.example",
    ".env.sample",
    ".env.template",
    ".env.builtin.example",
}


def is_excluded_file(fname: str) -> bool:
    low = fname.lower()
    if low in SOURCE_EXCLUDED_FILES:
        return True
    if (low == ".env" or low.startswith(".env.")) and low not in ALLOWED_ENV_TEMPLATES:
        return True
    if low.startswith("secrets") and low.endswith(".json"):
        return True
    return low.endswith(
        (".jks", ".keystore", ".pem", ".key", ".p12", ".pfx", ".exe", ".apk", ".ipa", ".dmg", ".zip", ".sqlite", ".db")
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


def require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def main():
    portable_exe = FRONTEND / "release" / f"雪落无声_{APP_VERSION}_绿色便携版.exe"
    android_release_apk = FRONTEND / "release" / f"雪落无声_{APP_VERSION}_Android_release.apk"
    android_debug_apk = FRONTEND / "release" / f"雪落无声_{APP_VERSION}_Android_debug.apk"
    android_engine = FRONTEND / "dist-android" / "android-engine.mjs"
    dist_dir = FRONTEND / "dist"
    icon_png = FRONTEND / "electron" / "icon.png"

    require(portable_exe.exists(), f"Missing {portable_exe}")
    require(android_release_apk.exists(), f"Missing {android_release_apk}")
    require(android_debug_apk.exists(), f"Missing {android_debug_apk}")
    require(android_engine.exists(), f"Missing {android_engine}")
    require(dist_dir.exists(), f"Missing {dist_dir}")

    pid = os.getpid()
    out_zip_tmp = OUT_ZIP.with_name(f"{OUT_ZIP.name}.{pid}.tmp")
    pure_zip_tmp = PURE_SOURCE_ZIP.with_name(f"{PURE_SOURCE_ZIP.name}.{pid}.tmp")
    for tmp in (out_zip_tmp, pure_zip_tmp):
        if tmp.exists():
            tmp.unlink()

    stats = {"pc": 0, "android": 0, "source": 0}

    with zipfile.ZipFile(out_zip_tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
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

    with zipfile.ZipFile(out_zip_tmp, "r") as zf:
        bad = zf.testzip()
        require(bad is None, f"Corrupt entry in zip: {bad}")
        names = zf.namelist()
        leaks = []
        for name in names:
            parts = name.lower().split("/")
            fname = parts[-1]
            if SOURCE_EXCLUDED_DIRS.intersection(parts[:-1]) or fname in SOURCE_EXCLUDED_FILES or (
                (fname == ".env" or fname.startswith(".env.")) and fname not in ALLOWED_ENV_TEMPLATES
            ):
                leaks.append(name)
            elif parts[0] == "03_完整项目源码与原稿" and (
                is_excluded_file(fname) or (parts[1] == "frontend" and FRONTEND_EXCLUDED_DIRS.intersection(parts[2:-1]))
            ):
                leaks.append(name)
        require(not leaks, f"Hygiene leak in zip: {leaks}")

    # 4. Pure clean source-only ZIP (ZERO binaries .exe/.apk, ZERO keys/keystores/personal saves)
    pure_count = 0
    with zipfile.ZipFile(pure_zip_tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as pzf:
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

    with zipfile.ZipFile(pure_zip_tmp, "r") as pzf:
        bad_pure = pzf.testzip()
        require(bad_pure is None, f"Corrupt entry in pure source zip: {bad_pure}")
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
        require(not pure_leaks, f"Hygiene leak in pure source zip: {pure_leaks}")

    # Replace both archives only after both temporary zips pass full integrity & hygiene checks.
    os.replace(out_zip_tmp, OUT_ZIP)
    os.replace(pure_zip_tmp, PURE_SOURCE_ZIP)

    size_mb = OUT_ZIP.stat().st_size / (1024 * 1024)
    print(f"CREATED: {OUT_ZIP}")
    print(f"SIZE: {size_mb:.2f} MB ({OUT_ZIP.stat().st_size} bytes)")
    print(f"ENTRIES: total={len(names)} (pc={stats['pc']}, android={stats['android']}, source={stats['source']})")
    print("INTEGRITY_TESTZIP: OK (0 corrupt files, 0 leaks in 03_完整项目源码与原稿/)")

    pure_mb = PURE_SOURCE_ZIP.stat().st_size / (1024 * 1024)
    print(f"CREATED_PURE_SOURCE: {PURE_SOURCE_ZIP}")
    print(f"PURE_SOURCE_SIZE: {pure_mb:.2f} MB ({PURE_SOURCE_ZIP.stat().st_size} bytes)")
    print(f"PURE_SOURCE_ENTRIES: total={len(pure_names)} (files={pure_count})")
    print("PURE_SOURCE_INTEGRITY: OK (0 corrupt files, 0 binaries, 0 leaks)")


if __name__ == "__main__":
    main()
