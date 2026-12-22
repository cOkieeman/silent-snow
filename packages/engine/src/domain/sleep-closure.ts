import type { HostChange, NarrativeProposal, StoryContext, StoryMoment, WorldState } from "@xueluo/contracts/internal";
import { shouldRollFate } from "./ending.js";
import { addStoryMinutes, compareStoryDates, compareStoryMoments, describeStoryMoment, getStoryMoment, storyMinuteForLabel } from "./story-clock.js";
import { closedDayFor, firstDreamRecord, pendingFirstDream, stageForDate } from "./story-stage.js";

export function sleepCorrection(reason: string) {
  if (reason.includes("Missing narrated sleep")) return "玩家已授权本次休息。请通过 ruling.sleep 报告睡眠结果，或在旁白中写明知宥实际入睡与醒来的经过，按实际经过填 minutes。";
  if (reason.includes("Unauthorized sleep closure")) return "玩家未授权过夜，请停在玩家指定动作完成处，不要代为睡到次日。";
  return "仅在知宥实际睡实过夜醒来、事实已入账且首梦及待决演出均已收妥时，才写早于醒来日的 closed_day（10 至 15）。若玩家确已授权过夜，旁白交代你睡着和醒来的实际经过，按当前时刻核算 minutes。玩家指定醒来时刻且无实际打断时，严格停在该时刻。子正后睡到卯正已是同一日，收束前一日。否则省略该字段，不补写睡眠。等候不能代为入睡或结束首梦。没有获得过夜授权就停在玩家指定的动作完成处。";
}

// The ledger and the clock corroborate the narration. Dialogue, intentions
// and other people's sleep are never evidence of the player's own rest.
const asleep = /睡(?:着|去|实|熟|沉|了|到|至|过|足|醒|下|得(?!着|下|起|了)(?=\p{Script=Han})|意袭来.{0,8}睡去)|入睡|入眠|沉入(?:梦乡|睡梦|梦境)|(?:陷入|坠入)沉睡|一觉|从(?:睡梦|梦中|梦里|沉睡)/u;
const awake = /醒(?:来|转|过来|了|时|后|得)|梦醒|睡醒|[唤叫惊摇吵照冻]醒|睁(?:开)?了?(?:眼|双眼)|(?:一觉|睡)(?:直|一直|了)?(?:到|至)了?(?:次日|翌日|天[明亮]|清晨|破晓|拂晓|天大亮|日上三竿)/u;
const uncertain = /没|未|不|莫要|准备|打算|想|要睡|若|假如|倘|打(?:了个?|个)?盹|小睡|午睡|假寐|眯(?:了|一|会)|片刻|一会儿|一小会|[？?]/u;
const other = /[他她]|翩翩|姑娘|掌柜|伙计|守卫|老林头|旁人/u;
const indirect = /听(?:见|到|着)|看(?:见|到|着)|瞧见|仿佛|好像|似乎|如同|差点|几乎|回想|回忆|记得|昨夜|昨晚|当年|当时|昏迷|昏倒|击昏|失去意识/u;
// Only a time expression and adverbs can precede an omitted subject's
// predicate. A new noun ("船夫睡去") must not inherit an earlier "你".
const implicitSleep = /^(?:(?:这|当|整)?一?(?:夜|宿|晚)(?:里|间|上)?|入夜后)?(?:踏踏实实|安安稳稳|倒|总算|一|不多时|这一觉|便|才|就(?:这样|这么|此)?|又|再|终于|渐渐|慢慢|沉沉|和衣|躺下|一直|地)*$/u;
// Only immediately linked, subjectless actions may carry an explicit
// sleeper across a preparation or a manner adverb. These never establish
// sleep on their own, and a new actor cannot be swallowed by a wildcard.
const bedtimeAction = /^(?:又|再|接着|随后|后来|然后|便|就)*(?:翻了?(?:个|[一两三几][回次])?身|(?:吹熄|吹灭|熄|灭|吹)了?(?:油灯|灯|烛火|蜡烛))$/u;
const bedtimePrefix = /^(?:(?:脱|解)了?衣(?:裳)?|上床|很快|随即|立刻|便|就|又|再)+$/u;
const directedOrConditional = /如果|要是|假使|假设|让|帮|扶|哄|劝|叫|吩咐|嘱咐/u;
const goingToBed = /躺(?:了)?下(?:来)?|上床|就寝/u;
const nightPassed = /^(?:(?:这|整)?一(?:夜|宿|晚)(?:无|平安|安静|过去)|次日|翌日|次晨|天[明亮]|清晨|拂晓|破晓)/u;
const stillAwake = /醒着|睁着眼|无眠|未眠|睡不着|合不上眼|(?:未|没|不)(?:有|曾|能)?(?:睡|入[睡眠]|合眼)|守夜|假寐|打(?:了个?|个)?盹|小睡|通宵|熬夜|起身|起床|下床|坐起|失去意识|昏倒/u;
// A negated perception can describe the absence of disturbance during an
// established rest. Only a whole-night modifier counts as time passing.
const quietInterval = /^(?:你)?(?:((?:这|整整?)?一(?:夜|宿|晚)(?:里|间)?)|中间|其间|中途)?(?:你)?(?:也|都|始终|并|再)*(?:没(?:有)?|未曾?|不曾|无)(?:听[到见]|人|动静|声响)/u;
const playerSubject = /(?:你|知宥)(?!的|身[旁边后]|旁边|面前|眼前|对面|背后)/u;
const playerAwakens = /(?:你|知宥)(?:终于|这才|才|又|再|一)?(?:醒来|醒转|醒了|睁开眼|睁眼)/u;
const forcedWake = /(?:把|将)(?:你|知宥)[唤叫喊惊摇吵震拍弄]醒|[唤叫喊惊摇吵震拍弄]醒了?(?:你|知宥)|(?:你|知宥)(?:被|让).+[唤叫喊惊摇吵震拍弄]醒|(?:你|知宥)(?:突然|猛然|忽然|半夜|中途)醒/u;

