import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { HostChange, NarrativeProposal, StoryContext, StoryMoment, WorldState } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative, InvalidProposal } from "../../packages/engine/src/domain/narrative.js";
import { sleepClosureError, witnessedSleep } from "../../packages/engine/src/domain/sleep-closure.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { parseWriterDraft, buildWriterPrompt } from "../../packages/engine/src/narrative/writer.js";
import { checkClockAlignment } from "../../packages/engine/src/narrative/perspective.js";
import { checkEventAdvance } from "../../packages/engine/src/narrative/event-tracking.js";
import { validityConflict } from "../../packages/engine/src/narrative/fact-validity.js";
import { targeted } from "../../packages/engine/src/narrative/targeted-repair.js";
import { canShowSuggestedAction, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
import { reviewLedger, checkAttribution, actionForReview, checkPendingAnswer } from "../../packages/engine/src/narrative/continuity-review.js";
import { createModelNarrator } from "../../packages/engine/src/narrative/index.js";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { memorySecrets, offlineHttp, storySource } from "../support/game.js";

const d0 = storyMoment(2,23,8);
function context(clock: StoryMoment = d0): StoryContext {
  const { initial_state, commands } = internalFixtures.S01;
  return {
    campaign_id: "trial", branch_id: "main", turn_id: "now", generation_attempt_id: "a",
    state_version: 0, session_revision: 0, history: [], story_version: STORY_VERSION,
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "我低头看稿子。" } },
    state: { ...initial_state, location: "city_street", intro_pending: false, gate_queue: false,
      scene: { ...initial_state.scene, location_label: "客店" },
      host: { notes: [], maps: [], closed_day: 15 }, response_point: { type: "free_action" },
      calendar: { ...calendarFor(initial_state), clock, milestones: {} } },
  };
}

const draft = (ruling: NonNullable<NarrativeProposal["ruling"]>): NarrativeProposal => ({
  blocks: [{ kind: "narration", text: "你将案上的纸页整好。" }], events: [], sources: [], ruling,
  response_point: { type: "free_action" },
});


const n = (text:string) => ({kind:"narration" as const,text});
const q = (text:string) => ({kind:"dialogue" as const,text,speaker:"pianpian" as const});
const action = (ctx:StoryContext,text:string) => {
  ctx.command = {...ctx.command,command_type:"player_action",payload:{text}};
};
const blocks = [n("灯花落了。")];
const wire = (ruling:object) => JSON.stringify({blocks,ruling});

it("#01 #04 #09 #12 only fixes unambiguous writer envelopes",()=>{
  const ruling = {minutes:1440,closed_day:22,appointments:[{id:"a",stage:"met",note:"已见"}]};
  const raw = JSON.stringify({blocks,presentation:[],ruling}).slice(0,-1);
  const repairs:string[] = [];
  const result = parseWriterDraft(raw,"story",k=>repairs.push(k),undefined,{stage:16,closedDay:15});
  expect(result.ruling).toEqual({minutes:1440,presentation:[],appointments:ruling.appointments});
  expect(repairs).toEqual(["missing_closing_brace","hoisted_presentation","omitted_completed_closed_day"]);
  expect(()=>parseWriterDraft(raw,"story",undefined,undefined,{stage:16,closedDay:14})).toThrow(/closed_day/);
  for (const bad of [JSON.stringify({blocks}).slice(0,-1),wire({notes:["x"]}).slice(0,-2),
      JSON.stringify({blocks,presentation:[],ruling:{presentation:[]}})]) expect(()=>parseWriterDraft(bad)).toThrow();
  expect(()=>parseWriterDraft(raw,"ooc")).toThrow();
});

