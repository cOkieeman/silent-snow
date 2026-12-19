import type { StoryContext } from "@xueluo/contracts/internal";
import { unpunctuated } from "../domain/phrase-match.js";
import type { EvidenceSource } from "./evidence-recall.js";

type Block = StoryContext["history"][number];
const farewell = /道[了过]?别|告别|分别|作别|分手|辞别|告辞|分开/u;
const travel = /同行|同路|并肩|结伴|走到|走至|行至|送到|送至|赶到|挪到|移步|穿过|转到|转至|抵达|来到|一路|(?:两人|二人|你们|一起|一同|一道|陪她|陪他).{0,8}(?:到|走|往|去|过|离开|出了)/u;
const jointActor = /同行|同路|并肩|结伴|两人|二人|你们|咱们|我们|一起|一同|一道|陪[她他你我]|送[她他你我](?:到|至|出|回)/u;
const jointMove = /同行|同路|并肩|结伴|走到|走至|行至|送到|送至|赶到|移步|穿过|转到|转至|抵达|来到|离开|出了|进了|往.{1,6}(?:走|去)|到.{1,8}(?:桥|街|巷|铺|店|馆|庙|门|口|岸|院|堂|棚|船)/u;
const localStep = /(?:送[她他你我]?到?|走到|行至|移步|挪到)(?:阶[边下前]|门[口边外前]|檐下|廊下|堂前|桌旁|窗[边前]|院门)/gu;
const soloBreak = /独自|一人|转身(?:离|往|向|进|出|走|去)|远了|去远|不见了/u;
const plan = /约[好在定于去下明次二]|相约|之约|另约|改约|说定|定好|商定|答应|打算|计划|盼着|相邀|届时|下回|明[日儿天]|改[到在]/u;
const mention = /提起|提到|谈到|说起|说到|聊到|讲起|听说|问起|打听|提及|谈起|聊起/u;
const completed = /喝[了过]|吃[了过]|聊[了过]|听[了过完]|去过|见[了过]面|曾在|已在|已经|当场/u;
const shopMeeting = /(?:在|于)(.{1,12}?[铺店馆坊摊])(?:旁边?|檐下|门[口外前]|里|外)?(?:相遇|初遇|相见|见面|碰面|会面|道别|告别)/u;
const clauses = (line: string) => line.split(/[，,。！？；;!?\n]/u);

