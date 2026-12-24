import { addStoryMinutes, getStoryMoment } from "../domain/story-clock.js";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { changeForEvent } from "../domain/host.js";
import { checkFastForwardBoundary } from "../domain/fast-forward-boundary.js";
import { checkEventAdvance, witnessedRelays } from "./event-tracking.js";
import { ProposalRejection } from "./proposal-validator.js";
import { checkAttribution, checkPendingAnswer } from "./continuity-review.js";
import { validityConflict } from "./fact-validity.js";
import { witnessConflict } from "./witness-scope.js";
import { conversationScopes, isStoryBlock, recentTurnLimit, reviewPrefix } from "./recent-history.js";

// These four memories have different witnesses. Knowing who taught one
// movement cannot confer knowledge of all the others. Delimit the author's
// blockquotes by their own text, independent of TOC or scene-pack parsing.
const memories = [
  { start: /^崇祯十六年/u, detail: /端茶.{0,16}(?:舞|袖|偷看|小丫头)|(?:看舞|飞袖|偷学|学舞|绮罗阁).{0,16}端茶/u },
  { start: /^有一晚,客人散/u, detail: /(?:房里|回房|床沿|矮凳).{0,18}(?:仰|下腰)|(?:仰|下腰).{0,12}(?:床沿|矮凳)|倒着看见.{0,8}窗|(?:夜里|夜深|练舞|下腰).{0,18}腰.{0,4}(?:疼|痛)/u },
  { start: /^她最喜欢的却是另一处舞步/u, detail: /(?:月下|月光|月色|石板).{0,15}(?:跳|跃|过桥)|桥上.{0,8}跳|(?:一步|舞步)[^，。！？]{0,6}桥(?:头|上)[^，。！？]{0,5}落(?:下|地)/u },
  { start: /^北京前几日落了雪/u, detail: /春杏.{0,16}(?:打拍|竹|敲|练舞)|雪地.{0,12}(?:练舞|打拍)|(?:打拍|练舞).{0,8}春杏/u },
] as const;
const normalized = (text: string) => text.normalize("NFKC").replace(/[“”‘’「」『』"'\s]/gu, "").replace(/。/gu, ".");
const denial = /不知|没(?:有)?见过|没(?:有)?听过|不记得|从未|并未|尚未/u;
const attribution = /(?:你|知宥).{0,5}(?:记得|知道|想起|见过|回忆|认出)|(?:她|翩翩).{0,8}(?:提过|告诉过你|说起过|同你说过|对你说过|跟你讲过)/u;

const unquoted = (text: string) => text.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"/gu, "");
const darkness = /伸手不见五指|漆黑一片|一片漆黑|(?:屋里|四下|室内|周围)全黑|[暗黑]得什么[也都]看不见|(?:一丝|一点|半点)光[亮线]?[也都]?(?:没|不见)|没有(?:一丝|半点)光/u;
const illumination = /(?<![一半])(?:点|挑|擦|燃)(?:上|起|亮|着|燃)?了?.{0,4}(?:灯|烛|火把|火折)|亮起.{0,5}(?:灯|火光)|(?:灯|烛).{0,3}亮[了起]|(?:月光|天光|雪光|微光|灯光|火光).{0,10}(?:照|漏|透|洒|映|落)|(?:透|漏|照|洒)进.{0,6}(?:光|亮|灰白)|天亮了/u;
const uncertainView = /猜|仿佛|也许|可能|似乎|像是|要是|倘若|如果|未必|大概|或许|难辨|看不|认不|辨不|[没未](?:有|能)?[看见点亮辨读认]|不(?:再|曾|去|用|想|打算)?(?:点|开|推|走|动|移)|[？?]/u;

// Only the immediately preceding scene can establish a blackout.
function darkScene(ctx: StoryContext, history: StoryContext["history"]) {
  if (ctx.command.command_type !== "player_action" || ctx.decision || ctx.fate || ctx.fact_edit) return false;
  const id = history.at(-1)?.candidate_id;
  if (!id) return false;
  const place = ctx.history_moments?.find(m => m.candidate_id === id)?.location_label;
  if (place && place !== ctx.state.scene.location_label) return false;
  let dark = false;
  for (const block of history) {
    if (block.candidate_id !== id || block.kind !== "narration") continue;
    for (const part of unquoted(block.text).split(/[，。；！？\n]/u)) {
      if (darkness.test(part) && !/记得|回想|想起|原先|窗外|门外/u.test(part)) dark = true;
      else if (!uncertainView.test(part) && illumination.test(part)) dark = false;
    }
  }
  return dark && !unquoted(ctx.command.payload.text).split(/[，。；！\n]/u).some(part => !uncertainView.test(part) &&
    (illumination.test(part) || /(?:打开|推开|拉开|开)(?:了)?(?:门|窗|帘)|(?:走|移|挪|退)出|到.{0,5}(?:外面|街上|亮处)|借光|等到天亮/u.test(part)));
}

const darknessHint = "前一刻明确全黑，光线与所在处未改变。只写实际可察的轮廓、触感和声息，分清猜测与回忆。不能临时添光源、看清细纹或辨出纸面书写细节。";
function seesInDarkness(text: string) {
  for (const sentence of unquoted(text).split(/[。；！\n]/u)) {
    if (/记得|记忆|回忆|想起|原先|(?:早已|本就|也)知道|熟悉|凭印象|假如|倘若|要是|如果/u.test(sentence)) continue;
    let tactile = false;
    for (const part of sentence.split(/[，、,]/u)) {
      if (uncertainView.test(part) || /不见|没有|无光|模糊|隐约|似有|看得不|什么|谁的/u.test(part)) continue;
      if (illumination.test(part)) return true;
      if (/轮廓|影子|依稀/u.test(part)) continue;
      if (/摸|触|指腹|手感|听|闻|嗅/u.test(part)) tactile = true;
      const vision = /(?:看|瞧|辨|认|读)(?:得)?(?:清|出|见|明白)/u.test(part);
      if (vision && /字|纹|墨|印章|落款|颜色|笔画|图案|花样/u.test(part)) return true;
      if (!tactile && /(?:信|纸|笺|上[面头])(?:上|里|面)?写[的着了]|(?:行距|字距|字迹|笔画|纹路|墨迹)(?:很|不|格外|十分|分外)?[均匀窄宽整齐清楚密疏深浅浓淡]/u.test(part)) return true;
    }
  }
  return false;
}

function dancePassages(manual: string) {
  const start = manual.search(/<a\s+id=["']dance-15["']|^###\s+登台与献舞|^>\s*崇祯十六年的春天/mu);
  const passages = new Map<string, number>();
  if (start < 0) return passages;
  let active = -1;
  for (const line of manual.slice(start).split(/\r?\n/u)) {
    if (line.startsWith('<a id="banquet-gaze"') || line.startsWith("### 曲终")) break;
    if (!line.startsWith(">")) continue;
    const text = normalized(line.slice(1));
    if (!text) continue;
    if (text.startsWith("什刹海上月色正好")) break;
    if (text.startsWith("今夜的笛声")) active = -1;
    // A copy edit to the opening words must not attach the rest of the
    // memory to its predecessor. Use details only inside authored quotes.
    const opening = memories.findIndex(m => m.start.test(text));
    const index = opening >= 0 ? opening : memories.findIndex(m => m.detail.test(text));
    if (index >= 0) active = index;
    if (active >= 0) passages.set(text, active);
  }
  return passages;
}

function intercuts(ctx: StoryContext, manual: string) {
  const passages = dancePassages(manual);
  const labels = new Map<string, string>();
  const shown = new Set<number>();
  const told: string[] = [];
  const history = reviewPrefix(ctx);
  function identify(text: string) {
    const line = normalized(text);
    const exact = passages.get(line);
    if (exact !== undefined) return [exact];
    // A single narration block may join memories and visible stage action.
    const parts = new Set<number>();
    for (const [paragraph, index] of passages) {
      if (paragraph.length >= 10 && line.includes(paragraph)) parts.add(index);
      // Old saves can contain the previous wording of a long paragraph.
      // A shared full opening or closing clause still identifies the prose.
      else if (paragraph.length >= 24 && line.length >= 24 &&
          (line.includes(paragraph.slice(0, 24)) || line.includes(paragraph.slice(-24)))) parts.add(index);
    }
    return [...parts];
  }
  for (const b of history) {
    if (b.kind !== "narration" && b.kind !== "dialogue") continue;
    const found = identify(b.text);
    if (found.length) {
      for (const index of found) shown.add(index);
      labels.set(b.block_id, "演出往事，仅玩家看到");
    } else if (b.kind === "dialogue" && b.speaker?.identity_confirmed && b.speaker.speaker_id === "pianpian") {
      told.push(b.text);
    }
  }
  return { labels, shown, told, passages, identify, dark: darkScene(ctx, history) };
}

// Follow the same event translation as approval, including legacy delivered
// messages that become player facts, and count elapsed time only once.
function proposedChanges({ ruling, events }: NarrativeProposal) {
  const changes = events.flatMap(event => event.type === "host_recorded" ? event.change : changeForEvent(event) ?? []);
  if (ruling) changes.push(ruling);
  return changes;
}

// Injected narrators need no book I/O for drafts with no knowledge claims.
export function reportedKnowledge(proposal: NarrativeProposal, changes = proposedChanges(proposal)) {
  return [
    ...changes.flatMap(c => c.facts ?? []),
    ...changes.flatMap(c => c.memories?.filter(m => m.shared).map(m => m.fact) ?? []),
    ...proposal.events.flatMap(e => e.type === "npc_learned" && e.publicly_known ? [e.fact] : []),
    ...proposal.blocks.filter(b => b.kind === "narration" && attribution.test(b.text)).map(b => b.text),
  ];
}

export function checkClockAlignment(ctx: StoryContext, proposal: NarrativeProposal, minutes: number) {
  const anchors: [RegExp,number,number][] = [
    [/午时到了|日影落到.*正中|晌午到了/u,660,810],
    [/掌灯时分|掌了灯|上了灯|华灯初上|晚饭后|入夜了|夜幕降临/u,1050,1440],
    [/日影偏西|日落|黄昏|傍晚|暮色四合/u,990,1440],
    [/夜深了|三更|子时|夜半/u,1260,1440],
  ];
  let last: [string,number,number] | undefined;
  for (const b of proposal.blocks) {
    if (b.kind !== "narration") continue;
    for (const s of unquoted(b.text).split(/[。！？；\n]/u)) {
      if (/若|倘|如果|要是|打算|准备|约|等(?:到|至|着)|最迟|再来|再说|明日|明天|昨夜|昨晚|昨日|记得|想起|回忆|曾经|以前|仿佛|似乎|像|未到|还没到|尚早|听说|据说|传闻/u.test(s)) continue;
      // Follow the order of the beats, even when dusk and waking share a sentence.
      // An evening mentioned before waking isn't the final time of an overnight turn.
      let final = s;
      for (const beat of s.matchAll(/[^，,]+/gu)) {
        const part = beat[0];
        if (/未醒|没醒|还没|尚未|不等|不曾|未曾|之前|以前|等到|待到/u.test(part)) continue;
        if (/天亮|清晨|翌日|次日|醒来|醒过来|醒转/u.test(part) ||
            (proposal.ruling?.sleep?.outcome === "overnight_completed" && /睁开眼|再睁眼|天色(?:已|已经)?(?:泛白|大亮)|晨光/u.test(part))) {
          final = s.slice(beat.index);
          last = undefined;
        }
      }
      let pos = -1;
      for (const [pattern,min,max] of anchors) {
        const match = pattern.exec(final);
        if (match && match.index > pos && !/(?:并未|尚未|未到|还没|不到|还没有|没到|不曾)$/u.test(final.slice(0, match.index))) {
          last = [match[0],min,max];
          pos = match.index;
        }
      }
    }
  }
  if (!last) return;
  const now = getStoryMoment(ctx.state);
  const end = addStoryMinutes(now,minutes);
  const m = end.minute_of_day;
  if ((m < last[1]-120 || m > last[2]+120) && !(last[2] === 1440 && m <= 120))
    throw new ProposalRejection("context boundary: clock alignment",
      "起点"+JSON.stringify(now)+" 推算终点"+JSON.stringify(end)+" 与正文「"+last[0]+"」冲突，请对齐正文停点或校正 minutes。");
}

function guard(ctx: StoryContext, proposal: NarrativeProposal, scope: ReturnType<typeof intercuts>) {
  const { blocks } = proposal;
  if (!ctx.fact_edit && ctx.command.command_type !== "ooc_question") {
    checkAttribution(ctx, blocks, proposal.ruling);
    checkPendingAnswer(ctx, proposal);
    if (scope.dark && blocks.some(b => b.kind === "narration" && seesInDarkness(b.text))) {
      throw new ProposalRejection("context boundary: darkness", darknessHint);
    }
    const hearing = witnessConflict(ctx, proposal);
    if (hearing) throw new ProposalRejection("context boundary: witness", hearing);
    const validity = validityConflict(ctx, proposal);
    if (validity) throw new ProposalRejection("context boundary: fact validity", validity);
  }
  const changes = proposedChanges(proposal);
  const elapsed = changes.reduce((n, c) => n + (c.minutes ?? 0), 0);
  if (!ctx.fact_edit && ctx.command.command_type !== "ooc_question") checkClockAlignment(ctx, proposal, elapsed);
  const issue = checkEventAdvance(ctx, elapsed, changes.flatMap(c => c.notes ?? []), blocks, {
    timeOnly: !proposal.events.length && !proposal.decision && proposal.response_point.type === "free_action" &&
      !!proposal.ruling && Object.keys(proposal.ruling).every(key => key === "minutes") && !checkFastForwardBoundary(proposal),
    appointments: changes.flatMap(c => c.appointments ?? []), dispatches: changes.flatMap(c => c.dispatches ?? []),
  });
  if (issue) throw new ProposalRejection("context boundary: unresolved event", issue);
  if (!ctx.fact_edit && changes.some(c => c.dispatches?.some(d => d.stage === "delivered") ||
      c.notes?.some(note => /^【已结·府门传话\d+】已送达[｜|]/u.test(note))) &&
      !witnessedRelays(ctx, changes, proposal)) {
    throw new ProposalRejection("context boundary: unverified relay",
      "送达记录没有对应的当面转告。核对受托人、地点和这趟口信，用代收人的署名对白说出原话。若只打了招呼或尚未转告，就保留代收状态。");
  }

  // Also protect a flashback presented for the first time in this very draft.
  const shown = new Set(scope.shown);
  const told = [...scope.told];
  for (const block of blocks) {
    const found = scope.identify(block.text);
    for (const index of found) shown.add(index);
    if (!found.length && block.kind === "dialogue" && block.speaker === "pianpian") told.push(block.text);
  }
  if (!shown.size) return;
  // A denial does not prove a source. Nor can a denial at the end of one
  // paragraph exempt an earlier claim or disclose the details by negation.
  const sentences = (line: string) => line.split(/(?<=[。！？\n])/u);
  const learned = [...ctx.state.facts, ...ctx.state.shared_knowledge ?? [], ...told].flatMap(sentences)
    .filter(line => !denial.test(line));
  const claims = reportedKnowledge(proposal, changes).flatMap(sentences);
  for (const index of shown) {
    const matches = (line: string) => {
      if (memories[index]!.detail.test(line)) return true;
      const text = normalized(line);
      return text.length >= 8 && [...scope.passages].some(([passage, group]) => group === index &&
        (passage.includes(text) || (passage.length >= 8 && text.includes(passage))));
    };
    if (claims.some(matches) && !learned.some(matches)) {
      throw new ProposalRejection("context boundary: player-only intercut",
        "这段插叙仅玩家看过，知宥没有见闻来源。只写他能看见的舞台动作，不将练舞往事记入他的事实。");
    }
  }
}

/** The live model and injected narrators share the same pure boundary. */
export function reviewNarrativeBoundaries(ctx: StoryContext, proposal: NarrativeProposal, manualText: string) {
  if (ctx.command.command_type === "ooc_question") return;
  guard(ctx, proposal, intercuts(ctx, manualText));
}

const quotation = /「[^」\n]+」|“[^”\n]+”|『[^』\n]+』|"[^"\n]+"/gu;
const originQuestion = /从哪[里儿]?听|怎么知道|如何得知|怎么晓得|哪[里儿]得知|怎么会(?:知道|晓得|听过)|从何(?:处)?(?:听|得知)|谁(?:跟你说|教你|告诉你)/u;

// Mark the original, attributed line in the transcript itself. Do not copy
// private text into instructions, or treat the end of a turn as its start.
function markEarlierSpeech(ctx: StoryContext, input: string, labels: Map<string, string>) {
  if (!/(?:那|这|哪|一)(?:句|段|首)|原话|原句/u.test(input)) return false;
  const history = reviewPrefix(ctx).filter(isStoryBlock);
  const recent = new Set([...new Set(history.map(b => b.candidate_id))].slice(-recentTurnLimit));
  const contact = new Map(ctx.history_moments?.map(m => [m.candidate_id, m.visibility]));
  const scopes = conversationScopes(ctx);
  const speech = history.filter(b => recent.has(b.candidate_id) && b.kind === "dialogue" &&
    b.speaker?.identity_confirmed && !labels.has(b.block_id) && !scopes.has(b.block_id) &&
    contact.get(b.candidate_id) === "face_to_face");
  // An explicit quotation is stronger than a reference to “that line”.
  // For the latter require an actual quotation inside someone's speech.
  // Outer dialogue marks alone aren't evidence of recitation.
  const direct = speech.filter(b => [...b.text.matchAll(quotation)].some(q => input.includes(q[0])));
  const possible = direct.length ? direct : speech.filter(b => [...b.text.matchAll(quotation)].some(q =>
    /(?:句|段|首|念|背|读|唱|吟|引)(?:了|道|的|是)?[：:，,\s]*$/u.test(b.text.slice(0, q.index))));
  if (possible.length !== 1) return false;
  const source = possible[0]!;
  const speaker = source.speaker!.display_name;
  if (speech.some(b => b.speaker!.display_name !== speaker && input.includes(b.speaker!.display_name))) return false;
  labels.set(source.block_id, "追问的原话在这里。按此处署名和原文，连同当场的改口一起看。追溯来由止于此句。");
  let first = true;
  for (const later of history.slice(history.indexOf(source) + 1)) {
    if ((!first && later.kind !== "player_action") || labels.has(later.block_id)) continue;
    const prior = scopes.get(later.block_id);
    labels.set(later.block_id, (prior ? prior + "。" : "") + "在被问的原话之后。只供承接现状，不能作为当时的依据。");
    first = false;
  }
  return true;
}

// Use stage directions, never the contents of a quotation, to distinguish
// a limited view from a later full showing of the same object.
function limitedView(input: string) {
  let partial = false;
  for (const clause of unquoted(input).split(/[，。！？；\n]/u)) {
    if (/倘若|假如|如果|打算|准备|想要/u.test(clause)) continue;
    const limited = /(?:只|仅)(?:给.{0,3})?(?:展开|掀|揭|打开|取出|露|翻|亮|展示|拉开|(?:让|给).{0,4}(?:看|瞧))/u;
    const portion = /角|缝|半|一[边面端截段层侧部分点]|局部|表面|外面|正面|反面/u;
    const covered = /(?:仍|还|一直|继续)(?:旧|然)?(?:被|用手)?(?:遮|挡|盖|按|压|藏|叠|折|扣)(?:着|住|在|起)/u;
    if (limited.test(clause) && portion.test(clause) || covered.test(clause) && (portion.test(clause) || /下面|底下|里[面头]/u.test(clause))) partial = true;
    else if (/(?:整个|全部|完全|全都|彻底)(?:摊开|展开|打开|掀开|揭开|露出|翻开)/u.test(clause) &&
        !/不|没|未/u.test(clause)) partial = false;
  }
  return partial;
}

export function perspective(ctx: StoryContext, book: string) {
  const scope = intercuts(ctx, book);
  const excluded = new Set(scope.labels.keys());
  const instructions: string[] = [];
  if (scope.dark) instructions.push(darknessHint);
  const input = ctx.command.command_type === "player_action" ? ctx.command.payload.text : "";
  const asksForReply = /(?:那时|当时|那日|从前|原先|那会儿).{0,10}(?:怎么说|怎么答|说了什么|说的什么|如何回答|怎么回)/u.test(input) ||
    /(?:复述|重述)[^，。！？]{0,8}(?:原句|原话)/u.test(input);
  if (asksForReply) instructions.push("由当事人在正戏中回答。无记录就保留不确定。");
  if (scope.shown.size) instructions.push("舞中插叙仅给玩家看。知宥只知亲历或获告的学舞经过，站位沿用本场。");
  // A private object warrants context, never a permanent blacklist for words
  // that someone might naturally say or remember in another conversation.
  const hidden = (line: string) => /写|落笔|题诗|画|绘/u.test(line) &&
    /藏起|藏在|藏入|收在袖|收进袖|塞进袖|不示人|没有示人|没给.+看|不给.+看/u.test(line);
  if (hidden(input) || reviewPrefix(ctx).some(b => b.kind === "player_action" && hidden(b.text))) {
    instructions.push("私下藏起的作品只按已展示或转述的部分回应。看见成品不等于目睹创作。");
  }
  if (limitedView(input)) {
    instructions.push("只认露出的部分。遮挡面内容未知，不擅自揭开或反复要求展示。");
  }
  const reports = [...input.matchAll(quotation)].some(q => {
    const lead = input.slice(0, q.index).split(/[。！？；」”\n]/u).at(-1)!;
    return !/心想|暗想|默念|写|没说|不说/u.test(lead) && /我(?:曾|当时|那时)?(?:独自|一个人|独个儿|单独)/u.test(q[0]);
  });
  if (reports) {
    instructions.push("独处经历以当事人本次转述为限，设想不是亲历。");
  }
  if (originQuestion.test(input)) {
    const located = markEarlierSpeech(ctx, input, scope.labels);
    instructions.push((located ? "按近期经过所标原话及署名回答。" :
      "来由不明时保留疑问。") +
      "追溯止于发言当时，没听过也可能说过。");
  }
  const review = (proposal: NarrativeProposal) => guard(ctx, proposal, scope);
  return { instructions, excluded, labels: scope.labels, review, asksForReply };
}