function withoutSpeech(text: string) {
  return text.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"/gu, "");
}

function sleepNarration(text: string) {
  // Temporal adverbs do not negate the next predicate. A separate
  // negation ("没多久便发现没睡着") must still be visible.
  return withoutSpeech(text).replace(/不知不觉|不知何时|(?:不久|不多时|没(?:过|有)?多久)(?:之后|后)?(?=(?:便|就|才|已|沉沉|渐渐|又|终于)*(?:睡|入睡|入眠))/gu, "");
}

// A duration modifies the rest directly ("睡一刻"). A quarter following
// an absolute clock ("睡到明日卯正一刻") is part of the target instead.
const shortRest = /^(?:了|上|个|约|最多|只|不过|至多|不到|不超过)*(?:片刻|一阵|一小?会|[半一两二三四五六七八九十百几\d]+(?:分钟|刻钟?)|(?:半|一|1)个?(?:时辰|小时))/u;
const restAction = /入睡|睡(?:觉)?|就寝|入眠|安寝|安歇|歇下|歇息|过夜|一觉|休息|住一(?:晚|宿|夜)/u;
const negatedRest = /(?:不曾?|没有?|未曾?|莫|别|勿)(?:是|先|再|去|要|想|愿|肯|敢|能|就|打算|准备|急着)*$/u;
// These modify the following predicate, including in a subjectless
// continuation after 就寝. Keep the subject, negation and time limit intact.
const restManner = /(?:踏(?:踏实)?实|安(?:安稳)?稳|舒(?:舒服)?服|痛(?:痛快)?快|安然|安心|好好|沉沉|酣然)(?:地)?$/u;