it("#13 #14 resolves B-128 before deleting A-63/A-79 echo",()=>{
  const text = "我不走。";
  const parse = (input:string,index=10,lead="她回头看见了你。")=>parseWriterDraft(JSON.stringify({
    blocks:[...Array(8).fill(n(lead)),{...q(text),speaker:"player"},q("你……当真？"),n("她等你回答。")],
    ruling:{response_point:{type:"npc_question_pending",question_from_block:index}}
  }),"story",undefined,input);
  const call = "我沿湖岸绕过去找她，停在近水处，朝那道青影挥手，等她看见我便轻声唤她：「我不走。」";
  for (const input of [call,"「我不走。」我握住她的手，问她还缺什么。"])
    expect(parse(input).ruling?.response_point).toMatchObject({question:"你……当真？"});
  expect(()=>parse(call,10,"她背对着你。")).toThrow();
  for (const index of [0,1,9,11,12]) expect(()=>parse(call,index)).toThrow(/question_from_block/);
  for (const input of ["我心里想：「我不走。」","我转述：「我不走。」","「我走。」","我没说出口：「我不走。」"])
    expect(()=>parse(input)).toThrow();
});

it("#06 preserves 3800 and checks only the final narrated anchor",()=>{
  expect(parseWriterDraft(wire({minutes:3800,waited_minutes:3800}),"wait").ruling).toEqual({minutes:3800});
  expect(()=>parseWriterDraft(wire({minutes:1,waited_minutes:2}),"wait")).toThrow();
  const ctx=context({ ...storyMoment(2,15,11), minute_of_day:665 });
  const check=(text:string)=>checkClockAlignment(ctx,{...draft({}),blocks:[n(text)]},30);
  expect(()=>check("街上掌了灯。")).toThrow();
  for (const s of ["「掌灯时分再来。」","想起昨日掌了灯。","约在掌灯时分。"]) expect(()=>check(s)).not.toThrow();
});

it("#02 checks proposed dates by branch, including zero minutes",()=>{
  const ctx=context(storyMoment(3,12,8));
  ctx.state.host!.appointments=[{id:"visit",stage:"proposed",at_date:storyMoment(3,13).date,note:"次日",updated_clock:ctx.state.calendar!.clock}];
  const check=(minutes:number,note:string)=>checkEventAdvance(ctx,minutes,[],blocks,{appointments:[{id:"visit",stage:"met",note}]});
  expect(check(0,"已见")).toContain("约定日");
  expect(check(1440,"已见")).toBeUndefined();
  expect(check(20,"提前会面")).toBeUndefined();
  expect(check(20,"提前到场未见到")).toBeTruthy();
  ctx.state.host!.appointments=[];
  expect(check(20,"已见")).toBeUndefined();
});

it("#03 separates schedule, actual onset and joint deaths",()=>{
  const ctx=context();
  const plan=(note:string)=>targeted(ctx,{blocks,ruling:{notes:[note]}});
  const repair=plan("翩翩十五夜赴召并完成原行动。选定十八起病，此时尚未发病。")!;
  expect(repair.kind).toBe("onset");
  expect(parseWriterDraft(repair.apply(JSON.stringify({onset_day:18,milestones:["pianpian_original_action_completed"]}))).ruling?.onset_day).toBe(18);
  expect(plan("多铎已经发病。")?.kind).toBe("onset");
  expect(plan("街谈多铎尚未起病。")).toBeUndefined();
  ctx.state.host!.story_flags=["joint_deaths"];
  expect(plan("多铎已经发病。")).toBeUndefined();
});

it("#04 joint ice crossing must finish rescue before landing",()=>{
  const ctx=context(storyMoment(2,15,22));
  ctx.state.host!.story_flags=["joint_deaths"];
  Object.assign(ctx.state,{location:"qianhai_shore",visibility:"face_to_face",identity_known:true});
  ctx.state.scene.location_label="前海冰面";
  const land=()=>approveNarrative(ctx,draft({location_label:"前海岸边"}));
  expect(land).toThrow("Ice rescue skipped");
  action(ctx,"折返原岸");
  expect(land).not.toThrow();
  action(ctx,"继续过湖");
  ctx.state.host!.ice_rescue=true;
  expect(land).not.toThrow();
});

it("#05 reserves PE until departure, preserves pending speech",()=>{
  const ctx=context();
  Object.assign(ctx.state,{location:"road",visibility:"face_to_face",identity_known:true});
  ctx.state.host!.story_flags=["joint_deaths"];
  expect(buildWriterPrompt(ctx,{history:[],excerpts:[]}).user).toContain("分头出城");
  expect(targeted(ctx,{blocks,ruling:{}})).toBeUndefined();
  const original=[n("你们同车沿官道南行。"),q("你还记得么？")];
  const p=targeted(ctx,{blocks:original,ruling:{response_point:{type:"npc_question_pending",question:"你还记得么？"}}})!;
  const patched=parseWriterDraft(p.apply(JSON.stringify({ending:{outcome:"PE",phase:"afterword",together:true},announcement:"结局 PE"})));
  expect(patched.blocks.slice(1)).toEqual(original);
  expect(patched.ruling?.ending?.phase).toBe("afterword");
  expect(targeted(ctx,patched)).toBeUndefined();
});

