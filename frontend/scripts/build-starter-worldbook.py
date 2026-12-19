"""按原作编号或关键词摘取候选段落，只写到标准输出，供编剧核对后手动选用。"""
from __future__ import annotations

import argparse
import difflib
import json
import re
from pathlib import Path

FRONTEND_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = FRONTEND_ROOT.parent
ORIGINAL_PATH = REPO_ROOT / "哀鸿·雪落无声_v27.0" / "02_原作文本.md"

# Strict 2-char "TradSimp" pairs (guaranteed 1:1 with zero index drift) used to detect
# consecutive Traditional duplicates in 02_原作文本.md without dropping genuine prose.
_TRAD_SIMP_PAIRS = (
    "萬万 與与 專業 叢丛 東东 絲丝 兩两 嚴严 喪丧 個个 豐丰 臨临 為为 舉举 麼么 義义 烏乌 樂乐 喬乔 習习 "
    "鄉乡 書书 買买 亂乱 爭争 於于 虧亏 雲云 亞亚 產产 親亲 億亿 僅仅 從从 倉仓 儀仪 們们 價价 眾众 優优 "
    "會会 傳传 傷伤 偽伪 體体 餘余 傭佣 偵侦 側侧 僑侨 備备 債债 傾倾 濃浓 濟济 濫滥 瀕濒 濤涛 濕湿 濱滨 "
    "瀉泻 濺溅 濾滤 瀏浏 彌弥 彎弯 彈弹 強强 歸归 當当 錄录 總总 戀恋 恆恒 恥耻 悅悦 悃悃 惡恶 惱恼 愛爱 "
    "感感 慈慈 態态 慌慌 慎慎 慕慕 慘惨 慢慢 慣惯 慧慧 慮虑 慰慰 慶庆 憂忧 憐怜 憑凭 憊惫 憲宪 憶忆 懇恳 "
    "應应 懷怀 懲惩 懸悬 懶懒 懺忏 懼惧 戲戏 戰战 撲扑 執执 擴扩 掃扫 揚扬 換换 揮挥 損损 搖摇 搜搜 搬搬 "
    "搶抢 摘摘 摩摩 撐撑 撒撒 撞撞 撫抚 播播 擬拟 攏拢 攔拦 攙搀 攜携 攝摄 攢攒 攤摊 支支 敘叙 敗败 敵敌 "
    "數数 斂敛 斃毙 整整 曆历 曉晓 暫暂 暮暮 暢畅 暨暨 條条 來来 楊杨 極极 構构 樣样 標标 樓楼 樞枢 樹树 "
    "橋桥 機机 橫横 檢检 檔档 櫃柜 欄栏 權权 歐欧 欲欲 歎叹 欽钦 款款 歇歇 歉歉 歲岁 歷历 殘残 殞陨 殺杀 "
    "毀毁 畢毕 氣气 氫氢 氧氧 漢汉 湯汤 溝沟 溫温 準准 滅灭 滑滑 滾滚 滿滿 漁渔 漂漂 漆漆 漏漏 演演 漫漫 "
    "漲涨 漸渐 潔洁 潛潜 潮潮 澤泽 濁浊 燒烧 營营 燦灿 燭烛 爆爆 爛烂 爺爷 牆墙 版版 牌牌 牽牵 犧牺 犯犯 "
    "狀状 猶犹 狹狭 獨独 獄狱 獵猎 獻献 玄玄 率率 現现 球球 理理 瑣琐 環环 璽玺 瓶瓶 電电 畫画 異异 疏疏 "
    "疑疑 療疗 癒愈 發发 盤盘 睜睁 睡睡 督督 瞇眯 瞞瞒 瞧瞧 瞭了 矚瞩 磚砖 礙碍 確确 碼码 禮礼 禦御 離离 "
    "種种 稱称 積积 穩稳 穀谷 窮穷 窺窥 窯窑 競竞 筆笔 算算 節节 範范 築筑 簡简 籌筹 籍籍 簽签 籠笼 類类 "
    "粉粉 糧粮 精精 糊糊 糕糕 糖糖 糟糟 糞粪 糾纠 紅红 約约 級级 紀纪 純纯 綱纲 納纳 縱纵 紛紛 紙纸 紋纹 "
    "紡纺 紐纽 線线 練练 組组 紳绅 細细 織织 終终 絆绊 結结 絞绞 絡络 給给 統统 絲丝 經经 綁绑 繪绘 繼继 "
    "績绩 緒绪 維维 網网 綴缀 緊紧 編编 緣缘 緩缓 緯纬 緬缅 縣县 縫缝 縮缩 繁繁 繞绕 繳缴 羅罗 罷罢 罰罚 "
    "署署 罵骂 翹翘 聯联 聲声 聰聪 職职 聽听 肅肃 肆肆 肉肉 脅胁 脈脉 脊脊 腦脑 腳脚 脫脱 臉脸 臘腊 臨临 "
    "致致 興兴 舉举 舊旧 舍舍 舒舒 舞舞 艦舰 艱艰 艷艳 藝艺 艾艾 節节 蘇苏 葉叶 著着 葛葛 蓋盖 蓮莲 蔬蔬 "
    "蔭荫 藥药 蘆芦 蘋苹 蘭兰 處处 虛虚 號号 虧亏 蟲虫 蝕蚀 螞蚂 蟻蚁 術术 街街 衛卫 衝冲 補补 裡里 裏里 "
    "裝装 製制 複复 褲裤 視视 觀观 覺觉 覽览 言言 計计 訊讯 討讨 訓训 記记 講讲 訝讶 許许 設设 試试 詩诗 "
    "話话 該该 詳详 認认 語语 誤误 說说 請请 諸诸 課课 調调 誰谁 論论 諦谛 謀谋 謝谢 證证 識识 譯译 議议 "
    "護护 譽誉 讀读 變变 讓让 豈岂 豐丰 貞贞 負负 財财 貢贡 貧贫 貨货 販贩 貪贪 貫贯 責责 貯贮 貴贵 買买 "
    "費费 貼贴 賀贺 資资 賈贾 賊贼 賑赈 賓宾 賞赏 賠赔 賢贤 賣卖 賤贱 賦赋 質质 賬账 賭赌 賴赖 賺赚 購购 "
    "賽赛 贊赞 贏赢 趕赶 趙赵 趣趣 趨趋 跡迹 躍跃 軌轨 軍军 軒轩 軟软 載载 輕轻 較较 輔辅 輩辈 輪轮 輯辑 "
    "輸输 轉转 轟轰 辭辞 辯辩 農农 迎迎 這这 進进 遠远 違违 連连 週周 適适 選选 遺遗 還还 邊边 邏逻 鄰邻 "
    "鄭郑 鄧邓 配配 酷酷 酸酸 醉醉 醒醒 醫医 醬酱 釀酿 釋释 重重 野野 量量 針针 釣钓 鈴铃 銀银 鋪铺 鎖锁 "
    "錯错 錦锦 錫锡 錢钱 鎮镇 鏡镜 鐘钟 鐵铁 鑑鉴 長长 閃闪 閉闭 開开 閏闰 閒闲 悶闷 閘闸 鬧闹 閨闺 聞闻 "
    "閣阁 閥阀 閱阅 閻阎 闡阐 闢辟 防防 陽阳 陰阴 陣阵 階阶 際际 陸陆 險险 隨随 隱隐 隻只 雄雄 雅雅 集集 "
    "雇雇 雙双 雜杂 雞鸡 離离 難难 雲云 電电 需需 震震 霧雾 露露 霸霸 靜静 韓韩 音音 韻韵 響响 頁页 頂顶 "
    "頃顷 項项 順顺 須须 預预 頑顽 頓顿 頗颇 領领 頭头 頰颊 頸颈 頻频 顆颗 題题 額额 顏颜 願愿 顛颠 類类 "
    "顧顾 顯显 風风 飛飞 飯饭 飲饮 飾饰 飽饱 養养 餐餐 館馆 首首 馬马 駐驻 駕驾 驗验 驚惊 高高 髮发 鬆松 "
    "鬥斗 鬧闹 鬱郁 鬼鬼 魂魂 魅魅 魔魔 魯鲁 鮮鲜 鳥鸟 鳴鸣 鳳凤 鴻鸿 鵝鹅 鷹鹰 鹿鹿 麗丽 麥麦 麵面 點点 "
    "黨党 默默 齊齐 齒齿 齡龄 龍龙 龜龟 唸念 訴诉 歡欢 誠诚 卻却 曠旷 廢废 間间 迴回 盪荡 單单 邁迈 問问 "
    "嗎吗 淺浅 緣缘 幾几 時时 陰阴 煙烟 兒儿 蘇苏 憐怜 實实 際际 結结 學学 國国 於于 "
    "門门 過过 後后 見见"
).split()
TRAD_TO_SIMP = str.maketrans(
    {pair[0]: pair[1] for pair in _TRAD_SIMP_PAIRS if len(pair) == 2 and pair[0] != pair[1]}
)

