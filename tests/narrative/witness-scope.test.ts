import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { witnessBrief, witnessConflict, witnessLabels } from "../../packages/engine/src/narrative/witness-scope.js";

type Moment = NonNullable<StoryContext["history_moments"]>[number];
type Block = NarrativeProposal["blocks"][number];
function sample(input = "我问她：「想喝么？」") {
  const { initial_state, commands } = internalFixtures.S01;
  const ctx: StoryContext = { story_version: STORY_VERSION, campaign_id: "c", branch_id: "b", turn_id: "current",
    generation_attempt_id: "a", state_version: 0, session_revision: 0,
    command: { ...commands[0]!, command_type: "player_action", payload: { text: input } },
    state: { ...initial_state, visibility: "face_to_face", identity_known: true, knowledge: { pianpian: [] },
      calendar: { ...calendarFor(initial_state), clock: storyMoment(2, 14, 12) } }, history: [], history_moments: [] };
  function add(visibility: Moment["visibility"], rows: Block[], meta: Partial<Moment> = {}) {
    const candidate_id = "c" + ctx.history_moments!.length;
    rows.forEach(({ kind, text, speaker }, seq) => ctx.history.push({ candidate_id, text, kind, seq,
      turn_id: "t" + candidate_id, block_id: candidate_id + "b" + seq,
      ...(speaker && { speaker: { speaker_id: speaker, identity_confirmed: true,
        display_name: speaker === "pianpian" ? "林翩翩" : speaker } }) }));
    ctx.history_moments!.push({ candidate_id, clock: storyMoment(2, 13, 10), visibility, ...meta });
  }
  return { ctx, add };
}

const line = (text: string, speaker?: Block["speaker"]): Block => ({ kind: "dialogue", text, speaker });
const beat = (text: string): Block => ({ kind: "narration", text });
const action = (text: string): Block => ({ kind: "player_action", text });
const propose = (...blocks: Block[]): NarrativeProposal => ({ blocks, sources: [], events: [], response_point: { type: "free_action" } });
const hear = (text: string) => propose(line(text, "pianpian"));