it("#07 #17 records custody at actual handoff without touching legacy inventory",()=>{
  const ctx=context(storyMoment(2,13,13));
  const record=(held_by:"player"|"laolintou", minutes:number):HostChange=>({minutes,key_items:{sachet:{held_by,intent:"deliver_to_player"}}});
  const commit=(c:HostChange)=>reduceEvents(ctx.state,approveNarrative(ctx,draft(c)).events);
  ctx.state=commit(record("laolintou",0));
  expect(ctx.state.calendar?.sachet).toMatchObject({held_by:"laolintou",last_handoff:{minute_of_day:780}});
  expect(validityConflict(ctx,{...draft(record("player",1)),blocks:[n("老林头递出香囊，却未松手。")]})).toBeTruthy();
  const before=structuredClone(ctx.state);
  ctx.state=commit(record("player",15));
  expect(ctx.state.calendar?.sachet).toMatchObject({held_by:"player",last_handoff:{minute_of_day:795}});
  expect(before.calendar?.sachet.held_by).toBe("laolintou");
  expect(ctx.state.inventory).toEqual(before.inventory);
});

it("#17 private entrusted note stays out of prose, suggestions and ledger",()=>{
  const ctx=context();
  const note="明夜在城南古井旁等候";
  const row={id:"letter",from:"pianpian",to:"zhiyou",item:"字条",kind:"entrust",stage:"entrusted",via:"春杏",note} as const;
  const change={exchanges:[row]};
  expect(reviewLedger(ctx,change)).toEqual({});
  ctx.state=reduceEvents(ctx.state,approveNarrative(ctx,draft(change)).events);
  expect(()=>approveNarrative(ctx,{...draft({}),blocks:[n(note)]})).toThrow("Private");
  expect(canShowSuggestedAction(note,ctx.state)).toBe(false);
  expect(reviewLedger(ctx,{key_items:{arsenic:{status:"depleted"}},items_given:["耳坠"]})).toEqual({});
  const fork=structuredClone(ctx.state);
  const delivery=approveNarrative(ctx,{...draft({exchanges:[{...row,stage:"received"}]}),blocks:[n(note)]});
  ctx.state=reduceEvents(ctx.state,delivery.events);
  expect(canShowSuggestedAction(note,ctx.state)).toBe(true);
  expect(canShowSuggestedAction(note,fork)).toBe(false);
  const gift={...row,id:"gift",item:"点心",kind:"gift",stage:"received",note:"翩翩赠点心"} as const;
  for (const c of [{exchanges:[gift]},{facts:["点心吃完了。"]},{exchanges:[gift]}])
    ctx.state=reduceEvents(ctx.state,approveNarrative(ctx,draft(c)).events);
  expect(ctx.state.host?.exchanges?.filter(e=>e.id==="gift")).toHaveLength(1);
});

it("#08 #15 #16 #18 grounds guard and separates waiting from asking",()=>{
  const ctx=context();
  const guard={...q("「慢些。」他摆手，「放行。」"),speaker:"guard" as const};
  action(ctx,"我去永定门排队。");
  expect(()=>checkAttribution(ctx,[n("门洞里当差的探了探额头。"),guard])).not.toThrow();
  action(ctx,"明早去永定门。");
  expect(()=>checkAttribution(ctx,[guard])).toThrow();
  const check=(s:string)=>checkPendingAnswer(ctx,{...draft({}),blocks:[q(s),n("她等你说话。")]});
  expect(()=>check("我不是这个意思。")).not.toThrow();
  expect(()=>check("知宥，你愿不愿意同我走？")).toThrow();
  action(ctx,"我双手接住香囊。「多谢您。她还请春杏带了别的话给我么？」我低头看看这香囊，收在自己怀里。");
  expect(actionForReview(ctx,[guard])).toHaveLength(2);
  for (const s of ["我心里想：「明天走。」","我低声只告诉春杏：「明天走。」","我尚未接住香囊。"]) {
    action(ctx,s);
    expect(actionForReview(ctx,[guard])).toEqual([]);
  }
});

