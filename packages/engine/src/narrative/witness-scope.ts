import { PublicNpcRoleSchema, type NarrativeProposal, type StoryContext } from "@xueluo/contracts/internal";
import { adoptedMoments, turnPositions } from "./memory-order.js";
import { isStoryBlock, recentTurnLimit, reviewPrefix } from "./adopted-history.js";

type Block = StoryContext["history"][number];
type Moment = NonNullable<StoryContext["history_moments"]>[number];
type Charge = { amount: string; purpose: string };
type Errand = { away: string; start: number; end: number; paid: Charge[] };
type Span = {
  block: Block;
  turn: number;
  mode: "private" | "aside" | "apart" | "wall" | "unknown" | "partial" | "open";
  speaker?: string;
  absent: string[];
  moment: Moment;
  reports?: string[];
  errand?: Errand;
};

const quotes = /「([^」\n]+)」|“([^”\n]+)”|"([^"\n]+)"|『([^』\n]+)』/gu;
const thought = /心(?:里|中)?(?:暗|默|盘算|想|念|记|道)|暗想|默念|腹诽|心底|脑海|暗自|没有说出口|没说出口|没开口|未出声|不出声|只在纸上|不让.{0,8}[听看]|藏起|不示人/u;
const aside = /(?:只|单独|私下|悄悄)(?:对|向|跟|告诉|问|说给)|耳语|附耳/u;
const part = /目送(?:着)?你|你目送|你(?:独自|一个人)(?:走|离|往|去|前往|出|来到)|你(?:转身)?离开(?:了)?她|你(?:独自)?(?:拐过|绕过)(?:街角|巷口|转角|院墙)|(?:她|林?翩翩)在原地等候|你(?:与|同|和)她分开|她(?:已|独自|转身)?(?:走远|离开|告辞)|你(?:独自|单独)一人|只剩(?:下)?你一人|(?:林?翩翩|她)(?:仍|还|却|便|就|先)?(?:停|留|等)在(?:原地|原处|外头|外面|远处)|(?:只|仅|单)(?:对|让|向|告诉|说给)你(?:一个|一)人|(?:你|他)(?:避开|支开)(?:了)?(?:林?翩翩|她)/u;
const meet = /你(?:又|终于|原路)?回到|回到她(?:身边|跟前|面前)|她(?:又|也)?(?:回来|走近|迎上|来到你)|(?:重|再)逢|(?:你|她)们(?:又|再)?(?:碰面|会合)|(?:你|来路|原路)(?:又|原路)?折回|(?:林?翩翩|她)见你回来/u;
const modeLabels = {
  private: "未公开，想法或私藏不作旁人的见闻",
  aside: "私下说的话，只限明确的听者",
  apart: "分开时，仅当事人知情，重逢不会自动转达",
  wall: "隔墙，只可能听到声响，不能互见",
  unknown: "声源未辨，不能认定听者或发话人身份",
  partial: "中途有离合，轮末在场不代表全程见闻",
  open: "",
};

// Contact events describe the relationship to Pianpian only. An NPC other
// than her may be the actual source of a conversation while she is absent.
function interval(moment: Moment, previous?: Moment): Span["mode"] {
  if (moment.visibility === "unknown_voice") return "unknown";
  if (moment.visibility === "behind_wall") return "wall";
  if (moment.earlier_visibility?.length || (previous && previous.visibility !== moment.visibility)) return "partial";
  return moment.visibility === "offstage" ? "apart" : "open";
}

function speakerOf(b: Block) {
  if (b.kind === "dialogue" && b.speaker?.identity_confirmed) return b.speaker.speaker_id ?? b.speaker.display_name;
}

function roleName(key: string) {
  return key === "pianpian" ? "翩翩" : key === "guard" ? "守卫" : key;
}

// Supporting roles have no persistent visibility flag. Only a named
// departure in the current encounter is strong evidence; silence is not.
function notePresence(clause: string, absent: Set<string>) {
  const person = [...PublicNpcRoleSchema.options, "守卫"].find(name => clause.startsWith(name));
  if (!person) return;
  const id = person === "守卫" ? "guard" : person;
  const action = clause.slice(person.length);
  if (/^(?:已|便|转身|独自|随后|就|先|说完)*(?:离开|离去|走远|走开|告辞|退出|退下|出门)/u.test(action)) absent.add(id);
  else if (/^.{0,12}(?:回到|回来|进来|走近|上前|折返)/u.test(action)) absent.delete(id);
}

