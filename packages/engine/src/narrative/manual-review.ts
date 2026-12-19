import type { StoryContext } from "@xueluo/contracts/internal";
import { compareStoryMoments as compare, getStoryMoment, storyMoment } from "../domain/story-clock.js";
import { eventWindow } from "./event-review.js";
import { matter } from "./private-journal.js";
import { isStoryBlock, reviewPrefix } from "./recent-history.js";

const packs = ["T1", "T1b", "T2", "T3", "T4", "T5", "T6"] as const;
type Pack = typeof packs[number];
type Slice = "TOC" | "CORE" | Pack;
type Cut = { marker: string; id: Slice; nextHeading?: string; title?: string };

// The three scene boundaries with nextHeading leave the empty link target in
// the preceding text. In particular, the author's mandatory chapter seven
// ends *after* the he-again anchor, just before the HE-only heading.
const cuts: Cut[] = [
  { marker: '<a id="manual"></a>', id: "CORE", nextHeading: "# 哀鸿：雪落无声" },
  { marker: "## 5.1 永定门排队", id: "T1" },
  { marker: "放弃或失手，记作没听到", id: "CORE", title: "### 5.1 补充口径：城中病家与出痘比例" },
  { marker: '<a id="gate-wine"></a>', id: "T1" },
  { marker: "**放行后。**", id: "CORE", title: "### 5.1 后续：进城投店、打听宴酒与生药铺" },
  { marker: "## 5.1c 主动退队与城外一两日", id: "T1" },
  { marker: "### 水关与城门人情", id: "CORE" },
  { marker: "## 5.2a 被送出城以后", id: "T1" },
  { marker: "## 5.3 首次真正睡眠（记忆恢复）", id: "T1b" },
  { marker: "## 5.3a 二月十一 那一眼", id: "T1" },
  { marker: '<a id="mutual-glance"></a>', id: "CORE" },
  { marker: '<a id="fan-12"></a>', id: "T1" },
  { marker: "## 5.4 衣饰铺与戏院", id: "T2" },
  { marker: '<a id="theatre-farewell"></a>', id: "CORE", title: "### 5.4 后续：散场问去处、约见与春杏捎话" },
  { marker: "## 5.5 老林头的初遇与十五以后", id: "T2" },
  { marker: "### 火德观与二月十三的法事", id: "CORE" },
  { marker: '<a id="palace-house"></a>', id: "T3", nextHeading: "### 八、" },
  { marker: '<a id="banquet-15"></a>', id: "T4", nextHeading: "## 5.8 " },
  { marker: '<a id="banquet-after"></a>', id: "CORE" },
  { marker: "## 5.9 偏院中的照护、看管与离开", id: "T5" },
  { marker: "## 5.10 离城与后续安顿", id: "CORE" },
  { marker: '<a id="he-again"></a>', id: "T6", nextHeading: "#### 只在 HE" },
  { marker: "# 第八章 存档与查阅", id: "CORE" },
];
const markers = new Map(cuts.map(cut => [cut.marker, cut]));
const paragraphs = cuts.filter(cut => !/^[<#]/u.test(cut.marker));

/** Keep the source bytes, line endings and original positions for chapterRefs.
 * An absent, repeated or reordered marker invalidates only the manual split. */
export function splitManual(manual: string) {
  if (!manual.includes('<a id="manual"></a>')) return;
  const lines = manual.split(/(?<=\n)/u);
  const starts: { id: Slice; start: number; title?: string }[] = [{ id: "TOC", start: 0 }];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const cut = markers.get(line) ?? paragraphs.find(p => line.startsWith(p.marker));
    if (!cut) continue;
    if (cut !== cuts[starts.length - 1]) return;
    let start = i;
    if (cut.nextHeading) {
      start++;
      while (start < lines.length && !lines[start]!.trim()) start++;
      if (!lines[start]?.trim().startsWith(cut.nextHeading)) return;
    }
    if (start <= starts.at(-1)!.start) return;
    starts.push({ id: cut.id, start, title: cut.title });
  }
  if (starts.length !== cuts.length + 1) return;
  return starts.map(({ id, start, title }, i) => {
    const end = starts[i + 1]?.start ?? lines.length;
    const range: [number, number] = [start + 1, end];
    return { id, range, title, text: lines.slice(start, end).join("") };
  });
}

// One manuscript per local installation. Cache just the latest immutable
// source, never a branch, decision, time window or list of selected packs.
let cached: { text: string; parts: ReturnType<typeof splitManual> } | undefined;
function template(manual: string) {
  if (cached?.text !== manual) cached = { text: manual, parts: splitManual(manual) };
  return cached.parts;
}

/** A trigger lasts this turn and two more adopted story exchanges. Derive
 * it anew from the selected parent chain, including turns without dialogue. */
export function stickyText(ctx: StoryContext): string {
  const { command } = ctx;
  const input = command.command_type === "player_action" ? command.payload.text
    : command.command_type === "fast_forward" ? command.payload.until ?? "" : "";
  const history = reviewPrefix(ctx);
  const ids = new Set<string>();
  const previous: string[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const block = history[i]!;
    if (!isStoryBlock(block)) continue;
    ids.add(block.candidate_id);
    if (ids.size > 2) break;
    previous.push(block.text);
  }
  return [...previous.reverse(), input].join("\n");
}

// Keep the action attached to its object. In "捡起团扇旁的纸" and "团扇上落了雪"
// the fan only describes where something else is.
const fanObject = "(?:(?:自己|[那这她你我一]){1,2}[把柄只]?的?)?(?:团扇|扇子)(?![上下旁边里外])";
const fanRecall = [
  // Verb first, including relative clauses such as "落下的那把团扇".
  new RegExp("(?:取|找|寻|拿回|来拿|回头拿|折返拿|回去拿|拾|捡|弄?丢|遗失|遗落|落[下了]|归还|交还|递还|奉还|送还)" +
    "(?:回[来去]?|[走了过起到下])?的?" + fanObject, "u"),
  // 还 needs a return construction or an event reference to distinguish "还扇着风".
  new RegExp("(?:[来去要想]还|还(?:给[她你我]?|回(?!头|眸|望|看|身|首)[来去了给她你我]?|[她你我]))[了过]?" + fanObject, "u"),
  /还(?:团扇|扇子?)(?=的(?:事|时候|那[天次回])|时|那[天次回]|一事)/u,
  /(?:取|丢|落|拾|捡|归还|交还|递还|奉还|送还|来还|去还|那回还|上次还)扇(?![风着动来去骨面子])/u,
  /(?:团扇|扇子)(?:的?下落|(?:是不是|是否)?还?在你[这那])/u,
  // Object first ("把扇子取回", "团扇后来是谁捡的"). Allow a time or an
  // actor here, never arbitrary intervening actions such as "俯身捡起一张纸".
  new RegExp("(?:团扇|扇子)(?:后来|当时|最后|到底|究竟|又|已经|早已)?(?:是不是|是否|是|被|让|给)?" +
    "(?:谁|她|你|我|他|知宥|翩翩)?(?:亲自|亲手)?" +
    "(?:弄?丢|遗失|遗?落[在下了]|忘在|拾|捡|[取拿][回走]|找回|归还|交还|递还|奉还|送还|" +
    "还(?:给(?!(?:自己|[她你我他]|知宥|翩翩)扇)|回(?!头|眸|望|看|身|首)|[她你我了]))", "u"),
];

function selectPacks(ctx: StoryContext, includeRecall: boolean) {
  const { state } = ctx;
  const { calendar, scene, host, location, ending, banquet_wine: wine } = state;
  const now = getStoryMoment(state);
  const end = eventWindow(ctx)?.end ?? now;
  const reached = (day: number, hour = 0) => compare(end, storyMoment(2, day, hour)) >= 0;
  const before = (day: number) => compare(now, storyMoment(2, day)) < 0;
  const flags = new Set(host?.story_flags);
  const jointDeaths = flags.has("joint_deaths") || !!wine?.joint_deaths;
  const cues = stickyText(ctx);
  const pending = new Map<string, string>();
  let dreamClosed = false;
  for (const note of host?.notes ?? []) {
    const entry = matter(note);
    if (!entry) continue;
    if (entry.pending) pending.set(entry.name, entry.text);
    else pending.delete(entry.name);
    if (entry.name === "扬州首梦") dreamClosed = !entry.pending;
  }
  const open = [...pending].map(([name, text]) => name + " " + text).join("\n");
  const sleep = calendar?.milestones.player_first_sleep;
  const dreaming = state.response_point.type === "npc_question_pending" &&
    /梦中|梦里|首梦|扬州旧梦|方院|夺酒坛|粥碗/u.test([scene.location_label, state.response_point.question, cues].join("\n"));
  const awake = flags.has("first_dream_done") || !!(sleep && compare(now, sleep) >= 0 &&
    (dreamClosed || (compare(now, sleep) >= 30 && !dreaming)));
  const chase = state.mansion?.chase?.status;
  const plan = !jointDeaths && wine?.plan_completed && !wine.plan_blocked && !wine.plan_exposed;
  const earlyDanceExit = !before(16) && flags.has("dance_done");
  const inCourtyard = location === "courtyard" || location === "courtyard_outer_wall";
  const active: Record<Pack, boolean> = {
    T1: (reached(10) && before(13)) || state.gate_queue || calendar?.inspection_result != null ||
      ["yongding_gate", "road", "reception_shelter", "pox_temple", "pox_temple_laundry", "observation_ward", "lumberyard"].includes(location) ||
      /木料行|柴棚|槐树胡同|痘神庙|旧场院|棚户/u.test(scene.location_label),
    T1b: reached(10) && !awake,
    T2: (reached(11) && before(15)) || location === "theater" || location === "clothing_shop",
    T3: (reached(11, 12) && before(18)) || location.startsWith("prince_residence") ||
      chase === "active" || chase === "caught" || !!plan || /联手|危局|追逐|被扣/u.test(open),
    T4: (reached(14, 18) && before(17) && !earlyDanceExit) ||
      location === "qianhai_shore" || location === "qianhai_banquet" ||
      (!flags.has("dance_done") && /献舞/u.test(open)) || /过湖/u.test(open) ||
      (state.banquet_scene?.exit?.route === "ice" && !state.banquet_scene.exit.succeeded && !host?.ice_rescue),
    T5: inCourtyard || (!jointDeaths && reached(16)),
    T6: !!ending?.outcome || !!ending?.left_estate || location === "outside_beijing",
  };

  // Only *past* scenes can come back. Guessing a future event cannot
  // preload its script or establish that the player knows it.
  const recall: Partial<Record<Pack, boolean>> = {
    T1: !before(13) && (/永定门|酒车|送酒|老王|顾福|木料行|退队|留观|痘神庙/u.test(cues) || fanRecall.some(rule => rule.test(cues))),
    T1b: awake && /扬州旧梦|扬州梦|旧梦|首梦|梦中|梦里|那场梦|方院|二十四桥/u.test(cues),
    T2: !before(15) && /鸣玉园|唱戏|戏院|荆轲|衣饰铺|老林头.{0,6}(?:门外|初遇)|门外.{0,6}老林头/u.test(cues),
    T3: !before(18) && /主府|小院|联手|厨库|胡旺|危局|追逐|被扣/u.test(cues),
    T4: !before(16) && /夜宴|献舞|跳舞|舞步|冰窟|过湖/u.test(cues),
    // A party can leave an early courtyard visit before T5's normal
    // window. Outside it, require a dated move or an adopted scene.
    T5: !active.T5 && !jointDeaths && /偏院|墙缝|递帖|提讯|病案追查/u.test(cues) &&
      (!!calendar?.milestones.pianpian_courtyard_moved && compare(calendar.milestones.pianpian_courtyard_moved, now) <= 0 ||
        reviewPrefix(ctx).some(b => isStoryBlock(b) && b.scene_meta?.location_label.includes("偏院"))),
  };
  const activePacks = packs.filter(id => active[id]);
  const recalledPacks = packs.filter(id => !active[id] && includeRecall && recall[id]);
  const omittedPacks = packs.filter(id => !active[id] && !recalledPacks.includes(id));
  return { activePacks, recalledPacks, omittedPacks };
}

export function reviewManual(ctx: StoryContext, manual: string, characters: string, includeRecall = true) {
  const slices = template(manual);
  if (!slices) return {
    verified: false, core: manual, active: "", recalled: "", kept: manual, removed: 0,
    minimum: manual.length + characters.length, toc: "", removedRanges: [] as [number, number][],
    activePacks: [] as Pack[], recalledPacks: [] as Pack[], omittedPacks: [] as Pack[],
  };
  const selection = selectPacks(ctx, includeRecall);
  const render = (ids: readonly Slice[]) => ids.flatMap(id => slices.filter(part => part.id === id)
    .map(part => (part.title ? part.title + "\n" : "") + part.text)).join("");
  const core = render(["CORE"]);
  const active = render(selection.activePacks);
  const recalled = render(selection.recalledPacks);
  const kept = [core, active, recalled].filter(Boolean).join("\n\n");
  const omitted = new Set<Slice>(["TOC", ...selection.omittedPacks]);
  const removedRanges = slices.filter(part => omitted.has(part.id)).map(part => part.range.slice() as [number, number]);
  return { verified: true, core, active, recalled, kept, removed: manual.length - kept.length,
    minimum: core.length + characters.length, toc: render(["TOC"]), removedRanges, ...selection };
}
