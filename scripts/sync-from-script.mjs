/**
 * Deterministic `script` branch / `.zip` patrol, validation, diff diagnostic,
 * and versioned baseline upgrade scaffold for 《哀鸿·雪落无声》.
 *
 * Rules:
 * - Never merges the orphan `script` branch directly into `main`.
 * - Never modifies the active read-only `哀鸿·雪落无声_<version>/` baseline in place; historical scripts are archived on `script` (`script-v*`).
 * - Preserves exact bytes when copying from git blobs or local packages.
 * - Every `apply` creates (or requires) a dedicated `story-sync/<YYYYMMDD>-<version>` branch
 *   and increments story baseline + SQLite migration deterministically.
 */
import crypto from "node:crypto";
import { validateWorldbook } from "./validate-worldbook.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(__dirname, "..");

const REQUIRED_SCRIPT_FILES = [
  "00_开团与主持手册.md",
  "01_人物.md",
  "02_原作文本.md",
  "03_编剧补充规则.md",
  "04_原文世界书.json",
  "CG/01.png",
  "CG/02.png",
  "CG/03.png",
  "CG/04.png",
  "CG/05.png",
  "CG/06.png",
  "CG/07.png",
];

const INVENTORY_FILES = [
  "00_开团与主持手册.md",
  "01_人物.md",
  "02_原作文本.md",
  "CG/01.png",
  "CG/02.png",
  "CG/03.png",
  "CG/04.png",
  "CG/05.png",
  "CG/06.png",
  "CG/07.png",
];

const LOAD_MANIFEST = "索引/装载.json";
const EVENT_INDEX = "索引/按事件查阅.md";
const MODULE_DIRS = ["常驻", "详本", "简本", "后日谈"];
const moduleBook = rel => MODULE_DIRS.some(folder => rel.startsWith(folder + "/")) && rel.endsWith(".md");
const isModular = dir => fs.existsSync(path.join(dir, LOAD_MANIFEST));
const readUtf8 = file => fs.readFileSync(file, "utf8").replace(/^\uFEFF/u, "");

// The release hash is order-sensitive. Keep the three root books first,
// ordinal order within each module directory, and the seven CGs last.
function inventoryFiles(dir) {
  if (!isModular(dir)) return INVENTORY_FILES;
  const all = listAllRelativeFiles(dir);
  const books = all.filter(moduleBook);
  const cgs = all.filter(rel => /^CG\/\d{2}\.png$/u.test(rel)).sort();
  return [
    ...INVENTORY_FILES.slice(0, 3), LOAD_MANIFEST,
    ...MODULE_DIRS.flatMap(folder => books.filter(rel => rel.startsWith(folder + "/"))),
    EVENT_INDEX, ...(cgs.length ? cgs : INVENTORY_FILES.slice(3)),
  ];
}

function inventoryOf(dir) {
  return inventoryFiles(dir).map(rel => {
    const buf = fs.readFileSync(path.join(dir, rel));
    return { path: rel, size: buf.length, sha256: sha256Buffer(buf) };
  });
}

// 00 retains compatibility links for some old anchors. Only the actual
// chapter in its own book satisfies a runtime lookup.
const MODULAR_TARGETS = {
  "00_开团与主持手册.md": ["fixed-intro", "schedule"],
  "常驻/1_主持与判定.md": ["npc-evidence", "2.2 一颗骰子，两种结果", "0.3 车卡"],
  "常驻/2_世界与人物.md": ["4.1 方知宥"],
  "常驻/3_城内外.md": ["temple-night", "水关与城门人情"],
  "常驻/4_春杏捎话.md": ["gate-visits", "theatre-14", "medicine-visit", "next-meeting"],
  "常驻/5_王府.md": ["palace-house", "palace-visit", "palace-prince", "palace-chase", "meeting-plan"],
  "常驻/6_离京与结局.md": ["banquet-departure", "6.2 人物意愿与外部可行性", "endings"],
  "常驻/7_存档与插图.md": ["cg", "log"],
  "详本/10.md": ["gate-opening", "第一段 队伍里", "第三段 偷听教学", "gate-wine", "first-sleep"],
  "详本/11.md": ["face-eleven", "5.3a 二月十一 那一眼"],
  "详本/12.md": ["fan-12", "十二日下午遇见顾福"],
  "详本/14.md": ["ritual", "theatre-show", "火德观与二月十三或十四的法事"],
  "详本/赴宴前.md": ["banquet-wine-kitchen", "palace-days"],
  "详本/15.md": ["banquet-15", "banquet-player", "dance-15", "banquet-gaze", "banquet-wine-aftermath", "banquet-exit", "banquet-ice", "banquet-breakout"],
  "详本/16.md": ["butterfly-night"],
  "详本/离席以后.md": ["banquet-after"],
  "后日谈/二周目.md": ["he-again"],
  "后日谈/PE.md": ["pe-yangzhou", "banquet-pe-epilogue"],
  [EVENT_INDEX]: ["by-event"],
};

const REQUIRED_MANUAL_TARGETS = [
  "fixed-intro",
  "gate-opening",
  "第一段 队伍里",
  "第三段 偷听教学",
  "2.2 一颗骰子，两种结果",
  "0.3 车卡",
  "4.1 方知宥",
  "6.2 人物意愿与外部可行性",
  "temple-night",
  "fan-12",
  "theatre-14",
  "banquet-15",
  "dance-15",
  "cg",
];

const REQUIRED_CHARACTER_TARGETS = [
  "reflection",
  "ref-r0",
  "ref-r05",
  "ref-r1",
  "ref-r2",
  "ref-r3",
  "ref-r4",
  "ref-r41",
  "ref-r42",
  "ref-r6",
  "ref-r7",
  "ref-continuity",
  "ref-vitality",
  "ref-reconcile",
  "三、气口：在哪里把这一轮交给玩家",
];

const VALID_STAGE_IDS = new Set([
  "W01_FIRST_NIGHT",
  "W02_POX_TEMPLE_DAY11",
  "W03_POX_TEMPLE_DAY12_TALK",
  "W04_HUODE_OLD_LIN",
  "W05_CITY_SHOP_INVESTIGATION",
  "W06_DAY15_BANQUET",
  "W07_COURTYARD_DAILY",
  "W08_COURTYARD_WALL_SACHET",
  "W09_INQUIRY_TIGHTENED",
  "W10_DEPARTURE_FERRY_FATE",
  "W11_RECONCILIATION",
]);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PROTECTED_BRANCHES = new Set(["main", "feat/mac-ios", "script"]);

