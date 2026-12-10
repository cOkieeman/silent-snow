import type { MansionEvent, NarrativeProposal, StoryContext, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import { atFrontCourtyard, insideMainMansion, InvalidMansionEvent, labelledDoorwaySide, messageReportIndex, unquotedNarration } from "./mansion.js";

function requireEvidence(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InvalidMansionEvent(message);
}

const physical = (text: string) => unquotedNarration(text).split(/[。！？；\n]/u)
  .filter(line => !/听说|据说|听闻|传言|回忆|想起|假如|要是|如果|并没有|并未|并非/u.test(line)).join("。");
const wallMark = /裂(?:缝|纹|口)|墙缝|细缝|一道缝|这道缝[^。]{0,20}从墙腰[^。]{0,5}裂|松(?:动的?)?砖|砖.{0,10}(?:歪|松动)/u;
const westWall = /(?:主府|王府|主院).{0,10}(?:西墙|外墙|西侧|墙边|墙根)|(?:西侧外墙|西墙).{0,6}南段/u;
const otherMansionWall = /(?:主府|王府|主院|府邸).{0,5}(?:东|北|南)(?:侧|面|边|墙)(?:外?墙)?|(?:西墙|西侧(?:外墙)?|西外墙|西面外墙).{0,4}(?:北段|北端|北头|北角|中段)|(?:西北|东北|东南)角|(?:北侧|东侧|南侧)(?:的)?外墙/u;
const atWall = /墙(?:边|根|外|内侧|腰|缝|脚)|[西外]墙/u;
const openChoice = /(?:推|按|撞|敲|拆|掰|拨|踹|拔|抽|掏|砸|破坏).{0,8}(?:砖|墙|缝)|(?:砖|墙|缝).{0,6}(?:推|按|撞|拆|掰|抽|砸)|^(?:我|那我)?(?:就|要|用力|伸手)?(?:推开|推倒|踹开|拆掉|撞开|砸开)(?:它|这块|那块)?[吧！!。\s]*$/u;
const opened = /(?:推开|撞塌|拆下|推倒|抽出|拔出|踹开|掰下).{0,7}(?:墙|砖)|(?:砖|墙).{0,8}(?:塌了|塌下|应声(?:而)?落|倒下|掉落|滚落|落地)|(?:露出|留下).{0,8}(?:破洞|缺口|墙洞)/u;

type SceneMove = Extract<WorldEvent, { type: "scene_moved" }>;
export function observerDoorwaySide(move: SceneMove, narration: string): SceneMove {
  if (move.location !== "prince_residence_doorway") return move;
  const position = /(?:你(?:此时|此刻|仍然|仍旧|仍|还|已经|已)?(?:身在|站在|停在|立在|站回|回到|走到|留在|退到))(?:王府|主府)?((?:(?:府|大|南)门|门槛)(?:的)?(?:外侧|内侧|外|内|里))/gu;
  const present = physical(narration);
  const observed = Array.from(present.matchAll(position)).at(-1);
  const crossing = Array.from(present.matchAll(/你(?:已经|已)?(?:跨|踏|走|迈)(进|入|出)(?:王府|主府)?(?:府门|大门|门槛)/gu)).at(-1);
  const seen = crossing && (!observed || crossing.index > observed.index) ? (crossing[1] === "出" ? "outside" : "inside") :
    observed ? labelledDoorwaySide(observed[1]!) : undefined;
  const labelled = move.location_label && labelledDoorwaySide(move.location_label);
  requireEvidence(!(labelled && seen && seen !== labelled), "Doorway label conflicts with the observer's actual side");
  const side = seen || labelled;
  requireEvidence(!side || !move.mansion_side || side === move.mansion_side, "Doorway side conflicts with the observer's position");
  return side ? { ...move, mansion_side: side } : move;
}

export function wallActuallyOpened(narration: string) {
  const actual = currentObservations(narration).filter(sentence => !/若|将要|就能|一推就|一推便|就会|可以|或许|只需|即可/u.test(sentence)).flatMap(sentence => sentence.split(/[，,]/u));
  return actual.some(line => !/还没|未|没推|没能|不能|并不是|难道|是不是/u.test(line) && (opened.test(line) || /(?:松砖|墙砖|砖头|砖)(?:被你抽|被抽|终于|整个|从墙腰里松脱)?出来了|墙上(?:露出|留下)了?(?:一个|一道)?(?:一砖宽的)?豁口/u.test(line)));
}
export function wallOpeningEstablished(action: string, narration: string) {
  let chosen = false;
  for (const clause of action.split(/[，,。；;！？!?\n]/u)) {
    const refusal = /(?:不|别|莫|未|没有)(?:要|去|再|打算|想)?(?:推|按|撞|敲|拆|掰|拨|踹|拔|抽|掏|砸|破坏|动)/u.exec(clause);
    if (refusal) {
      const object = clause.slice(refusal.index + refusal[0].length).trim();
      if (!/^(?:开|动)?(?:这扇|那扇|房|院|大|府)?门/u.test(object) || /砖|墙|缝/u.test(object)) chosen = false;
    } else if (openChoice.test(clause.trim())) chosen = true;
  }
  return chosen && wallActuallyOpened(narration);
}

function wallPlace(state: WorldState, narration: string) {
  const here = state.scene.location_label;
  const seen = physical(narration);
  if (state.calendar?.wall.site === "courtyard") {
    if (state.location === "courtyard_outer_wall" && !/主府|王府|主院/u.test(here + seen)) return "separate_courtyard_wall" as const;
    return;
  }
  const visibleWall = seen.split(/[。；]/u).filter(sentence => wallMark.test(sentence)).join("。");
  if (!otherMansionWall.test(here) && !otherMansionWall.test(visibleWall) &&
    ["city_street", "courtyard_outer_wall", "prince_residence_doorway", "prince_residence"].includes(state.location) &&
    (westWall.test(here) || westWall.test(seen)) && !(state.location === "prince_residence" && !atWall.test(here) && !atWall.test(seen))) return "west_wall_south" as const;
}

export function observedWall(state: WorldState, narration: string) {
  for (const sentence of currentObservations(narration, wallObservation)) {
    if (!wallMark.test(sentence) || /并无|找不到|不知|是否|似乎|若有|另一(?:面|堵)|[东南北]墙|(?:对面|邻家|客店|茶铺|民宅|院内).{0,6}墙/u.test(sentence)) continue;
    const place = wallPlace(state, sentence);
    if (place) return place;
  }
}

export function sightedWall(state: WorldState, narration: string) {
  const place = observedWall(state, narration);
  requireEvidence(place, "No on-site sight of the crack");
  return place;
}

const reportedOrImagined = /听说|据说|听闻|传闻|传言|听.{0,8}(?:说|讲|提起)|(?:门房|门子|春杏|管事|护卫|旁人|有人|他|她)(?:告诉|说(?=[\p{Script=Han}])|曾说|提过)|转述|回忆|想起|记得|也许|仿佛|可能|如果|倘若|打算|明日|从前|昨日|不曾|未曾|没看|没见|看不|没在|没有|尚未|并未/u;
function currentObservations(narration: string, selectObservation = (sentence: string) => sentence) {
  return unquotedNarration(narration).split(/[。！？；\n]/u).map(selectObservation)
    .filter(sentence => !reportedOrImagined.test(sentence) && !/假如|要是|并非|听人|并没有/u.test(sentence));
}

function wallObservation(sentence: string) {
  if (!/昨日|从前/u.test(sentence)) return sentence;
  const boundary = /[，,](?=\s*你(?:现在|此刻|眼下|如今)?(?:亲眼)?(?:看见|看到|见到|发现))/u.exec(sentence);
  if (!boundary) return sentence;
  const background = sentence.slice(0, boundary.index);
  if (reportedOrImagined.test(background.replace(/昨日|从前/gu, "")) || /假如|要是|并非|听人/u.test(background)) return sentence;
  const observation = sentence.slice(boundary.index + 1);
  const completedBackground = /(?:昨日|从前)[^，,]*的[^，,]+(?:已经|早已|已|如今|现在|眼下)[^，,]+$/u.test(background);
  return completedBackground || /^\s*你(?:现在|此刻|眼下|如今)/u.test(observation) ? observation : sentence;
}

/** Recover a missing visit only when the activity is explicitly attributed to the woman being visited. */
export function witnessedDayVisit(narration: string, action: string, state: WorldState, blocks: NarrativeProposal["blocks"]): "dance" | "chess" | undefined {
  const visitingHer = /(?:见|访|找|探望|看看)(?:一见|一趟|一下)?(?:林翩翩|翩翩|林姑娘|林氏|她)/u.test(action);
  const herRooms = /(?:翩翩|林姑娘|她)(?:的)?(?:小院|住处)|(?:西路|花园以北)(?:的)?小院/u.test(state.scene.location_label);
  const returning = !!state.mansion?.day_visits?.length && /小院/u.test(state.scene.location_label) && /又来|再来|再访/u.test(action);
  if (!visitingHer && !herRooms && !returning) return;
  const actor = visitingHer || returning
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
  const facing = seen.join("。");
  const seatedGame = /(?:侍女|春杏)[^。]{0,16}(?:捏|拈|执)(?:起|着)?棋子/u.test(facing) &&
    /(?:她|侍女|春杏)对面的(?:女子|姑娘)[^。]{0,60}(?:翩翩|林姑娘)|(?:她|侍女|春杏)对面的(?:女子|姑娘)[^。]{0,30}。[^。]{0,20}(?:是翩翩的脸|正是林姑娘)/u.test(facing) &&
    /棋子[^。]{0,12}(?:搁回|放回|落在|落到)了?(?:棋盒|棋盘|枰)/u.test(facing);
  const poisedStone = /(?:翩翩|林姑娘)(?:。她)?(?:[^。；，]{0,12}坐在[^。；]{0,45})?，?(?:正|指尖正)?(?:拈|捏|执)着(?:一枚|一粒)?(?:棋子|[黑白]子)悬在(?:棋盘|盘)上/u.test(facing) && /她对面[^。]{0,20}(?:春杏|坐着)/u.test(facing);
  const opponents = /(?:翩翩|林姑娘)(?:和|与|同)春杏(?:正在|正)?(?:隔着棋[桌盘]|对坐)|(?:翩翩|林姑娘)坐在[^。]{0,40}(?:，(?:春杏|侍女)坐在对面|。她对面[^。]{0,24}(?:春杏|侍女))/u.test(facing);
  const playedStone = /(?:拈|捏|执|摸|落下|按下)(?:着|起|一枚|一粒|一颗)*(?:[黑白棋]子)/u;
  const namedPlayer = seen.some(sentence => /(?:翩翩|林姑娘)(?:手里|指间|指尖|正|还|仍|手中)*(?:捏|拈|执|落|按|摸)(?:着|起|下|一枚|一颗|一粒)*(?:棋子|[白黑]子)/u.test(sentence));
  const observedPlay = namedPlayer && /(?:她|翩翩)对面(?:坐着|坐了|是)/u.test(facing) && /棋盘|落子|落枰/u.test(facing);
  const chessSeen = seatedGame || poisedStone || observedPlay || (opponents && /棋盘|棋桌/u.test(facing) && seen.some(line => playedStone.test(line))) || seen.some(sentence => chess.test(sentence) || /窗(?:里|内|边).{0,12}棋子落下.{0,5}(?:响|声)/u.test(sentence)) ||
    (seen.some(sentence => /窗纸.{0,12}(?:两个?人影|两道.{0,3}影|双影)/u.test(sentence)) &&
     seen.some(sentence => /棋子.{0,6}落下|棋子落枰的(?:轻)?响|落子.{0,5}声|一声落子/u.test(sentence)) && (seen.some(sentence => /春杏.{0,4}(?:说|答|应|问)/u.test(sentence)) ||
       blocks.some(block => block.kind === "dialogue" && block.speaker === "春杏" && /姑娘|落子|下棋/u.test(block.text))));
  if (danceSeen !== chessSeen) return danceSeen ? "dance" : "chess";
}

const pursuitAction = /跑|逃|追|甩|脱身|躲|避|翻|绕|钻|拦|挡|绊|拖住|推倒|踢翻|藏|混入|攀|越|冲|撒|披上|扮作|引开/u;
export function pursuingLockedObstacle(context: StoryContext) {
  return context.state.mansion?.chase?.status === "active" && context.command.command_type === "player_action" &&
    context.decision?.raw_roll != null && context.decision.succeeded !== null &&
    pursuitAction.test(context.command.payload.text + context.decision.action_summary);
}

export function witnessedDispatch(state: WorldState, blocks: NarrativeProposal["blocks"]) {
  const reports = state.mansion?.gate_reports ?? [];
  const index = reports.map(item => item.participant).lastIndexOf("zhiyou");
  const address = reports[index]?.address;
  if (!address || !state.scene.location_label.startsWith(address) || reports.filter(item => item.address === address && item.participant === "zhiyou").length !== 1) return;
  const introduction = blocks.findIndex(block => block.kind === "dialogue" && (!block.speaker || block.speaker === "春杏") &&
    /方公子[^。]{0,14}我叫春杏/u.test(block.text) && /(?:她|侧福晋)(?:听说您来了，)?(?:叫|托|让)我来给您捎句话/u.test(block.text));
  const words = introduction >= 0 ? blocks[introduction + 1] : undefined;
  if (words?.kind !== "dialogue" || words.text.length > 1000 || (words.speaker && words.speaker !== "春杏")) return;
  const word = words.text.trim().replace(/^(?:「(.*)」|“(.*)”|『(.*)』)$/su, "$1$2$3");
  if (/^我们侧福晋说[，：]/u.test(word)) return { index, word };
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
  const people = /(?:汉人|汉家女)?(?:春杏|海成|侍女|太监|侍卫|府中婆子|门房|管事|护卫)|林翩翩|翩翩|老林头/gu;
  const humanAppearance = /(?:仍|依旧|还|又)?(?:然)?(?:是|作|呈|现出|一副|保持着)(?:个|一副|一个|一张)?(?:寻常|普通|平常)?(?:人的(?:模样|面貌|脸)|人形|人脸|人样)/u;
  let side = startedInside;
  let lastStaff: string | undefined;
  for (const sentence of unquotedNarration(narration).split(/[。！？；\n]/u)) {
    if (reportedOrImagined.test(sentence) || /梦中|梦里|先前|画像|壁画|从前|那时|当年/u.test(sentence)) {
      lastStaff = undefined;
      continue;
    }
    if (crossed) {
      if (/你.{0,12}(?:走出|踏出|出了|退出|跨出|退到)(?:主府|王府|府门|大门|门外)|你(?:站|立)在府门外/u.test(sentence)) side = false;
      if (/你.{0,12}(?:跨进|踏入|走进|进了|步入|迈进|回到)(?:主府|王府|府门|前院|小院)|你(?:站|立)在府门内/u.test(sentence)) side = true;
    }
    for (const clause of sentence.split(/[，、]/u)) {
      const appearance = humanAppearance.exec(clause);
      const species = new RegExp(became + "(" + beast + "|[\\p{Script=Han}]{1,3}(?:妖|精|兽))", "u").exec(clause);
      const predicate = appearance ?? species;
      const subject = (predicate ? clause.slice(0, predicate.index) : clause).match(people)?.at(-1);
      const who = subject ?? (/^\s*[她他]/u.test(clause) ? lastStaff : undefined);
      if (side && who === "海成" && species) requireEvidence(species[1] === "黑熊", "Haicheng must appear as a black bear");
      if (side && who && appearance && !/翩翩|老林头|汉人|汉家女/u.test(who)) {
        const establishedHan = who !== "海成" && before.facts.some(f => new RegExp(who + "(?:确为|本是|是|为)(?:一名|个)?汉人", "u").test(f));
        requireEvidence(establishedHan, "主府内春杏等族属未定府人应呈兽相。依眼前站位重写外貌，明确汉人仍为人形。");
      }
      if (subject) lastStaff = subject;
    }
  }
}

export function crossedIntoNamedFrontCourt(state: WorldState, action: string, prose: string) {
  if (state.location !== "prince_residence" || !/^(?:我)?(?:跨步走进|走进|跨入|踏入)(?:主府|王府)?前院(?:[，。！]|$)/u.test(action)) return false;
  const seen = currentObservations(prose);
  return !/后院|别院|偏院|前院门外/u.test(prose) &&
    seen.some(line => /^你从廊下跨出去，靴底踏上/u.test(line)) &&
    seen.some(line => /^院子正中[^。]*你站定的地方/u.test(line));
}

export function assertMansionEvidence(event: MansionEvent, state: WorldState, context: StoryContext, proposal: NarrativeProposal, prior: WorldEvent[]) {
  const action = context.command.command_type === "player_action" ? context.command.payload.text : "";
  const prose = proposal.blocks.filter(b => b.kind === "narration").map(b => b.text).join("。");
  const seen = physical(prose);
  const dialogue = proposal.blocks.filter(b => b.kind === "dialogue").map(b => b.text).join("。");
  switch (event.type) {
    case "mansion_front_entered":
      requireEvidence(atFrontCourtyard(state, prose) || crossedIntoNamedFrontCourt(state, action, prose), "Front courtyard requires actual entry");
      break;
    case "wall_opened": {
      requireEvidence(!!action && wallOpeningEstablished(action, prose), "Opening the wall needs the player's choice and fallen bricks");
      const discoveredHere = prior.some(previous => previous.type === "wall_discovered");
      if (!discoveredHere) requireEvidence(wallPlace(state, prose), "Actual sight of the exterior wall is required");
      break;
    }
    case "mansion_day_visit": {
      requireEvidence(action && witnessedDayVisit(prose, action, state, proposal.blocks) === event.scene,
        "Daytime scene needs this visit's actual sight of Pianpian");
      break;
    }
    case "mansion_guards_returned":
      requireEvidence(currentObservations(prose).some(line => !/若|将|会|要等|待|尚|未|没|不|等到|准备|明天|打算|回府后才/u.test(line) &&
        /(?:(?:多铎|王爷)(?:和|与|同|带着?|领着?|率)(?:海成|护卫|守卫)|(?:海成|护卫|守卫)(?:跟着?|随着?|陪着?|同|和|与)(?:多铎|王爷)).{0,8}(?:回了?府|回到.{0,5}府|进了?府|归府)/u.test(line)), "No actual return to duty");
      break;
    case "mansion_private_talk":
      requireEvidence(!prior.some(previous => previous.type === event.type), "Only one conversation beat per turn");
      if (event.beat === "guard_approaches") requireEvidence((currentObservations(prose).some(line => /(?:脚步|靴)声[^。]{0,16}(?:由远及近|已经近了|越来越近)/u.test(line) && !/你的|自己的|远去/u.test(line)) && currentObservations(prose).some(line => /(?:执灯|提灯|巡夜)的(?:是)?[个名]?[^，。]{0,8}(?:府卫|侍卫|守卫|护卫)/u.test(line))) || seen.split(/[，。]/u).some(line => !/你的脚步|你自己的|你敲门|远去|走远/u.test(line) &&
        !/尚未|没有|还没|若是|正要/u.test(line) && /(?:廊外|门外|廊下|廊上|护卫|守卫|侍卫).{0,12}(?:脚步|靴声|敲门|叩门|走近|过来|逼近|走到门前|到了门口)/u.test(line)), "No approaching guard");
      else {
        const speaks = /问|说|答|告诉|解释|开口|谈|回话|道出|[「“『]/u.test(action) && !/(?:问|答|告诉|对|向)(?:春杏|门房|护卫)/u.test(action);
        const reply = /(?:翩翩|林姑娘|(?:^|[。，])她)(?:向你|对你|听罢|听后|低声|轻声|又|也|接着|轻轻)*(?:问|答|说|回应|应声|道)/u.test(seen) ||
          proposal.blocks.some(block => block.kind === "dialogue" && block.speaker === "pianpian" && !/谁[？?]|谁在/u.test(block.text));
        requireEvidence(speaks && reply, "No actual exchange");
        if (event.beat === "reflection_completed") requireEvidence(proposal.events.some(e => e.type === "npc_reflected"),
          "Private reflection needs this turn's exchange and established reflection");
      }
      break;
    case "mansion_gate_report": {
      const gatekeeper = /门房|门子|守门|当值|管事/u;
      const accepts = /应下|答应|收下|接下|记下|登记|我这就报给管事|(?:已经|替你|替他|替您|给你|给他|转身去)(?:捎|报|通报|禀报|传话)/u;
      const written = event.participant === "zhiyou" && !!event.address && proposal.blocks.some(block => block.kind === "narration" &&
        gatekeeper.test(physical(block.text)) && /取(?:过|出)[^。]{0,8}(?:簿子|名册)/u.test(physical(block.text)) &&
        /一边写一边念/u.test(physical(block.text)) && block.text.includes(event.address!) && /写完/u.test(physical(block.text)));
      requireEvidence(!/(?:不再|不会|不肯|不能|拒绝|不替|不予).{0,8}(?:报|禀|捎|传)/u.test(prose + dialogue) &&
        (written || seen.split("。").some(line => gatekeeper.test(line) && accepts.test(line.slice(line.search(gatekeeper)))) ||
         proposal.blocks.some(block => block.kind === "dialogue" && gatekeeper.test(block.speaker ?? "") && (accepts.test(block.text) ||
           (!!event.address && block.text.includes(event.address) && /(?:我|小的)(?:都)?记住了|我这就(?:进去)?(?:回禀|通传)/u.test(block.text) && !/不|未|没|若|要是/u.test(block.text))))),
        "No actual report taken at the gate");
      if (event.participant === "zhiyou") {
        const disclosed = !event.address || action.split(/[。；]/u).some(line => line.includes(event.address!) &&
          !/没告诉|不告诉|不提|没提|不说|没说|只报姓名|心想/u.test(line) &&
          (/请|告诉|回话|来找|捎信|住在|我在|落脚|留址|报上|门房|门子|我说|我答|[「“『]/u.test(line) || line.trim() === event.address));
        requireEvidence(!!action && disclosed,
          "Return address must come from the player");
      } else requireEvidence(/老林头|林老|火德观.{0,10}(?:老汉|老人)|老船工/u.test(seen + dialogue), "Laolintou was not the reported visitor");
      break;
    }
    case "mansion_message": {
      const evidence = seen + dialogue;
      const reports = state.mansion?.gate_reports ?? [];
      const index = messageReportIndex(state.mansion ?? {}, event);
      const message = reports[index];
      const dispatch = state.mansion?.messages?.filter(item => item.report_index === index).at(-1);
      requireEvidence(message?.address, "No established return address");
      if (event.outcome === "entrusted") requireEvidence(/托|捎|交代|去一趟|嘱咐/u.test(evidence), "No message entrustment");
      if (event.outcome === "missed") requireEvidence(/扑空|没.{0,5}(?:寻|找|等|见)到|不在|无人/u.test(evidence), "No missed delivery");
      if (event.outcome === "intermediary") requireEvidence(/代收|代为|转交|替.{0,5}(?:捎|收)|托.{0,5}转/u.test(evidence), "No actual intermediary");
      if (event.outcome === "delivered") {
        const viaRelay = dispatch?.outcome === "intermediary";
        const attributed = witnessedDispatch(state, proposal.blocks);
        const spokenAtAddress = (attributed?.index === index && attributed.word === event.word) || (state.scene.location_label.includes(message.address) && proposal.blocks.some(block =>
          block.kind === "dialogue" && block.speaker === "春杏" && /方公子|给您捎|给你捎/u.test(block.text) && block.text.includes(event.word)));
        requireEvidence((viaRelay || (state.scene.location_label + seen).includes(message.address)) &&
          (spokenAtAddress || seen.split(/[，。]/u).some(line => !/将|打算|想要|准备|要去|还未|尚未/u.test(line) &&
            (/口信|戏约|那句话|这句话|捎话|传话/u.test(line) || line.includes(event.word)) &&
            /(?:向|对|给)(?:你|知宥).{0,10}(?:转达|转述|转告|捎|递|带|传话|说)|(?:捎|递|转达|转述|转告|传|交|带).{0,8}(?:给你|给知宥|告知宥)|(?:转告|告诉)(?:了)?(?:你|知宥)/u.test(line)) ||
           (viaRelay && /问掌柜/u.test(action) && /掌柜(?:捎来|转达|转告).{0,6}(?:话|口信)/u.test(seen))), "Player must actually receive the message");
      }
      break;
    }
    case "mansion_chase_started": {
      const incident = seen.split(/[，。]/u).filter(l => !/若|想要|打算|准备|意图|念头|没有|未曾|也许|似乎|会不会/u.test(l)).join("。");
      const attack = /(?:刺向|刺中|刺伤|刺入|行刺|砍向|袭击)(?:了)?(?:多铎|王爷|主家|官兵)/u;
      const alarm = /发现了你|撞见|喝住|喝破|喝问|(?:守卫|护卫|侍卫|海成|来人).{0,18}(?:追|喝|冲来|叫人|唤人|捉|喊|围)|(?:暴露|败露|事发)/u;
      const pursuingPatrol = /(?:巡夜的守卫|护卫|府卫)[^。]{0,30}(?:是|是头|是一头)[^。]{0,12}狼/u.test(seen) && /狼妖边追边(?:扬声)?喊人/u.test(incident);
      requireEvidence(action && (alarm.test(incident) || pursuingPatrol) && (event.kind === "assassination" ? attack.test(incident) : !attack.test(incident)), "No matching witnessed pursuit incident");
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
          (/甩开|甩掉|拦住|挡住|追丢|失了.{0,5}踪|被.{0,8}(?:挡|拦|绊)|绊倒|追兵.{0,8}(?:停|慢)|越过(?:墙|障碍|栅栏)|脱身|追错|没能.{0,4}(?:追|看|抓)|脱开|眼前.{0,6}(?:一空|再无)|扑了?空/u.test(seen) ||
           (/(?:追兵|守卫|狼妖)[^。]{0,30}撞进翻倒的架子/u.test(seen) && /已经追不上你的脚步/u.test(seen))),
          "A plan needs a concrete player choice and an observed effective result");
      }
      break;
    }
  }
}
