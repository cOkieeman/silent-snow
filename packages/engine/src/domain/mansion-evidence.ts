import type { MansionEvent, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { atFrontCourtyard, insideMainMansion, InvalidMansionEvent, labelledDoorwaySide } from "./mansion.js";

function requireEvidence(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InvalidMansionEvent(message);
}

const physical = (text: string) => text.split(/[。！？；\n]/u)
  .filter(line => !/听说|据说|听闻|回忆|想起|假如|要是|如果|并没有|并未|并非/u.test(line)).join("。");
const wallMark = /裂(?:缝|纹|口)|墙缝|松(?:动的?)?砖|砖.{0,10}(?:歪|松动)/u;
const westWall = /(?:主府|王府|主院).{0,10}(?:西墙|外墙|西侧|墙边|墙根)|(?:西侧外墙|西墙).{0,6}南段/u;
const otherMansionWall = /(?:主府|王府|主院|府邸).{0,5}(?:东|北|南)(?:侧|面|边|墙)(?:外?墙)?|(?:西墙|西侧(?:外墙)?|西外墙|西面外墙).{0,4}(?:北段|北端|北头|北角|中段)|(?:西北|东北|东南)角|(?:北侧|东侧|南侧)(?:的)?外墙/u;
const atWall = /墙(?:边|根|外|内侧|腰|缝|脚)|[西外]墙/u;
const openChoice = /(?:推|按|撞|敲|拆|掰|拨|踹|拔|抽|掏|砸|破坏).{0,8}(?:砖|墙|缝)|(?:砖|墙|缝).{0,6}(?:推|按|撞|拆|掰|抽|砸)|^(?:我|那我)?(?:就|要|用力|伸手)?(?:推开|推倒|踹开|拆掉|撞开|砸开)(?:它|这块|那块)?[吧！!。\s]*$/u;
const opened = /(?:推开|撞塌|拆下|推倒|抽出|拔出|踹开|掰下).{0,7}(?:墙|砖)|(?:砖|墙).{0,8}(?:塌了|塌下|应声(?:而)?落|倒下|掉落|滚落|落地)|(?:露出|留下).{0,8}(?:破洞|缺口|墙洞)/u;

type SceneMove = Extract<WorldEvent, { type: "scene_moved" }>;
export function observerDoorwaySide(move: SceneMove, narration: string): SceneMove {
  if (move.location !== "prince_residence_doorway") return move;
  const position = /(?:你(?:此时|此刻|仍然|仍旧|仍|还|已经|已)?(?:身在|站在|停在|立在|站回|回到|走到|留在|退到))(?:王府|主府)?((?:(?:府|大|南)门|门槛)(?:的)?(?:外侧|内侧|外|内|里))/gu;
  const observed = Array.from(physical(narration).replace(/[「“][^」”]*[」”]/gu, "").matchAll(position)).at(-1)?.[1];
  const seen = observed ? labelledDoorwaySide(observed) : undefined;
  const labelled = move.location_label && labelledDoorwaySide(move.location_label);
  requireEvidence(!(labelled && seen && seen !== labelled), "Doorway label conflicts with the observer's actual side");
  const side = seen || labelled;
  requireEvidence(!side || !move.mansion_side || side === move.mansion_side, "Doorway side conflicts with the observer's position");
  return side ? { ...move, mansion_side: side } : move;
}

export function wallActuallyOpened(narration: string) {
  const actual = physical(narration).split(/[，。]/u).filter(line => !/若|若是|要是|一推就|一推便|就会|可以|或许|只需|即可|尚未|没有|没推|不曾/u.test(line));
  return actual.some(line => opened.test(line));
}
export function wallOpeningEstablished(action: string, narration: string) {
  return !/(?:不|别|莫|暂不|先不)(?:去)?(?:推|破坏|动|拆)/u.test(action) && openChoice.test(action) && wallActuallyOpened(narration);
}

function wallPlace(state: WorldState, narration: string) {
  const here = state.scene.location_label;
  const seen = physical(narration);
  if (state.calendar?.wall.site === "courtyard") {
    requireEvidence(state.location === "courtyard_outer_wall" && !westWall.test(here + seen), "Separate courtyard wall is out of reach");
    return "separate_courtyard_wall" as const;
  }
  const visibleWall = seen.split(/[。；]/u).filter(sentence => wallMark.test(sentence)).join("。");
  requireEvidence(!otherMansionWall.test(here) && !otherMansionWall.test(visibleWall) &&
    ["city_street", "courtyard_outer_wall", "prince_residence_doorway", "prince_residence"].includes(state.location) &&
    (westWall.test(here) || westWall.test(seen)) && !(state.location === "prince_residence" && !atWall.test(here) && !atWall.test(seen)),
    "Actual sight of the main residence exterior wall is required");
  return "west_wall_south" as const;
}

export function sightedWall(state: WorldState, narration: string) {
  const seen = physical(narration);
  requireEvidence(wallMark.test(seen) && !/没有(?:发现|看见|看出).{0,7}(?:缝|松砖)/u.test(seen), "No on-site sight of the crack");
  return wallPlace(state, seen);
}

const reportedOrImagined = /听说|据说|听闻|传闻|传言|听.{0,8}(?:说|讲|提起)|(?:门房|春杏|管事|护卫|旁人|有人|他|她)(?:告诉|说|曾说|提过)|转述|回忆|想起|记得|也许|仿佛|可能|如果|倘若|打算|明日|从前|昨日|不曾|未曾|没看|没见|看不|没在|没有|尚未|并未/u;
function currentObservations(narration: string) {
  return narration.replace(/[「“『][^」”』]*[」”』]/gu, "").split(/[。！？；\n]/u)
    .filter(sentence => !reportedOrImagined.test(sentence));
}

/** Recover a missing visit only when the activity is explicitly attributed to the woman being visited. */
export function witnessedDayVisit(narration: string, action: string, state: WorldState): "dance" | "chess" | undefined {
  const visitingHer = /(?:见|访|找|探望|看看)(?:一见|一趟|一下)?(?:林翩翩|翩翩|林姑娘|林氏|她)/u.test(action);
  const herRooms = /(?:翩翩|林姑娘|她)(?:的)?(?:小院|住处)|(?:西路|花园以北)(?:的)?小院/u.test(state.scene.location_label);
  if (!visitingHer && !herRooms) return;
  const actor = state.identity_known && state.visibility !== "offstage" && visitingHer
    ? "(?:林翩翩|翩翩|林姑娘|林氏|她)" : "(?:林翩翩|翩翩|林姑娘|林氏)";
  const subject = actor + "(?:(?:正和|正与|正同|和|与|同|陪着?|跟)春杏)?(?:正|正在|在)?(?:树下|廊下|院里|房里|窗边|桌边|庭中)?(?:和春杏|与春杏|同春杏)?(?:正|正在|在)?";
  const dancing = new RegExp(subject + "(?:练舞|练着舞|练舞步|起舞)", "u");
  const chess = new RegExp(subject + "(?:下棋|下着棋|对弈|弈棋|落下一子|落子)", "u");
  const seen = currentObservations(narration);
  // §5.7 can show the rehearsal entirely through movement. A walk or an isolated knock is insufficient.
  const herRoute = new RegExp(actor + "(?:(?!看着|望着|瞧着|孩子|车夫|门房).){0,26}从树下(?:转到|走到|往|向)廊前", "u");
  const rehearsedSequence = seen.some(sentence => herRoute.test(sentence)) &&
    seen.some(sentence => /(?:再|又)?从头(?:走|来|练)一遍|(?:步子|舞步).{0,8}重来|走到末一步.{0,8}竹声停/u.test(sentence)) &&
    seen.some(sentence => /(?:细竹|竹枝|竹竿|竹条).{0,16}(?:随着|跟着|合着|应着)(?:她的)?(?:步子|脚步|舞步|拍子).{0,10}(?:敲|叩|击|点)/u.test(sentence));
  const danceSeen = rehearsedSequence || seen.some(sentence => dancing.test(sentence));
  const chessSeen = seen.some(sentence => chess.test(sentence));
  if (danceSeen !== chessSeen) return danceSeen ? "dance" : "chess";
}

const pursuitAction = /跑|逃|追|甩|脱身|躲|避|翻|绕|钻|拦|挡|绊|拖住|推倒|踢翻|藏|混入|攀|越|冲|撒|披上|扮作|引开/u;
export function pursuingLockedObstacle(context: StoryContext) {
  return context.state.mansion?.chase?.status === "active" && context.command.command_type === "player_action" &&
    context.decision?.raw_roll != null && context.decision.succeeded !== null &&
    pursuitAction.test(context.command.payload.text + context.decision.action_summary);
}

export function assertObservedAppearance(narration: string, before: WorldState, after: WorldState, events: WorldEvent[]) {
  const startedInside = insideMainMansion(before);
  const crossed = startedInside !== insideMainMansion(after) || events.some(e => e.type === "scene_moved" &&
    (e.location === "prince_residence" || e.location === "prince_residence_grooming" ||
      (e.location === "prince_residence_doorway" && (e.mansion_side ?? labelledDoorwaySide(e.location_label ?? "")) === "inside")) !== startedInside);
  const beast = "(?:黑熊|狼妖|鹰妖|蛇妖|蛙妖|蝎精|豺兽|兽相|兽首)";
  const became = "(?:竟然|竟|忽然|在你眼前|俨然|此刻|如今)?(?:现出|露出|变成|化作|化成|成了|变作|是一(?:头|只)|顶着(?:一张|一颗))";
  const hanAsBeast = new RegExp("(?:林翩翩|翩翩|老林头|眼前这名汉人)" + became + beast, "u");
  const householdAsBeast = new RegExp("(?:海成|眼前的守卫|面前的门房|眼前的婆子)" + became + beast, "u");
  const direct = physical(narration).split(/[，。]/u).filter(line => !/传闻|画像|壁画|画中|影戏|好像|恍如|梦里|梦中|先前|方才|不像|不再|想象|仿佛/u.test(line));
  requireEvidence(!direct.some(line => hanAsBeast.test(line)), "A known Han person cannot appear as a beast");
  if (!crossed && !insideMainMansion(after)) {
    requireEvidence(!direct.some(line => householdAsBeast.test(line)), "The observer outside the main mansion sees people as human");
  }
  const staff = /春杏|海成|侍女|侍卫|府中婆子|门房|管事|护卫/u;
  const han = /林翩翩|翩翩|老林头|汉人|汉家女/u;
  const humanAppearance = /(?:仍|依旧|还|又)?(?:然)?(?:是|作|呈|现出|一副|保持着)(?:个|一副|一个|一张)?(?:寻常|普通|平常)?(?:人的(?:模样|面貌|脸)|人形|人脸|人样)/u;
  let side = crossed ? undefined : startedInside;
  let lastStaff: string | undefined;
  for (const sentence of narration.replace(/[「“『][^」”』]*[」”』]/gu, "").split(/[。！？；\n]/u)) {
    if (reportedOrImagined.test(sentence) || /梦中|梦里|先前|画像|壁画|从前|那时|当年/u.test(sentence)) {
      lastStaff = undefined;
      continue;
    }
    if (crossed) {
      if (/你.{0,12}(?:走出|踏出|出了|退出|跨出|退到)(?:主府|王府|府门|大门|门外)|你(?:站|立)在府门外/u.test(sentence)) side = false;
      if (/你.{0,12}(?:跨进|踏入|走进|进了|步入|迈进|回到)(?:主府|王府|府门|前院|小院)|你(?:站|立)在府门内/u.test(sentence)) side = true;
    }
    const named = sentence.match(staff)?.[0];
    const who = named ?? (/^\s*[她他]/u.test(sentence) ? lastStaff : undefined);
    if (side && who && !han.test(sentence) && humanAppearance.test(sentence)) {
      const establishedHan = before.facts.some(f => f.includes(who) && /(?:确为|本是|是|为)(?:一名|个)?汉人/u.test(f));
      requireEvidence(establishedHan, "主府内春杏等族属未定府人应呈兽相。依眼前站位重写外貌，明确汉人仍为人形。");
    }
    lastStaff = han.test(sentence) ? undefined : who;
  }
}

export function assertMansionEvidence(event: MansionEvent, state: WorldState, context: StoryContext, proposal: NarrativeProposal, prior: WorldEvent[]) {
  const action = context.command.command_type === "player_action" ? context.command.payload.text : "";
  const prose = proposal.blocks.filter(b => b.kind === "narration").map(b => b.text).join("。");
  const seen = physical(prose);
  const dialogue = proposal.blocks.filter(b => b.kind === "dialogue").map(b => b.text).join("。");
  switch (event.type) {
    case "mansion_front_entered":
      requireEvidence(atFrontCourtyard(state, prose), "Front courtyard requires actual entry");
      break;
    case "wall_opened": {
      requireEvidence(!!action && wallOpeningEstablished(action, prose), "Opening the wall needs the player's choice and fallen bricks");
      const discoveredHere = prior.some(previous => previous.type === "wall_discovered");
      if (!discoveredHere) wallPlace(state, prose);
      break;
    }
    case "mansion_day_visit": {
      const activity = event.scene === "dance" ? /练舞|舞步|舞袖|数.{0,5}拍|转.{0,5}廊前/u : /棋盘|下棋|对弈|落子|棋子/u;
      const scenes = currentObservations(prose).filter(sentence => activity.test(sentence));
      const otherActor = /(?:门房|车夫|门子|管事|护卫|两个小厮)(?:(?:正和|正与|正同|和|与|同)(?:门房|车夫|门子|管事|护卫|同伴))?(?:正|正在|在)?(?:对弈|落子|下棋|练舞)/u;
      const witnessed = witnessedDayVisit(prose, action, state);
      requireEvidence(action && (witnessed ? witnessed === event.scene : scenes.some(sentence => !otherActor.test(sentence))),
        "Daytime scene needs this visit's actual sight of Pianpian");
      break;
    }
    case "mansion_guards_returned":
      requireEvidence(/(?:多铎|王爷|海成|护卫|守卫).{0,20}(?:回了府|回府|回到.{0,5}府|进了府|归府)/u.test(seen), "No actual return to duty");
      break;
    case "mansion_private_talk":
      requireEvidence(!prior.some(previous => previous.type === event.type), "Only one conversation beat per turn");
      if (event.beat === "guard_approaches") requireEvidence(/脚步|靴声|敲门|叩门|护卫.{0,8}(?:走近|过来)|守卫.{0,8}(?:走近|过来)/u.test(seen), "No approaching guard");
      else if (event.beat === "reflection_completed") requireEvidence(proposal.events.some(e => e.type === "npc_reflected") && action,
        "Private reflection needs this turn's exchange and established reflection");
      else requireEvidence(action && (dialogue || /说|问|答|开口|低声|回话/u.test(seen)), "No actual exchange");
      break;
    case "mansion_gate_report": {
      requireEvidence(/门房|门子|守门|当值|管事/u.test(seen + dialogue) && /捎|报|托|禀|传|登记|应下|记下|收下/u.test(seen + dialogue),
        "No actual report taken at the gate");
      if (event.participant === "zhiyou") {
        const alreadySaid = context.history.filter(b => b.kind === "player_action").map(b => b.text);
        requireEvidence(!!action && (!event.address || [action, ...alreadySaid].some(line => line.includes(event.address!))),
          "Return address must come from the player");
      } else requireEvidence(/老林头|林老|火德观.{0,10}(?:老汉|老人)|老船工/u.test(seen + dialogue), "Laolintou was not the reported visitor");
      break;
    }
    case "mansion_message": {
      const evidence = seen + dialogue;
      const message = state.mansion?.gate_reports?.filter(r => r.participant === "zhiyou").at(-1);
      requireEvidence(message?.address, "No established return address");
      if (event.outcome === "entrusted") requireEvidence(/托|捎|交代|去一趟|嘱咐/u.test(evidence), "No message entrustment");
      if (event.outcome === "missed") requireEvidence(/扑空|没.{0,5}(?:寻|找|等|见)到|不在|无人/u.test(evidence), "No missed delivery");
      if (event.outcome === "intermediary") requireEvidence(/代收|代为|转交|替.{0,5}(?:捎|收)|托.{0,5}转/u.test(evidence), "No actual intermediary");
      if (event.outcome === "delivered") {
        const viaRelay = state.mansion?.messages?.at(-1)?.outcome === "intermediary";
        requireEvidence((viaRelay || (state.scene.location_label + seen).includes(message.address)) &&
          /(?:捎|递|转|带).{0,10}(?:口信|句话|信|话|戏约)|(?:当面|对你|向你).{0,15}(?:说|道)|鸣玉园/u.test(evidence), "Player must actually receive the message");
      }
      break;
    }
    case "mansion_chase_started": {
      const incident = seen.split(/[，。]/u).filter(l => !/若|想要|打算|准备|意图|念头|没有|未曾|也许|似乎|会不会/u.test(l)).join("。");
      const attack = /(?:刺向|刺中|刺伤|刺入|行刺.{0,4}事发|刀.{0,8}(?:砍|刺|落)|利刃.{0,8}刺|海成.{0,8}护住)/u;
      const alarm = /发现了你|撞见|喝住|喝破|喝问|(?:守卫|护卫|海成|来人).{0,18}(?:追|喝|冲来|叫人|唤人|捉|喊|围)|(?:暴露|败露|事发)/u;
      requireEvidence(action && alarm.test(incident) && (event.kind === "assassination" ? attack.test(incident) : !attack.test(incident)), "No matching witnessed pursuit incident");
      break;
    }
    case "mansion_chase_step": {
      requireEvidence(action && context.state.mansion?.chase?.status === "active" && !prior.some(p => p.type === event.type),
        "An existing pursuit needs one fresh player response per obstacle");
      if (event.via === "roll") requireEvidence(pursuingLockedObstacle(context) && event.success === context.decision!.succeeded, "Chase result disagrees with the locked roll");
      else {
        const plainRunning = /^(?:我|知宥|就|再|想|先|继续|接着|拼命|赶紧|使劲|全力|尽力|往前|向前|向外|往外|快|赶快|飞快|往前面|用力|地|跑|逃|脱身|逃走|逃跑|甩开(?:守卫|护卫|他)|[，、。！!\s])+$/u;
        requireEvidence(!context.decision && event.success && !plainRunning.test(action) &&
          /(?:推|搬|踢|掀|藏|塞|堵|扣|关|闩|翻|绕|钻|披|扮|喊|喝|装|躲|抓|拉|攀|跳|借|撒|抛|丢|混|溜|打翻|绊|引|挤|滚|拔|割|截|滑|越|登|穿|换|蹲|闪|侧身|跃|攥|拽|冲过|冲进|冲出|用|借).{1,}/u.test(action) &&
          /甩开|甩掉|拦住|挡住|追丢|失了.{0,5}踪|被.{0,8}(?:挡|拦|绊)|绊倒|追兵.{0,8}(?:停|慢)|过了|越过|脱身|追错|没能.{0,4}(?:追|看|抓)|脱开|眼前.{0,6}(?:一空|再无)|扑了?空/u.test(seen),
          "A plan needs a concrete player choice and an observed effective result");
      }
      break;
    }
  }
}