it.each([10,15])("#10 computes day %i and strips sleep from events",day=>{
  const ctx=context(storyMoment(2,day,22));
  ctx.state.host!.closed_day=day-1;
  ctx.state.host!.story_flags=["first_dream_done"];
  action(ctx,"我一直睡到明早。");
  const run=(text:string)=>approveNarrative(ctx,{...draft({minutes:480}),blocks:[n(text)],
    ruling:{minutes:480,sleep:{outcome:"overnight_completed"}}});
  const prose=day===10 ? "你把鞋脱在铺边，裹紧被褥，枕着包袱躺下。殿里静下来，前殿的香火气若有若无。身上那点热还在，人却乏得很，不多时便睡实了。醒来时，天光已经从殿门的缝里透进来。" :
    "你吹熄灯，和衣躺下。这一觉睡得沉，一夜无梦。再睁眼，窗纸透着灰白。";
  const accepted=run(prose);
  expect(()=>approveNarrative(ctx,{...draft({minutes:480,closed_day:day}),blocks:[n(prose)]})).not.toThrow();
  expect(JSON.stringify(accepted.events)).not.toContain('"sleep"');
  expect(reduceEvents(ctx.state,accepted.events).host?.closed_day).toBe(day);
  expect(()=>run("一夜未眠。")).toThrow();
  action(ctx,"我看看窗外。");
  expect(()=>run("睡到天明。")).toThrow("Unauthorized");
  ctx.command={...ctx.command,command_type:"fast_forward",payload:{minutes:480}};
  expect(()=>run("天亮了。")).toThrow("Waiting");
});

it("#11 patches only the missed agreed meeting",()=>{
  const ctx=context();
  action(ctx,"我买了一罐温粥，带着纸笔去豫王府门口，向门房报上名字，依约找春杏姑娘。");
  ctx.state.host!.appointments=[{id:"sick_visit_16",stage:"agreed",at:storyMoment(2,23,9),place:"客店",note:"探病",updated_clock:d0}];
  const body=[n("你见到了她。"),q("你来了。")];
  const failure=checkEventAdvance(ctx,90,[],body)!;
  const p=targeted(ctx,{blocks:body,ruling:{minutes:90}},failure)!;
  expect(p.kind).toBe("appointment");
  expect(parseWriterDraft(p.apply(JSON.stringify({appointments:[{id:"sick_visit_16",stage:"met",note:"已见"}]}))).ruling)
    .toMatchObject({minutes:90,appointments:[{place:"客店",stage:"met"}]});
  expect(targeted(ctx,{blocks:[n("到门口未见到她。")],ruling:{minutes:90}},failure)).toBeUndefined();
});

it.each(["rewrite","invalid","accepted"])("#12 #19 contact patch gets slot two, %s",async outcome=>{
  const rewrite=outcome!=="accepted";
  const ctx=context();
  const models=createModelService(offlineHttp,memorySecrets());
  const first={blocks:[n("她迎面走来。"),q("路上慢些。"),n("她挥手告别。")],ruling:{minutes:5,visibility:"offstage",suggested_actions:[]}};
  const patch={visibility:"offstage",earlier_contact:{visibility:"face_to_face",identified:true}};
  const calls:string[]=[];
  const users:string[]=[];
  models.generate=async (_s,system,user)=>{
    users.push(user);
    calls.push(JSON.stringify(system));
    return JSON.stringify(calls.length===1 ? first : calls.length===2 ? (outcome==="invalid" ? {} : rewrite ? {rewrite:true}:patch) :
      {blocks,ruling:{minutes:2,suggested_actions:[]}});
  };
  const result=await createModelNarrator(models,createStoryIndex(storySource),async()=>null)
    .propose(ctx,new AbortController().signal,p=>{
      const plan=approveNarrative(ctx,p);
      projectBlocks(p,ctx,"id",reduceEvents(ctx.state,plan.events),plan.events);
    });
  expect(calls[1]).toContain("局部修正");
  expect(calls).toHaveLength(rewrite?3:2);
  expect(result.ruling?.minutes).toBe(rewrite?2:5);
  if (rewrite) expect(users[2]).toContain("林翩翩此刻没有可见可闻的接触");
  if (!rewrite) expect(result.ruling?.earlier_contact).toEqual(patch.earlier_contact);
});