// A single authored turn can include departure, a separate encounter and
// return. Only public narration or an identified speaker marks a move.
// Dialogue about a hypothetical journey and player intentions do not.
function spans(ctx: StoryContext) {
  const history = reviewPrefix(ctx).filter(isStoryBlock);
  const moments = adoptedMoments({ ...ctx, history });
  const positions = turnPositions(moments);
  const byId = new Map(moments.map((m, i) => [m.candidate_id, { moment: m, initial: interval(m, moments[i - 1]) }]));
  const result: Span[] = [];
  const absent = new Set<string>();
  let last: string | undefined;
  let start = 0;
  let mode: Span["mode"] = "open";
  for (const block of history) {
    const row = byId.get(block.candidate_id);
    if (!row || !["player_action", "dialogue", "narration"].includes(block.kind)) continue;
    if (last !== block.candidate_id) {
      markErrand(result.slice(start));
      start = result.length;
      last = block.candidate_id;
      mode = row.initial;
      absent.clear();
    }
    const speaker = speakerOf(block);
    if (speaker) absent.delete(speaker);
    const outside = block.text.replace(quotes, " ");
    if (speaker === "pianpian" && mode === "apart") mode = "partial";
    let scope: Span["mode"] = mode;
    const reports: string[] = [];
    if (block.kind === "narration") {
      for (const sentence of block.text.split(/[。！？；\n]/u)) {
        for (const clause of sentence.replace(quotes, " ").split(/，/u)) {
          if (/若|倘|仿佛|准备|打算|并未|没有|不曾|并不|要是|等你|想象/u.test(clause)) continue;
          notePresence(clause, absent);
          if (meet.test(clause)) mode = "partial";
          else if (part.test(clause)) mode = "apart";
        }
        // A seller, messenger etc. may be reported by the narrator
        // instead of getting a dialogue block of their own.
        if (mode === "apart" && /(?:答|道|说|回|报价|开价)[：:]/u.test(sentence) &&
            !/(?:假如|要是|想象|心想|转述)/u.test(sentence)) reports.push(sentence);
      }
      if (mode !== scope) scope = "partial";
    }
    if (block.kind !== "dialogue") {
      if (thought.test(outside)) scope = "private";
      else if (aside.test(outside)) scope = "aside";
    }
    result.push({ block, speaker, reports, mode: scope, turn: positions.get(last)!, moment: row.moment,
      absent: block.kind === "dialogue" ? [...absent] : [] });
  }
  markErrand(result.slice(start));
  return result;
}

/** Labels refer only to material already in the selected history. */
export function witnessLabels(ctx: StoryContext, conversation = false): Map<string, string> {
  const labels = new Map<string, string>();
  if (ctx.command.command_type === "ooc_question") return labels;
  for (const { block, mode, speaker, absent, errand } of spans(ctx)) {
    if (errand) {
      labels.set(block.block_id, errand.paid.length
        ? "中途分开，付款明细不自动传给留在原处的人"
        : "中途分开，私下谈话不自动共享，问价本身不算成交");
      continue;
    }
    if (!absent.length && (mode === "open" || (speaker === "pianpian" && mode === "partial"))) continue;
    if (block.kind === "narration" && mode === "apart") {
      // Leave ambient prose alone. An offstage activity is not something
      // the returning character can recall as part of the last meeting.
      if (ctx.state.identity_known && /(?:你|知宥).{0,28}(?:写|画|读|念|翻开|补完|读到|记下|听到|看见|探听|打听)|(?:搁|落|收|提)笔/u.test(block.text))
        labels.set(block.block_id, "分别后知宥的经历，未向翩翩讲述或展示的内容她不知情");
      continue;
    }
    if (conversation && block.kind === "narration") continue;
    labels.set(block.block_id, [modeLabels[mode], ...absent.map(id => roleName(id) + "中途离场")].filter(Boolean).join("。"));
  }
  return labels;
}

/** A bounded map of participation, never a second copy of prose or host notes. */
export const asksPianpian = (text: string) => /(?:问|请教)(?:林)?翩翩|(?:向|对|跟|朝)(?:林)?翩翩.{0,6}问/u.test(text);