STORY_START_ID = 27000
JUNK_TAIL_RE = re.compile(
    r"([。！？…—”」』])\s*(?:[\]］]|[\\/`<>$+@!&:~^(){}|,;0-9A-Za-z\"'])+$"
)
UNPAIRED_QUOTE_AFTER_BRACKET_RE = re.compile(r"[\]］][\\/`<>$+@!&:~^(){}|,;0-9A-Za-z\"']*$")
UI_OR_ASSET_RE = re.compile(
    r"^(?:默认|表情|立绘|BGM|SFX|CG|Se_|特效|截图|背景|关闭对话框|關閉對話方塊|载入此存盘|解锁条件|\(没有足够)",
    re.I,
)

def clean_simplified_line(raw_body: str) -> str:
    """Keep only genuine Simplified Chinese dialogue/prose lines, dropping voice paths, IDs, Japanese/English."""
    for line in raw_body.splitlines():
        s = line.strip()
        if not s or s.startswith("*"):
            continue
        if re.search(r"[\u3040-\u30ff]", s):
            continue
        if UI_OR_ASSET_RE.match(s):
            continue
        # Strip wrapping `[...]` / `[...］` and trailing dump opcode suffixes like `]8`, `]\`, `］"`, `。x`
        s = re.sub(r"^[(\[［]", "", s) if s.startswith(("[", "［")) else s
        s = UNPAIRED_QUOTE_AFTER_BRACKET_RE.sub("", s).strip()
        s = JUNK_TAIL_RE.sub(r"\1", s).strip()
        if "/" in s or "\\" in s:
            continue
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