it("#19 accepts a heard voice behind a closed door without granting sight", () => {
  const ctx = context();
  const candidate = { blocks: [n("门外响起敲门声，门还没开。"),q("知宥？你在里头么？")], ruling: {minutes: 3} };
  const repair = targeted(ctx, candidate, "Absent character speech")!;
  expect(() => repair.apply(JSON.stringify({visibility:"face_to_face",identified:true}))).toThrow();
  expect(() => repair.apply(JSON.stringify({visibility:"behind_wall",minutes:5}))).toThrow();
  const patch = { visibility:"behind_wall", identified:true };
  expect(parseWriterDraft(repair.apply(JSON.stringify(patch))).ruling).toEqual({ ...patch, minutes:3 });
  for (const lead of ["春杏代传她的话。","门外是谁你听不出。","她已经走远。"]) {
    expect(targeted(ctx,{ ...candidate, blocks:[n(lead),q("好。")] },"Absent character speech")).toBeUndefined();
  }
});

it("#07 #17 holding is not delivery, and prompts omit old inventory keys", () => {
  const ctx = context();
  const change: HostChange = { key_items:{ sachet:{held_by:"laolintou",intent:"hold"} },
    exchanges:[{id:"p",item:"香囊",from:"pianpian",to:"zhiyou",stage:"entrusted",kind:"entrust",key_item:"sachet"}] };
  ctx.state = reduceEvents(ctx.state,approveNarrative(ctx,draft(change)).events);
  expect(ctx.state.calendar?.sachet).toMatchObject({held_by:"laolintou",intent:"hold"});
  const prompt = JSON.parse(buildWriterPrompt(ctx,{ history:[],excerpts:[] }).user).主持记录;
  expect(prompt.两人彼此经手之物).toEqual(change.exchanges);
  expect(prompt.exchanges).toBeUndefined();
  expect(prompt.关键物件.sachet.intent).toBe("hold");
  expect(validityConflict(ctx,{ ...draft({ exchanges:[{...change.exchanges![0]!,stage:"received"}] }),
    blocks:[n("老林头只是展示香囊。")] })).toBeTruthy();
});

it("#01 #09 #12 preserves the one-day advance in a single writer call", async () => {
  const ctx = context({...storyMoment(3,12,8),minute_of_day:488});
  const models = createModelService(offlineHttp,memorySecrets());
  let calls=0;
  models.generate=async () => {
    calls++;
    return JSON.stringify({ blocks, presentation:[], ruling:{minutes:1440,closed_day:22,suggested_actions:[],
      appointments:[{id:"visit",stage:"met",note:"已经见面"}]} });
  };
  const p=await createModelNarrator(models,createStoryIndex(storySource),async()=>null)
    .propose(ctx,new AbortController().signal);
  const next=reduceEvents(ctx.state,approveNarrative(ctx,p).events);
  expect(next.calendar?.clock).toEqual({...storyMoment(3,13,8),minute_of_day:488});
  expect(next.host?.appointments).toHaveLength(1);
  expect(calls).toBe(1);
});

it("#14 rejects bystander and invented answers after resolving an exact citation", () => {
  const ctx = context();
  const question = "你……要去哪儿？";
  for (const body of [[n("她转向掌柜，问道："),q(question)], [q(question),n("等你答完，她才点头。")]]) {
    const p = parseWriterDraft(JSON.stringify({blocks:body,ruling:{response_point:{
      type:"npc_question_pending",question_from_block:body.findIndex(b=>b.kind==="dialogue")+1}}}));
    expect(()=>checkPendingAnswer(ctx,{...draft({}),blocks:p.blocks,response_point:p.ruling!.response_point!})).toThrow();
  }
});