export function witnessBrief(ctx: StoryContext): string {
  if (ctx.command.command_type === "ooc_question") return "";
  const history = spans(ctx);
  const recent = history.at(-1)?.turn ?? 0;
  const notes = new Map<number, Set<string>>();
  const people = new Map<string, Set<number>>();
  for (const { turn, speaker, block, mode, moment, absent, errand } of history) {
    if (turn <= recent - recentTurnLimit) continue;
    if (speaker && block.speaker?.identity_confirmed && (speaker !== "pianpian" || ctx.state.identity_known)) {
      const name = block.speaker.display_name;
      if (!people.has(name)) people.set(name, new Set());
      people.get(name)!.add(turn);
    }
    if (!notes.has(turn)) {
      const confirmed = new Set<string>();
      for (const record of moment.records ?? []) {
        for (const { npc, fact, shared } of record.memories ?? []) {
          if (!shared || !Object.hasOwn(ctx.state.knowledge, npc) ||
              !ctx.state.knowledge[npc]?.includes(fact) || !ctx.state.shared_knowledge?.includes(fact)) continue;
          if (npc === "pianpian" && !ctx.state.identity_known) continue;
          if (npc === "pianpian" || npc === "guard" || PublicNpcRoleSchema.safeParse(npc).success)
            confirmed.add(roleName(npc) + "有共同见闻");
        }
      }
      notes.set(turn, confirmed);
    }
    for (const id of absent) if (id !== errand?.away) notes.get(turn)!.add(roleName(id) + "中途离场");
    if (errand) notes.get(turn)!.add(errand.paid.length ? "分开付款，接到东西不等于知道单价、合计或各笔用途" : "分开办事，私下交谈未必传达");
    if (mode !== "open") notes.get(turn)!.add(modeLabels[mode].split("，")[0]!);
  }
  const visibility = ctx.state.visibility;
  const view = visibility === "behind_wall" ? "隔墙，只能听声，不写隔墙互见" :
    visibility === "unknown_voice" ? "声源未辨，不得认定身份" :
    visibility === "offstage" ? "未同场" : "当面";
  const lines = [
    "当前接触：" + view + "。各人只知亲历或获告内容。",
    "分开或私下发生的事不自动共享。重逢不补齐过程、物件出处和数目。",
  ];
  if (ctx.state.identity_known && visibility === "face_to_face") {
    if (ctx.command.command_type === "player_action" &&
        asksPianpian(ctx.command.payload.text.replace(quotes, ""))) {
      lines.push("待翩翩答时写到她回答或拒绝。");
      const speech = history.filter(h => h.turn === recent && h.block.kind === "dialogue" && h.speaker !== "pianpian");
      if (speech.some(h => absentDuring(h, "pianpian")))
        lines.push("分开时的答话及交接不在她视野内。");
    }
    let away = history.length - 1;
    while (away >= 0 && (history[away]!.mode !== "apart" || history[away]!.moment.visibility !== "offstage")) away--;
    if (away >= 0 && history[away]!.turn > recent - recentTurnLimit) {
      const last = history.slice(0, away).reverse().find(s => s.speaker === "pianpian" || s.mode === "open");
      const next = history.slice(away + 1).find(s => s.speaker === "pianpian" || s.mode === "open");
      const day = (s: Span) => "第" + s.turn + "轮（" + s.moment.clock.date.month + "月" + s.moment.clock.date.day + "日）";
      lines.push("上次见面止于分别前，只按实际接触日期计算。重逢不知对方等了多久。" +
        (last ? "分开前的接触记录在" + day(last) + "。" : "") + (next ? "之后的接触记录见" + day(next) + "。" : ""));
    }
  }
  if (ctx.command.command_type === "player_action" &&
      /(?:为什么|怎么知道|怎么晓得|哪里听|哪儿听|何处听|怎么会|缘由|缘故|来由|如何得知|怎么猜)/u.test(ctx.command.payload.text)) {
    const events = new Map<number, Set<string>>();
    for (const { block, speaker, mode, turn } of history) {
      if (turn <= recent - 4 || mode === "private" || mode === "apart" || mode === "aside" || mode === "unknown") continue;
      if (!events.has(turn)) events.set(turn, new Set());
      const facts = events.get(turn)!;
      if (block.kind === "player_action") {
        // List the kind of input, never repeat the hidden object or message.
        const action = block.text.replace(quotes, " ");
        if (/(?<!没|未|不)(?:展开|打开|拿出|取出|摊开|出示|亮出|转向|掀开)/u.test(action)) facts.add("玩家提及展示或取物");
        if (/收好|藏起|不打开|没打开|不展开|没展开|合上|不示人/u.test(action)) facts.add("玩家提及遮挡或收起");
        if (!facts.size) facts.add("玩家行动");
      }
      if (speaker && (speaker !== "pianpian" || ctx.state.identity_known)) facts.add(roleName(speaker) + "发言");
    }
    if (events.size > 1) {
      lines.push("按发言当时的见闻核对来由，下列动作仅供定位。");
      for (const [turn, detail] of events) {
        if (detail.size) lines.push("第" + turn + "轮 " + [...detail].join("、"));
      }
    }
  }
  for (const [name, turns] of [...people].slice(-6)) {
    const text = name + "确有发言的轮次（不证明全程在场）：" + [...turns].join("、");
    if (lines.join("\n").length + text.length + 1 <= 550) lines.push(text);
  }
  for (const [turn, labels] of [...notes].reverse()) {
    if (!labels.size) continue;
    const text = "第" + turn + "轮：" + [...labels].join("、");
    if (lines.join("\n").length + text.length + 1 > 900) break;
    lines.push(text);
  }
  return lines.join("\n");
}

const infer = /猜|估摸|兴许|莫非|也许|大概|怕是|想必|说不准|可能|听说|听人说|告诉我|跟我说|同我说|据说|听见|传来|不知道|不晓得|[?？]/u;
const quantity = /[零〇一二两三四五六七八九十百千万半\d]{1,12}(?:文|钱|两|贯|吊|分银|锭|石|斗|斤|尺|丈|里|匹|张|枚|颗|件|坛|碗|盏|杯|壶|封|包|箱|卷|册|时辰|刻钟)/gu;
const money = /(?:文|钱|两|贯|吊|分银|锭)$/u;

// A role label, omission from a summary or a single matching number is
// never enough. Require discriminating details tied to the same utterance.
function echoes(source: string, reply: string, known: string, privateLine: boolean) {
  const numbers = new Set(source.match(quantity) ?? []);
  const claims = new Set(reply.match(quantity) ?? []);
  const heard = new Set(known.match(quantity) ?? []);
  if ([...numbers].filter(n => claims.has(n) && !heard.has(n)).length >= 2) return true;
  // A distinctive number followed by a second copied clause can be
  // repeated across punctuation even when the unit is novel. A lone
  // number, a shared clause or an explicit guess is not proof.
  for (const part of source.matchAll(/([〇零一二两三四五六七八九十百千万\d]{2,}[\p{Script=Han}]{0,3})[，、；。]\s*([\p{Script=Han}]{4,12})/gu)) {
    const [amount, detail] = [part[1]!, part[2]!];
    if (reply.includes(amount) && reply.includes(detail) && !known.includes(amount) && !known.includes(detail)) return true;
  }
  const minimum = privateLine ? 6 : 12;
  if (reply.length < minimum || source.length < minimum) return false;
  // Relayed amounts can occur inside longer, copied phrases. Remove only
  // those quantities, preserving the test for unrelated words on either side.
  const parts = source.replace(quantity, n => heard.has(n) ? " " : n).split(/[^\p{L}\p{N}]+/u);
  for (const part of parts) {
    for (let i = 0; i <= part.length - minimum; i++) {
      const phrase = part.slice(i, i + minimum);
      if (reply.includes(phrase) && !known.includes(phrase)) return true;
    }
  }
  return false;
}