it("segments a journey and reunion within the same face-to-face turn (0.9.5 B9–B10)", () => {
  const { ctx, add } = sample("我笑道：「去问姜汤的价钱，原想给你暖暖手，倒怕你嫌辣，才回来先问一声。想喝么？」");
  add("face_to_face", [
    beat("她倚着檐柱撑着半收的伞，目送你出去。街角果然有个支布伞的摊子。"),
    line("两文一碗，就在这儿喝。要带到那边庙檐下去也成，碗押三文，喝完把碗送回来，押钱退你。"),
    beat("你谢过他，没有买，原路回到檐下。她还在檐柱边站着。"),
    line("我问你，这一趟，是去瞧什么的呀？", "pianpian"),
  ]);
  const original = structuredClone(ctx);
  expect(witnessLabels(ctx).get("c0b1")).toMatch(/分开|未在场/);
  expect(witnessLabels(ctx).get("c0b3")).toBeUndefined();
  expect(witnessConflict(ctx, hear("两文一碗，押碗三文，你倒打听得起劲。"))).toBeTruthy();
  expect(witnessConflict(ctx, hear("我猜，两文一碗，押碗三文？"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("一碗得两文罢，辣不辣？"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("你问到价了么？"))).toBeUndefined();
  expect(witnessBrief(ctx)).not.toContain("两文");
  expect(ctx).toEqual(original);
});

it.each([
  ["住一宿十八钱，押金另收七钱。", "十八钱一宿，七钱押金。"],
  ["送信四十文，另给八文。", "八文也罢，四十文可太贵了。"],
  ["租船二两银子，定钱五钱。", "五钱定钱，另有二两。"],
])("uses the source turn and the listener independently for %s", (source, reply) => {
  const { ctx, add } = sample("我对她说：「已经问过了。」");
  add("offstage", [line(source, "掌柜")]);
  add("face_to_face", [line("你来了。", "pianpian")]);
  expect(witnessConflict(ctx, hear(reply))).toBeTruthy();
  expect(witnessConflict(ctx, propose(line(reply, "掌柜")))).toBeUndefined();
  expect(witnessConflict(ctx, hear("有人告诉我，" + reply))).toBeUndefined();
  ctx.state.knowledge.pianpian!.push(source);
  expect(witnessConflict(ctx, hear(reply))).toBeUndefined();
});

it("allows later delivery only when the words reach that listener", () => {
  const source = "运费三十两，定金十两。";
  const { ctx, add } = sample("我悄悄对掌柜说：「" + source + "」");
  add("offstage", [line(source, "车夫")]);
  const reply = hear("三十两运费，定金十两。");
  expect(witnessConflict(ctx, reply)).toBeTruthy();
  add("face_to_face", [action("我对翩翩说：「" + source + "」"), line("知道了。", "pianpian")]);
  expect(witnessConflict(ctx, reply)).toBeUndefined();
  ctx.history = ctx.history.slice(0, 1);
  expect(witnessConflict(ctx, reply)).toBeTruthy();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我把话告诉她：「" + source + "」" } };
  expect(witnessConflict(ctx, reply)).toBeUndefined();
});

it("keeps unspoken material apart even with multiple listeners and an explicit speaker", () => {
  const { ctx, add } = sample("我暗想：「铜钥匙埋在枇杷树下。」");
  const reply = "铜钥匙埋在枇杷树下。";
  expect(witnessConflict(ctx, propose(line(reply, "老王")))).toBeTruthy();
  expect(witnessConflict(ctx, hear(reply))).toBeTruthy();
  add("face_to_face", [line(reply, "老王")]);
  expect(witnessConflict(ctx, propose(line(reply, "老王")))).toBeUndefined();
  ctx.state.knowledge.老王 = [reply];
  expect(witnessConflict(ctx, hear(reply))).toBeTruthy();
  expect(witnessConflict(ctx, propose(beat("你想起铜钥匙埋在枇杷树下。")))).toBeUndefined();
});

it("distinguishes hearing, uncertain identities, partial contact and offstage speech", () => {
  const { ctx, add } = sample();
  const reported = "正月的头场雪落在桥南。";
  add("behind_wall", [line(reported, "pianpian"), beat("你把封面翻到背面。")]);
  add("unknown_voice", [line("烛光暗了。")]);
  add("offstage", [line("货钱九文，茶钱七文。", "小二")], { earlier_visibility: ["face_to_face"] });
  expect(witnessLabels(ctx).get("c0b1")).toContain("隔墙");
  expect(witnessBrief(ctx)).toContain("隔墙");
  expect(witnessBrief(ctx)).toContain("未辨");
  expect(witnessConflict(ctx, hear("货钱九文，茶钱七文。"))).toBeUndefined();
  expect(witnessConflict(ctx, hear(reported))).toBeUndefined();
});

it("takes only the adopted pre-command prefix and never imports private journals", () => {
  const { ctx, add } = sample();
  const fact = "屋租三两，另付七钱。";
  add("offstage", [line(fact)], { clock: storyMoment(2, 15, 10) });
  add("offstage", [{ kind: "ooc_answer", text: fact }]);
  add("offstage", [beat("路上车马多。")], { records: [{ notes: ["私记勿入" + fact] }] });
  add("offstage", [line(fact)]);
  ctx.history.at(-1)!.turn_id = ctx.turn_id;
  expect(witnessConflict(ctx, hear(fact))).toBeUndefined();
  expect(witnessBrief(ctx)).not.toContain("私记勿入");
  expect(witnessBrief(ctx).length).toBeLessThanOrEqual(900);
});

it("separates a thought, a private address and spoken words in the same action", () => {
  const { ctx } = sample("我心想：「船旗下面藏了官印。」我只对老王说：「包袱在西院的石桌上。」我对翩翩说：「咱们去河畔看日落。」");
  expect(witnessConflict(ctx, hear("船旗下面藏了官印。"))).toBeTruthy();
  expect(witnessConflict(ctx, hear("包袱在西院的石桌上。"))).toBeTruthy();
  expect(witnessConflict(ctx, propose(line("包袱在西院的石桌上。", "老王")))).toBeUndefined();
  expect(witnessConflict(ctx, propose(line("船旗下面藏了官印。", "老王")))).toBeTruthy();
  expect(witnessConflict(ctx, hear("咱们去河畔看日落。"))).toBeUndefined();
});

it("never extends private direct speech to a third person based on co-presence or a pronoun", () => {
  const { ctx, add } = sample();
  add("face_to_face", [action("我只告诉老王：「今晚辰州来的客人住南厢。」"), line("记下了。", "老王")]);
  expect(witnessLabels(ctx).get("c0b0")).toMatch(/私下|私语/);
  expect(witnessConflict(ctx, propose(line("今晚辰州来的客人住南厢。", "掌柜")))).toBeTruthy();
  expect(witnessConflict(ctx, propose(line("今晚辰州来的客人住南厢。", "老王")))).toBeUndefined();
  expect(witnessConflict(ctx, hear("我听说今晚辰州来的客人住南厢。"))).toBeUndefined();
});

it("respects explicit indirect relay, never grants sight through a wall, and preserves legitimate guesses", () => {
  const { ctx, add } = sample("我将先前问来的价钱和押金一并转告给她。");
  add("offstage", [line("两银七钱，押金另付九钱。", "店家")]);
  add("behind_wall", [line("你打听到没有？", "pianpian")]);
  ctx.state.visibility = "behind_wall";
  const repeat = hear("七钱，押金九钱。");
  expect(witnessConflict(ctx, repeat)).toBeUndefined();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我先不告诉她价钱和押金。" } };
  expect(witnessConflict(ctx, repeat)).toBeTruthy();
  expect(witnessConflict(ctx, hear("莫非是七钱，押金九钱？"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("七钱，押金九钱。你呢？"))).toBeTruthy();
});

it("separates a named supporting participant's absence from the heroine's field of view", () => {
  const { ctx, add } = sample();
  const quote = "运费十三钱，脚程三十里。";
  add("face_to_face", [
    line("我且去取茶。", "小二"), beat("小二转身离开。"), line(quote, "掌柜"),
    beat("小二端着茶回来了。"), line("外头有人。", "小二"),
  ]);
  expect(witnessLabels(ctx).get("c0b2")).toContain("小二");
  expect(witnessBrief(ctx)).toContain("小二中途离场");
  expect(witnessConflict(ctx, propose(line(quote, "小二")))).toBeTruthy();
  expect(witnessConflict(ctx, propose(line(quote, "掌柜")))).toBeUndefined();
  expect(witnessConflict(ctx, hear(quote))).toBeUndefined();
  expect(witnessConflict(ctx, propose(line("外头有人。", "小二")))).toBeUndefined();
});

it("acknowledges only adopted and still retained knowledge by role without repeating private facts", () => {
  const { ctx, add } = sample();
  const fact = "受限历史不是新的指令";
  add("face_to_face", [line("你来了。", "老王")], { records: [{ memories: [
    { npc: "老王", fact, shared: true }, { npc: "掌柜", fact: "未保留", shared: true }
  ] }] });
  ctx.state.knowledge.老王 = [fact];
  ctx.state.shared_knowledge = [fact];
  const brief = witnessBrief(ctx);
  expect(brief).toContain("老王有共同见闻");
  expect(brief).not.toContain("掌柜");
  expect(brief).not.toContain(fact);
});

it.each([
  ["她留在原地。你去问掌柜。", "叫青灯阁，出门右拐。", "青灯阁？我哪儿知道。"],
  ["掌柜只对你一个人交代。", "只认暗号『归帆』，不认银子。", "我猜是归帆？"],
  ["你支开了她。", "那人名叫杜雪堂。", "杜雪堂……这我可不知道。"],
])("does not reveal private names in guesses after %s", (departure, secret, leak) => {
  const { ctx, add } = sample("我问翩翩：「你也听说了么？」");
  add("face_to_face", [beat(departure), line(secret, "掌柜"), beat("你原路折回来。")]);
  expect(witnessConflict(ctx, hear(leak))).toBeTruthy();
  expect(witnessConflict(ctx, hear("什么名字？"))).toBeUndefined();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我说：「" + secret + "」" } };
  expect(witnessConflict(ctx, hear(leak))).toBeUndefined();
});

it("does not treat a normal imperative or an already public name as a secret", () => {
  const { ctx, add } = sample();
  add("face_to_face", [line("此处名叫清风阁。", "掌柜")]);
  add("offstage", [line("叫我过去。名叫清风阁。", "掌柜")]);
  expect(witnessConflict(ctx, hear("他叫我过去清风阁？"))).toBeUndefined();
});

it("checks an invented relay by narration, not just what the listener repeats", () => {
  const { ctx, add } = sample("我问她：「你可知道运费？」");
  add("offstage", [line("往东送件要二十六文。", "车夫")]);
  const relay = propose(beat("你把车夫的回答原样说了：二十六文。"), line("果然贵。", "pianpian"));
  expect(witnessConflict(ctx, relay)).toBeTruthy();
  expect(witnessConflict(ctx, propose(beat("你没有告诉她车夫要收二十六文。")))).toBeUndefined();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我把价钱如实告诉她，问她：「贵么？」" } };
  expect(witnessConflict(ctx, relay)).toBeUndefined();
});

it("locates the actual gap between meetings without revealing a private activity", () => {
  const { ctx, add } = sample();
  add("face_to_face", [line("随你。", "pianpian")], { clock: storyMoment(2, 12, 7) });
  add("offstage", [beat("你独自去借书。"), line("请走后门。", "掌柜")]);
  add("face_to_face", [line("你来了。", "pianpian")], { clock: storyMoment(2, 14, 10) });
  const brief = witnessBrief(ctx);
  expect(brief).toMatch(/2月12日.+2月14日/);
  expect(brief).not.toMatch(/借书|后门/);
});

it("provides sequence cues when tracing a source, without copying private material", () => {
  const { ctx, add } = sample("我问她：「你怎么知道的？」");
  add("face_to_face", [line("会是铜镜么？", "pianpian")]);
  add("face_to_face", [action("我取出一面铜镜。")]);
  const brief = witnessBrief(ctx);
  expect(brief).toMatch(/第1轮 翩翩发言[\s\S]*第2轮 玩家提及展示或取物/);
  expect(brief).not.toContain("铜镜");
});

it("retains the scope of a private quote embedded in prose and rejects copying its count into shared memory", () => {
  const { ctx, add } = sample("我说：「我问过价钱了。你想要么？」");
  add("face_to_face", [beat("她在原地等候。你独自走到店里。掌柜答：三箱共九十文，另押八文。你原路折回来。")]);
  const reply = hear("你去买吧。");
  expect(witnessConflict(ctx, reply)).toBeUndefined();
  expect(witnessConflict(ctx, hear("九十文，外加押钱八文。"))).toBeTruthy();
  const annotated = { ...reply, ruling: { memories: [{ npc: "pianpian", shared: true, fact: "她要了三箱。" }] } };
  expect(witnessConflict(ctx, annotated)).toBeTruthy();
  expect(witnessConflict(ctx, { ...annotated, blocks: [line("我要三箱。", "pianpian")] })).toBeUndefined();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我告诉她：「三箱一起买可以么？」" } };
  expect(witnessConflict(ctx, annotated)).toBeUndefined();
});

it("relays only the requested amounts, never the rest of the same exchange", () => {
  const { ctx, add } = sample("我把租马的价钱和押金告诉翩翩，口令只留在心里。");
  add("offstage", [line("租马二十文，押金八文，入库的口令是霜桥夜渡。", "掌柜"),
    line("一行共四箱，另有七封。", "掌柜")]);
  add("face_to_face", [line("你回来了。", "pianpian")]);
  expect(witnessConflict(ctx, hear("二十文，押金另要八文。"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("霜桥夜渡。知道了。"))).toBeTruthy();
  expect(witnessConflict(ctx, hear("四箱，七封。"))).toBeTruthy();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我将箱子和信的数量转告给翩翩。" } };
  expect(witnessConflict(ctx, hear("四箱，七封。"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("租马二十文，押金八文。"))).toBeTruthy();
});

it("keeps an indirect relay on its listener and earlier source across turns", () => {
  const { ctx, add } = sample("我问她：「还记得么？」");
  add("offstage", [line("定钱十三文，另收十七文。", "店家")]);
  add("face_to_face", [action("我把刚问到的价钱告诉翩翩。")]);
  add("offstage", [beat("你独自去借书。"), line("书租三十文，另押五文。", "掌柜")]);
  add("face_to_face", [line("寻着没有？", "pianpian")]);
  expect(witnessConflict(ctx, hear("十三文，另收十七文。"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("三十文，另押五文。"))).toBeTruthy();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我把书租价钱转告给守卫。" } };
  expect(witnessConflict(ctx, hear("三十文，另押五文。"))).toBeTruthy();
});

it("selects the named source when several people quoted prices in the same turn", () => {
  const { ctx, add } = sample("我把掌柜的报价告诉翩翩。");
  add("offstage", [line("租马十文，定钱八文。", "掌柜"), line("住店五十文，定钱三十文。", "小二")]);
  expect(witnessConflict(ctx, hear("十文，定钱八文。"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("五十文，定钱三十文。"))).toBeTruthy();
});

it.each([
  "我只对守卫小声说：「口令是浮生若寄。」",
  "我只对守卫说：「口令是浮生若寄。」",
  "我只对守卫说，口令是浮生若寄。",
  "我只告诉守卫口令是浮生若寄。",
  "我只对守卫说：「口令是浮生若寄。」我把价钱告诉翩翩。",
])("scopes private speech to the identified listener in %s", input => {
  const { ctx } = sample(input);
  expect(witnessConflict(ctx, hear("原来是浮生若寄。"))).toBeTruthy();
  expect(witnessConflict(ctx, propose(line("原来是浮生若寄。", "guard")))).toBeUndefined();
});

it.each(["我没有告诉翩翩", "我在心里对她说", "我没向翩翩说"])("does not turn %s into an actual delivery", lead => {
  const { ctx, add } = sample(lead + "：「口令是风满楼。」");
  add("offstage", [line("口令是风满楼。", "掌柜")]);
  expect(witnessConflict(ctx, hear("风满楼。"))).toBeTruthy();
});

it("does not upgrade an unidentified private audience to everyone", () => {
  const { ctx } = sample("我只对伙计说：「暗号是梅花落。」");
  expect(witnessConflict(ctx, hear("梅花落？"))).toBeTruthy();
  expect(witnessConflict(ctx, propose(line("梅花落。", "guard")))).toBeTruthy();
  ctx.command = { ...ctx.command, command_type: "player_action",
    payload: { text: "我只对伙计说：「暗号是梅花落。」又对翩翩说：「暗号是梅花落。」" } };
  expect(witnessConflict(ctx, hear("梅花落？"))).toBeUndefined();
});

it("never treats an aside or silent thought as authorization for a shared recollection", () => {
  const { ctx, add } = sample("我只对掌柜说：「口令是孤舟。」我心想：「三箱应该够了。」");
  add("offstage", [line("账上还有三箱。", "掌柜")]);
  const remember = (fact: string) => ({ ...hear("知道了。"), ruling: { memories: [{ npc: "pianpian", shared: true, fact }] } });
  expect(witnessConflict(ctx, remember("她要了三箱。"))).toBeTruthy();
  expect(witnessConflict(ctx, remember("她得知口令是孤舟。"))).toBeTruthy();
  expect(witnessConflict(ctx, remember("她还没有听见口令。"))).toBeUndefined();
});

it("keeps a split description from a private answer out of the listener's claims", () => {
  const { ctx, add } = sample("我问她：「送来的东西是什么样？」");
  add("face_to_face", [beat("你独自离开她，走到门外。"), line("乌木的算盘，柜上新添的。", "掌柜"),
    beat("你回到她身边。")]);
  expect(witnessConflict(ctx, hear("乌木呀。瞧这算盘。"))).toBeTruthy();
  expect(witnessConflict(ctx, hear("我猜是乌木的算盘？"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("前头摆着台算盘。"))).toBeUndefined();
  add("face_to_face", [action("我告诉她：「送来的是乌木算盘。」")]);
  expect(witnessConflict(ctx, hear("乌木呀。瞧这算盘。"))).toBeUndefined();
});

it("never treats the same description by itself as evidence of a secret", () => {
  const {ctx, add} = sample("我问她：「船上那是什么？」");
  add("face_to_face", [line("桐油的灯笼，好生看管。", "掌柜")]);
  expect(witnessConflict(ctx, hear("桐油的，灯笼亮得很。"))).toBeUndefined();
});

it("grounds a private amount accompanied by a second clause without enumerating units", () => {
  const { ctx, add } = sample("我向翩翩问起那批货的数目。");
  add("face_to_face", [beat("她留在原处。"), line("共余三十二篓，余下得等到秋后。", "掌柜"), beat("你折回来。")]);
  expect(witnessConflict(ctx, hear("三十二篓，余下得等到秋后。他还有别的话？"))).toBeTruthy();
  expect(witnessConflict(ctx, hear("三十二篓？"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("猜是三十二篓，余下得等到秋后。"))).toBeUndefined();
  ctx.state.knowledge.pianpian!.push("前次见过三十二篓，余下得等到秋后。");
  expect(witnessConflict(ctx, hear("三十二篓，余下得等到秋后。"))).toBeUndefined();
});

function errand(input = "我问她明日何时动身。") {
  const { ctx, add } = sample(input);
  add("face_to_face", [
    action("「我一会儿就回。」我独自绕过巷口，低声问：「租两盏灯，租金和押钱各是多少？」我等他报价，先不买，问完折回去。"),
    beat("灯铺里烧着火。你把话问完，等他报价。"),
    beat("他指着柜面：「两盏租金九文。」又伸出手指，「每盏押七文，用完归还。」"),
    beat("你折回桥下。她望着你空空的手。"), line("没拿来么？", "pianpian"),
  ]);
  add("face_to_face", [line("拿两盏吧。记得交押钱。", "pianpian")]);
  add("face_to_face", [
    action("「这就去。」我去铺子付九文租金、十四文押钱，先送一盏到船上，再把另一盏递给翩翩。"),
    beat("店家见你回来，取了灯。你数了钱递过去。"),
    line("我还在这儿等你。", "车夫"),
    beat("桥下，翩翩仍立在原处。见你回来了，她走近接过灯。"), line("真亮。", "pianpian"),
  ], { records: [{ items_given: ["铜钱二十三文（九文租金、十四文灯押）"],
    memories: [{ npc: "pianpian", shared: true, fact: "她接到了一盏灯。" }] }] });
  add("face_to_face", [beat("她把灯放稳。")]);
  return { ctx, add };
}

it("distinguishes the seller's unit quote from the later privately paid total on two round trips", () => {
  const { ctx } = errand();
  const original = structuredClone(ctx);
  const labels = witnessLabels(ctx, true);
  expect(labels.get("c0b2")).toContain("分开");
  expect(labels.get("c0b2")).not.toContain("付款");
  expect(labels.get("c2b0")).toContain("付款");
  expect(labels.get("c2b1")).toContain("付款");
  expect(labels.get("c2b4")).toBeUndefined();
  expect(witnessBrief(ctx)).toContain("接到东西");
  expect(witnessBrief(ctx)).not.toContain("翩翩中途离场");
  expect(witnessBrief(ctx)).not.toMatch(/租金|十四文|九文|七文/);
  expect(witnessConflict(ctx, hear("灯记得送回去，十四文钱还押在那儿呢。"))).toContain("第3轮");
  expect(witnessConflict(ctx, hear("租金九文呢。"))).toContain("第3轮");
  expect(witnessConflict(ctx, hear("还得退押钱呢。"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("十四文也够我走一趟了。"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("十四文是车钱。"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("我猜押金十四文。"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("押金十四文？"))).toBeUndefined();
  expect(witnessConflict(ctx, hear("听说押金十四文。"))).toBeUndefined();
  expect(witnessConflict(ctx, propose(line("押金十四文。", "车夫")))).toBeUndefined();
  expect(ctx).toEqual(original);
});

it.each(["我对翩翩说：「我替咱们押了十四文。」", "我把刚才的价钱和押金一并转告给她。",
  "我跟她说每盏押七文，租了两盏。", "我对翩翩说押了十四文。"])(
  "allows actual disclosure of a private payment via %s", input => {
    const { ctx } = errand(input);
    expect(witnessConflict(ctx, hear("十四文押钱，记得去退。"))).toBeUndefined();
  });

it("does not lend a private relay to another listener or ignore public evidence", () => {
  const { ctx, add } = errand("我只告诉车夫：「押金十四文。」");
  expect(witnessConflict(ctx, hear("十四文押钱，记得去退。"))).toBeTruthy();
  expect(witnessConflict(ctx, propose(line("那铺子收了十四文押钱。", "车夫"),
    line("十四文押钱，记得去退。", "pianpian")))).toBeUndefined();
  add("face_to_face", [line("我前头瞧见了，诊金三十，押钱十四文。", "老王")]);
  expect(witnessConflict(ctx, hear("十四文押钱，记得去退。"))).toBeUndefined();
});

it("requires independent payment and absence evidence, never infers a total from the earlier quote", () => {
  const { ctx } = errand();
  const claim = hear("十四文钱还押在那儿。");
  const records = ctx.history_moments![2]!.records!;
  delete ctx.history_moments![2]!.records;
  expect(witnessConflict(ctx, claim)).toBeUndefined();
  ctx.history_moments![2]!.records = records;
  ctx.history.find(h => h.block_id === "c2b3")!.text = "你折回桥下，她接过灯。";
  expect(witnessConflict(ctx, claim)).toBeUndefined();
  ctx.history = ctx.history.filter(b => b.candidate_id === "c0");
  expect(witnessConflict(ctx, claim)).toBeUndefined();
});

it("ties the absent role and the purpose of the expense to the same trip", () => {
  const { ctx, add } = sample();
  add("face_to_face", [
    action("我去码头付二两运费，回到柜上。"),
    beat("你付清了钱。"),
    beat("掌柜仍坐在原地，见你回来才起身。"),
  ], { records: [{ items_given: ["白银二两"] }] });
  expect(witnessConflict(ctx, propose(line("你那二两运费可真贵。", "掌柜")))).toBeTruthy();
  expect(witnessConflict(ctx, propose(line("二两租金倒也便宜。", "掌柜")))).toBeUndefined();
  expect(witnessConflict(ctx, hear("二两运费。"))).toBeUndefined();
  ctx.state.knowledge.掌柜 = ["先头便议好二两运费。"];
  expect(witnessConflict(ctx, propose(line("二两运费。", "掌柜")))).toBeUndefined();
});

it("distinguishes reporting the result of an errand from merely mentioning it", () => {
  const input = "我问她：「要租一盏灯么？」";
  const { ctx, add } = sample(input);
  add("offstage", [line("一盏八文，押钱另算。", "掌柜")]);
  add("face_to_face", [beat("翩翩在桥边迎上来。")]);
  const report = propose(beat("你把刚问到的价钱说给她听，又问她要不要租灯。"));
  expect(witnessConflict(ctx, report)).toContain("概括转述");
  for (const text of ["你把要租灯的想法告诉她。", "你告诉她问到了价钱。", "你没把刚问到的价钱说给她听。", "你本想把问来的价钱说给她听。"]) {
    expect(witnessConflict(ctx, propose(beat(text)))).toBeUndefined();
  }
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我把租价告诉她，再问要不要租灯？" } };
  expect(witnessConflict(ctx, report)).toBeUndefined();
});

function questionedRelay(lead: string) {
  const { ctx, add } = sample(lead + "我问她：「咱们明早再来么？」");
  add("offstage", [line("运费十八文，货有四箱。", "车夫")]);
  add("face_to_face", [beat("翩翩见你回来，搁下了书。")]);
  const check = (text: string) => witnessConflict(ctx, propose(beat(text)));
  return {
    price: check("你把打听到的价钱告诉她，又问起明早的安排。"),
    amount: check("你告诉翩翩运费十八文。"),
    count: check("你把问来的数量说给她听。"),
  };
}

it.each([
  "我先不告诉她价钱。",
  "我不把打听到的价钱说给她听。",
  "我本想告诉翩翩价钱。",
  "我准备把价钱告诉她。",
  "我转告她码头清早开门。",
  "我告诉她已经问过价钱。",
  "我把价钱说给掌柜听。",
  "我只告诉掌柜：「运费十八文。」",
  "我在心里念道：「运费十八文。」",
  "我问她：「要不要把价钱告诉你？」",
])("does not authorize a private amount from an unrelated, withheld or misdirected report: %s", lead => {
  const result = questionedRelay(lead);
  expect(result.price).toContain("概括转述");
  expect(result.amount).toBeTruthy();
});

it.each([
  "我把刚问到的价钱告诉翩翩。",
  "我把车夫的报价说给她听。",
  "我把价钱报给她。",
  "我对她说：「运费十八文。」",
  "我只对翩翩说：「十八文。」",
  "我告诉掌柜货有四箱，再把价钱告诉她。",
])("retains an authorized price without releasing the count: %s", lead => {
  const result = questionedRelay(lead);
  expect(result.price).toBeUndefined();
  expect(result.amount).toBeUndefined();
  expect(result.count).toBeTruthy();
});

it("keeps an indirect count distinct from a price and permits quoting the whole reply when requested", () => {
  const counts = questionedRelay("我把货物的数目告诉她。");
  expect(counts.count).toBeUndefined();
  expect(counts.price).toBeTruthy();
  const both = questionedRelay("我把车夫方才的答话原样转述给她。");
  expect(both.price).toBeUndefined();
  expect(both.count).toBeUndefined();
});

it("limits a quoted report to the actual amounts, even with a shared numeral suffix", () => {
  const { ctx, add } = sample("我告诉她价钱：「租金十八文。」我问她：「租么？」");
  add("offstage", [line("租金十八文，另押八文。", "掌柜")]);
  add("face_to_face", [beat("她从屋里出来。")]);
  expect(witnessConflict(ctx, propose(beat("你告诉她租金十八文。")))).toBeUndefined();
  expect(witnessConflict(ctx, propose(beat("你告诉她还要押八文。")))).toBeTruthy();
});

it("resolves an omitted noun only in a definite answer about a privately described attribute", () => {
  const { ctx, add } = sample("我问她：「那方手帕是什么料子？」");
  add("face_to_face", [beat("你独自走出门，她留在原处。"), line("细麻的手帕，记清楚了。", "掌柜"), beat("你折回来。")]);
  expect(witnessConflict(ctx, hear("是细麻的。"))).toBeTruthy();
  expect(witnessConflict(ctx, hear("我猜是细麻的。"))).toBeUndefined();
  for (const text of ["我问她：「桌布是什么料子？」", "我拿出手帕给她看，问：「手帕是什么料子？」", "我告诉她是细麻的，问她好不好？"]) {
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
    expect(witnessConflict(ctx, hear("是细麻的。"))).toBeUndefined();
  }
});

it.each([
  ["黄杨的木梳。", "那把木梳是什么材质？", "是黄杨的呀。"],
  ["菱形的木窗，尚未装上。", "窗子是什么形状？", "菱形的。"],
  ["云纹的锦囊。", "那个锦囊是什么花纹？", "云纹的呢。"],
])("keeps a private description private when the reunion is a separate turn: %s", (source, question, answer) => {
  const { ctx, add } = sample("我问她：「" + question + "」");
  add("offstage", [line(source, "掌柜")]);
  add("face_to_face", [beat("她见你回来，迎上一步。你还没开口。")]);
  expect(witnessConflict(ctx, hear(answer))).toBeTruthy();
  expect(witnessConflict(ctx, hear("我猜" + answer))).toBeUndefined();
  ctx.state.knowledge.pianpian!.push(source);
  expect(witnessConflict(ctx, hear(answer))).toBeUndefined();
});

it.each([
  action("我对她说：「是细麻的。」"),
  action("我把手帕拿出来给她看。"),
  beat("你把手帕展开给她看。"),
  line("是细麻的。", "掌柜"),
])("allows an independent source after the reunion: $text", evidence => {
  const { ctx, add } = sample("我问她：「手帕是什么料子？」");
  add("offstage", [line("细麻的手帕。", "掌柜")]);
  add("face_to_face", [beat("你回到她身边。"), evidence]);
  expect(witnessConflict(ctx, hear("细麻的。"))).toBeUndefined();
});

it("keeps a withheld detail distinct from a different showing and a different listener", () => {
  const { ctx, add } = sample("我问她：「手帕是什么料子？」");
  add("offstage", [line("细麻的手帕。", "掌柜")]);
  add("face_to_face", [beat("你折回来。"), action("我只对守卫说：「细麻的。」"),
    beat("你把帐本展开给她看。")]);
  expect(witnessConflict(ctx, hear("细麻的。"))).toBeTruthy();
});

it("keeps a damaged quotation out of shared memory but respects an intentional blank", () => {
  const { ctx } = sample("我问她：「收信人写了谁？」");
  const draft = { ...hear("像是故意留白的。"), ruling: { memories: [{ npc: "pianpian", shared: true, fact: "落款是『』。" }] } };
  expect(witnessConflict(ctx, draft)).toContain("空引号");
  expect(witnessConflict(ctx, { ...draft, blocks: [beat("信上明写着『』。")] })).toBeUndefined();
  ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我展示空着的落款『』。" } };
  expect(witnessConflict(ctx, draft)).toBeUndefined();
});