function runCommand(cmd, args, cwd, allowFail = false) {
  try {
    return {
      ok: true,
      stdout: execFileSync(cmd, args, {
        cwd,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    };
  } catch (err) {
    if (allowFail) {
      return {
        ok: false,
        stdout: err.stdout ? String(err.stdout) : "",
        stderr: err.stderr ? String(err.stderr) : err.message,
      };
    }
    const stderr = err.stderr ? String(err.stderr).trim() : err.message;
    throw new Error(`Command failed (${cmd} ${args.join(" ")}): ${stderr}`);
  }
}

function runCommandBytes(cmd, args, cwd) {
  return execFileSync(cmd, args, {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function printHelp() {
  console.log(`Usage:
  node ./scripts/sync-from-script.mjs patrol [options]
  node ./scripts/sync-from-script.mjs validate [options]
  node ./scripts/sync-from-script.mjs apply --source zip:<path> --next-version v24.5 [--changelog <path>] [options]
  node ./scripts/sync-from-script.mjs diff --from v24.1 --to v24.5 [--report-out <path>]

Options:
  --source <spec>              zip:<path>, dir:<path>, git:<ref>, origin/script, or pr:<number>
  --next-version <vXX.X>       Explicit next story version (default: auto-increment minor, e.g. v24.1 -> v24.2)
  --changelog <path>           Optional writer changelog (.md) to archive under docs/story-releases/<nextVersion>/
  --engine-only                Apply the baseline without writing any frontend files
  --from <vXX.X>               Base archived version for diff subcommand
  --to <vXX.X>                 Target archived version for diff subcommand
  --date <YYYYMMDD>            Date stamp for branch name & ledger (default: today's Asia/Shanghai YYYYMMDD)
  --create-branch              Create & checkout branch story-sync/<YYYYMMDD>-<nextVersion> before apply
  --allow-protected-branch     Allow apply on main / feat/mac-ios / script (not recommended)
  --allow-shrink               Allow 02_原作文本.md size shrink > 15% vs baseline
  --force                      Overwrite target 哀鸿·雪落无声_<nextVersion>/ if it already exists
  --no-fetch                   Skip git fetch origin script
  --report-out <path>          Write Markdown report to file
  --json                       Print JSON summary to stdout
  --repo-root <path>           Override repo root path (default: parent of scripts/)
`);
}

function parseArgs(argv) {
  const positional = [];
  const opts = {
    source: "origin/script",
    nextVersion: null,
    changelog: null,
    fromVersion: null,
    toVersion: null,
    date: null,
    createBranch: false,
    engineOnly: false,
    allowProtectedBranch: false,
    allowShrink: false,
    force: false,
    noFetch: false,
    reportOut: null,
    json: false,
    repoRoot: defaultRepoRoot,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else if (arg === "--source" && argv[i + 1]) {
      opts.source = argv[++i];
    } else if (arg === "--next-version" && argv[i + 1]) {
      opts.nextVersion = argv[++i];
    } else if (arg === "--changelog" && argv[i + 1]) {
      opts.changelog = argv[++i];
    } else if (arg === "--from" && argv[i + 1]) {
      opts.fromVersion = argv[++i];
    } else if (arg === "--to" && argv[i + 1]) {
      opts.toVersion = argv[++i];
    } else if (arg === "--date" && argv[i + 1]) {
      opts.date = argv[++i];
    } else if (arg === "--create-branch") {
      opts.createBranch = true;
    } else if (arg === "--engine-only") {
      opts.engineOnly = true;
    } else if (arg === "--allow-protected-branch") {
      opts.allowProtectedBranch = true;
    } else if (arg === "--allow-shrink") {
      opts.allowShrink = true;
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg === "--no-fetch") {
      opts.noFetch = true;
    } else if (arg === "--skip-worldbook") {
      // Backward-compatible no-op. The incoming 04 is always copied as supplied.
    } else if (arg === "--report-out" && argv[i + 1]) {
      opts.reportOut = argv[++i];
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--repo-root" && argv[i + 1]) {
      opts.repoRoot = path.resolve(argv[++i]);
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  const command = positional[0] || "patrol";
  if (!["patrol", "validate", "apply", "diff"].includes(command)) {
    throw new Error(`Unknown subcommand "${command}". Expected patrol, validate, apply, or diff.`);
  }
  return { command, opts };
}

function getDateStamp(explicitDate) {
  if (explicitDate) {
    if (!/^\d{8}$/.test(explicitDate)) throw new Error(`Invalid --date "${explicitDate}", expected YYYYMMDD.`);
    return explicitDate;
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.year}${byType.month}${byType.day}`;
}

function suggestNextVersion(currentVersion) {
  const m = /^v(\d+)\.(\d+)$/.exec(currentVersion);
  if (!m) throw new Error(`Cannot parse current story version "${currentVersion}". Pass --next-version explicitly.`);
  return `v${m[1]}.${Number(m[2]) + 1}`;
}

function slugUnderscore(version) {
  return version.replace(/\./g, "_");
}

function slugHyphen(version) {
  return version.replace(/\./g, "-");
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function computeManifestHash(entries) {
  return sha256Buffer(Buffer.from(JSON.stringify(entries.map((e) => [e.path, e.size, e.sha256])), "utf8"));
}

function detectCurrentState(repoRoot) {
  const publicTs = fs.readFileSync(path.join(repoRoot, "packages/contracts/src/public.ts"), "utf8");
  const versionMatch = /export const STORY_VERSION = "(v\d+\.\d+)";/.exec(publicTs);
  if (!versionMatch) throw new Error("Unable to locate STORY_VERSION in packages/contracts/src/public.ts");
  const currentVersion = versionMatch[1];

  const storageTs = fs.readFileSync(path.join(repoRoot, "packages/engine/src/storage/index.ts"), "utf8");
  const migMatch = /const latestMigration = (\d+);/.exec(storageTs);
  if (!migMatch) throw new Error("Unable to locate latestMigration in packages/engine/src/storage/index.ts");
  const latestMigration = Number(migMatch[1]);

  const manifestTs = fs.readFileSync(path.join(repoRoot, "packages/engine/src/retrieval/manifest.ts"), "utf8");
  const baselineDir = path.join(repoRoot, `哀鸿·雪落无声_${currentVersion}`);
  if (!fs.existsSync(baselineDir)) {
    throw new Error(`Current baseline story folder missing: ${baselineDir}`);
  }

  const baselineInventory = inventoryOf(baselineDir);
  const currentManifestHash = computeManifestHash(baselineInventory);

  return {
    currentVersion,
    latestMigration,
    baselineDir,
    baselineInventory,
    currentManifestHash,
    hasManifestHashInFile: manifestTs.includes(currentVersion),
  };
}

function indexMarkdownSections(text) {
  const sections = [];
  const open = [];
  let line = 0;
  let offset = 0;
  let anchor;
  for (const row of text.split("\n")) {
    line += 1;
    const heading = /^(#{1,6}) +(.+?)\r?$/.exec(row);
    const marker = /^<a id="([^"]+)"><\/a>\s*$/.exec(row);
    const anchoredLabel = anchor ? /^\*\*(.+?)\*\*(?:\s|$)/u.exec(row) : null;
    const title = heading?.[2] ?? anchoredLabel?.[1];
    if (marker) {
      anchor = marker[1];
    } else if (title) {
      const depth = heading ? heading[1].length : Math.min(6, (open.at(-1)?.depth ?? 0) + 1);
      while (open.length && open[open.length - 1].depth >= depth) {
        open.pop().end = offset;
      }
      const section = { title, depth, line, anchor, start: offset, end: text.length };
      anchor = undefined;
      sections.push(section);
      open.push(section);
    } else if (row.trim()) {
      anchor = undefined;
    }
    offset += row.length + 1;
  }
  return sections;
}

function extractQuotedGateOpening(manualText) {
  const parts = manualText.split(/### 第一段 队伍里\s*\r?\n/);
  if (parts.length < 2) return null;
  const sub = parts[1].split(/\r?\n### 第二段 前面两人说话/);
  if (sub.length < 2) return null;
  return sub[0]
    .split(/\r?\n/)
    .filter((row) => row.startsWith("> "))
    .map((row) => row.slice(2))
    .join("\n\n");
}

function findStoryRootInExtractedDir(rootDir) {
  if (fs.existsSync(path.join(rootDir, "00_开团与主持手册.md"))) {
    return rootDir;
  }
  const entries = fs.readdirSync(rootDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const dir of entries) {
    const candidate = path.join(rootDir, dir.name);
    if (fs.existsSync(path.join(candidate, "00_开团与主持手册.md"))) {
      return candidate;
    }
  }
  return rootDir;
}

function stageGitRefFiles(repoRoot, gitRef) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "xueluo-script-ref-"));
  const names = runCommandBytes("git", ["ls-tree", "-r", "-z", "--name-only", gitRef], repoRoot)
    .toString("utf8").split("\0").filter(Boolean);
  for (const rel of names) {
    if (!REQUIRED_SCRIPT_FILES.includes(rel) && !moduleBook(rel) &&
        ![LOAD_MANIFEST, EVENT_INDEX, "索引/装载.py"].includes(rel) && !/^王府图\/.+\.(?:png|html)$/u.test(rel)) continue;
    if (/[\\:]/u.test(rel) || rel.split("/").some(part => !part || part.startsWith(".") || part.trim() !== part)) {
      throw new Error("Invalid story path: " + rel);
    }
    const bytes = runCommandBytes("git", ["cat-file", "blob", `${gitRef}:${rel}`], repoRoot);
    const dst = path.join(tempRoot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, bytes);
  }
  const commitSha = runCommand("git", ["rev-parse", "--short", gitRef], repoRoot).stdout.trim();
  const commitSubject = runCommand("git", ["log", "-1", "--pretty=%s", gitRef], repoRoot).stdout.trim();
  return {
    dir: tempRoot,
    cleanup: () => fs.rmSync(tempRoot, { recursive: true, force: true }),
    meta: { kind: "git", ref: gitRef, sha: commitSha, subject: commitSubject },
  };
}

function resolveIncomingSource(repoRoot, sourceSpec, noFetch) {
  if (sourceSpec === "origin/script" || sourceSpec === "script") {
    if (!noFetch) {
      runCommand("git", ["fetch", "origin", "script"], repoRoot);
    }
    return stageGitRefFiles(repoRoot, "origin/script");
  }
  if (sourceSpec.startsWith("git:")) {
    const gitRef = sourceSpec.slice(4).trim();
    if (!gitRef) throw new Error("Empty git ref in --source");
    return stageGitRefFiles(repoRoot, gitRef);
  }
  if (sourceSpec.startsWith("pr:")) {
    const prNumber = sourceSpec.slice(3).trim();
    if (!/^\d+$/.test(prNumber)) throw new Error(`Invalid PR number in --source: ${sourceSpec}`);
    if (!noFetch) {
      runCommand("git", ["fetch", "origin", `pull/${prNumber}/head:refs/tmp/pr-${prNumber}`], repoRoot);
    }
    const staged = stageGitRefFiles(repoRoot, `refs/tmp/pr-${prNumber}`);
    staged.meta.prNumber = Number(prNumber);
    return staged;
  }
  if (sourceSpec.startsWith("zip:") || sourceSpec.toLowerCase().endsWith(".zip")) {
    const rawZip = sourceSpec.startsWith("zip:") ? sourceSpec.slice(4) : sourceSpec;
    const zipPath = path.resolve(repoRoot, rawZip);
    if (!fs.existsSync(zipPath)) throw new Error(`Zip file not found: ${zipPath}`);
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "xueluo-script-zip-"));
    const pyCheck = runCommand("python", ["-m", "zipfile", "-e", zipPath, tempRoot], repoRoot, true);
    if (!pyCheck.ok) {
      runCommand(
        "powershell",
        ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${tempRoot.replace(/'/g, "''")}' -Force`],
        repoRoot
      );
    }
    return {
      dir: findStoryRootInExtractedDir(tempRoot),
      cleanup: () => fs.rmSync(tempRoot, { recursive: true, force: true }),
      meta: { kind: "zip", path: zipPath },
    };
  }
  const dirPath = path.resolve(repoRoot, sourceSpec.startsWith("dir:") ? sourceSpec.slice(4) : sourceSpec);
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    throw new Error(`Directory not found: ${dirPath}`);
  }
  return {
    dir: findStoryRootInExtractedDir(dirPath),
    cleanup: () => {},
    meta: { kind: "dir", path: dirPath },
  };
}

function validateLoadManifest(dir, paths, errors) {
  if (!paths.has(LOAD_MANIFEST)) return;
  const fail = reason => errors.push(LOAD_MANIFEST + " " + reason);
  let doc;
  try {
    doc = JSON.parse(readUtf8(path.join(dir, LOAD_MANIFEST)));
  } catch {
    return fail("无法解析 JSON");
  }
  const object = value => value && typeof value === "object" && !Array.isArray(value);
  const fields = ["version", "entry", "encoding", "guide", "resident", "stages", "endings", "on_demand", "checks"];
  if (!object(doc) || Object.keys(doc).some(name => !fields.includes(name)) ||
      typeof doc.version !== "string" || !/^28\.\d+$/u.test(doc.version) ||
      doc.entry !== INVENTORY_FILES[0] || doc.encoding !== "utf-8" ||
      typeof doc.guide !== "string" || !doc.guide.trim()) {
    return fail("版本、入口、编码、说明或顶层字段错误");
  }
  const referenced = new Set();
  function checkList(label, files, accepts, min = 0) {
    if (!Array.isArray(files) || files.length < min) return fail(label + " 文件清单缺失或长度错误");
    if (new Set(files).size !== files.length) fail(label + " 文件重复");
    for (const file of files) {
      // Never resolve an untrusted manifest string. Only exact names from
      // the directory walk (no symlinks) can be referenced.
      if (!paths.has(file) || /[\\:%?#<>"|*\u0000-\u001f\u007f]/u.test(file) ||
          file.split("/").some(part => part.trim() !== part || part.endsWith(".")) || !accepts(file)) {
        fail(label + " 文件缺失或路径无效: " + JSON.stringify(file));
      } else referenced.add(file);
    }
  }
  const residentRoots = [INVENTORY_FILES[0], INVENTORY_FILES[1], "03_编剧补充规则.md"];
  checkList("resident", doc.resident, file => residentRoots.includes(file) || /^常驻\/.+\.md$/u.test(file));
  if (!Array.isArray(doc.resident) || doc.resident.length !== 10 || !residentRoots.every(file => doc.resident.includes(file))) {
    fail("resident 应含 00、01、03 及七份常驻分册");
  }
  const stages = [];
  for (let stage = 10; stage <= 16; stage++) {
    for (let closed = 9; closed < stage; closed++) stages.push(stage + "/" + closed);
  }
  const endings = ["未定", "BE", "NE", "无名", "HE", "PE"];
  for (const [name, keys, pattern] of [
    ["stages", stages, /^(详本|简本)\/.+\.md$/u],
    ["endings", endings, /^后日谈\/.+\.md$/u],
  ]) {
    const rows = doc[name];
    if (!object(rows) || Object.keys(rows).length !== keys.length) {
      fail(name + " 必须包含 " + keys.length + " 个合法键");
      continue;
    }
    for (const key of keys) checkList(name + "." + key, rows[key], file => pattern.test(file), name === "stages" ? 1 : 0);
  }
  if (!object(doc.checks) || Object.entries(doc.checks).some(([key, pair]) => !key || !stages.includes(pair))) {
    fail("checks 引用了非法组合");
  }
  checkList("on_demand", doc.on_demand, file => !moduleBook(file) && !residentRoots.includes(file));
  for (const file of paths) {
    if (moduleBook(file) && !referenced.has(file)) fail("未登记分册: " + file);
  }
}

function validateBookLinks(dir, paths, errors) {
  const anchors = new Map();
  const links = [];
  for (const rel of paths) {
    if (!rel.endsWith(".md")) continue;
    const text = readUtf8(path.join(dir, rel));
    const ids = new Set();
    for (const [, id] of text.matchAll(/^<a id="([^"]+)"><\/a>\s*$/gmu)) {
      if (ids.has(id)) errors.push(rel + " 锚点重复: " + id);
      ids.add(id);
    }
    anchors.set(rel, ids);
    if (rel === "02_原作文本.md") continue;
    for (const [, target] of text.matchAll(/\]\(([^)\n]+)\)/gu)) {
      if (!/^(?:https?:|mailto:)/iu.test(target)) links.push([rel, target]);
    }
  }
  for (const [rel, target] of links) {
    const [file, id] = target.split("#");
    const resolved = file ? path.posix.join(path.posix.dirname(rel), file) : rel;
    if (file.startsWith("/") || !paths.has(resolved) || (id && !anchors.get(resolved)?.has(id))) {
      errors.push(rel + " 引用失效: " + target);
    }
  }
}