function playerRest(before: string, after: string) {
  // Exclude nominal uses and sleep attributed to an object of perception
  // or care. A later instruction can take its own subject again.
  if (/^(?:着|熟|去|下|了|中|醒)?(?:的|之)|^(?:意|眠|梦|衣|袋|相)/u.test(after) ||
      /^(?:他|她|你|让|请|叫)/u.test(before)) return false;
  if (!before || /(?:再|就|便|才|后)(?:去)?$/u.test(before)) return true;
  if (indirect.test(before) || /^(?:我)?等|(?:看|听|陪|守|让|哄|请|叫|问|吩咐|催|扶|知道|发现).+|[他她你]$/u.test(before)) return false;
  // Without an explicit first-person subject, require an imperative cue,
  // location or preceding action, not an arbitrary noun before the verb.
  return /我|自己|本人|小生|在下/u.test(before) || negatedRest.test(before) ||
    /^(?:在|回|去|到|留|住|就近|找|寻|投|先|直|一直|准备|打算|想|要|今晚|今夜|和衣|上床|熄灯|躺下)|(?:完|好|去|下|就此|一同)$/u.test(before);
}

// Only direct instructions count. A posture by itself is not an
// instruction to sleep, and a rest cannot override an explicit refusal.
// A day without a month cannot roll over into next month.
function datedRest(clause: string, state?: WorldState) {
  const match = /歇[到至]((?:顺治六年)?(?:[正一二三四五六七八九十\d]+月)?(?:初?[一二三四五六七八九十廿]{1,3}|\d{1,2})日?)(?![一二三四五六七八九十\d月点时刻:])/u.exec(clause);
  if (!state || !match || /若|倘|如果|要是|假如|能否|可否|是否|可不可以|吗|[?？]/u.test(clause)) return;
  const before = clause.slice(0, match.index);
  if (/不如|能不能|可不可以|是不是|想问|打算|希望|也许|假使|假设/u.test(before) || !playerRest(before, "") || negatedRest.test(before) || directedOrConditional.test(before) ||
      other.test(before) || indirect.test(before) || /你|船夫|船家/u.test(before)) return;
  const now = getStoryMoment(state);
  for (let days = 1; days <= 31; days++) {
    const minutes = days * 1440 - now.minute_of_day;
    try {
      const target = addStoryMinutes(now, minutes);
      if (!match[1]!.includes("月") && target.date.month !== now.date.month) return;
      if (!wakeDateMatches(match[1]!, target, true)) continue;
      const clock = /^(?:清晨|凌晨|上午|早上)?([子丑寅卯辰巳午未申酉戌亥][初正](?:[一二三]刻)?|\d{1,2}:\d{2})/u.exec(clause.slice(match.index + match[0].length));
      const minute = clock && storyMinuteForLabel(clock[1]!);
      if (minute == null) return { target, minutes, dateOnly: true };
      return { target: addStoryMinutes(target, minute), minutes: minutes + minute };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return;
    }
  }
}

export function requestsSleep(action: string, state?: WorldState) {
  // A reference to something done before bed is not a request to go to
  // bed. Keep a later explicit instruction in the same clause intact.
  const clauses = withoutSpeech(action).replace(/(?:入睡|睡觉|睡下|睡着|睡|就寝|歇息)(?:之|以)?前/gu, "")
    .split(/[，、,。；！\n]|(?<=[?？])|(?<=[下着去后了觉])(?=我|自己)/u).map(c => c.trim()).filter(Boolean);
  let intent: "unspecified" | "limited" | "overnight" = "unspecified";
  for (const [index, clause] of clauses.entries()) {
    // A bare request to stay the night is different from checking in
    // and then doing something else in the room.
    if (datedRest(clause, state) && !/^(?:如果|若|要是|假如|倘)/u.test(clauses[index - 1] ?? "")) {
      intent = "overnight";
      continue;
    }
    const verb = restAction.exec(clause) ?? (index === clauses.length - 1 ?
      /(?:住下|留宿|投宿)(?:一晚|一夜|一宿)?[吧了]?$/u.exec(clause) : null);
    if (!verb) {
      if (intent === "overnight" && shortRest.test(clause)) intent = "limited";
      continue;
    }
    const before = clause.slice(0, verb.index).replace(restManner, "");
    const after = clause.slice(verb.index + verb[0].length);
    if (/能否|可否|是否|可不可以|[?？]/u.test(clause) || !playerRest(before, after)) continue;
    if (shortRest.test(after) || /^不/u.test(after) || /(?:小|午|难以|无法|失眠)$/u.test(before) || negatedRest.test(before)) {
      intent = "limited";
      continue;
    }
    if (intent === "limited" && /^(?:歇|休息|住|留宿|投宿)/u.test(verb[0])) continue;
    intent = "overnight";
  }
  return intent === "overnight";
}

