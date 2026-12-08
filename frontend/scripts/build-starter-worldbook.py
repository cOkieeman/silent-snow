"""
Pre-splits high-value original novel scenes from read-only `哀鸿·雪落无声_v20.0/02_原作文本.md`
into a starter Writer Worldbook (`frontend/public/default-worldbook.json`) with clean
keywords & curated excerpts (~400-650 chars per entry) so writers don't have to manually
dig through 4,023,395 characters.

READ-ONLY on `哀鸿·雪落无声_v20.0/`. Never modifies original manuscripts.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

FRONTEND_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = FRONTEND_ROOT.parent
ORIGINAL_PATH = REPO_ROOT / "哀鸿·雪落无声_v20.0" / "02_原作文本.md"
OUT_PATH = FRONTEND_ROOT / "public" / "default-worldbook.json"

ENTRY_SPECS = [
    {
        "id": "wb_lantern_floorbed",
        "title": "提灯与地铺（扬州旧夜）",
        "keywords": ["提灯", "地铺", "守夜", "客栈旧夜", "灯笼"],
        "range": (56888, 57287),
        "max_chars": 580,
    },
    {
        "id": "wb_flower_sachet",
        "title": "挑花与赠香囊",
        "keywords": ["香囊", "挑花", "梅花", "赠囊", "二十四桥", "绣囊"],
        "range": (61283, 61474),
        "max_chars": 580,
    },
    {
        "id": "wb_porridge_grievance",
        "title": "病榻夺酒、白粥碗与旧委屈",
        "keywords": ["白粥", "粥碗", "夺酒", "打落", "旧委屈", "病榻"],
        "range": (112945, 113020),
        "max_chars": 600,
    },
    {
        "id": "wb_remember_first_meet",
        "title": "听见知宥记起初遇",
        "keywords": ["初遇", "记起", "扬州初见", "记得我"],
        "range": (59219, 59255),
        "max_chars": 560,
    },
    {
        "id": "wb_stern_parting",
        "title": "后仓相别（扬州分别）",
        "keywords": ["后仓", "船仓", "相别", "扬州分别", "临别"],
        "range": (59484, 59680),
        "max_chars": 580,
    },
    {
        "id": "wb_cold_shoulder_name",
        "title": "听见名字时的冷落",
        "keywords": ["冷落", "喊名字", "疏离", "装作不识"],
        "range": (60755, 60772),
        "max_chars": 500,
    },
    {
        "id": "wb_mistaken_forgotten",
        "title": "被错认与被忘记（苏怜烟）",
        "keywords": ["错认", "认错", "忘记", "苏怜烟", "怜烟", "雁儿姐"],
        "range": (93639, 93721),
        "max_chars": 580,
    },
    {
        "id": "wb_heroine_history",
        "title": "女侠与史书（她的志气）",
        "keywords": ["女侠", "史书", "侠客", "留名", "做大事"],
        "range": (82072, 82106),
        "max_chars": 580,
    },
    {
        "id": "wb_jingke_teahouse",
        "title": "荆轲与茶馆之约",
        "keywords": ["荆轲", "茶馆", "刺客", "茶摊", "说书"],
        "range": (82129, 82248),
        "max_chars": 580,
    },
    {
        "id": "wb_shadowplay_noodles",
        "title": "影子戏与吃面（扬州烟火）",
        "keywords": ["影子戏", "皮影", "吃面", "阳春面", "戏台"],
        "range": (85985, 86049),
        "max_chars": 560,
    },
    {
        "id": "wb_oldlin_river",
        "title": "老林头 · 水上营生与旧貌",
        "keywords": ["老林头", "艄公", "牙人", "摆渡", "水上营生"],
        "range": (29548, 29745),
        "max_chars": 520,
    },
    {
        "id": "wb_oldlin_debt",
        "title": "老林头 · 带路旧账与认可知宥",
        "keywords": ["带路", "旧账", "挨打", "老林头旧事"],
        "range": (106938, 107264),
        "max_chars": 520,
    },
    {
        "id": "wb_oldlin_care",
        "title": "老林头 · 亏欠与照护",
        "keywords": ["亏欠", "照护", "照料", "托付"],
        "range": (113146, 113262),
        "max_chars": 560,
    },
    {
        "id": "wb_folding_fan",
        "title": "团扇旧忆",
        "keywords": ["团扇", "扇面", "折扇", "题诗"],
        "search_keyword": "团扇",
        "max_chars": 520,
    },
    {
        "id": "wb_lingyin_pavilion",
        "title": "泠音阁旧事",
        "keywords": ["泠音阁", "花魁", "教坊", "琴艺", "弹琴"],
        "search_keyword": "泠音阁",
        "max_chars": 520,
    },
]


def clean_simplified_line(raw_body: str) -> str:
    """Keep only genuine Simplified Chinese dialogue/prose lines, dropping voice paths, IDs, Japanese/English."""
    for line in raw_body.splitlines():
        s = line.strip()
        if not s:
            continue
        if re.search(r"[\u3040-\u30ff]", s):
            continue
        if "/" in s or "\\" in s:
            continue
        if re.match(r"^(?:默认|表情|立绘|BGM|SFX|CG)\d*", s, re.I):
            continue
        # Strip wrapping `[...]` and trailing stray localization marker chars like `]8`, `],` or `]D`
        s = re.sub(r"^\[", "", s)
        s = re.sub(r"\][A-Za-z0-9,，。;]*$", "", s).strip()
        # Skip speaker-tag-only lines like `市集小贩忆七` or `林翩翩忆`
        if not re.search(r"[，。！？…—、：；「」“”]", s) and len(s) <= 8:
            continue
        if len(s) < 6 or not re.search(r"[\u4e00-\u9fff]{3,}", s):
            continue
        # Reject lines with lots of Latin letters
        if len(re.findall(r"[A-Za-z]", s)) >= 3:
            continue
        return s
    return ""


def is_trad_duplicate(prev: str, cur: str) -> bool:
    """Detect consecutive Traditional Chinese duplicate of the previous Simplified line."""
    if not prev or abs(len(prev) - len(cur)) > 2:
        return False
    # Check punctuation + character overlap (Simplified vs Traditional share >40% exact chars & identical length)
    same = sum(1 for a, b in zip(prev, cur) if a == b)
    return same / max(1, len(prev)) >= 0.38


def parse_original_entries(text: str) -> dict[int, str]:
    entries: dict[int, str] = {}
    matches = list(re.finditer(r"^## \[(\d+)\]\r?$", text, re.M))
    for i, m in enumerate(matches):
        eid = int(m.group(1))
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        body = text[start:end].strip()
        body = re.sub(r'<a id="chunk-\d+"></a>\s*$', "", body).strip()
        zh = clean_simplified_line(body)
        if zh:
            entries[eid] = zh
    return entries


def extract_range_excerpt(entries: dict[int, str], start_id: int, end_id: int, max_chars: int) -> str:
    lines: list[str] = []
    total = 0
    for eid in range(start_id, end_id + 1):
        clean = entries.get(eid)
        if not clean:
            continue
        if lines and (clean == lines[-1] or is_trad_duplicate(lines[-1], clean)):
            continue
        if total + len(clean) + 1 > max_chars and lines:
            break
        lines.append(clean)
        total += len(clean) + 1
    return "\n".join(lines)


def extract_keyword_excerpt(entries: dict[int, str], sorted_ids: list[int], kw: str, max_chars: int) -> tuple[str, str]:
    for idx, eid in enumerate(sorted_ids):
        if kw in entries[eid]:
            window = sorted_ids[max(0, idx - 2) : min(len(sorted_ids), idx + 36)]
            lines: list[str] = []
            total = 0
            for wid in window:
                clean = entries[wid]
                if lines and (clean == lines[-1] or is_trad_duplicate(lines[-1], clean)):
                    continue
                if total + len(clean) + 1 > max_chars and lines:
                    break
                lines.append(clean)
                total += len(clean) + 1
            return f"02#{window[0]}-{window[-1]}", "\n".join(lines)
    return "", ""


def main() -> None:
    if not ORIGINAL_PATH.exists():
        raise SystemExit(f"Missing original novel: {ORIGINAL_PATH}")
    raw = ORIGINAL_PATH.read_text(encoding="utf-8")
    entries = parse_original_entries(raw)
    sorted_ids = sorted(entries.keys())

    output_entries = []
    for spec in ENTRY_SPECS:
        if "range" in spec:
            s_id, e_id = spec["range"]
            content = extract_range_excerpt(entries, s_id, e_id, spec["max_chars"])
            source_ref = f"02#{s_id}-{e_id}"
        else:
            source_ref, content = extract_keyword_excerpt(
                entries, sorted_ids, spec["search_keyword"], spec["max_chars"]
            )
        if not content:
            continue
        output_entries.append(
            {
                "id": spec["id"],
                "title": spec["title"],
                "enabled": True,
                "keywords": spec["keywords"],
                "source_ref": source_ref,
                "content": content,
            }
        )

    doc = {"version": 1, "entries": output_entries}
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[worldbook] Generated {len(output_entries)} curated starter entries -> {OUT_PATH}")


if __name__ == "__main__":
    main()