function validateStoryDirectory(dir, baselineDir, allowShrink = false) {
  const errors = [];
  const warnings = [];
  const files = [];
  const paths = new Set(listAllRelativeFiles(dir));
  const modular = paths.has(LOAD_MANIFEST) || [...paths].some(moduleBook);
  const required = new Set(REQUIRED_SCRIPT_FILES);
  if (modular) {
    for (const file of [LOAD_MANIFEST, ...Object.keys(MODULAR_TARGETS), ...paths]) required.add(file);
    validateLoadManifest(dir, paths, errors);
    validateBookLinks(dir, paths, errors);
  }
  for (const rel of required) {
    const full = path.join(dir, rel);
    if (!paths.has(rel)) {
      errors.push(`缺少必需文件: ${rel}`);
      continue;
    }
    const bytes = fs.readFileSync(full);
    if (bytes.length === 0) {
      errors.push(`文件不能为空: ${rel}`);
      continue;
    }
    if (rel.endsWith(".png") && (bytes.length < 8 || Buffer.compare(bytes.subarray(0, 8), PNG_MAGIC) !== 0)) {
      errors.push(`PNG 文件头损坏: ${rel}`);
    }
    files.push({ path: rel, size: bytes.length, sha256: sha256Buffer(bytes) });
  }

  const checkBook = (rel, targets) => {
    const full = path.join(dir, rel);
    if (!paths.has(rel)) return;
    const text = readUtf8(full);
    const sections = indexMarkdownSections(text);
    for (const target of targets) {
      const hit = sections.find((s) => s.anchor === target || s.title === target);
      if (!hit) {
        errors.push(`${rel} 缺少运行锚点或标题: ${target}`);
        continue;
      }
      const body = text.slice(hit.start, hit.end);
      if (!/\n\s*\S/u.test(body)) errors.push(rel + " 章节正文为空: " + target);
      if (["fixed-intro", "gate-opening", "banquet-pe-epilogue", "he-again"].includes(target) && !/^>[ \t]*\S/mu.test(body)) {
        errors.push(rel + " 缺少逐字正文引用行: " + target);
      }
    }
  };

  if (modular) {
    for (const [rel, targets] of Object.entries(MODULAR_TARGETS)) checkBook(rel, targets);
    checkBook("01_人物.md", [...REQUIRED_CHARACTER_TARGETS, "ref-1649", "ref-r43", "ref-r44", "ref-r8",
      "ref-pe", "ref-pe-together", "lin", "ref-meet", "ref-butterfly"]);
  } else {
    checkBook("00_开团与主持手册.md", REQUIRED_MANUAL_TARGETS);
    checkBook("01_人物.md", REQUIRED_CHARACTER_TARGETS);
  }

  const baselineOrig = path.join(baselineDir, "02_原作文本.md");
  const incomingOrig = path.join(dir, "02_原作文本.md");
  if (fs.existsSync(baselineOrig) && paths.has("02_原作文本.md")) {
    const baseSize = fs.statSync(baselineOrig).size;
    const incSize = fs.statSync(incomingOrig).size;
    if (incSize < baseSize * 0.85) {
      const msg = `02_原作文本.md 体积缩水超过 15%（${baseSize} -> ${incSize} 字节），疑似截断`;
      if (allowShrink) warnings.push(msg);
      else errors.push(msg);
    }
  }

  const supPath = path.join(dir, "03_编剧补充规则.md");
  if (paths.has("03_编剧补充规则.md")) {
    const supText = readUtf8(supPath);
    for (const m of supText.matchAll(/^##[ \t]+\[stage:([A-Z0-9_]+)\]/gmu)) {
      if (!VALID_STAGE_IDS.has(m[1])) {
        warnings.push(`03_编剧补充规则.md 出现未登记阶段 ID: [stage:${m[1]}]（若属新阶段需同步扩展引擎）`);
      }
    }
    if (supText.length > 16000) {
      warnings.push(`03_编剧补充规则.md 总长 ${supText.length} 字符（建议控制在 16,000 字符内）`);
    }
  }

  const wbPath = path.join(dir, "04_原文世界书.json");
  if (paths.has("04_原文世界书.json")) {
    const report = validateWorldbook(readUtf8(wbPath));
    errors.push(...report.errors);
    warnings.push(...report.warnings);
  }

  return { ok: errors.length === 0, errors, warnings, files };
}

function diffBookSections(baseText, incText) {
  const baseSecs = indexMarkdownSections(baseText);
  const incSecs = indexMarkdownSections(incText);
  const byKey = (list) => new Map(list.map((s) => [s.anchor ? `anchor:${s.anchor}` : `title:${s.title}`, s]));
  const baseMap = byKey(baseSecs);
  const incMap = byKey(incSecs);

  const added = [];
  const removed = [];
  const modified = [];
  for (const [k, s] of incMap) {
    if (!baseMap.has(k)) added.push(s.anchor ? `${s.title} (#${s.anchor})` : s.title);
    else {
      const oldS = baseMap.get(k);
      const oldSlice = baseText.slice(oldS.start, oldS.end);
      const newSlice = incText.slice(s.start, s.end);
      if (oldSlice !== newSlice) modified.push(s.anchor ? `${s.title} (#${s.anchor})` : s.title);
    }
  }
  for (const [k, s] of baseMap) {
    if (!incMap.has(k)) removed.push(s.anchor ? `${s.title} (#${s.anchor})` : s.title);
  }
  return { added, removed, modified };
}

function normalizeLfBuffer(buf) {
  return Buffer.from(buf.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
}

function isTextFile(rel) {
  return /\.(md|txt|json|py|html)$/i.test(rel);
}

function inspectScriptDiff(incomingDir, baselineDir) {
  const fileDiffs = [];
  const beforePaths = new Set(listAllRelativeFiles(baselineDir));
  const afterPaths = new Set(listAllRelativeFiles(incomingDir));
  const tracked = beforePaths.has(LOAD_MANIFEST) || afterPaths.has(LOAD_MANIFEST)
    ? new Set([...beforePaths, ...afterPaths]) : REQUIRED_SCRIPT_FILES;
  for (const rel of tracked) {
    const baseFull = path.join(baselineDir, rel);
    const incFull = path.join(incomingDir, rel);
    const baseExists = beforePaths.has(rel);
    const incExists = afterPaths.has(rel);
    const baseBuf = baseExists ? fs.readFileSync(baseFull) : null;
    const incBuf = incExists ? fs.readFileSync(incFull) : null;
    const baseHash = baseBuf ? sha256Buffer(baseBuf) : null;
    const incHash = incBuf ? sha256Buffer(incBuf) : null;
    let status = !baseExists ? "added" : !incExists ? "removed" : baseHash === incHash ? "unchanged" : "changed";
    if (status === "changed" && isTextFile(rel) && baseBuf && incBuf) {
      if (sha256Buffer(normalizeLfBuffer(baseBuf)) === sha256Buffer(normalizeLfBuffer(incBuf))) {
        status = "line_ending_only";
      }
    }
    fileDiffs.push({
      path: rel,
      status,
      baseSize: baseBuf ? baseBuf.length : 0,
      newSize: incBuf ? incBuf.length : 0,
      baseSha256: baseHash,
      newSha256: incHash,
    });
  }

  const changedFiles = fileDiffs.filter((f) => f.status !== "unchanged" && f.status !== "line_ending_only");
  const lineEndingOnlyFiles = fileDiffs.filter((f) => f.status === "line_ending_only");
  const bookChanges = {};
  for (const { path: book, status } of changedFiles) {
    if (status !== "changed" || !book.endsWith(".md") || book === "02_原作文本.md") continue;
    const bt = readUtf8(path.join(baselineDir, book)).replace(/\r\n/g, "\n");
    const nt = readUtf8(path.join(incomingDir, book)).replace(/\r\n/g, "\n");
    if (bt !== nt) bookChanges[book] = diffBookSections(bt, nt);
  }

  const readOpening = (dir, paths) => {
    const book = paths.has(LOAD_MANIFEST) ? "详本/10.md" : INVENTORY_FILES[0];
    return paths.has(book) ? extractQuotedGateOpening(readUtf8(path.join(dir, book))) : null;
  };
  const gateOpeningChanged = readOpening(baselineDir, beforePaths) !== readOpening(incomingDir, afterPaths);

  let worldbookDelta = null;
  const wbChanged = changedFiles.some((f) => f.path === "04_原文世界书.json" && f.status === "changed");
  if (wbChanged) {
    try {
      const byId = dir => new Map(JSON.parse(readUtf8(path.join(dir, "04_原文世界书.json")))
        .entries.map(entry => [entry.id, entry]));
      const before = byId(baselineDir);
      const after = byId(incomingDir);
      const titles = [...new Set([...before.keys(), ...after.keys()])]
        .filter(id => !isDeepStrictEqual(before.get(id), after.get(id)))
        .map(id => (after.get(id) ?? before.get(id)).title);
      worldbookDelta = { oldCount: before.size, newCount: after.size, titles };
    } catch {
      worldbookDelta = { parseError: true };
    }
  }

  const cgChanged = changedFiles.some((f) => f.path.startsWith("CG/"));
  const originalChanged = changedFiles.some((f) => f.path === "02_原作文本.md");
  const ruleAttentionReasons = [];
  if (changedFiles.some(f => moduleBook(f.path) || f.path.startsWith("索引/"))) {
    ruleAttentionReasons.push("分册或索引有改动，需核查章节引用与 28 种日期组合、6 种结局的装载结果。");
  }
  if (worldbookDelta && !worldbookDelta.parseError) {
    const { oldCount, newCount, titles } = worldbookDelta;
    const details = titles.length ? "请核对「" + titles.join("」「") + "」" : "请核对词条顺序及文件格式";
    const count = oldCount === newCount ? `仍为 ${newCount} 条` : `由 ${oldCount} 条变为 ${newCount} 条`;
    ruleAttentionReasons.push(`04 世界书${count}。新稿将整本替换，${details}。`);
  }
  if (gateOpeningChanged) ruleAttentionReasons.push("开场逐字正文（gateOpening）有改动，需核对 packages/engine/src/retrieval/index.ts 与旧档兼容判断");
  if (bookChanges["00_开团与主持手册.md"]) ruleAttentionReasons.push("00_开团与主持手册.md 有章节变更，需核查日历/地点/阶段规则（calendar.ts / turn-preset.ts / writer.ts）");
  if (bookChanges["01_人物.md"]) ruleAttentionReasons.push("01_人物.md 有章节变更，需核查 Reflection 锚点与 tests/narrative/sources.test.ts 断言");
  if (originalChanged) ruleAttentionReasons.push("02_原作文本.md 正文内容有改动，需同步核查 tests/narrative/sources.test.ts 中的历史 SHA-256 一致性断言");
  if (cgChanged) ruleAttentionReasons.push("CG 图片字节有变动，需同步检查 frontend/public/media/v0.1/ 与展示逻辑");

  return {
    hasChanges: changedFiles.length > 0,
    fileDiffs,
    changedFiles,
    lineEndingOnlyFiles,
    bookChanges,
    gateOpeningChanged,
    worldbookDelta,
    needsRuleReview: ruleAttentionReasons.length > 0,
    ruleAttentionReasons,
  };
}

function patrolOpenScriptPrs(repoRoot) {
  const res = runCommand(
    "gh",
    [
      "pr",
      "list",
      "--base",
      "script",
      "--state",
      "open",
      "--json",
      "number,title,author,headRefName,headRefOid,updatedAt,url,statusCheckRollup",
    ],
    repoRoot,
    true
  );
  if (!res.ok) {
    return { available: false, error: res.stderr, prs: [] };
  }
  return { available: true, prs: JSON.parse(res.stdout || "[]") };
}

function replaceExact(filePath, searchValue, replacement) {
  const original = fs.readFileSync(filePath, "utf8");
  const updated =
    typeof searchValue === "string" ? original.split(searchValue).join(replacement) : original.replace(searchValue, replacement);
  if (original === updated) {
    throw new Error(`Pattern not matched in ${filePath}: ${String(searchValue)}`);
  }
  fs.writeFileSync(filePath, updated, "utf8");
}

function replaceIfPresent(filePath, searchValue, replacement) {
  if (!fs.existsSync(filePath)) return false;
  const original = fs.readFileSync(filePath, "utf8");
  const updated =
    typeof searchValue === "string" ? original.split(searchValue).join(replacement) : original.replace(searchValue, replacement);
  if (original === updated) return false;
  fs.writeFileSync(filePath, updated, "utf8");
  return true;
}

function updateContractsAndFixtures(repoRoot, vOld, vNew) {
  const publicTsPath = path.join(repoRoot, "packages/contracts/src/public.ts");
  replaceExact(publicTsPath, `export const STORY_VERSION = "${vOld}";`, `export const STORY_VERSION = "${vNew}";`);
  replaceExact(
    publicTsPath,
    /export const LEGACY_STORY_VERSIONS = \[(.*?)\] as const;/,
    (_m, inner) => `export const LEGACY_STORY_VERSIONS = [${inner}, "${vOld}"] as const;`
  );

  const internalJsonPath = path.join(repoRoot, "packages/contracts/src/fixtures/internal.json");
  replaceExact(internalJsonPath, `"story_version": "${vOld}"`, `"story_version": "${vNew}"`);
  runCommand("node", ["packages/contracts/scripts/generate-public-fixtures.mjs"], repoRoot);

  const contractsReadme = path.join(repoRoot, "packages/contracts/README.md");
  replaceIfPresent(contractsReadme, `新档使用 ${vOld}，导入时也接受指纹匹配的 v19.0、v20.0、v22.0 与 v22.8 存档包。`, `新档使用 ${vNew}，导入时也接受指纹匹配的过往各版（含 ${vOld}）存档包。`);
  replaceIfPresent(contractsReadme, `新档使用 ${vOld}`, `新档使用 ${vNew}`);
}

function updateManifestAndMigration(repoRoot, vOld, vNew, latestMigration, currentManifestHash, incomingDir) {
  const nextMigration = latestMigration + 1;
  const migrationStr = String(nextMigration).padStart(3, "0");
  const newHyphen = slugHyphen(vNew);
  const newUnderscore = slugUnderscore(vNew);

  const newInventory = inventoryOf(incomingDir);
  const newManifestHash = computeManifestHash(newInventory);

  const manifestPath = path.join(repoRoot, "packages/engine/src/retrieval/manifest.ts");
  let manifestText = fs.readFileSync(manifestPath, "utf8");
  manifestText = manifestText.replace(
    `// Paths are relative to the read-only ${vOld} source root supplied by the platform.`,
    `// Paths are relative to the read-only ${vNew} source root supplied by the platform.`
  );
  manifestText = manifestText.replace(
    `export const storyVersion = "${vOld}" as const;`,
    `export const storyVersion = "${vNew}" as const;`
  );
  manifestText = manifestText.replace(
    /export const legacyStoryReleases = \{([\s\S]*?)\} as const;/,
    (m, body) => `export const legacyStoryReleases = {${body.trimEnd()}\n  "${vOld}": "${currentManifestHash}",\n} as const;`
  );
  const varNameFor = (rel) => {
    if (rel === "00_开团与主持手册.md") return "manualPath";
    if (rel === "01_人物.md") return "charactersPath";
    if (rel === "02_原作文本.md") return "originalPath";
    return JSON.stringify(rel);
  };
  const inventoryBlock =
    "export const sourceInventory = [\n" +
    newInventory.map((item) => `  { path: ${varNameFor(item.path)}, size: ${item.size}, sha256: "${item.sha256}" },`).join("\n") +
    "\n] as const;";
  manifestText = manifestText.replace(/export const sourceInventory = \[[\s\S]*?\] as const;/, inventoryBlock);
  fs.writeFileSync(manifestPath, manifestText, "utf8");

  const migFileName = `${migrationStr}-story-${newHyphen}.ts`;
  const migFilePath = path.join(repoRoot, "packages/engine/migrations", migFileName);
  const migContent = `/** Update the version-locked campaign table and its successful operation receipts.
 * Preserve rowids and historical prose across story version upgrades. */
export const migration${migrationStr} = [
  \`CREATE TABLE xl_campaigns_${newUnderscore} (
    id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
    active_branch_id TEXT GENERATED ALWAYS AS (json_extract(payload, '$.active_branch_id')) VIRTUAL NOT NULL,
    session_revision INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.session_revision')) VIRTUAL NOT NULL,
    CHECK(json_extract(payload,'$.campaign_id') IS id AND json_extract(payload,'$.story_version') IS '${vNew}'),
    CHECK(typeof(session_revision)='integer' AND session_revision>=0),
    FOREIGN KEY(id,active_branch_id) REFERENCES xl_branches(campaign_id,id) DEFERRABLE INITIALLY DEFERRED
  )\`,
  \`INSERT INTO xl_campaigns_${newUnderscore}(rowid, id, payload)
    SELECT rowid, id, json_set(payload, '$.story_version', '${vNew}') FROM xl_campaigns\`,
  \`DROP TABLE xl_campaigns\`,
  \`ALTER TABLE xl_campaigns_${newUnderscore} RENAME TO xl_campaigns\`,
  \`CREATE TRIGGER xl_campaign_revision BEFORE UPDATE ON xl_campaigns
    WHEN NEW.session_revision < OLD.session_revision OR
      (NEW.active_branch_id IS NOT OLD.active_branch_id AND NEW.session_revision <= OLD.session_revision)
    BEGIN SELECT RAISE(ABORT,'stale campaign revision'); END\`,
  \`CREATE INDEX xl_latest_campaign ON xl_campaigns(json_extract(payload,'$.updated_at') DESC)\`,
  \`UPDATE xl_operations
    SET payload = json_set(payload, '$.result.snapshot.story_version', '${vNew}')
    WHERE json_extract(payload, '$.result.ok') = 1
      AND json_extract(payload, '$.result.snapshot.story_version') IS '${vOld}'\`,
];
`;
  fs.writeFileSync(migFilePath, migContent, "utf8");

  const storagePath = path.join(repoRoot, "packages/engine/src/storage/index.ts");
  let storageText = fs.readFileSync(storagePath, "utf8");
  const prevStr = String(latestMigration).padStart(3, "0");
  const oldHyphen = slugHyphen(vOld);
  storageText = storageText.replace(
    `import { migration${prevStr} } from "../../migrations/${prevStr}-story-${oldHyphen}";`,
    `import { migration${prevStr} } from "../../migrations/${prevStr}-story-${oldHyphen}";\nimport { migration${migrationStr} } from "../../migrations/${migrationStr}-story-${newHyphen}";`
  );
  storageText = storageText.replace(
    `const latestMigration = ${latestMigration};`,
    `const latestMigration = ${nextMigration};`
  );
  const oldTailRegex = new RegExp(
    `(if \\(versions\\.length < ${latestMigration}\\) \\{[\\s\\S]*?)(await db\\.run\\("INSERT INTO xl_story_releases\\(story_version,content_hash\\) VALUES \\(\\?,\\?\\)", \\[storyVersion, contentHash\\]\\);\\r?\\n\\s*await db\\.run\\("INSERT INTO xl_migrations\\(version\\) VALUES \\(${latestMigration}\\)"\\);\\r?\\n\\s*if \\(\\(await db\\.query\\("PRAGMA foreign_key_check"\\)\\)\\.length\\) throw new Error\\("Foreign key check failed after migration"\\);\\r?\\n\\s*\\})`
  );
  if (!oldTailRegex.test(storageText)) {
    throw new Error(`Unable to patch migration block ${latestMigration} in packages/engine/src/storage/index.ts`);
  }
  storageText = storageText.replace(
    oldTailRegex,
    `$1await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)",\n            ["${vOld}", legacyStoryReleases["${vOld}"]]);\n          await db.run("INSERT INTO xl_migrations(version) VALUES (${latestMigration})");\n        }\n        if (versions.length < ${nextMigration}) {\n          await verifyLegacyRelease(db, "${vOld}");\n          for (const sql of migration${migrationStr}) await db.exec(sql);\n          await db.run("INSERT INTO xl_story_releases(story_version,content_hash) VALUES (?,?)", [storyVersion, contentHash]);\n          await db.run("INSERT INTO xl_migrations(version) VALUES (${nextMigration})");\n          if ((await db.query("PRAGMA foreign_key_check")).length) throw new Error("Foreign key check failed after migration");\n        }`
  );
  fs.writeFileSync(storagePath, storageText, "utf8");

  const engineReadme = path.join(repoRoot, "packages/engine/README.md");
  replaceIfPresent(engineReadme, `故事基线为 ${vOld}。SQLite 迁移 ${prevStr}`, `故事基线为 ${vNew}。SQLite 迁移 ${migrationStr}`);
  replaceIfPresent(engineReadme, `哀鸿·雪落无声_${vOld}/`, `哀鸿·雪落无声_${vNew}/`);

  return { nextMigration, migrationStr, newManifestHash, newInventory };
}

function updateTests(repoRoot, vOld, vNew, latestMigration, nextMigration, currentManifestHash, newManifestHash) {
  const curMigStr = migrationStr(latestMigration);
  const prevLegacyMigStr = migrationStr(latestMigration - 1);
  const oldHyphen = slugHyphen(vOld);

  // Editor assets, map files and the optional Python tool are release pins,
  // separate from the runtime inventory used by save migrations.
  const releaseDir = path.join(repoRoot, "哀鸿·雪落无声_" + vNew);
  const inventory = new Set(inventoryFiles(releaseDir));
  const assetsTestPath = path.join(repoRoot, "tests/narrative/release-assets.test.ts");
  const assetsTest = fs.readFileSync(assetsTestPath, "utf8");
  let updated = assetsTest;
  const extraBlock = /const additionalFiles = \[[\s\S]*?\] as const;/u;
  if (extraBlock.test(updated)) {
    const extras = listAllRelativeFiles(releaseDir).filter(name => !inventory.has(name)).map(name => {
      const bytes = fs.readFileSync(path.join(releaseDir, name));
      return "  [" + JSON.stringify(name) + ", " + bytes.length + ', "' + sha256Buffer(bytes) + '"],';
    });
    updated = updated.replace(extraBlock, () => "const additionalFiles = [\n" + extras.join("\n") + "\n] as const;");
  } else for (const name of ["03_编剧补充规则.md", "04_原文世界书.json"]) {
    const bytes = fs.readFileSync(path.join(releaseDir, name));
    const pin = new RegExp('\\["' + name.replace(".", "\\.") + '", \\d+, "[a-f0-9]{64}"\\]');
    if (!pin.test(updated)) throw new Error("Missing release fingerprint for " + name);
    updated = updated.replace(pin, '["' + name + '", ' + bytes.length + ', "' + sha256Buffer(bytes) + '"]');
  }
  if (updated !== assetsTest) fs.writeFileSync(assetsTestPath, updated, "utf8");

  const sourcesTestPath = path.join(repoRoot, "tests/narrative/sources.test.ts");
  let sourcesTest = fs.readFileSync(sourcesTestPath, "utf8");
  sourcesTest = sourcesTest.replace(/verifies the \d+ runtime source files/u, "verifies the " + inventory.size + " runtime source files");
  sourcesTest = sourcesTest.replace(/expect\(sourceInventory\)\.toHaveLength\(\d+\)/u, "expect(sourceInventory).toHaveLength(" + inventory.size + ")");
  sourcesTest = sourcesTest.replace(`describe("${vOld} author materials"`, `describe("${vNew} author materials"`);
  sourcesTest = sourcesTest.replaceAll(currentManifestHash, newManifestHash);
  sourcesTest = sourcesTest.replace(
    /it\.each\(\[(.*?)\] as const\)\("matches the legacy %s fingerprint"/,
    (_m, inner) => `it.each([${inner}, "${vOld}"] as const)("matches the legacy %s fingerprint"`
  );
  fs.writeFileSync(sourcesTestPath, sourcesTest, "utf8");

  const migTestPath = path.join(repoRoot, "tests/storage/story-v20-migration.test.ts");
  let migTest = fs.readFileSync(migTestPath, "utf8");
  const prevImportRe = new RegExp(
    `import \\{ migration${prevLegacyMigStr} \\} from "\\.\\./\\.\\./packages/engine/migrations/${prevLegacyMigStr}-story-[^"]+\\.js";`
  );
  if (!prevImportRe.test(migTest)) {
    throw new Error(`Expected migration${prevLegacyMigStr} import in tests/storage/story-v20-migration.test.ts`);
  }
  migTest = migTest.replace(
    prevImportRe,
    (line) => `${line}\nimport { migration${curMigStr} } from "../../packages/engine/migrations/${curMigStr}-story-${oldHyphen}.js";`
  );
  migTest = migTest.replace(
    /const lastLegacyMigration = \{ (.*?) \} as const;/,
    (_m, inner) => `const lastLegacyMigration = { ${inner}, "${vOld}": ${latestMigration} } as const;`
  );
  migTest = migTest.replace(
    /const migrations = \[(.*?)\];/,
    (_m, inner) => `const migrations = [${inner}, migration${curMigStr}];`
  );
  migTest = migTest.replace(
    /const releases = new Map<number, LegacyVersion>\(\[(.*?)\]\);/,
    (_m, inner) => `const releases = new Map<number, LegacyVersion>([${inner}, [${latestMigration}, "${vOld}"]]);`
  );
  migTest = migTest.replace(`describe("legacy SQLite and encrypted archive upgrades to ${vOld}"`, `describe("legacy SQLite and encrypted archive upgrades to ${vNew}"`);
  migTest = migTest.replace(
    `const usesManuscriptOpening = version === "v22.0" || version === "v22.8";`,
    `const usesManuscriptOpening = lastLegacyMigration[version] >= 6;`
  );
  migTest = migTest.replaceAll(currentManifestHash, newManifestHash);
  migTest = migTest.replace('source.section(manualPath, "gate-opening")',
    'source.section((await source.loadManifest()) ? "详本/10.md" : manualPath, "gate-opening")');
  migTest = migTest.replace(
    `if (version === "v22.0" || version === "v22.8") {`,
    `const releaseOrder = [...LEGACY_STORY_VERSIONS, STORY_VERSION];\n        if (lastLegacyMigration[version] >= 6) {`
  );
  migTest = migTest.replace(
    `[version === "v22.0" ? "v22.8" : STORY_VERSION]`,
    `[releaseOrder[releaseOrder.indexOf(version) + 1]!]`
  );
  migTest = migTest.replace(
    `expect(await upgradedDriver.query("SELECT MAX(version) AS version FROM xl_migrations")).toEqual([{ version: ${latestMigration} }]);`,
    `expect(await upgradedDriver.query("SELECT MAX(version) AS version FROM xl_migrations")).toEqual([{ version: ${nextMigration} }]);`
  );
  fs.writeFileSync(migTestPath, migTest, "utf8");
}

function migrationStr(n) {
  return String(n).padStart(3, "0");
}

function updateFrontendReferences(repoRoot, vOld, vNew) {
  const oldHyphen = slugHyphen(vOld);
  const newHyphen = slugHyphen(vNew);

  const relTargets = [
    "frontend/electron-builder.json",
    "frontend/electron/main.mjs",
    "frontend/scripts/stage-android-story.mjs",
    "frontend/scripts/stage-ios-story.mjs",
    "frontend/scripts/build-starter-worldbook.py",
    "frontend/scripts/build-all-in-one-zip.py",
    "frontend/scripts/start-writer-preview.mjs",
    "frontend/server/localEngineHostCore.mjs",
    "frontend/server/storyOverrideLoader.mjs",
    "frontend/src/api/mockAdapter.ts",
    "frontend/public/media/v0.1/manifest.demo.json",
    "frontend/src/settings/WriterWorkbenchPanel.tsx",
  ];

  const touched = [];
  for (const rel of relTargets) {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full)) continue;
    let text = fs.readFileSync(full, "utf8");
    const prev = text;
    if (rel === "frontend/electron-builder.json" || rel === "frontend/electron/main.mjs") {
      text = text.split(`story-${oldHyphen}`).join(`story-${newHyphen}`);
    }
    if (rel === "frontend/scripts/build-all-in-one-zip.py") {
      text = text.split(`默认故事基线 ${vOld}`).join(`默认故事基线 ${vNew}`);
      text = text.split(`内含 ${vOld} 本地引擎`).join(`内含 ${vNew} 本地引擎`);
      text = text.split(`哀鸿·雪落无声_${vOld}`).join(`哀鸿·雪落无声_${vNew}`);
    } else {
      text = text.split(`哀鸿·雪落无声_${vOld}`).join(`哀鸿·雪落无声_${vNew}`);
      text = text.split(`'${vOld}'`).join(`'${vNew}'`);
      text = text.split(`"${vOld}"`).join(`"${vNew}"`);
      text = text.split(` ${vOld} `).join(` ${vNew} `);
      text = text.split(`版本：${vOld}`).join(`版本：${vNew}`);
      text = text.split(`原稿 ${vOld}`).join(`原稿 ${vNew}`);
    }
    if (text !== prev) {
      fs.writeFileSync(full, text, "utf8");
      touched.push(rel);
    }
  }

  return touched;
}

function buildMarkdownReport(data) {
  const lines = [
    `# 剧本同步巡检与适配报告`,
    ``,
    `- **当前主线基线**：\`${data.currentState.currentVersion}\`（最新迁移 \`${migrationStr(data.currentState.latestMigration)}\`）`,
    `- **建议下一版本**：\`${data.nextVersion}\`（分支名建议：\`${data.branchName}\`）`,
    `- **来源**：\`${JSON.stringify(data.sourceMeta)}\``,
    `- **静态校验**：${data.validation.ok ? "✅ 通过" : "❌ 未通过"}`,
    ``,
  ];
  if (data.patrolPrs && data.patrolPrs.available) {
    lines.push(`## 1. 指向 \`script\` 分支的待处理 PR（${data.patrolPrs.prs.length} 个）`);
    if (data.patrolPrs.prs.length === 0) {
      lines.push(`- 当前没有开放中的 \`script\` PR。`);
    } else {
      for (const pr of data.patrolPrs.prs) {
        lines.push(`- #${pr.number} **${pr.title}**（@${pr.author?.login || "unknown"}，分支 \`${pr.headRefName}\`）-> ${pr.url}`);
      }
    }
    lines.push(``);
  }
  if (!data.validation.ok) {
    lines.push(`## 静态校验报错`);
    for (const e of data.validation.errors) lines.push(`- ❌ ${e}`);
    lines.push(``);
  }
  if (data.validation.warnings.length) {
    lines.push(`## 静态校验提示`);
    for (const w of data.validation.warnings) lines.push(`- ⚠️ ${w}`);
    lines.push(``);
  }
  lines.push(`## 2. 文件变更清单（对比 \`${data.currentState.currentVersion}\`）`);
  if (!data.diff.hasChanges) {
    lines.push(`- 实质内容与当前 \`${data.currentState.currentVersion}\` 一致，无需同步。`);
  } else {
    for (const f of data.diff.changedFiles) {
      lines.push(`- \`${f.path}\`：**${f.status}**（${f.baseSize} -> ${f.newSize} bytes）`);
    }
    for (const [book, bdiff] of Object.entries(data.diff.bookChanges)) {
      lines.push(`- **${book} 章节差异**：`);
      if (bdiff.added.length) lines.push(`  - 新增：${bdiff.added.join("、")}`);
      if (bdiff.removed.length) lines.push(`  - 删除：${bdiff.removed.join("、")}`);
      if (bdiff.modified.length) lines.push(`  - 修改：${bdiff.modified.slice(0, 12).join("、")}${bdiff.modified.length > 12 ? ` 等共 ${bdiff.modified.length} 节` : ""}`);
    }
  }
  if (data.diff.lineEndingOnlyFiles?.length) {
    lines.push(`- 仅换行符（LF/CRLF）差异、正文内容相同：${data.diff.lineEndingOnlyFiles.map((f) => `\`${f.path}\``).join("、")}`);
  }
  lines.push(``);
  lines.push(`## 3. 规则适配关注点`);
  if (!data.diff.needsRuleReview) {
    lines.push(`- 未检测到开场正文、手册/人物章节或 CG 变动，预计仅需刷新版本目录与迁移即可通过全量测试。`);
  } else {
    for (const reason of data.diff.ruleAttentionReasons) {
      lines.push(`- 🔍 ${reason}`);
    }
  }
  if (data.applied) {
    lines.push(``);
    lines.push(`## 4. 本次 \`apply\` 已自动生成/更新`);
    lines.push(`- 新只读原稿目录：\`哀鸿·雪落无声_${data.nextVersion}/\``);
    lines.push(`- 新迁移文件：\`packages/engine/migrations/${data.applied.migrationStr}-story-${slugHyphen(data.nextVersion)}.ts\``);
    lines.push(`- 新清单哈希：\`${data.applied.newManifestHash}\``);
    lines.push(`- 已同步前端文件数：${data.applied.frontendTouched.length}`);
  }
  return lines.join("\n") + "\n";
}

function listAllRelativeFiles(rootDir, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) out.push(...listAllRelativeFiles(full, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

function writeReleaseTraceability(repoRoot, { vOld, vNew, dateStamp, baselineDir, targetDir, diff, migInfo, changelogPath, report }) {
  const releasesRoot = path.join(repoRoot, "docs/story-releases");
  const versionDir = path.join(releasesRoot, vNew);
  const patchesDir = path.join(versionDir, "patches");
  fs.mkdirSync(patchesDir, { recursive: true });

  let savedChangelog = null;
  if (changelogPath) {
    const srcLog = path.resolve(changelogPath);
    if (!fs.existsSync(srcLog)) throw new Error(`Changelog file not found: ${srcLog}`);
    const dstLog = path.join(versionDir, "changelog.md");
    fs.copyFileSync(srcLog, dstLog);
    savedChangelog = `docs/story-releases/${vNew}/changelog.md`;
  }

  const diffReportRel = `docs/story-releases/${vNew}/diff-from-${vOld}.md`;
  fs.writeFileSync(path.join(repoRoot, diffReportRel), report, "utf8");

  const patchFiles = [];
  const relative = file => path.relative(repoRoot, file).split(path.sep).join("/");
  for (const f of diff.fileDiffs) {
    if (f.status !== "changed" || !isTextFile(f.path)) continue;
    const oldFile = path.join(baselineDir, f.path);
    const newFile = path.join(targetDir, f.path);
    if (!fs.existsSync(oldFile) || !fs.existsSync(newFile)) continue;
    const res = runCommand("git", ["-c", "core.quotepath=false", "diff", "--no-index", "--no-color", "-U3", "--",
      relative(oldFile), relative(newFile)], repoRoot, true);
    if (!res.stdout?.startsWith("diff --git ")) throw new Error("No patch produced for " + f.path);
    const patchName = `${f.path.replace(/[\\/]/g, "_")}.patch`;
    // Like the archived v25.1 patches, apply from a copy of the previous source root with -p1.
    const patch = res.stdout.replace(/^diff --git .*$/m, () => "diff --git a/" + f.path + " b/" + f.path)
      .replace(/^--- a\/.*$/m, () => "--- a/" + f.path).replace(/^\+\+\+ b\/.*$/m, () => "+++ b/" + f.path);
    fs.writeFileSync(path.join(patchesDir, patchName), patch, "utf8");
    patchFiles.push(`docs/story-releases/${vNew}/patches/${patchName}`);
  }

  const registryPath = path.join(releasesRoot, "registry.json");
  let registry = { schema: 1, workflow: "local-delivery-self-maintained", releases: [] };
  if (fs.existsSync(registryPath)) {
    registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  }
  const allFiles = listAllRelativeFiles(targetDir);
  const entry = {
    version: vNew,
    base_version: vOld,
    archived_at: `${dateStamp.slice(0, 4)}-${dateStamp.slice(4, 6)}-${dateStamp.slice(6, 8)}`,
    directory: `哀鸿·雪落无声_${vNew}`,
    migration: migInfo ? migInfo.migrationStr : null,
    manifest_sha256: migInfo ? migInfo.newManifestHash : null,
    file_count: allFiles.length,
    changed_files: diff.fileDiffs.filter((f) => f.status !== "unchanged" && f.status !== "line_ending_only").map((f) => f.path),
    changelog: savedChangelog,
    diff_report: diffReportRel,
    patches: patchFiles,
  };
  registry.releases = [...registry.releases.filter((r) => r.version !== vNew), entry];
  fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2) + "\n", "utf8");

  return { versionDir, savedChangelog, diffReportRel, patchFiles, registryPath };
}

function resolveDiffSide(repoRoot, spec, role) {
  if (spec.startsWith("dir:") || spec.startsWith("git:")) {
    return resolveIncomingSource(repoRoot, spec, true);
  }
  const diskDir = path.join(repoRoot, `哀鸿·雪落无声_${spec}`);
  if (fs.existsSync(diskDir)) {
    return { dir: diskDir, cleanup: () => {}, meta: { kind: "dir", path: diskDir } };
  }
  const tagRef = `refs/tags/script-${spec}`;
  if (runCommand("git", ["rev-parse", "--verify", "--quiet", tagRef], repoRoot, true).ok) {
    return stageGitRefFiles(repoRoot, tagRef);
  }
  throw new Error(`${role} version directory not found: ${diskDir} (and no git tag script-${spec})`);
}

function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  const repoRoot = opts.repoRoot;
  if (command === "diff") {
    if (!opts.fromVersion || !opts.toVersion) {
      throw new Error("`diff` requires both --from <vA> and --to <vB> (e.g. --from v24.1 --to v24.5)");
    }
    const base = resolveDiffSide(repoRoot, opts.fromVersion, "Base");
    const target = resolveDiffSide(repoRoot, opts.toVersion, "Target");
    try {
      const diff = inspectScriptDiff(target.dir, base.dir);
      const currentState = detectCurrentState(repoRoot);
      const report = buildMarkdownReport({
        currentState: { ...currentState, currentVersion: opts.fromVersion },
        nextVersion: opts.toVersion,
        branchName: `diff/${opts.fromVersion}-to-${opts.toVersion}`,
        sourceMeta: target.meta,
        validation: { ok: true, errors: [], warnings: [] },
        diff,
        patrolPrs: null,
        applied: null,
      });
      if (opts.reportOut) fs.writeFileSync(path.resolve(repoRoot, opts.reportOut), report, "utf8");
      console.log(opts.json ? JSON.stringify(diff, null, 2) : report);
      return;
    } finally {
      base.cleanup();
      target.cleanup();
    }
  }

  const currentState = detectCurrentState(repoRoot);
  const nextVersion = opts.nextVersion || suggestNextVersion(currentState.currentVersion);
  const dateStamp = getDateStamp(opts.date);
  const branchName = `story-sync/${dateStamp}-${nextVersion}`;

  const patrolPrs = command === "patrol" ? patrolOpenScriptPrs(repoRoot) : null;
  const source = resolveIncomingSource(repoRoot, opts.source, opts.noFetch);
  try {
    const validation = validateStoryDirectory(source.dir, currentState.baselineDir, opts.allowShrink);
    const diff = inspectScriptDiff(source.dir, currentState.baselineDir);
    let applied = null;

    if (command === "validate") {
      const report = buildMarkdownReport({ currentState, nextVersion, branchName, sourceMeta: source.meta, validation, diff, patrolPrs, applied });
      if (opts.reportOut) fs.writeFileSync(path.resolve(repoRoot, opts.reportOut), report, "utf8");
      console.log(opts.json ? JSON.stringify({ validation, diff }, null, 2) : report);
      if (!validation.ok) process.exitCode = 1;
      return;
    }

    if (command === "apply") {
      if (!validation.ok) {
        throw new Error(`Validation failed:\n- ${validation.errors.join("\n- ")}`);
      }
      if (!diff.hasChanges) {
        throw new Error(`No file changes detected vs ${currentState.currentVersion}. Aborting apply.`);
      }
      if (opts.createBranch) {
        const curBranch = runCommand("git", ["rev-parse", "--abbrev-ref", "HEAD"], repoRoot).stdout.trim();
        if (curBranch !== branchName) {
          runCommand("git", ["checkout", "-B", branchName], repoRoot);
        }
      } else if (!opts.allowProtectedBranch) {
        const curBranch = runCommand("git", ["rev-parse", "--abbrev-ref", "HEAD"], repoRoot).stdout.trim();
        if (PROTECTED_BRANCHES.has(curBranch)) {
          throw new Error(`Refusing to apply directly on protected branch "${curBranch}". Pass --create-branch to create ${branchName}.`);
        }
      }

      const targetDir = path.join(repoRoot, `哀鸿·雪落无声_${nextVersion}`);
      if (fs.existsSync(targetDir)) {
        if (!opts.force) {
          throw new Error(`Target directory already exists: ${targetDir} (pass --force or choose another --next-version)`);
        }
        fs.rmSync(targetDir, { recursive: true, force: true });
      }
      const statusByPath = new Map(diff.fileDiffs.map((f) => [f.path, f.status]));
      const allIncomingFiles = listAllRelativeFiles(source.dir);
      for (const rel of allIncomingFiles) {
        const dst = path.join(targetDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        // Preserve baseline bytes when only LF/CRLF differs so unchanged 02_原作文本.md keeps legacy sha256 parity.
        const srcFile =
          statusByPath.get(rel) === "line_ending_only"
            ? path.join(currentState.baselineDir, rel)
            : path.join(source.dir, rel);
        fs.copyFileSync(srcFile, dst);
      }

      updateContractsAndFixtures(repoRoot, currentState.currentVersion, nextVersion);
      const migInfo = updateManifestAndMigration(
        repoRoot,
        currentState.currentVersion,
        nextVersion,
        currentState.latestMigration,
        currentState.currentManifestHash,
        targetDir
      );
      updateTests(
        repoRoot,
        currentState.currentVersion,
        nextVersion,
        currentState.latestMigration,
        migInfo.nextMigration,
        currentState.currentManifestHash,
        migInfo.newManifestHash
      );
      const frontendTouched = opts.engineOnly ? [] : updateFrontendReferences(repoRoot, currentState.currentVersion, nextVersion);
      applied = { ...migInfo, frontendTouched };
      const interimReport = buildMarkdownReport({ currentState, nextVersion, branchName, sourceMeta: source.meta, validation, diff, patrolPrs, applied });
      applied.traceability = writeReleaseTraceability(repoRoot, {
        vOld: currentState.currentVersion,
        vNew: nextVersion,
        dateStamp,
        baselineDir: currentState.baselineDir,
        targetDir,
        diff,
        migInfo,
        changelogPath: opts.changelog,
        report: interimReport,
      });
    }

    const report = buildMarkdownReport({ currentState, nextVersion, branchName, sourceMeta: source.meta, validation, diff, patrolPrs, applied });
    if (opts.reportOut) fs.writeFileSync(path.resolve(repoRoot, opts.reportOut), report, "utf8");
    console.log(
      opts.json
        ? JSON.stringify({ currentState, nextVersion, branchName, sourceMeta: source.meta, patrolPrs, validation, diff, applied }, null, 2)
        : report
    );
  } finally {
    source.cleanup();
  }
}

main();