it("#14 rejects player aliases and blank citations before echo removal",()=>{
  const parse=(speaker:string,text:string)=>parseWriterDraft(JSON.stringify({
    blocks:[{...q(text),speaker}],ruling:{response_point:{type:"npc_question_pending",question_from_block:1}}
  }),"story",undefined,"「去哪儿？」");
  for (const name of ["知宥","方知宥","我","你","玩家","玩家角色"," Player_character ","主角","主人公"])
    expect(()=>parse(name,"去哪儿？")).toThrow(/question_from_block/);
  expect(()=>parse("林翩翩","   ")).toThrow(/question_from_block/);
  expect(parse("林翩翩","  你还记得么？ ").ruling?.response_point).toMatchObject({question:"你还记得么？"});
});

it("#16 keeps a prior question open across a statement",()=>{
  const check=(...lines:string[])=>checkPendingAnswer(context(),{
    ...draft({}),blocks:[...lines.map(q),n("她停下来，等你回答。")]
  });
  expect(()=>check("你愿意同我走吗？","我明早就走。")).toThrow(expect.objectContaining({internalReason:"context boundary: outstanding question"}));
  expect(()=>check("我不是这个意思。")).not.toThrow();
  expect(()=>check("她托我捎句话，明早再来。")).not.toThrow();
});

it("#02 reads 初十 from a legacy appointment",()=>{
  const clock=storyMoment(3,9,8);
  const ctx=context(clock);
  ctx.state.host!.appointments=[{id:"visit",stage:"agreed",note:"三月初十见",updated_clock:clock}];
  const check=(minutes:number)=>checkEventAdvance(ctx,minutes,[],blocks,{appointments:[{id:"visit",stage:"met",note:"已见"}]});
  expect(check(0)).toContain("约定日未到");
  expect(check(1440)).toBeUndefined();
});

it("allows incidental fan and via but keeps private fields hidden",()=>{
  const {state}=context();
  for (const word of ["fantasy","trivia"]) expect(canShowSuggestedAction("看看"+word,state)).toBe(true);
  for (const key of ["key_items","key_item","held_by","exchanges","arsenic","sachet","sleep","authorization_quote","at_date","question_from_block"])
    expect(canShowSuggestedAction("看看"+key,state)).toBe(false);
});

it("#10 allows a morning question after day 15 only across a real night",()=>{
  const ctx=context(storyMoment(2,20,22));
  action(ctx,"我睡到明早。");
  const check=(minutes:number,text="天亮了，有人敲门。")=>sleepClosureError(ctx,{
    ...draft({minutes,sleep:{outcome:"overnight_completed"}}),blocks:[n(text),q("醒了吗？")],
    response_point:{type:"npc_question_pending",question:"醒了吗？"}
  });
  expect(check(480)).toBeUndefined();
  expect(check(150)).toContain("Insufficient");
  expect(check(480,"你一夜未眠。")).toContain("Insufficient");
  ctx.state.calendar!.clock=storyMoment(2,20,10);
  expect(check(480)).toContain("Insufficient");
  action(ctx,"我看书。");
  expect(check(480)).toContain("Unauthorized");
});

it("#10 resumes a pending first dream only on completion",()=>{
  const ctx=context(storyMoment(2,10,22));
  ctx.state.host!.closed_day=9;
  ctx.state.response_point={type:"npc_question_pending",question:"梦里你看见了谁？"};
  action(ctx,"我说我不记得了。");
  const check=(done:boolean)=>sleepClosureError(ctx,draft({minutes:480,sleep:{outcome:"overnight_completed"},
    story_flags:done?["first_dream_done"]:[]}));
  expect(check(true)).toBeUndefined();
  expect(check(false)).toContain("Unauthorized");
});

it("#10 follows varied player bedtime clauses without borrowing another sleeper",()=>{
  const check=(text:string)=>witnessedSleep({...draft({}),blocks:[n(text)]},false,"requested");
  for (const rest of ["枕着胳膊躺下","裹紧旧袄躺下"])
    expect(check("你吹熄灯，"+rest+"。不多时便睡实了。醒来时天已亮。")).toBe(true);
  for (const sleep of ["这一觉睡得很沉","那一觉睡得安稳"])
    expect(check("你和衣躺下。"+sleep+"。再睁眼，窗纸透着灰白。")).toBe(true);
  expect(check("你坐在窗前。船夫枕着胳膊躺下。那一觉睡得安稳。天亮了。")).toBe(false);
});
