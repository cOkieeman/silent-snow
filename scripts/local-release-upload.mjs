/**
 * Local client build + Private GitHub Release uploader for 《哀鸿·雪落无声》.
 *
 * Reuses `frontend/scripts/build-win-release.ps1` and `build-android-release.ps1`
 * so all local builds happen on your machine (consuming 0 GitHub Actions minutes)
 * and publishes artifacts to GitHub Releases.
 *
 * Safety defaults:
 * - `--clean` (default): sets `XUELUO_SKIP_BUILTIN=1` so no personal API keys from
 *   `frontend/.env.builtin.local` are bundled into uploaded installers.
 * - `--with-builtin`: opt-in only, and refuses to upload unless the GitHub repo is verified private.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(__dirname, "..");
const VALID_TARGETS = new Set(["win", "android-release", "android-debug"]);

function printHelp() {
  console.log(`Usage:
  node ./scripts/local-release-upload.mjs [options]

Options:
  --targets <list>     Comma-separated: win, android-release, android-debug (default: win,android-release)
  --clean              Build 0-key package without .env.builtin.local (default)
  --with-builtin       Include local .env.builtin.local profiles (requires PRIVATE GitHub repo)
  --tag <name>         Release tag (default: v<appVersion>-<storyVersion>, e.g. v0.8.8-v23.4)
  --title <text>       Release title (default: 《哀鸿·雪落无声》 v<appVersion> (<storyVersion>))
  --latest             Mark as Latest release instead of Pre-release
  --skip-build         Upload existing artifacts from frontend/release/ without rebuilding
  --no-upload          Build locally only; skip GitHub Release upload
  --dry-run            Print resolved versions, target artifacts, and commands without executing
  --repo-root <path>   Override repository root
  -h, --help           Show help
`);
}

function parseArgs(argv) {
  const opts = {
    targets: ["win", "android-release"],
    withBuiltin: false,
    tag: null,
    title: null,
    prerelease: true,
    skipBuild: false,
    noUpload: false,
    dryRun: false,
    repoRoot: defaultRepoRoot,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else if (arg === "--targets" && argv[i + 1]) {
      opts.targets = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--clean") {
      opts.withBuiltin = false;
    } else if (arg === "--with-builtin") {
      opts.withBuiltin = true;
    } else if (arg === "--tag" && argv[i + 1]) {
      opts.tag = argv[++i].trim();
    } else if (arg === "--title" && argv[i + 1]) {
      opts.title = argv[++i].trim();
    } else if (arg === "--latest") {
      opts.prerelease = false;
    } else if (arg === "--skip-build") {
      opts.skipBuild = true;
    } else if (arg === "--no-upload") {
      opts.noUpload = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--repo-root" && argv[i + 1]) {
      opts.repoRoot = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (opts.targets.length === 0) {
    throw new Error("At least one target is required (--targets win,android-release).");
  }
  for (const t of opts.targets) {
    if (!VALID_TARGETS.has(t)) {
      throw new Error(`Invalid target "${t}". Allowed: ${[...VALID_TARGETS].join(", ")}`);
    }
  }
  return opts;
}

function readVersions(repoRoot) {
  const pkgPath = path.join(repoRoot, "frontend", "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const appVersion = String(pkg.version || "").trim().replace("+", ".");
  if (!appVersion) throw new Error("Missing frontend/package.json version");

  const publicTs = fs.readFileSync(path.join(repoRoot, "packages", "contracts", "src", "public.ts"), "utf8");
  const m = /export const STORY_VERSION = "(v\d+\.\d+)";/.exec(publicTs);
  if (!m) throw new Error("Unable to locate STORY_VERSION in packages/contracts/src/public.ts");
  return { appVersion, storyVersion: m[1] };
}

function resolveArtifactPath(repoRoot, appVersion, target) {
  const releaseDir = path.join(repoRoot, "frontend", "release");
  if (target === "win") return path.join(releaseDir, `雪落无声_${appVersion}_绿色便携版.exe`);
  if (target === "android-release") return path.join(releaseDir, `雪落无声_${appVersion}_Android_release.apk`);
  return path.join(releaseDir, `雪落无声_${appVersion}_Android_debug.apk`);
}

function runInherited(cmd, args, cwd, extraEnv = {}) {
  execFileSync(cmd, args, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
  });
}

function runCapture(cmd, args, cwd) {
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function resolveGithubRepoInfo(repoRoot) {
  const remoteUrl = runCapture("git", ["remote", "get-url", "origin"], repoRoot);
  const m = /github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/i.exec(remoteUrl);
  if (!m) throw new Error(`Unsupported GitHub remote URL: ${remoteUrl}`);
  const slug = m[1];
  const raw = runCapture("gh", ["api", `repos/${slug}`], repoRoot);
  const meta = JSON.parse(raw);
  return {
    slug,
    isPrivate: Boolean(meta.private),
    visibility: meta.visibility || (meta.private ? "private" : "public"),
  };
}

function buildTarget(repoRoot, target, withBuiltin) {
  const psBase = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"];
  const envOverride = withBuiltin
    ? { XUELUO_INCLUDE_BUILTIN: "1", XUELUO_SKIP_BUILTIN: "0" }
    : { XUELUO_SKIP_BUILTIN: "1", XUELUO_INCLUDE_BUILTIN: "0" };
  const builtinArgs = withBuiltin ? ["-WithBuiltin"] : [];

  if (target === "win") {
    const script = path.join(repoRoot, "frontend", "scripts", "build-win-release.ps1");
    runInherited("powershell", [...psBase, script, ...builtinArgs], repoRoot, envOverride);
    return;
  }
  const buildType = target === "android-release" ? "release" : "debug";
  const script = path.join(repoRoot, "frontend", "scripts", "build-android-release.ps1");
  runInherited("powershell", [...psBase, script, "-BuildType", buildType, ...builtinArgs], repoRoot, envOverride);
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function apkContainsPrivatePreset(apkPath) {
  const buf = fs.readFileSync(apkPath);
  for (const marker of ["runtime-preset.dat", "runtime-preset.bin", "builtin-model.local.json"]) {
    if (buf.includes(Buffer.from(marker, "utf8"))) return marker;
  }
  return null;
}

function verifyArtifactProvenance(repoRoot, appVersion, artifactPath, expectedMode) {
  const provPath = path.join(repoRoot, "frontend", "release", ".release-provenance.json");
  if (!fs.existsSync(provPath)) {
    throw new Error(
      `Refusing upload without verified build provenance (${provPath}). Rebuild without --skip-build first.`
    );
  }
  const prov = JSON.parse(fs.readFileSync(provPath, "utf8").replace(/^\uFEFF/, ""));
  const fileName = path.basename(artifactPath);
  const entry = prov?.artifacts?.[fileName];
  if (!entry || typeof entry !== "object") {
    throw new Error(`No provenance record found for ${fileName}. Rebuild without --skip-build first.`);
  }
  const actualHash = sha256File(artifactPath);
  if (String(entry.sha256 || "").toLowerCase() !== actualHash) {
    throw new Error(`SHA-256 mismatch for ${fileName}: artifact changed after recorded build.`);
  }
  if (String(entry.version || "") !== appVersion) {
    throw new Error(`Provenance version mismatch for ${fileName}: expected ${appVersion}, got ${entry.version}.`);
  }
  if (expectedMode === "clean" && entry.mode !== "clean") {
    throw new Error(
      `Refusing clean upload of ${fileName}: recorded build mode is "${entry.mode}". Rebuild in clean mode without --skip-build.`
    );
  }
  if (expectedMode === "clean" && fileName.toLowerCase().endsWith(".apk")) {
    const leaked = apkContainsPrivatePreset(artifactPath);
    if (leaked) {
      throw new Error(`Refusing clean upload of ${fileName}: detected embedded private preset marker "${leaked}".`);
    }
  }
}

function uploadRelease(repoRoot, repoSlug, tag, title, prerelease, files, notes) {
  let exists = false;
  try {
    runCapture("gh", ["release", "view", tag, "--repo", repoSlug], repoRoot);
    exists = true;
  } catch {
    exists = false;
  }

  if (exists) {
    console.log(`[release] Tag ${tag} exists on ${repoSlug}; uploading with --clobber...`);
    runInherited("gh", ["release", "upload", tag, ...files, "--clobber", "--repo", repoSlug], repoRoot);
    return;
  }

  const args = ["release", "create", tag, ...files, "--repo", repoSlug, "--title", title, "--notes", notes];
  if (prerelease) args.push("--prerelease");
  console.log(`[release] Creating release ${tag} on ${repoSlug}...`);
  runInherited("gh", args, repoRoot);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { appVersion, storyVersion } = readVersions(opts.repoRoot);
  const tag = opts.tag || `v${appVersion}-${storyVersion}`;
  const title = opts.title || `《哀鸿·雪落无声》 v${appVersion}（剧本 ${storyVersion}）`;
  const artifacts = opts.targets.map((t) => ({ target: t, path: resolveArtifactPath(opts.repoRoot, appVersion, t) }));

  let repoInfo = null;
  if (!opts.noUpload) {
    repoInfo = resolveGithubRepoInfo(opts.repoRoot);
    if (opts.withBuiltin && !repoInfo.isPrivate) {
      throw new Error(
        `Refusing --with-builtin upload: repository ${repoInfo.slug} is ${repoInfo.visibility}, not private!`
      );
    }
  }

  console.log(
    JSON.stringify(
      {
        appVersion,
        storyVersion,
        mode: opts.withBuiltin ? "with-builtin (private-repo only)" : "clean (0 built-in keys)",
        tag,
        title,
        prerelease: opts.prerelease,
        uploadRepo: repoInfo ? `${repoInfo.slug} (${repoInfo.visibility})` : "(upload disabled)",
        artifacts: artifacts.map((a) => ({ ...a, exists: fs.existsSync(a.path) })),
      },
      null,
      2
    )
  );

  if (opts.dryRun) {
    console.log("[dry-run] No build or upload executed.");
    return;
  }

  if (!opts.skipBuild) {
    for (const target of opts.targets) {
      console.log(`\n[build] Starting target: ${target}...`);
      buildTarget(opts.repoRoot, target, opts.withBuiltin);
    }
  }

  const expectedMode = opts.withBuiltin ? "with-builtin" : "clean";
  for (const item of artifacts) {
    if (!fs.existsSync(item.path) || fs.statSync(item.path).size === 0) {
      throw new Error(`Expected artifact missing or empty: ${item.path}`);
    }
    verifyArtifactProvenance(opts.repoRoot, appVersion, item.path, expectedMode);
  }

  if (!opts.noUpload && repoInfo) {
    const modeNote = opts.withBuiltin
      ? "本地私库测试包（含内置体验线路配置，仅限协作者私库内部测试）"
      : "本地零密钥纯净包（0 内置密钥，请在客户端「小笺」填入自有 API Key）";
    const notes = [
      `- 应用版本：\`${appVersion}\``,
      `- 故事基线：\`${storyVersion}\``,
      `- 打包模式：${modeNote}`,
      `- 包含文件：${artifacts.map((a) => `\`${path.basename(a.path)}\``).join("、")}`,
      `- 图文使用教程：[docs/使用教程.md](https://github.com/${repoInfo.slug}/blob/main/docs/%E4%BD%BF%E7%94%A8%E6%95%99%E7%A8%8B.md) · [剧本版本档案](https://github.com/${repoInfo.slug}/blob/main/docs/story-releases/INDEX.md)`,
    ].join("\n");
    uploadRelease(
      opts.repoRoot,
      repoInfo.slug,
      tag,
      title,
      opts.prerelease,
      artifacts.map((a) => a.path),
      notes
    );
  }
}

main();
