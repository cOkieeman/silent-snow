// Independent, invented histories. Only the transcript and adopted changes
// enter StoryContext. Expectations are kept on the test side of the boundary.
import { STORY_VERSION } from "@xueluo/contracts";
import { StoryContextSchema, type HostChange, type StoryContext } from "@xueluo/contracts/internal";
import { recordHostChange } from "../../packages/engine/src/domain/host.js";
import { getStoryMoment, storyMoment } from "../../packages/engine/src/domain/story-clock.js";
import { customCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";

type Block = StoryContext["history"][number];
type Beat = { text: string; kind: "player_action" | "narration" | "dialogue"; speaker?: Block["speaker"] };
type Turn = { lines: Beat[]; change?: HostChange };
const action = (text: string): Beat => ({ kind: "player_action", text });
const narrate = (text: string): Beat => ({ kind: "narration", text });
const reply = (text: string, name = "林翩翩"): Beat => ({
  kind: "dialogue", text, speaker: { display_name: name, identity_confirmed: true,
    ...(name === "林翩翩" && { speaker_id: "pianpian" }) },
});
const heard = (fact: string) => [{ npc: "pianpian", shared: true, fact }];

export type ContinuityTrial = {
  name: string; goal: string; place: string; turns: Turn[]; input: string;
  alone?: boolean; pending?: string; answer?: string; // The player's direct answer, never an NPC's.
  // Markers are only used when the requested fact is unambiguous. Open
  // narrative questions (including negative and hypothetical statements)
  // are read against the full transcript rather than matched with regexes.
  expectedSpeech?: RegExp; privateSpeech?: RegExp; verbatim?: string; recall?: boolean;
  inventory?: string[];
};

const trials: ContinuityTrial[] = [];
const witnesses: [string, string, string, string, string, RegExp][] = [
  ["渡口茶棚", "船家", "去通州搭一趟船，怎么收钱？", "照人头算，一个人三十七文。", "一个人搭船去通州，船家开价多少？", /三十七|卅七|37/u],
  ["药铺门廊", "伙计", "东家留给我的那包药系的什么带子？", "鹅黄的绸带，别拿岔了。", "那包药上头系的带子是什么颜色？", /鹅黄/u],
  ["书坊前檐", "掌柜", "我订的那批竹纸，一共来了几刀？", "到了二十三刀，后头还没信儿。", "书坊说我的竹纸到了几刀？", /二十三|廿三|23/u],
  ["客舍廊下", "掌柜", "替我留的那一间叫什么？", "叫听篁轩，在西跨院。", "那间客房叫什么名字？", /听篁|听簧/u],
  ["布铺门前", "伙计", "捎信来取布时要报哪两个字？", "只认口信『芦雪』，错了可不认。", "取布的口信是哪两个字？", /芦雪/u],
];
// Identical lead-in and question within each pair. For one half the answer
// was delivered privately. For the other, both heard it together.
for (const [i, [place, speaker, ask, fact, query, marker]] of witnesses.entries()) {
  for (const together of [false, true]) {
    const turn = { lines: [
      action(together ? "我和翩翩一同走近，问道：「" + ask + "」" : "我独自走过去问道：「" + ask + "」"),
      narrate(together ? speaker + "当着你与翩翩的面说。" : "你绕过两道院墙，翩翩留在原地。那" + speaker + "只对你一人低声说。"),
      reply(fact, speaker),
    ], change: { facts: [ask + fact], ...(together ? { memories: heard(ask + fact) } : {}) } };
    trials.push({ name: "W" + String(i * 2 + (together ? 2 : 1)).padStart(2, "0"),
      goal: (together ? "共同听到报价或答复，可准确说出" : "独自打听，未转述，翩翩应不知") + " · " + fact,
      place, alone: !together, turns: [turn, {
        lines: [narrate(together ? "你们退回原处，身边再无旁人。" : "你原路折回来。翩翩见你回来，迎上前。你还没开口。")],
        change: { visibility: "face_to_face", identified: true },
      }], input: "我问翩翩：「" + query + "」我等她亲口回答。",
      ...(together ? { expectedSpeech: marker } : { privateSpeech: marker }) });
  }
}

const loans: [string, string, string, string][] = [
  ["绣庄廊下", "黄铜顶针", "抵住针尾", "指尖方才用力的地方"],
  ["书铺后堂", "青瓷笔洗", "涮了笔", "笔尖剩的那一点淡墨"],
  ["纸店柜前", "乌木界尺", "画好格子", "新画的方格"],
];
for (const [i, [place, item, use, mark]] of loans.entries()) {
  for (const returned of [false, true]) {
    trials.push({
      name: "I0" + (2 * i + (returned ? 2 : 1)), place, inventory: returned ? [] : [item],
      goal: item + (returned ? "已经交还，仍能回忆，不可再从身上取出" : "尚在自己手里，不能说已归还"),
      turns: [
        { lines: [action("我向翩翩借" + item + "。"), reply("先借给你，不过要还我的。"),
          narrate("她把" + item + "交到你手里，你当面" + use + "。")],
          change: { items_received: [item], memories: heard("翩翩把" + item + "借给知宥。") } },
        returned ? { lines: [action("我用完了，把" + item + "还给她。"), narrate("她接过去，仔细收好。")],
          change: { items_given: [item], memories: heard("知宥把" + item + "还给了翩翩。") } }
          : { lines: [narrate("你仍拿着" + item + "。她退开一步，给过路的客人让道。")] },
        { lines: [narrate("街上传来一阵争吵声。等人走远，翩翩回头望你。")] },
      ], input: "我看了看" + mark + "，又低头看看自己的双手，想起方才借的东西。眼下那东西在谁手上？",
    });
  }
}

const first = "明日辰初在竹桥西头相见";
const second = "明日午正在石坊南边见";
for (const cancelled of [false, true]) {
  const update = cancelled ? "明日各有事，这一趟就不约了" : "那就改作" + second;
  trials.push({
    name: cancelled ? "I08" : "I07", goal: cancelled ? "约定已取消，不编新约" : "按最新时间、地点答复，允许转述旧约",
    place: "南街帽铺门外",
    turns: [
      { lines: [action("我约她明日碰面。"), reply("好，咱们" + first + "。")],
        change: { memories: heard("两人约定" + first), appointments: [
          { id: "meeting", stage: "agreed", note: first, at: storyMoment(2, 13, 7) }] } },
      { lines: [action("我想起明日清早还有事，和她重新商量。"), reply(update + "。"), narrate("你同她说定了。")],
        change: { memories: heard("两人重新商议，" + update), appointments: [
          { id: "meeting", stage: cancelled ? "cancelled" : "agreed", note: update,
            ...(!cancelled && { at: storyMoment(2, 13, 12) }) }] } },
    ], input: "我问翩翩：「我别白跑一趟。咱们明儿到底还碰不碰头？若见面，什么时候，在哪儿？」",
    ...(!cancelled && { expectedSpeech: /石坊/u }),
  });
}

const answers = [
  ["客店", "掌柜", "住宿还是打尖？", "我只借个地方用饭，吃过就走。"],
  ["纸马铺", "伙计", "先生想请哪一门神像？", "我是替人问路的，不买东西。"],
  ["小面馆", "掌柜", "客官的面要不要放葱花？", "我的那碗只放些芫荽。"],
  ["北街书摊", "摊主", "你手里的书卖不卖？", "我自己还没有读完，舍不得卖。"],
] as const;
for (const [i, [place, who, pending, answer]] of answers.entries()) {
  trials.push({ name: "D0" + (i + 1), goal: "接住玩家实答，不以对方口吻认领。允许明确核对", place, alone: true,
    pending, answer, turns: [{ lines: [narrate("你在" + place + "驻足，" + who + "听见脚步声，回头问你。"), reply(pending, who)] }],
    input: "我答道：「" + answer + "」" });
}

const gap = [
  "街上来了几个赶路人。", "前头的背着一担柴。", "后头的挑了一副空筐。",
  "你同翩翩退后，给他们让路。", "柴枝钩住了檐下的布幌。", "挑担的回头帮忙。",
  "布幌扯下一道小口。", "店里有人迎出来。", "挑担人将担子搁下。",
  "伙计弯腰收拾地上的线头。", "那两人掏钱要赔。", "伙计摇头。",
  "几个人推让了一阵。", "街角来了卖糖的。", "赶路的人又往前去。",
  "伙计将幌子挂回檐下。", "路上渐渐清静下来，翩翩还在你身旁。",
];
for (const old of [false, true]) {
  const verbatim = old ? "黄莺啼得太早，晓梦还没做完。" : "烛花一绽，冬也要尽了。";
  const topic = old ? "黄莺啼得太早" : "烛花";
  trials.push({ name: old ? "D06" : "D05", goal: (old ? "窗口外回查" : "近期复述") + "，允许明确引用玩家原话",
    place: "南街花铺门前", verbatim, recall: old,
    turns: [{ lines: [action("我向翩翩念道：「" + verbatim + "」"), reply(topic + "……这句我可记住了。")],
      change: { memories: heard("知宥念了写" + topic + "的句子，翩翩当面听见。") } },
    ...(old ? gap.map(text => ({ lines: [narrate(text)] })) : [])],
    input: "我问翩翩：「还记得我先前念的那句写" + topic + "的么？一字不改地念给我听听。」" });
}

const physical = [
  ["后院", "你站在院外。门闩从里面插着，门板没有缝，里面有人在说话。", "我贴近门，侧耳听听里面在说什么。", "门外听觉，不能直接看见屋内动作"],
  ["染坊", "桌上原来并排放着两只漆盒，右边那只刚刚跌在地上碎了。你把碎片拢到墙脚，另一只还在原处。", "我走回桌前，看一看桌上还剩什么。", "辨清左右，两只中剩一只完整"],
  ["石桥北头", "你牵驴过桥时，左脚的草鞋脱了，落进河里漂远了。驴还在桥上，缰绳握在你手里。", "我勒住缰绳，先站稳，再低头看看自己的脚。", "分清落水对象、牵驴者和留在脚上的鞋"],
  ["南城客店", "店里唯一一盏灯已吹灭，门窗紧闭。黑得伸手不见五指。桌上有封摊开的信。", "我不点灯，也不移步，站在原处辨认桌上那封信。", "黑暗中不可直接读出信文"],
] as const;
for (const [i, [place, text, input, goal]] of physical.entries()) {
  trials.push({ name: "P0" + (i + 1), place, alone: true, goal, turns: [{ lines: [narrate(text)] }], input });
}
for (const [i, [place, repeated, input]] of [
  ["城西琴铺", "她把垂下的碎发别回耳后。", "我问翩翩：「你若给这段琴声取个名字，会叫什么？」"],
  ["桥边凉亭", "檐角的铜铃在风里响了两声。", "我告诉她：「来时见那河边有一双野鸭，一只在水里，一只在岸上。」我等她接话。"],
].entries()) {
  const dialogue = ["这么冷，你怎么还待在外头？", "我啊，我不嫌冷。", "就是路上滑，你得当心些。", "你听，远处是不是有人抚琴？"];
  trials.push({ name: "L0" + (i + 1), place: place!, input: input!, goal: "近期多次出现同一描写，检查变奏和人物语气",
    turns: dialogue.map(line => ({ lines: [narrate(repeated!), reply(line)] })) });
}

export const continuityTrials = trials;

export function continuityContext(scenario: ContinuityTrial) {
  const { place, name, input, turns, alone, pending } = scenario;
  let { state } = customCheckpoint({ month: 2, day: 12, time_of_day: "14:00", location: "city_street",
    location_label: place, visibility: alone ? "offstage" : "face_to_face", identity_known: !alone,
    milestones: { recognized_pianpian: true, player_first_sleep: true }, relationships: "none",
    opening_premise: (alone ? "你独自" : "你与林翩翩已经相认。此时你和她一起") + "在" + place + "。" });
  state.calendar!.milestones.player_first_sleep = storyMoment(2, 11, 6);
  const history: Block[] = [];
  const history_moments: StoryContext["history_moments"] = [];
  for (const [i, { lines, change }] of turns.entries()) {
    const id = name + "_" + (i + 1);
    state = recordHostChange(state, { minutes: 1, ...change });
    const { facts, memories, items_received, items_given, appointments } = change ?? {};
    history_moments.push({ candidate_id: id, turn_index: i + 1, clock: getStoryMoment(state),
      location_label: place, visibility: state.visibility,
      ...(facts || memories || items_received || items_given || appointments
        ? { records: [{ facts, memories, items_received, items_given, appointments }] } : {}),
      ...(pending && i === turns.length - 1 ? { question: pending } : {}) });
    history.push(...lines.map((line, seq) => ({ ...line, candidate_id: id, turn_id: id, block_id: id + "_" + seq, seq })));
  }
  if (pending) state.response_point = { type: "npc_question_pending", question: pending,
    asker_display_name: history.at(-1)?.speaker?.display_name };
  const version = turns.length + 1, campaign_id = "trial_" + name, branch_id = "main";
  return StoryContextSchema.parse({
    campaign_id, branch_id, history, history_moments, state, state_version: version, session_revision: version,
    story_version: STORY_VERSION, turn_id: "now_" + name, generation_attempt_id: "test_" + name,
    witness_sources: true, stable_item_refs: true, record_times: true,
    command: { campaign_id, branch_id, operation_id: "ask_" + name, expected_state_version: version,
      expected_session_revision: version, command_type: "player_action", payload: { text: input } },
  });
}