// Only an independently authorized, verbatim utterance can precede the
// listener's reply. Never send the player's whole action or infer speech
// from inventory changes, a shared topic or the mere fact of being present.
export function precedingSpeech(source: Block[], reply: Block, grants: readonly EvidenceSource[]) {
  const actions = source.filter(b => b.kind === "player_action");
  const action = actions[0];
  if (actions.length !== 1 || !action || action.turn_id !== reply.turn_id || action.seq >= reply.seq ||
      !reply.speaker?.identity_confirmed || !reply.speaker.speaker_id) return;
  const listener = reply.speaker.speaker_id;
  if (source.some(b => b.kind === "dialogue" && (!b.speaker?.identity_confirmed ||
      b.speaker.speaker_id !== listener || b.turn_id !== action.turn_id))) return;
  const eligible = grants.filter(g => g.block_id === action.block_id && g.candidate_id === action.candidate_id &&
    !g.matterId && g.witnesses.includes(listener) && g.witnesses.includes("zhiyou"));
  const range = eligible.length === 1 && eligible[0]?.range;
  if (!range) return;
  const [start, end] = range;
  const text = action.text.slice(start, end);
  const quoted = action.text.slice(start - 1, end + 1);
  if (start < 1 || end >= action.text.length || !/^(?:「[^「」]+」|“[^“”]+”|『[^『』]+』|"[^"]+")$/u.test(quoted) ||
      /[「」“”『』‘’"\n]/u.test(text) || action.text.slice(end + 1).trim()) return;
  const before = action.text.slice(0, start - 1).trim();
  if (before) {
    const to = /^我(?:笑着|笑|轻声)?(?:对|向|朝|跟)?(\p{Script=Han}{1,4}?)(?:说|问|道|答道|说道)[：:]$/u.exec(before)?.[1]
      ?? /^我(?:笑着|笑|轻声)?(?:问|告诉|答)(\p{Script=Han}{1,4})[：:]$/u.exec(before)?.[1];
    if (!to || (to !== "她" && !reply.speaker.display_name.endsWith(to))) return;
  }
  return { seq: action.seq, kind: "player_action" as const, speaker: "知宥", text };
}

// Only use narration as a veto. Require joint motion within the same clause
// before parting so farewell blessings ("一路小心"), story retellings, stepping
// to the doorway ("送你到阶边"), or post-farewell solo travel do not misfire.
export function movedBeforeParting(source: Block[], shared: string[], previous?: string) {
  const check = (text: string, kind: "shared" | "dialogue" | "narration") => {
    for (const part of clauses(text)) {
      if (plan.test(part) || mention.test(part)) continue;
      const before = part.split(farewell, 1)[0]!;
      const step = before.replace(localStep, "");
      if (kind === "narration") {
        if (soloBreak.test(before)) break;
        if (jointActor.test(step) && jointMove.test(step)) return true;
      } else if (kind === "dialogue") {
        if ((jointActor.test(step) && jointMove.test(step)) ||
            /(?:走到|来到|送到|行至|到了)这(?:里|儿|边|处|桥|街|巷|铺|店|门|口)?/u.test(step)) return true;
      } else if (jointActor.test(step) && jointMove.test(step)) {
        return true;
      }
      if (!farewell.test(part)) continue;
      const at = /在(.{2,12}?)(?:匆匆|才)?(?:道[了过]?别|告别|分别|作别|分开)/u.exec(part)?.[1];
      if (at && !/^(?:这[儿里边处]|此处|原处|原地)$/u.test(at) &&
          previous && !previous.includes(at) && !at.includes(previous)) return true;
      break;
    }
    return false;
  };
  if (shared.some(line => check(line, "shared"))) return true;
  return source.some(b =>
    (b.kind === "dialogue" && check(b.text, "dialogue")) ||
    (b.kind === "narration" && check(b.text, "narration")));
}

// A place name in a promise isn't proof of a visit. Compare only location
// keys this way, never change the spelling of saved text or verbatim quotes.
const key = (text: string) => unpunctuated(text).replaceAll("的", "");

// In a witnessed plan "东街东头第一家茶馆" can refer to "东街茶馆".
function locate(line: string, place: string) {
  const start = line.indexOf(place);
  if (start !== -1) return { start, end: start + place.length };
  for (let split = 2; split <= place.length - 2; split++) {
    const head = place.slice(0, split), tail = place.slice(split);
    for (let i = line.indexOf(head); i !== -1; i = line.indexOf(head, i + 1)) {
      const end = line.indexOf(tail, i + head.length);
      if (end !== -1 && end - i - head.length <= 6) return { start: i, end: end + tail.length };
    }
  }
}

export function placeGuard(joint: Set<string>, solo: Set<string>, origins: Set<string>,
  shared: string[], dialogue: string[]) {
  const visited = [...joint].map(key);
  const facts = shared.flatMap(clauses).map(key);
  const disclosed = [...facts, ...dialogue.map(key)];
  // A shop in a comparison may never be a scene at all. Only check
  // explicit meeting claims, leaving the original comparison intact.
  const unsupportedShopMeeting = (line: string) => {
    const match = shopMeeting.exec(line);
    if (!match || !visited.length || plan.test(line.slice(0, match.index + 1))) return false;
    // Use the longest attested name, dropping preceding qualifiers such as 雪夜.
    let shop = match[1]!;
    while (shop.length >= 2 && !disclosed.some(s => s.includes(shop))) shop = shop.slice(1);
    return shop.length >= 2 && !visited.some(s => s.includes(shop)) &&
      !facts.some(s => !plan.test(s) && shopMeeting.exec(s)?.[1]?.endsWith(shop));
  };
  const restricted = [...solo].map(key).filter(place => place.length >= 2 &&
    !visited.some(known => known.includes(place)) &&
    !facts.some(fact => !plan.test(fact) && !mention.test(fact) &&
      /两人|二人|一同|一起|同在|共同|翩翩与知宥|知宥与翩翩/u.test(fact) &&
      ["在", "来到", "抵达", "走进", "进了"].some(verb => fact.includes(verb + place))))
    .map(place => ({ place, mentioned: disclosed.some(line => locate(line, place)) }));
  const prior = [...origins].map(key).filter(Boolean);
  return (text: string) => {
    if (dialogue.includes(text) || shared.includes(text)) return false;
    return clauses(text).map(key).some((line, i, parts) => {
      if (unsupportedShopMeeting(line)) return true;
      if (farewell.test(line) && prior.some(origin => {
        const at = line.indexOf(origin);
        return at >= 0 && !travel.test(line.slice(at).split(farewell, 1)[0]!);
      })) return true;
      return restricted.some(({ place, mentioned }) => {
        const match = locate(line, place);
        if (!match) return false;
        if (!mentioned) return true;
        // “约好在茶馆” names the destination. “在茶馆约好” claims a visit.
        const before = line.slice(0, match.start);
        const tail = line.slice(match.end);
        const promise = plan.test(before) || tail.startsWith("之约") || tail === "约定";
        if (completed.test(line) || farewell.test(line) || (!promise && !mention.test(before))) return true;
        const next = parts[i + 1] ?? "";
        return /(?:在|到)(?:那[里儿家]|该处|此处)/u.test(next) && (completed.test(next) || farewell.test(next));
      });
    });
  };
}

// Keep only a directly addressed, bounded request. Neither private framing
// nor the rest of the player's utterance belongs in the shared summary.
export function repeatRequest(source: Block[]) {
  const actions = source.filter(b => b.kind === "player_action");
  if (actions.length !== 1 || source.some(b => b.kind === "dialogue" &&
    (!b.speaker?.identity_confirmed || b.speaker.speaker_id !== "pianpian"))) return;
  const speech = /^我(?:笑着|笑|又|轻声)?(?:(?:答|问|告诉)林?翩翩|(?:向|对|跟)林?翩翩(?:说|问|道|答道|说道))\s*[：:]\s*[「“]([^」”「“\n]+)[」”]$/u
    .exec(actions[0]!.text.trim())?.[1];
  const request = speech?.match(/(?:^|[。！？])((?:请你|你|能否|可否|能不能|请)再(?:说|讲|念|重复)一遍)(?=[，。！？]|$)/u)?.[1];
  if (request) return "知宥请翩翩复述，原话有「" + request + "」。";
}

// Resolve the actor within the same clause as the request. A different
// question from Zhiyou in the same recap does not establish attribution.
export function restatement(text: string) {
  // A leading “应某人之请，” belongs to the following action only.
  const linked = text.replace(/(应(?:方?知宥|林?翩翩|他|她)[的之]?(?:请求?|要求))[，,]\s*/gu, "$1");
  const parts = clauses(linked).filter(part => /复述|重复|重说|(?:说|讲|念)了?一遍/u.test(part));
  const asked = (part: string) => /(?:知宥|他).{0,4}(?:请|让|要求|央求)(?:她|林?翩翩)|应(?:方?知宥|他)[的之]?(?:请求?|要求)/u.test(part);
  return {
    requested: parts.some(asked),
    reversed: parts.some(part => /(?:翩翩|她).{0,4}(?:请|让|要求|央求)(?:方?知宥|他)|应(?:林?翩翩|她)[的之]?(?:请求?|要求)/u.test(part)),
    volunteered: parts.some(part => !asked(part) && /主动|自发|自行/u.test(part)),
  };
}

// Only use time expressions appearing in the actual exchange. The end-of-turn
// clock belongs to the meeting, not to a proposal about a later meeting.
const slot = /[子丑寅卯辰巳午未申酉戌亥](?:初|正|时)(?:[一二三]刻)?|(?<!\d)(?:[01]?\d|2[0-3])[:：][0-5]\d(?!\d)|[零〇一二两三四五六七八九十\d]{1,3}点(?:半|钟)?|清晨|清早|早晨|早上|上午|午前|中午|正午|午后|下午|傍晚|黄昏|晚上|夜里|夜半|[一二三四五]更天/gu;
const slots = (text: string) => new Set(text.match(slot) ?? []);
const revision = /改[为作成到在约]|另约|改口|另择|作废|取消/u;
const scheduledChange = (text: string) => plan.test(text) || revision.test(text) || text.includes("应下") || text.includes("见面");
// A suggestion can help locate an old proposal. On its own it cannot
// establish that a sentence about a shared activity restates the ledger.
const schedule = (text: string) => scheduledChange(text) || text.includes("提议") || text.includes("不如");

type Exchange = { turn: number; blocks: { kind: string; text: string }[]; shared: string };

// Detect ambiguity, not intent. A time in a reply may be a rejected
// alternative. It is never sufficient evidence of authorship or agreement.
export function scheduleEvidence(rows: Exchange[], ledger: Map<number, string[]>, shared: string[]) {
  if (ledger.size) {
    // Only the turn with a typed change was superseded. Older untyped
    // counteroffers are still evidence, in the original adoption order.
    const versions = new Set([...ledger.values()].flat());
    const mentionsTime = (text: string) => slots(text).size > 0;
    const restatesPlan = (text: string) => mentionsTime(text) || scheduledChange(text);
    const records = shared.filter(line => versions.has(line) || mentionsTime(line) || schedule(line));
    return { turns: new Set(ledger.keys()), timeline: records, facts: records.join("\n"), mentionsTime, restatesPlan };
  }
  // Legacy saves only. Never infer or override a typed version from prose.
  const records = rows.filter(row => schedule(row.shared));
  const options = new Set<string>();
  let contested = false;
  for (const row of records) {
    const local = slots(row.shared);
    // A comparison in the answer alone need not be a change of plan.
    // Compare the authorized opening with the record of the exchange.
    for (const line of row.blocks) {
      if (line.kind === "player_action") for (const time of slots(line.text)) local.add(time);
    }
    for (const time of local) options.add(time);
    if (local.size > 1) contested = true;
  }
  if (!contested && (options.size < 2 || !records.some(row => revision.test(row.shared)))) return;

  // Do not choose a winner. The most recent turn could describe a different
  // engagement. Preserve each complete record, including conditional replies.
  return {
    turns: new Set(records.map(row => row.turn)), timeline: undefined,
    facts: records.map(row => row.shared.replace(/([。！？])；/gu, "$1")).join("\n"),
    mentionsTime(text: string) { return slots(text).size > 0; },
    restatesPlan(text: string) { return slots(text).size > 0 || revision.test(text); },
  };
}