// Match dates against the actual calendar rather than assuming a fixed
// lunar month length. A date-less clock refers to the next occurrence.
function wakeDateMatches(date: string, target: StoryMoment, nextDay: boolean) {
  if (!date) return true;
  if (/^(?:明日|明天|明早|明晨|次日|翌日)$/u.test(date)) return nextDay;
  if (/^(?:今天|今日|今早|今晨)$/u.test(date)) return !nextDay;
  const lunar = describeStoryMoment(target).lunar_date.replace(/^顺治六年/u, "");
  const { month, day } = target.date;
  const label = date.replace(/^顺治六年/u, "").replace(/日$/u, "").replace(/二十(?=[一二三四五六七八九]$)/u, "廿");
  return [lunar, lunar.split("月")[1], month + "月" + day, String(day)].includes(label);
}

/** A requested wake-up fixes the turn's end only when it is the last
 * action. Do not use an appointment, a rough time or a later errand. */
export function requestedWakeTarget(ctx: StoryContext): { target: StoryMoment; minutes: number; dateOnly?: boolean } | undefined {
  const { state, command } = ctx;
  if (command.command_type !== "player_action" || ctx.decision || ctx.fate || ctx.banquet_check ||
      pendingFirstDream(state) || shouldRollFate(state) || !requestsSleep(command.payload.text, state)) return;
  const clauses = withoutSpeech(command.payload.text).normalize("NFKC").replace(/[ \t]+/gu, "")
    .split(/[,、。;!\n]/u).filter(Boolean);
  // A conditional instruction to stop on interruption is not another
  // planned action. Remove only an explicit stop at the end.
  if (/^(?:若|如|倘|要是|万一|有事|有人找)/u.test(clauses.at(-2) ?? "") && /^(?:便|就|则)?先?(?:停(?:下|住)?|叫醒?我)$/u.test(clauses.at(-1) ?? "")) {
    clauses.splice(-2);
  } else if (/^(?:(?:若|如|倘|要是|万一).+停(?:下|住)?|先?停在(?:醒来|起身|起床)(?:的时候|时)?)$/u.test(clauses.at(-1) ?? "")) clauses.pop();
  if (/^(?:若|如|倘|要是|万一)?(?:有事|有人找我?)(?:就|便)?(?:叫醒?我|先?停下)$/u.test(clauses.at(-1) ?? "")) clauses.pop();
  const last = clauses.pop() ?? "";
  const dated = datedRest(last, state);
  if (dated) return dated;
  const mark = /[子丑寅卯辰巳午未申酉戌亥][初正](?:[一二三]刻)?|(?<!\d)\d{1,2}:\d{2}/u.exec(last);
  if (!mark) return;
  const minute = storyMinuteForLabel(mark[0]);
  if (minute === undefined) return;
  const before = last.slice(0, mark.index);
  const after = last.slice(mark.index + mark[0].length);
  if (!/^(?:天亮)?(?:再|便|就)?(?:醒来|睡醒|醒转)?(?:再?起身|起床|起来|再起)?(?:时|为止|吧)?$/u.test(after)) return;
  const until = /(?:睡(?:一?觉)?|一觉|歇息|休息|歇)(?:直|一直)?(?:到|至)/u.exec(before);
  if (until) {
    if (!requestsSleep(last) || /(?:若|倘|如果|要是|也许|希望|想要|打算)/u.test(before)) return;
  } else if (!requestsSleep(clauses.at(-1) ?? "") || !/(?:醒|起)/u.test(after)) return;
  const date = before.slice(until ? until.index + until[0].length : 0).replace(/(?:清晨|早上|早晨|凌晨|上午)?的?$/u, "");
  const now = getStoryMoment(state);
  const nextDay = minute <= now.minute_of_day;
  // A same-day interval is an overnight rest only after midnight.
  if (!nextDay && now.minute_of_day >= 360) return;
  const minutes = minute - now.minute_of_day + (nextDay ? 1440 : 0);
  try {
    const target = addStoryMinutes(now, minutes);
    if (wakeDateMatches(date, target, nextDay)) return { target, minutes };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
}

function interruptedSleep(proposal: NarrativeProposal) {
  return proposal.blocks.some(block => block.kind === "narration" &&
    sleepNarration(block.text).split(/[，、,。；！\n]/u).some(clause =>
      !uncertain.test(clause) && !indirect.test(clause) && forcedWake.test(clause)));
}

// During a wait we need evidence for the player's action, not a
// sleep/wake pair for the calendar. Only an adjacent predicate may
// inherit the subject. An observer and a sleeper can be different people.
function sleepsDuringWait(proposal: NarrativeProposal): boolean {
  let player = false;
  let eyesClosed = false;
  for (const block of proposal.blocks) {
    if (block.kind !== "narration") {
      player = eyesClosed = false;
      continue;
    }
    const text = sleepNarration(block.text);
    for (const clause of text.split(/[，、,。；！\n]/u).map(c => c.trim()).filter(Boolean)) {
      const direct = playerSubject.test(clause) &&
        !/(?:对|向|朝|跟|问)(?:着)?(?:你|知宥)/u.test(clause);
      const continuation = /^(?:\p{Script=Han}{1,4}[前后时])?(?:又|再|才|终于|便|就|已|忽然|渐渐|慢慢|沉沉|和衣|半醒|半睡|一直|地)*(?:睡|入睡|入眠|沉入|合|闭|打盹|打了个盹)/u.test(clause);
      const observing = /看[见着到]|听[见着到]|瞧[见着]|望[见着]|察觉|发觉|以为|仿佛|好像|几乎|差点|快要|似乎|将要|难以|无法|之前|以前/u.test(clause);
      if (eyesClosed && /^(?:等|待)?(?:你|知宥)?(?:又|再|才|终于|便|就|已|忽然)?(?:\p{Script=Han}+地)?醒/u.test(clause)) return true;
      player = !observing && !other.test(clause) && (direct || (player && continuation));
      eyesClosed = player && !/没|未|不|若|假如/u.test(clause) &&
        /[合闭](?:上了?|了[合闭])?(?:眼睛|双眼|眼)|盹|瞌睡|小睡|假寐|入梦/u.test(clause);
      if (player && !uncertain.test(clause) && (asleep.test(clause) || /半睡/u.test(clause))) return true;
    }
  }
  return false;
}

export function witnessedSleep(proposal: NarrativeProposal, resumingDream = false, mode: "overnight" | "requested" | "wait" = "overnight"): boolean {
  if (mode === "wait") return sleepsDuringWait(proposal);
  let slept = resumingDream;
  let player: boolean | undefined = resumingDream ? true : undefined;
  let unattributed = false;
  let bedtime: "lying" | "overnight" | "dream" | undefined;
  for (const block of proposal.blocks) {
    if (block.kind !== "narration") {
      unattributed = false;
      if (mode === "requested" && !slept) player = false;
      bedtime = undefined;
      continue;
    }
    // Strip only an environmental sound, never a perceived sleeper.
    const text = sleepNarration(block.text).replace(/听(?:着|见|到)(?:院里|窗外|屋外|外头)?的?(?:风雪|风|水|雨|流水)声/gu, "");
    let chain = false;
    for (const clause of text.split(/[，、,。；！\n]/u).map(c => c.trim()).filter(Boolean)) {
      const linked: boolean = chain;
      chain = false;
      // Lying down is never sufficient on its own. Only a subsequent
      // night transition and an actual awakening can complete the ellipsis.
      if (bedtime && stillAwake.test(clause)) bedtime = undefined;
      if (bedtime) {
        const duration = /(?:睡|眯|休息|歇息)(.*)/u.exec(clause)?.[1];
        if (duration && shortRest.test(duration)) {
          bedtime = undefined;
          continue;
        }
      }
      if (player && (slept || bedtime === "lying" || bedtime === "overnight") && !other.test(clause) &&
          !/睡|醒|眯|盹|睁|躺|入眠|合眼|[？?]/u.test(clause)) {
        const quiet = quietInterval.exec(clause);
        if (quiet) {
          if (quiet[1] && bedtime === "lying") bedtime = "overnight";
          continue;
        }
      }
      // A narrated dream after the player lay down can bridge an omitted
      // sleep verb. Characters in the dream do not take over the waking
      // subject. Require an actual return from it, never a second sleeper.
      if (bedtime === "lying" && /^梦[里中]/u.test(clause) && !indirect.test(clause) && !uncertain.test(clause)) {
        bedtime = "dream";
      }
      if (bedtime === "dream") {
        if (/^(?:你|知宥)?(?:再|又|重新)?(?:睁(?:开)?了?(?:眼|双眼)|醒来|醒转|醒了)/u.test(clause) &&
            !/[？?]/u.test(clause)) return true;
        if (!asleep.test(clause) && !awake.test(clause) && !goingToBed.test(clause)) continue;
        bedtime = undefined;
        player = false;
      }
      if (bedtime && nightPassed.test(clause) && !uncertain.test(clause)) bedtime = "overnight";
      // A direct request can supply the omitted subject of an adjacent
      // sleep / wake pair. Otherwise require an explicit player awakening.
      if ((slept || unattributed || bedtime === "overnight") && !/[？?]/u.test(clause)) {
        const direct = playerAwakens.exec(clause) ?? forcedWake.exec(clause);
        const implied = (player && (slept || bedtime === "overnight")) || (mode === "requested" && unattributed);
        const wake = direct ?? (implied ? awake.exec(clause) : null);
        if (wake) {
          // A sound perceived after waking is not a report about someone
          // else's sleep. Resolve the subject up to the verb, not past it.
          const before = clause.slice(0, wake.index);
          if (!uncertain.test(before) && !indirect.test(before) &&
              (direct || (!other.test(before) && implicitSleep.test(before)))) return true;
        }
      }
      unattributed = false;
      if (other.test(clause) || indirect.test(clause)) {
        // A sensation of one's own body can supply the subject of the next
        // predicate. It is not by itself evidence that anyone fell asleep.
        player = /^(?:你|知宥)(?:听着|听见|听到|看着|看见|看到)自己的(?:呼吸|鼻息|心跳|脉搏|气息)/u.test(clause) &&
          !other.test(clause) && !uncertain.test(clause) && !asleep.test(clause);
        bedtime = undefined;
        continue;
      }
      const sleep = asleep.exec(clause);
      const rest = sleep ?? goingToBed.exec(clause);
      const prefix = clause.slice(0, rest?.index);
      if (rest && !sleep && /(?:扶|让|哄|劝|叫|看着).+$/u.test(prefix) && !/后$/u.test(prefix)) {
        player = false;
        bedtime = undefined;
        continue;
      }
      const explicit = playerSubject.exec(clause);
      const continuedRest = mode === "requested" && player && (
        (sleep?.[0] === "一觉" && /^(?:这|那)?$/u.test(prefix)) ||
        (rest?.[0].startsWith("躺下") && /^(?:枕着|裹紧)[^，。]{1,6}$/u.test(prefix))
      );
      if (explicit) player = true;
      else if (rest && !continuedRest && !implicitSleep.test(prefix)) {
        if (linked && bedtimePrefix.test(prefix) && !uncertain.test(clause)) {
          // An additional preparatory verb keeps the actor but does not
          // license the implicit overnight transition of a direct bedtime.
          if (!sleep) {
            chain = true;
            continue;
          }
        } else {
          player = false;
          bedtime = undefined;
        }
      }
      // In "睡得不安稳", negation describes the quality of a real sleep.
      // In "没睡得安稳", "想睡得安稳" etc., the predicate isn't established.
      const qualified = rest?.[0] === "睡得" && !/[？?]/u.test(clause);
      if (uncertain.test(qualified ? prefix : clause)) {
        if (/准备|打算|想要|本想|假如|倘若/u.test(clause)) player = false;
        continue;
      }
      // A mention as object ("船夫向你点头") or an instruction to a
      // third party must not start an implicit player action sequence.
      chain = !!player && (explicit
        ? explicit.index === 0 && !directedOrConditional.test(clause)
        : linked && bedtimeAction.test(clause));
      if (player && sleep) slept = true;
      else if (player === undefined && sleep) unattributed = true;
      else if (player && rest && !stillAwake.test(clause)) bedtime = "lying";
      if (slept && player && awake.test(clause)) return true;
    }
  }
  return false;
}

/** Shared by the model envelope check and final approval (including injected narrators). */
export function sleepClosureError(ctx: StoryContext, proposal: NarrativeProposal): string | undefined {
  const { state, command } = ctx;
  const { ruling: change, response_point: point } = proposal;
  const overnight = change?.sleep?.outcome === "overnight_completed";
  const day = change?.sleep ? undefined : change?.closed_day;
  const finished = change?.story_flags?.includes("first_dream_done");
  const first = change?.milestones?.includes("player_first_sleep");
  if (command.command_type === "fast_forward" && (change?.sleep || day !== undefined || finished || first)) {
    return "Waiting did not authorize sleep closure";
  }
  // Skipping a night changes the calendar even when the host omits
  // closed_day. Dream continuations and locked outcomes have their own rules.
  const minutes = change?.minutes ?? proposal.events.reduce((n, e) =>
    e.type === "time_elapsed" || e.type === "story_time_advanced" ? n + e.minutes : n, 0);
  const requested = command.command_type === "player_action" && requestsSleep(command.payload.text, state);
  if (command.command_type === "player_action" && !ctx.decision && !ctx.fate &&
      !pendingFirstDream(state) && !requested &&
      (minutes >= 180 || proposal.blocks.some(b => b.kind === "narration" &&
        /(?:一|整)(?:宿|夜)|(?:睡|一觉)(?:直|一直|了)?(?:到|至)(?:天明|天亮|清晨)|次日|翌日/u.test(withoutSpeech(b.text)))) &&
      witnessedSleep(proposal)) {
    return "Unauthorized sleep closure";
  }
  const quote = change?.sleep?.authorization_quote;
  if ((quote && (command.command_type !== "player_action" || !command.payload.text.includes(quote))) ||
      (overnight && !requested && !(pendingFirstDream(state) && finished))) return "Unauthorized sleep closure";
  if (overnight) {
    const prose = proposal.blocks.filter(b => b.kind === "narration").map(b => sleepNarration(b.text)).join("");
    // A protocol result can stand alone, but cannot contradict an explicit short rest or another sleeper.
    if (/(?:听见|看着|听到)?(?:他|她|伙计|掌柜|船夫|翩翩)(?:也|已经|早已|渐渐|沉沉)*睡(?:着|去|了|熟|得|到)/u.test(prose) &&
        !witnessedSleep(proposal, false, "requested")) return "Missing narrated sleep or awakening for closed_day";
    const contradiction = prose.split(/假寐|小睡|打了个盹|通宵|一[夜宿]未眠|合不上眼|守夜未睡|(?:你|知宥).{0,5}守夜/u);
    if (minutes < 180 || (contradiction.length > 1 && !/(?:你|知宥|后来|终于|又|才).{0,6}(?:睡着|睡实|入睡|睡去)/u.test(contradiction.at(-1)!)))
      return "Insufficient overnight interval for closed_day";
  }
  const wake = requested && requestedWakeTarget(ctx);
  if (wake && (wake.dateOnly ? minutes < wake.minutes || minutes >= wake.minutes + 1440 : minutes !== wake.minutes) &&
      (overnight || day !== undefined || (!change?.sleep && witnessedSleep(proposal, false, "requested"))) &&
      !(minutes < wake.minutes && interruptedSleep(proposal))) return "Elapsed time differs from requested wake time";
  if (!change || (!overnight && day === undefined)) return;
  const current = closedDayFor(state);
  const now = getStoryMoment(state);
  let end;
  try { end = addStoryMinutes(now, minutes); }
  catch (error) {
    if (error instanceof RangeError) return "Time elapsed outside the authorized interval";
    throw error;
  }
  const computed = Math.min(15, stageForDate(end.date) - 1);
  if (day !== undefined && (day < current || day > computed)) return "Invalid closed_day interval";
  if (day === current) return;
  if ((point.type !== "free_action" && !(overnight && computed <= current)) || proposal.decision || ctx.decision || ctx.fate || ctx.banquet_check ||
      change.request_fate || shouldRollFate(state)) return "Pending scene blocks closed_day";
  const dream = firstDreamRecord(change.notes);
  const pending = pendingFirstDream(state);
  if (dream === "pending" || (!finished && (pending ||
      (current < 10 && !state.host?.story_flags?.includes("first_dream_done") &&
        firstDreamRecord(state.host?.notes) !== "done")))) return "First dream blocks closed_day";

  const started = state.calendar?.milestones.player_first_sleep;
  const resuming = finished && started && compareStoryMoments(now, started) >= 0 &&
    (pending || (current === 9 && !state.host?.story_flags?.includes("first_dream_done"))) ? started : undefined;
  const start = resuming ?? now;
  const crossesNight = compareStoryDates(end.date, start.date) > 0 ||
    (start.minute_of_day < 360 && compareStoryMoments(end, start) >= 180 && end.minute_of_day >= 360);
  if (!crossesNight || compareStoryMoments(end, start) < 180) return "Insufficient overnight interval for closed_day";
  if (!overnight && !witnessedSleep(proposal, !!resuming, requested ? "requested" : "overnight"))
    return requested || resuming ? "Missing narrated sleep or awakening for closed_day" : "Unauthorized sleep closure";
}

/** Once a new turn touches legacy evidence, preserve the previous counter
 * in its event. Replaying older events must never synthesize a new field. */
export function preserveSleepProgress(state: WorldState, changes: HostChange[]) {
  if (state.host?.closed_day !== undefined || changes.some(c => c.closed_day !== undefined)) return;
  const hasEvidence = state.calendar?.milestones.player_first_sleep || state.host?.story_flags?.includes("first_dream_done") ||
    firstDreamRecord(state.host?.notes);
  if (hasEvidence || changes.some(c => c.story_flags?.includes("first_dream_done") ||
      c.milestones?.includes("player_first_sleep") || firstDreamRecord(c.notes))) {
    changes.at(-1)!.closed_day = closedDayFor(state);
  }
}