// A distinctive name can leak even in a denial or a question. Deliberately
// exclude free-form guesses about prices, unconstrained quoted speech and
// bare verb phrases ("叫我过去"). Require an explicit naming construction.
function namesFrom(line: string) {
  const names: string[] = [];
  const pattern = /(?:口令|口信|暗号|名号|名字|名为|名叫|叫做|称作|唤作|(?:^|[。；，])叫)(?:是|叫|为|就用|只认)?[：: ]*[「“『"]?(\p{Script=Han}{2,8})[」”』"]?(?=[，。；！？、：\s]|$)/gu;
  for (const m of line.matchAll(pattern)) {
    if (!/^(?:我|他|她|人家|你|咱|谁|什么|怎|哪|不|没|就是|叫|给|让|去|来|先|再|把|别)/u.test(m[1]!)) names.push(m[1]!);
  }
  return names;
}

// A private answer may consist of two short, linked facts (attribute
// and object). Require both, not a bare colour, a single noun or a guess.
// A shared sighting or an explicit relay removes the presumption of secrecy.
function repeatsPrivateDescription(source: string, assertions: string, known: string) {
  const pairs = /(?:^|[。；，：])\s*([^\P{Script=Han}的]{2,4})的([^\P{Script=Han}的]{2,4})(?=[，。；！\s]|$)/gu;
  for (const match of source.matchAll(pairs)) {
    const [attribute, object] = [match[1]!, match[2]!];
    if (attribute === object || /[谁什么哪你我他她这那没不]/u.test(attribute + object)) continue;
    if (assertions.includes(attribute) && assertions.includes(object) &&
        !known.includes(attribute) && !known.includes(object)) return true;
  }
  return false;
}

// An elliptical answer may omit the noun in the player's question.
// Match only a short assertion about an explicitly asked attribute.
// A qualified noun and its common short form share the final head.
// Don't use a bare colour/number as a global secret or cross a showing.
function answersPrivateAttribute(source: Span, input: string, reply: string, heard: string, history: Span[], npc: string) {
  const answer = /^[「“"]?(?:是|就是)?(\p{Script=Han}{2,4}?)的(?:呀|啊|呢|嘛)?[。！」”"]*$/u.exec(reply.trim())?.[1];
  const showing = /给.{0,4}看|展示|递给|取出|拿出|摊开|亮出|揭开|展开|指着/u;
  if (!answer || heard.includes(answer) || input.includes(answer) || showing.test(input)) return false;
  const ask = /(\p{Script=Han}{1,8}?)(?:是|什么样的|用的(?:是)?)?(?:什么|何种|哪种|怎样的)(?:颜色|色|质地|料子|材质|花纹|形状|式样|香味|味道|做的)[?？]/u.exec(input);
  if (!ask) return false;
  for (const match of source.block.text.matchAll(/(?:^|[。；，：])\s*([^\P{Script=Han}的]{2,4})的([^\P{Script=Han}的]{2,4})(?=[，。；！\s]|$)/gu)) {
    const noun = match[2]!;
    const short = noun.at(-1)! + "子";
    if (match[1] !== answer || !(ask[1]!.endsWith(noun) || ask[1]!.endsWith(short))) continue;
    if (source.turn === history.at(-1)?.turn) return true;
    // A return can occupy its own turn. Only extend the elliptical match
    // across a confirmed reunion, and respect evidence acquired on return.
    // The contact flag tracks the companion, not supporting roles.
    if (source.absent.includes(npc)) return false;
    const contact = history.filter(h => h.turn > source.turn && h.moment.visibility === "face_to_face" && !absentDuring(h, npc));
    if (!contact.some(h => source.moment.visibility === "offstage" ||
        (h.block.kind === "narration" && meet.test(h.block.text)))) return false;
    return !contact.some(({ block, mode }) => {
      if (mode === "private" || mode === "aside") return false;
      if (block.kind === "dialogue") return block.text.includes(answer);
      const action = block.text.replace(quotes, " ");
      return (action.includes(noun) || action.includes(short)) && showing.test(action) &&
        !hypothetical.test(action) && !/(?:不|没|未)(?:给|把|向|曾|再|拿|取|展|递|亮|揭|摊)/u.test(action);
    });
  }
  return false;
}

function disclosesName(source: string, reply: string, known: string) {
  return namesFrom(source).some(word => reply.includes(word) && !known.includes(word));
}

type Utterance = { text: string; audience?: string; private: boolean; price?: boolean; count?: boolean };

const people = new Map<string, string>([
  ...PublicNpcRoleSchema.options.map(name => [name, name] as const),
  ["守卫", "guard"], ["林翩翩", "pianpian"], ["翩翩", "pianpian"],
]);