def is_trad_duplicate(prev_lines: list[str], cur: str) -> bool:
    """Detect Traditional Chinese duplicates (1:1 or merged multi-line) of earlier Simplified lines."""
    cur_simp = cur.translate(TRAD_TO_SIMP)
    if cur_simp == cur:
        return False
    for prev in prev_lines:
        if cur_simp == prev or prev in cur_simp or cur_simp in prev:
            return True
        if difflib.SequenceMatcher(None, prev, cur_simp).ratio() >= 0.72:
            return True
    return False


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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    query = parser.add_mutually_exclusive_group(required=True)
    query.add_argument("--range", dest="bounds", nargs=2, type=int, metavar=("START", "END"),
                       help="原作编号范围，包含首尾")
    query.add_argument("--keyword", help="寻找正文中首次出现的关键词并摘取上下文")
    args = parser.parse_args()
    if not ORIGINAL_PATH.exists():
        parser.error(f"缺少原作文件 {ORIGINAL_PATH}")
    entries = parse_original_entries(ORIGINAL_PATH.read_text(encoding="utf-8"))
    ids = sorted(entries)
    if args.bounds:
        start, end = args.bounds
        selected = [eid for eid in ids if start <= eid <= end]
    else:
        keyword = args.keyword.strip()
        hit = next((i for i, eid in enumerate(ids)
                    if keyword and eid >= STORY_START_ID and keyword in entries[eid]), None)
        selected = ids[max(0, hit - 2):hit + 36] if hit is not None else []
    if not selected:
        parser.error("没有找到可用的原文段落")
    lines: list[str] = []
    for eid in selected:
        text = entries[eid]
        if text not in lines and not is_trad_duplicate(lines, text):
            lines.append(text)
    excerpt = {"source_ref": f"02#{selected[0]}-{selected[-1]}", "content": "\n".join(lines)}
    print(json.dumps(excerpt, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