// Isolate the part of an adopted action spent away from the companion.
// An intention to go out is not evidence. Require a narrated return and
// either an explicit solo journey or a named person still waiting there.
const journey = /我(?:便|就|又|再)?(独自|一个人|单独)?(?:去|到|前往|走到|走去|绕过|拐过|出门|离开)/u;
const reunion = /(?:^|[，。；\n])(?:你(?:又|原路|转身)?(?:折回|回来时|回到.{0,8}(?:面前|身边|跟前))|(?:她|他)?见你回来)/u;
const payment = /付|交钱|交款|数(?:了|出|过|好)?(?:铜)?钱|递(?:了|过|出)?(?:铜)?钱|给钱|结账|交银/u;
const hypothetical = /假如|要是|打算|若是|准备|本想|并未|没有|没能|不曾|不要|不去|未曾/u;
const masked = (text: string) => text.replace(quotes, q => " ".repeat(q.length));
const waitingAt = new RegExp("(" + [...people.keys()].join("|") +
  ")(?:仍|仍旧|依旧|还|一直)(?:立|站|等|留|坐|守)?在(?:原地|原处)", "u");

function markErrand(turn: Span[]) {
  const action = turn[0];
  if (action?.block.kind !== "player_action" || action.moment.visibility !== "face_to_face") return;
  const text = masked(action.block.text);
  const trip = journey.exec(text);
  if (!trip || hypothetical.test(text.slice(0, trip.index + trip[0].length))) return;
  const from = trip.index;
  const rest = text.slice(from);
  const until = rest.search(/(?:折回|回到|回来|回去|再回|返回)/u);
  const visit = until < 0 ? rest : rest.slice(0, until);
  if (!/问|价|买|卖|租|借|付|交|押|结账/u.test(visit)) return;
  const back = turn.findIndex(s => s.block.kind === "narration" && reunion.test(masked(s.block.text)));
  if (back < 1) return;
  const arrival = masked(turn[back]!.block.text);
  const before = arrival.slice(0, arrival.search(reunion)).replace(waitingAt, "");
  const prose = turn.slice(1, back).filter(s => s.block.kind === "narration")
    .map(s => masked(s.block.text)).concat(before).join("\n");
  if (/一同|一起|陪你|与你同行|跟着你|你们|你俩|跟我|陪我/u.test(visit + prose)) return;
  const waiting = waitingAt.exec(arrival)?.[1];
  // A solo departure without a named bystander can use the one contact
  // tracked by the visibility flag, never infer the absence of bystanders.
  const away = waiting ? people.get(waiting) : trip[1] ? "pianpian" : undefined;
  if (!away || turn.slice(1, back).some(s => s.speaker === away) || prose.includes(roleName(away))) return;
  const paid: Charge[] = [];
  if (payment.test(visit) && payment.test(prose) && !hypothetical.test(visit)) {
    const given = new Set(action.moment.records?.flatMap(r => r.items_given ?? []).join("\n").match(quantity));
    for (const charge of charges(visit)) if (given.has(charge.amount)) paid.push(charge);
  }
  const errand = { away, start: from, end: from + visit.length, paid };
  action.errand = errand;
  for (const s of turn.slice(1, back)) {
    if (s.block.kind === "narration") {
      const reported = [...s.block.text.matchAll(quotes)].map(m => m[0].slice(1, -1))
        .filter(t => t.match(quantity)?.some(q => money.test(q)));
      if (!reported.length && !payment.test(masked(s.block.text))) continue;
      if (reported.length) s.reports = reported;
    } else if (s.block.kind !== "dialogue") continue;
    s.errand = errand;
    if (!s.absent.includes(away)) s.absent.push(away);
  }
}

// The amount must be bound to a named charge in the same clause. Bare
// money, an unidentified coin, and the price of something else do not match.
function charges(text: string) {
  const result: Charge[] = [];
  for (const m of text.matchAll(quantity)) {
    if (!money.test(m[0])) continue;
    const tail = text.slice(m.index + m[0].length);
    const name = /^(?:钱|银子)?(?:的)?([\p{Script=Han}]{1,3}?(?:费|金|钱|银|款|资))(?=[，、。；\s]|$)/u.exec(tail)?.[1];
    if (name && !/^(?:铜钱|现钱|银钱|价钱|碎银|白银|现银|银两)$/u.test(name))
      result.push({ amount: m[0], purpose: name });
  }
  return result;
}

function assertsCharge(claim: string, { amount, purpose }: Charge) {
  if (!claim.match(quantity)?.includes(amount) ||
      /猜|兴许|约莫|大约|或许|说不定|若|要是|没|不曾|不是|另|我也|上回|往常|听|告诉|下回|明日|[？?]/u.test(claim)) return false;
  const detail = /^(?:押金|押钱|押银|押款)$/u.test(purpose) ? "(?:押金|押钱|押银|押款|押在|押着)" : purpose;
  return new RegExp("(?<![零〇一二两三四五六七八九十百千万半\\d])" + amount + "(?:钱|银子)?(?:还|仍|尚|都|的|仍旧|还在)?" + detail +
    "|" + detail + "(?:是|共|一共|合计|有|还有)?" + amount).test(claim);
}

// A public unit price can be a sufficient basis for a total. Never try
// to reconstruct the arithmetic from private figures or approve it by fiat.
function priceEvidence(text: string, { amount, purpose }: Charge) {
  if (text.match(quantity)?.includes(amount)) return true;
  return text.split(/[。！？；\n]/u).some(line =>
    (line.includes(purpose) || (purpose.startsWith("押") && line.includes("押"))) &&
    line.match(quantity)?.some(q => money.test(q)));
}

// Match the recipient immediately after the address verb. Modifiers before
// "说" don't change that recipient, and a role outside this set grants nobody access.
const recipient = new RegExp("(?:对着?|跟|向|朝|问|告诉|告知|转告|转述给|说给|讲给|念给|读给)(?:了|给)?(" +
  [...people.keys(), "她"].join("|") + ")", "gu");
const unsaid = /(?:心里|心中|没(?:有)?|未(?:曾)?|不曾)(?:对|跟|向|朝|告诉|告知|转述|转告|说|问)/u;

function addressee(lead: string, direct: boolean) {
  const name = [...lead.matchAll(recipient)].at(-1)?.[1];
  if (!name) return;
  if (name === "她") return direct ? "pianpian" : undefined;
  return people.get(name);
}

// Attach permission to each quotation, not the entire action. "I thought …
// and then told Y …" must neither reveal the thought nor silence the reply.
function speech(text: string, contact: boolean): Utterance[] {
  const list: Utterance[] = [];
  const outside = text.replace(quotes, "\uFFFC");
  const direct = contact && !PublicNpcRoleSchema.options.some(person => outside.includes(person));
  let end = 0;
  for (const q of text.matchAll(quotes)) {
    const lead = text.slice(end, q.index).split(/[，。！？；\n]/u).filter(Boolean).at(-1)?.trim() ?? "";
    end = q.index! + q[0].length;
    const hidden = thought.test(lead) || unsaid.test(lead) ||
      /^(?:我|你)?(?:没|没有|并没|却没|并未)说出口/u.test(text.slice(end).replace(/^[，。]/u, ""));
    const audience = addressee(lead, direct);
    if (hidden || aside.test(lead)) {
      list.push({ text: q[0].slice(1, -1), private: true, audience: hidden ? undefined : audience });
    } else if (!/写|藏|假如|倘若|打算|要是/u.test(lead)) {
      list.push({ text: q[0].slice(1, -1), private: false, audience });
    }
  }
  // Process unquoted clauses even when another clause contains a quotation.
  // Don't use a neighbouring aside or thought as part of a public relay.
  for (const part of outside.replace(/([说道问讲答])[，,]/gu, "$1：").split(/[，,。！？；\n]/u)) {
    if (part.includes("\uFFFC")) continue;
    if (thought.test(part) || unsaid.test(part)) list.push({ text: part, private: true });
    else {
      const verb = /告知|告诉|转述|转告|说给|讲给|念给|读给/u.exec(part) ??
        (addressee(part, direct) ? /说|讲|报明/u.exec(part) : null);
      // A negation or hypothetical governing the verb cancels the relay.
      // The name or instruction that follows it may itself contain those words.
      const lead = verb ? part.slice(0, verb.index) : part.split(/[：:]/u, 1)[0]!;
      if (!(aside.test(part) || verb) || /未|没|不|假如|打算|若|要是/u.test(lead)) continue;
      const audience = addressee(part, direct);
      list.push({ text: part, private: aside.test(part), audience,
        price: /价|费用|钱款|账目|押金|押钱|押银|押了多少|付了多少/u.test(part), count: /数目|数量/u.test(part) });
    }
  }
  return list;
}

function absentDuring(s: Span, npc: string) {
  return (npc === "pianpian" && s.mode === "apart") || s.absent.includes(npc);
}

// A relay can convey prices or counts without repeating them verbatim.
// Anchor it to the prior exchange, never the next one or an entire turn's prose.
function relayedAmounts(line: Utterance & { turn: number }, npc: string, exchanges: Span[]) {
  if (line.audience !== npc || !(line.price || line.count)) return [];
  const prior = exchanges.filter(s => s.turn < line.turn && absentDuring(s, npc));
  const latest = prior.at(-1)?.turn;
  const exchange = prior.filter(s => s.turn === latest);
  const named = exchange.filter(s => s.speaker && line.text.includes(roleName(s.speaker)));
  return (named.length ? named : exchange).flatMap(s => s.block.text.match(quantity) ?? [])
    .filter(n => money.test(n) ? line.price : line.count);
}

/** Returns a non-secret correction. Missing evidence does not imply a
 * violation. Only check positive claims by identified speakers using an
 * explicit private source or a conversation during their absence. */
export function witnessConflict(ctx: StoryContext, proposal: NarrativeProposal): string | undefined {
  if (ctx.command.command_type === "ooc_question" || ctx.fact_edit) return;
  const input = ctx.command.command_type === "player_action" ? ctx.command.payload.text : "";
  const records = [proposal.ruling, ...proposal.events.flatMap(e => e.type === "host_recorded" ? [e.change] : [])];
  const memories = records.flatMap(c => c?.memories?.filter(m => m.shared) ?? []);
  for (const event of proposal.events) if (event.type === "npc_learned" && event.publicly_known)
    memories.push({ npc: event.npc, fact: event.fact, shared: true });
  const scene = proposal.blocks.map(b => b.text).join("\n");
  // A generated empty quote loses its referent when replayed as fact.
  // Preserve intentional blanks in the player's or the narrator's text.
  const blankQuote = /「\s*」|『\s*』|“\s*”/u;
  if (memories.some(m => blankQuote.test(m.fact)) && !blankQuote.test(input) && !blankQuote.test(scene)) {
    return "共同记忆里出现没有出处的空引号。按实际主语和指代记录，分清对方是在列举可能、发问还是已经作答，不要补造引文。";
  }
  const history = spans(ctx);
  const exchanges: Span[] = history.flatMap(s =>
    (s.mode === "apart" || s.absent.length) && s.block.kind === "dialogue" ? [s] :
      (s.reports ?? []).map(text => ({ ...s, mode: s.errand ? s.mode : "apart" as const, block: { ...s.block, text } }))
  ).slice(-64);
  const payments = history.filter(s => s.block.kind === "player_action" && s.errand?.paid.length);
  const spoken = history.flatMap(s => {
    if (s.mode !== "private" && s.mode !== "aside" && s.block.kind !== "player_action") return [];
    const contact = s.moment.visibility === "face_to_face" || s.moment.visibility === "behind_wall";
    const visit = s.block.kind === "player_action" ? s.errand : undefined;
    const text = s.block.text;
    const parts = visit ? [
      { text: text.slice(0, visit.start) }, { text: text.slice(visit.start, visit.end), away: visit.away },
      { text: text.slice(visit.end) },
    ] : [{ text }];
    return parts.flatMap(part => speech(part.text, contact).map(line =>
      ({ ...line, apart: s.mode === "apart", away: part.away, turn: s.turn })));
  });
  spoken.push(...speech(input, ctx.state.visibility === "face_to_face" || ctx.state.visibility === "behind_wall")
    .map(line => ({ ...line, apart: false, away: undefined, turn: Infinity })));
  const hidden = spoken.filter(line => line.private).slice(-64);
  if (!hidden.length && !exchanges.length && !payments.length) return;
  // A question doesn't authorize the narrator to supply the answer on the
  // player's behalf. Check only an explicit retelling containing a detail
  // from a private conversation and absent from the actual question.
  const question = /[?？]/u.test(input);
  if (question) {
    const contact = ctx.state.visibility === "face_to_face" || ctx.state.visibility === "behind_wall";
    // Read the speaker and listener before looking for a subject. Normalize
    // synonyms only in the directions; a quoted question is not a direction.
    const relays = (s: string) => speech(s.replace(quotes, "\uFFFC").replace(/报给|复述给/gu, "说给"), contact)
      .filter(line => line.price !== undefined || line.count !== undefined);
    const current = spoken.filter(line => line.turn === Infinity && line.price === undefined && line.count === undefined);
    const directions = relays(input);
    // A report only authorizes what the player actually told that listener.
    // Keep quoted words literal. For a summary use the same source, amount
    // category and recipient as an ordinary relay, not every fact in the turn.
    const disclosedTo = (npc: string) => {
      const known = [...ctx.state.knowledge[npc] ?? []];
      for (const line of current) {
        if (line.audience ? line.audience === npc : !line.private && contact && npc === "pianpian")
          known.push(line.text);
      }
      for (const line of directions) {
        const audience = line.audience ?? addressee(line.text, contact);
        if (audience !== npc || hypothetical.test(line.text) || /准备|想要|能否|是否|该不该|[吗么呢]$/u.test(line.text)) continue;
        known.push(line.text);
        // “I told her I asked” does not include the answer. An explicit
        // figure likewise does not give permission to quote other figures.
        if (/(?:告诉|告知|说给|转告|转述).{0,8}(?:问过|问到|问了|打听过|打听到)(?!的)/u.test(line.text)) continue;
        const amounts = line.text.match(quantity) ?? [];
        const whole = /答话|回答|回话|答复|回复|原话/u.test(line.text) && /原样|逐字|完整|一五一十|原话/u.test(line.text);
        known.push(...relayedAmounts({ ...line, audience, turn: Infinity,
          price: (whole || line.price) && !amounts.some(n => money.test(n)),
          count: (whole || line.count) && !amounts.some(n => !money.test(n)),
        }, npc, exchanges));
      }
      return known.join("\n");
    };
    for (const block of proposal.blocks) {
      if (block.kind !== "narration") continue;
      for (const sentence of block.text.split(/[。！？；\n]/u)) {
        if (!/(?:你|知宥)(?![^。！？]{0,16}(?:没|未|不曾|似乎|倘若|如果|并非|仿佛))[^。！？]{0,20}(?:转述|转告|如实说|告诉|复述|说给|报给|照实说|原样[说讲念]|一五一十)/u.test(sentence)) continue;
        // Indirect speech can convey a private answer without repeating
        // its digits. Require an actual report of newly learned details,
        // a resolved recipient and an undisclosed matching source.
        for (const clause of sentence.replace(quotes, " ").split(/[，,]/u)) {
          if (!/^(?:你|知宥)/u.test(clause) ||
              !/(?:问来|问到|打听到|刚听到|私下得知)的/u.test(clause) ||
              /[？?]|若|想要|准备|打算|本想|却没|还没|没有|并未|要不要|该不该/u.test(clause)) continue;
          for (const report of relays(clause)) {
            if (!report.audience || report.private || (!report.price && !report.count)) continue;
            const recipient = report.audience;
            const amounts = relayedAmounts({ ...report, turn: Infinity }, recipient, exchanges);
            const known = new Set(disclosedTo(recipient).match(quantity) ?? []);
            if (amounts.some(amount => !known.has(amount)))
              return "玩家在发问，未授权代为透露独自获悉的明细。旁白中概括转述也是一次告知，留给玩家决定。";
          }
        }
        const listener = addressee(masked(sentence), contact) ?? (contact ? "pianpian" : undefined);
        const disclosed = listener ? disclosedTo(listener) : input;
        const stated = new Set(sentence.match(quantity) ?? []);
        const permitted = new Set(disclosed.match(quantity) ?? []);
        for (const s of exchanges) {
          if (listener && !absentDuring(s, listener)) continue;
          if (disclosesName(s.block.text, sentence, disclosed) || echoes(s.block.text, sentence, disclosed, true) ||
              s.block.text.match(quantity)?.some(q => stated.has(q) && !permitted.has(q)))
            return "玩家只提出了问题，没有把自己私下获悉的答案说出来。不要用旁白代玩家转达。";
        }
      }
    }
  }
  const known = new Map<string, string>();
  const heardBy = (npc: string) => {
    if (!known.has(npc)) {
      const disclosed = [...ctx.state.knowledge[npc] ?? []];
      for (const span of history) {
        if (span.speaker === npc) disclosed.push(span.block.text);
        else if (npc === "pianpian" && span.mode === "open" && !absentDuring(span, npc) && span.block.kind === "dialogue")
          disclosed.push(...namesFrom(span.block.text));
      }
      for (const line of spoken) {
        if (line.away === npc || (line.apart && npc === "pianpian")) continue;
        if (line.audience === npc || (!line.private && !line.audience)) disclosed.push(line.text);
        disclosed.push(...relayedAmounts(line, npc, exchanges));
        if (line.audience === npc && line.price && !line.text.match(quantity)?.some(q => money.test(q))) {
          const prior = payments.filter(p => p.turn < line.turn && p.errand!.away === npc).at(-1);
          if (prior) disclosed.push(...prior.errand!.paid.map(p => p.amount));
        }
      }
      known.set(npc, disclosed.join("\n"));
    }
    return known.get(npc)!;
  };
  // A private detail can enter the next prompt via memory even when it did
  // not appear in a reply. Use the same per-listener grants as for dialogue.
  for (const { npc, fact } of memories) {
    const disclosed = heardBy(npc) + "\n" + scene;
    if (hidden.some(line => line.audience !== npc && disclosesName(line.text, fact, disclosed)) ||
        exchanges.some(s => absentDuring(s, npc) && disclosesName(s.block.text, fact, disclosed))) {
      return "共同记忆写入了尚未转达给当事人的专名或口令。只记录已亲历或确实获告的内容。";
    }
    if (!/(?:要|买|借|拿|取|交|收|点|付)(?:了|过|下)?[一二三四五六七八九十百千万两\d]/u.test(fact) ||
        /没|不曾|打算|如果|要是|尚未/u.test(fact)) continue;
    const amounts = new Set(disclosed.match(quantity) ?? []);
    for (const q of fact.match(quantity) ?? []) {
      if (amounts.has(q)) continue;
      if (exchanges.some(s => absentDuring(s, npc) && s.block.text.match(quantity)?.includes(q))) {
        return "共同记忆把独自问到的数目写成当事人已经要求或成交的数目。按本轮实际发言与交接记忆，未说的数目不要补全。";
      }
    }
  }
  for (const [index, block] of proposal.blocks.entries()) {
    const npc = block.speaker;
    if (block.kind !== "dialogue" || !npc || npc === "unknown" || npc === "player") continue;
    const claims = block.text.split(/(?<=[。！？!?；\n])/u).filter(s => !infer.test(s)).join("\n");
    const heard = heardBy(npc);
    for (const s of payments) {
      const visit = s.errand!;
      if (visit.away !== npc) continue;
      for (const charge of visit.paid) {
        if (!claims.split("\n").some(c => assertsCharge(c, charge)) || priceEvidence(heard, charge)) continue;
        // A later showing of a receipt or a third party's account is a
        // possible independent source. Ambiguous visibility is not a veto.
        const otherSource = history.some(h => !h.errand && !absentDuring(h, npc) &&
          h.mode !== "private" && h.mode !== "aside" && h.block.kind !== "player_action" &&
          priceEvidence(h.block.text, charge)) ||
          proposal.blocks.slice(0, index).some(b => b.kind === "dialogue" && priceEvidence(b.text, charge));
        if (!otherSource) return "这句对白把第" + s.turn +
          "轮分开时才付的具体款项当成了说话人已知的账目。接到东西不等于目睹付款，未转达时只谈所见或询问。";
      }
    }
    for (const line of hidden) {
      if (line.audience !== npc && (echoes(line.text, claims, heard, true) || disclosesName(line.text, block.text, heard))) {
        return "这句对白复述了未向说话人公开的想法或私语。只从说话人实际可听可见的部分回应。";
      }
    }
    for (const s of exchanges) {
      if (!absentDuring(s, npc)) continue;
      if (question && s.turn >= (history.at(-1)?.turn ?? 0) - 1 &&
          (repeatsPrivateDescription(s.block.text, claims, heard + "\n" + input) ||
           answersPrivateAttribute(s, input, claims, heard, history, npc))) {
        const seen = history.some(h => h.turn >= s.turn && h.mode === "open" &&
          (h.block.kind === "narration" || h.block.kind === "dialogue") &&
          repeatsPrivateDescription(s.block.text, h.block.text, ""));
        if (!seen) return "这句答话同时给出了缺席时才传来的物件和特征。没有实际看到或听到就不指认，不凭空添加交付、展示或查看。";
      }
      if (echoes(s.block.text, claims, heard, false) || disclosesName(s.block.text, block.text, heard)) {
        return "这句对白复述了第" + s.turn + "轮未向该角色公开的细节。按其亲历或后来获知的范围接续，不补造消息来源。";
      }
    }
  }
}
