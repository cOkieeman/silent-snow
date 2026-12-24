import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { HostChange, NarrativeProposal, StoryContext, StoryMoment, WorldState } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { approveNarrative, InvalidProposal } from "../../packages/engine/src/domain/narrative.js";
import { sleepClosureError, witnessedSleep } from "../../packages/engine/src/domain/sleep-closure.js";
import { reduceEvents } from "../../packages/engine/src/domain/reducer.js";
import { parseWriterDraft, buildWriterPrompt } from "../../packages/engine/src/narrative/writer.js";
import { checkClockAlignment, reviewNarrativeBoundaries } from "../../packages/engine/src/narrative/perspective.js";
import { alignAppointmentMinute, checkEventAdvance, trackEvents } from "../../packages/engine/src/narrative/event-tracking.js";
import { validityConflict } from "../../packages/engine/src/narrative/fact-validity.js";
import { planReferenceRepair, targeted } from "../../packages/engine/src/narrative/targeted-repair.js";
import { canShowSuggestedAction, projectBlocks } from "../../packages/engine/src/domain/narrative.js";
import { reviewLedger, checkAttribution, actionForReview, checkPendingAnswer, alignPendingAnswer } from "../../packages/engine/src/narrative/continuity-review.js";
import { createModelNarrator } from "../../packages/engine/src/narrative/index.js";
import { extractProposal } from "../../packages/engine/src/narrative/proposal-extractor.js";
import { extractionInstructions } from "../../packages/engine/src/narrative/prompt-instructions.js";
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

it("keeps an availability inquiry separate from choosing to rent",()=>{
  const ctx=context();
  const inquiry="到了柜前问一声：「还有清静的空房么？」";
  const paid=[n("你交了房钱，随他绕过一进穿堂到后院。")];
  action(ctx,inquiry);
  expect(()=>checkAttribution(ctx,paid)).toThrow(expect.objectContaining({internalReason:"context boundary: unauthorized payment"}));
  expect(()=>checkAttribution(ctx,[n("掌柜说，等你交了房钱就能入住。")])).not.toThrow();
  action(ctx,inquiry+"有就住下。");
  expect(()=>checkAttribution(ctx,paid)).not.toThrow();
});

it("allows ordinary settlement but respects an explicit refusal or budget", () => {
  const ctx = context();
  ctx.state.response_point = {type:"npc_question_pending",question:"您这十文怕是连临街那间也不够呢。"};
  const paid = [n("伙计拨着算盘，你补足了房钱。")];
  for (const text of ["我只有十文，先问问。","我最多十文。","我只是问问，不住了。"]) {
    action(ctx,text);
    expect(()=>checkAttribution(ctx,paid)).toThrow(expect.objectContaining({internalReason:"context boundary: unauthorized payment"}));
  }
  action(ctx,"我只付十文。");
  expect(()=>checkAttribution(ctx,[n("你补齐了缺页。")])).not.toThrow();
  expect(()=>checkAttribution(ctx,[n("你又数出十文搁在柜上。")])).toThrow();
  expect(()=>checkAttribution(ctx,[n("你付清了房钱。")])).not.toThrow();
  for (const text of ["你把铜钱收回，转身出门。","她替你补足了房钱。","你没补足房钱。"])
    expect(()=>checkAttribution(ctx,[n(text)])).not.toThrow();
  for (const text of ["我要那间房，今晚住下。","我改住临街那间，补足再出门。","我点头照办，出门散步。","好。"])
    expect(()=>{ action(ctx,text); checkAttribution(ctx,paid); }).not.toThrow();
});

it("corrects only a corroborated 初/正 conversion, never setting a meeting time from a suggestion", async () => {
  const ctx = context(storyMoment(2,12,16));
  action(ctx,"我问她：「明日巳初，庙前碰头，可好？」");
  const read = (reply="好，明日巳初。", extra:object={}) => {
    const row={id:"庙前",stage:"agreed" as const,note:"约明日巳初在庙前相见",at:storyMoment(2,13,10),...extra};
    alignAppointmentMinute(ctx,[q(reply)],{appointments:[row]});
    return row;
  };
  expect(read().at).toEqual(storyMoment(2,13,9));
  for (const text of ["巳初？","好，明日巳正。","好，明日巳初左右。","好，明日巳初。还是改到午正吧。"])
    expect(read(text).at.minute_of_day).toBe(600);
  for (const extra of [{stage:"proposed"},{note:"另议"},{at:storyMoment(2,14,10)}])
    expect(read(undefined,extra).at.minute_of_day).toBe(600);
  action(ctx,"改在明日巳初，辰初那一趟便作罢。");
  expect(read().at.minute_of_day).toBe(600);
  const hints = (await trackEvents(ctx,"","")).guidance.join("");
  expect(hints).toContain("巳初=540");
  expect(hints).toContain("辰初=420");
});

it("normalizes only a known misplaced visibility and a spaced narration with an empty speaker",()=>{
  const text="街上灯火零落她望着车来车往".repeat(4);
  const read=(extra:object)=>parseWriterDraft(JSON.stringify({blocks:[{...n([...text].join(" ")),speaker:null}],
    visibility:"offstage",ruling:{minutes:3},...extra}));
  expect(read({})).toMatchObject({blocks:[n(text)],ruling:{minutes:3,visibility:"offstage"}});
  expect(()=>read({ruling:{visibility:"face_to_face"}})).toThrow();
  expect(()=>read({unverified_contact:true})).toThrow();
  expect(()=>read({blocks:[{...n(text),speaker:"pianpian"}]})).toThrow();
});

it("repairs an explicit wait for the player and preserves ambiguity, quoted words and bystanders",()=>{
  const ctx=context();
  const question=q("你拿它做什么？");
  const pause=n("她看着你，等你答。");
  const repair=(body:NarrativeProposal["blocks"])=>{
    const result={...draft({}),blocks:body};
    alignPendingAnswer(ctx,result);
    return result.response_point;
  };
  expect(repair([question,pause])).toEqual({type:"npc_question_pending",question:question.text});
  for (const body of [[question],[question,n("她不等你回答。")],[q("你也来？"),question,pause],
    [n("她转向掌柜，问道："),question,pause],[q("难道你没听过？"),pause]]) {
    expect(repair(body)).toEqual({type:"free_action"});
  }
  const result:NarrativeProposal={...draft({}),blocks:[question,pause],
    response_point:{type:"npc_question_pending",question:"你拿它做什么?"}};
  expect(alignPendingAnswer(ctx,result)).toBe("question_punctuation");
  expect(result.response_point).toMatchObject({question:question.text});
  result.response_point={type:"npc_question_pending",question:"你拿它写什么？"};
  expect(alignPendingAnswer(ctx,result)).toBeUndefined();
});

it("drops an unsupported question marker without accepting a fabricated answer",()=>{
  const ctx=context();
  const line=q("你要去哪儿？");
  const p:NarrativeProposal={...draft({}),blocks:[n("她转向掌柜，问道："),line],
    response_point:{type:"npc_question_pending",question:line.text}};
  expect(alignPendingAnswer(ctx,p)).toBe("unverified_prompt");
  expect(p.response_point).toEqual({type:"free_action"});
  p.response_point={type:"npc_question_pending",question:"你要去哪儿?"};
  p.blocks=[line,n("等你答完，她才转身。")];
  expect(()=>alignPendingAnswer(ctx,p)).toThrow(expect.objectContaining({internalReason:"context boundary: invented response"}));
});

it("strips display metadata without dropping unknown game instructions",()=>{
  const read=(extra:object)=>parseWriterDraft(JSON.stringify({meta:{},blocks:[{...blocks[0],index:2}],
    ruling:{minutes:1,comment:"注"}, "x-format":true,...extra}),"story");
  expect(read({})).toMatchObject({blocks,ruling:{minutes:1}});
  expect(()=>read({raw_roll:20})).toThrow();
  expect(()=>read({ruling:{minutes:1,force_ending:true}})).toThrow();
});

it("restores only a single missing voice in a known face to face scene",()=>{
  const read=(knownFace:boolean,cue:string,extra:object={})=>parseWriterDraft(JSON.stringify({
    blocks:[n(cue),{kind:"dialogue",text:"明儿再来。",...extra}],ruling:{minutes:1}
  }),"story",undefined,"我问翩翩明日可好。",{knownFace}).blocks[1];
  const cue="翩翩低声说道：";
  expect(read(true,cue)).toMatchObject({speaker:"pianpian"});
  expect(read(true,cue,{speaker:"unknown"})).toMatchObject({speaker:"unknown"});
  for (const [face,lead] of [[false,cue],[true,"门外有人插话。"],[true,"掌柜笑了。"]] as const) {
    expect(read(face,lead)?.speaker).toBeUndefined();
  }
});

it("teaches the independent extractor the appointment shape without guessing consent or time",async()=>{
  const ctx=context();
  const extract=(entry:object)=>extractProposal(JSON.stringify({ruling:{appointments:[entry]}}),
    blocks,ctx,[],false,[],undefined,()=>{});
  const proposal={id:"看稿",stage:"proposed",note:"请她明早看稿",proposer:"zhiyou"};
  const at=storyMoment(2,24,7);
  expect(extractionInstructions).toContain("minute_of_day");
  await expect(extract({...proposal,at:"明早"})).rejects.toMatchObject({
    correction:expect.stringContaining("minute_of_day")});
  await expect(extract({...proposal,at})).resolves.toMatchObject({ruling:{appointments:[{...proposal,at}]}});
});

it("permits a silent response without inferring speech or consent",()=>{
  const ctx=context();
  ctx.state.identity_known=true;
  ctx.state.visibility="face_to_face";
  action(ctx,"我问翩翩：「可好？」我等她回答。");
  expect(()=>checkAttribution(ctx,[n("她垂下眼，始终没有开口。")])).not.toThrow();
  expect(()=>checkAttribution(ctx,[n("她抬脸，正要开口。")])).not.toThrow();
  expect(()=>checkAttribution(ctx,[n("翩翩低着头，指尖反复捻着帕子的一角。檐外的雪落了厚厚一层。")])).not.toThrow();
});

it("checks the final beat rather than a past evening in an overnight sentence",()=>{
  const ctx=context(storyMoment(2,13,12));
  const test=(s:string)=>checkClockAlignment(ctx,{...draft({sleep:{outcome:"overnight_completed"}}),blocks:[n(s)]},1080);
  expect(()=>test("傍晚你吃了面，入夜了便睡下，再睁眼时窗纸泛白。")).not.toThrow();
  expect(()=>test("醒来时街上已是掌灯时分。")).toThrow();
  expect(()=>test("天还没有入夜了。街上掌了灯。")).toThrow();
});

it("allows a bounded explicit wait at the agreed spot without clearing the meeting",async()=>{
  const ctx=context();
  const plan={id:"tea",stage:"agreed" as const,place:"茶铺",at:d0,note:"茶铺相见",updated_clock:d0};
  ctx.state.host!.appointments=[plan];
  ctx.state.response_point={type:"free_action"};
  ctx.state.scene.location_label="茶铺";
  action(ctx,"我在原地再等她一刻钟。");
  const check=(minutes:number,extra:object={})=>reviewNarrativeBoundaries(ctx,{...draft({minutes,...extra}),blocks:[n("街上又过了一辆车。")]},"");
  expect((await trackEvents(ctx,"","")).guidance.join("")).toContain("不超过 15");
  expect(()=>check(15)).not.toThrow();
  expect(()=>check(16)).toThrow();
  expect(()=>check(10,{location_label:"客栈"})).toThrow();
  ctx.state.scene.location_label="街口";
  expect(()=>check(15)).toThrow();
  ctx.state.scene.location_label="茶铺";
  action(ctx,"我不等她一刻钟。");
  expect(()=>check(15)).toThrow();
  action(ctx,"我搓了搓冻僵的手，在屋檐下面又候了一阵，想着她兴许是被什么事情绊住了。");
  expect(()=>check(12)).not.toThrow();
  expect(()=>check(16)).toThrow();
  for (const text of ["我让她等一刻钟。","我问她：「等一刻钟？」","我等她一刻钟，再等半个时辰。","我离开这里，等她一刻钟。"]) {
    action(ctx,text);
    expect(()=>check(10)).toThrow();
  }
  expect(ctx.state.host!.appointments).toEqual([plan]);
});

it("repairs only known misplaced story fields and an isolated extra closing brace", () => {
  const point = {type:"npc_question_pending", question_from_block:"2"};
  const input = { blocks:[...blocks,q("你呢？")], response_point:point, minutes:5, ruling:{ minutes:5 } };
  const repairs:string[] = [];
  const result = parseWriterDraft(JSON.stringify(input)+"}", "story", k=>repairs.push(k));
  expect(result.ruling).toEqual({minutes:5,response_point:{type:point.type,question:"你呢？"}});
  expect(repairs).toEqual(["extra_closing_brace","ruling_fields","question_number","question_from_block"]);
  for (const bad of [{...input,minutes:6},{...input,extra:true},{...input,ending:{}},
    {...input,response_point:{...point,question_from_block:"2.1"}}])
    expect(()=>parseWriterDraft(JSON.stringify(bad))).toThrow();
  for (const ending of ["}}","{}","}{}"]) expect(()=>parseWriterDraft(wire({})+ending)).toThrow();
  expect(()=>parseWriterDraft(JSON.stringify(input),"wait")).toThrow();
});

const loan = { item:"碎布", from:"pianpian", to:"zhiyou", kind:"lend", stage:"proposed" };
it("separates an explicit return from the original loan without deciding whether it was accepted", () => {
  const old = { id:"布签", item:"碎布", from:"pianpian", to:"zhiyou", kind:"lend", stage:"received" } as const;
  const row = { id:old.id, from:"zhiyou", to:"pianpian", kind:"return", stage:"proposed", item:old.item } as const;
  type Prior = NonNullable<Parameters<typeof parseWriterDraft>[4]>["exchanges"];
  const read = (extra:object, action="我把碎布递还她。", prior:Prior=[old]) =>
    parseWriterDraft(wire({exchanges:[{...row,...extra}],facts:null,notes:null}), "story", undefined, action,
      {exchanges:prior}).ruling;
  expect(read({})).toEqual({exchanges:[{...row,id:"布签_return"}]});
  for (const extra of [{item:"帕子"},{kind:"gift"},{from:old.from,to:old.to},{via:"旁人"},{key_item:"fan"}])
    expect(read(extra)?.exchanges?.[0]?.id).toBe(old.id);
  expect(read({},"我问：「明天归还可好？」")?.exchanges?.[0]?.id).toBe(old.id);
  for (const action of ["我把两只碗送还摊主，再回檐下念给翩翩听。","我把碎布递还掌柜。","我没把碎布递还翩翩。"])
    expect(read({},action)?.exchanges?.[0]?.id).toBe(old.id);
  expect(read({},"我抽出碎布，双手递还翩翩。")?.exchanges?.[0]?.id).toBe("布签_return");
  for (const prior of [[old,{...row,id:"其他"}],[{...old,stage:"proposed"}],[old,{...row,item:"别的",id:"布签_return"}]] as const)
    expect(read({},undefined,prior)?.exchanges?.[0]?.id).toBe(old.id);
});

it("gives an attempted gift return its own id and preserves a refusal", () => {
  const gift = {id:"赠帕",item:"帕角",kind:"gift",stage:"received",from:"pianpian",to:"zhiyou"} as const;
  const row = {item:"帕角",kind:"return",stage:"declined",from:"zhiyou",to:"pianpian"} as const;
  const read = (extra:object) => parseWriterDraft(wire({exchanges:[{...row,...extra}]}),
    "story",undefined,"我将帕角递还翩翩。",{exchanges:[gift]}).ruling?.exchanges;
  for (const id of [undefined,null,"","赠帕","退 帕","帕".repeat(25)])
    expect(read({id})).toEqual([{...row,id:"赠帕_return"}]);
  expect(read({id:"原本合法"})).toEqual([{...row,id:"原本合法"}]);
  for (const extra of [{item:"香囊"},{id:3},{stage:"unknown"},{via:"店家"},{key_item:"fan"},{extra:true}])
    expect(()=>read(extra)).toThrow();
});

it.each(["碎布","布条"])("preserves both ledger entries through approval and replay for %s", async item => {
  const ctx = context();
  ctx.command = {...ctx.command,command_type:"player_action",payload:{text:"我把碎布递还她。"}};
  ctx.state.visibility = "face_to_face";
  ctx.state.identity_known = true;
  const old = {id:"布签",from:"pianpian",to:"zhiyou",item:"碎布",kind:"lend",
    stage:"received",at:d0,updated_clock:d0} as const;
  ctx.state.host!.exchanges = [old];
  const row = {id:old.id,from:"zhiyou",to:"pianpian",kind:"return",stage:"proposed",item};
  const body = [n("你把布递到她面前。她还没伸手。")];
  const models = createModelService(offlineHttp,memorySecrets());
  const calls:string[]=[];
  models.generate=async (_s,system)=>{
    calls.push(JSON.stringify(system));
    if (calls.length===1) return JSON.stringify({blocks:body,ruling:{exchanges:[row],suggested_actions:[]}});
    return '{"same_item":true}';
  };
  const result=await createModelNarrator(models,createStoryIndex(storySource),async()=>null)
    .propose(ctx,new AbortController().signal,p=>{approveNarrative(ctx,p);});
  expect(calls).toHaveLength(item===old.item ? 1 : 2);
  if (item!==old.item) expect(calls[1]).toContain("局部修正");
  expect(result.blocks).toEqual(body);
  const after = reduceEvents(ctx.state,approveNarrative(ctx,result).events);
  expect(after.host?.exchanges).toMatchObject([old,{...row,id:"布签_return"}]);
  expect(after.inventory).toEqual(ctx.state.inventory);
});

it("asks the writer to confirm a different item label and accepts no further change", () => {
  const ctx = context();
  ctx.command = {...ctx.command,command_type:"player_action",payload:{text:"我将碎布递还她。"}};
  ctx.state.host!.exchanges = [{id:"布签",from:"pianpian",to:"zhiyou",item:"碎布",kind:"lend",
    stage:"received",at:d0,updated_clock:d0}];
  const row = { id:"布签", from:"zhiyou", to:"pianpian", kind:"return", stage:"proposed", item:"布条" } as const;
  const patch = targeted(ctx,{blocks,ruling:{exchanges:[row]}},"Conflicting exchange history")!;
  expect(JSON.parse(patch.apply('{"same_item":true}'))).toEqual({blocks,ruling:{exchanges:[{...row,id:"布签_return"}]}});
  for (const reply of ['{"same_item":false}','{"same_item":true,"stage":"received"}','{"rewrite":true}'])
    expect(()=>patch.apply(reply)).toThrow();
});

it("never aliases a numeric exchange id to a recorded transfer or invents receipt", () => {
  const read = (exchanges:unknown[], prior:{id:string;item:string}[]=[]) =>
    parseWriterDraft(wire({exchanges}),"story",undefined,undefined,{exchanges:prior});
  const row = {...loan,id:2};
  expect(()=>read([{...loan,key_item:"fan",item:"折扇"}])).toThrow();
  expect(read([row]).ruling?.exchanges).toEqual([{...loan,id:"2"}]);
  for (const old of [{id:"2",item:"糖"},{id:"1",item:"碎布"}])
    expect(()=>read([row],[old])).toThrow();
  for (const bad of [[row,row],[{...row,id:1.2}],[{...row,kind:"return"}],[{...row,key_item:"fan"}]])
    expect(()=>read(bad)).toThrow();
});

it("allows the original writer to supply only a missing first transfer id", () => {
  const plan = (ruling:object) => {
    const raw = wire(ruling);
    try { parseWriterDraft(raw); } catch(error) { return planReferenceRepair(context(),error,raw); }
  };
  const patch = plan({exchanges:[loan]})!;
  expect(patch.kind).toBe("exchange");
  expect(JSON.parse(patch.apply('{"id":"布签"}'))).toEqual({blocks,ruling:{exchanges:[{...loan,id:"布签"}]}});
  for (const bad of ['{"id":"布签","stage":"received"}','{"id":2}','{"rewrite":true}'])
    expect(()=>patch.apply(bad)).toThrow();
  expect(plan({exchanges:[{...loan,kind:"return"}]})).toBeUndefined();
  expect(plan({exchanges:[loan],minutes:-1})).toBeUndefined();
});

it("does not ask the writer to choose between questions, change speakers or overwrite a quote", () => {
  const plan = (body:object[], fields:object = {}) => {
    const raw = JSON.stringify({blocks:body,ruling:{response_point:{
      type:"npc_question_pending",question_from_block:9,...fields
    }}});
    try { parseWriterDraft(raw); } catch(error) { return planReferenceRepair(context(),error,raw); }
    throw new Error("bad index unexpectedly accepted");
  };
  const line=q("给你做书签，好么？");
  expect(plan([q("写完了？"),line])).toBeUndefined();
  expect(plan([{...line,speaker:"player"}])).toBeUndefined();
  expect(plan([line],{question:"这是你的吗？"})).toBeUndefined();
  expect(plan([line,q("回见。")])).toBeUndefined();
  expect(plan([line],{type:"free_action"})).toBeUndefined();
});

it("assigns a missing ordinary item id locally without converting a proposal to receipt", async () => {
  const ctx=context();
  const models=createModelService(offlineHttp,memorySecrets());
  const calls:string[]=[];
  models.generate=async (_s,system)=>{
    calls.push(JSON.stringify(system));
    if (calls.length===1) return wire({exchanges:[loan],suggested_actions:[]});
    if (calls.length===2) return '{"id":"布签","stage":"received"}';
    return wire({minutes:1,suggested_actions:[]});
  };
  const result=await createModelNarrator(models,createStoryIndex(storySource),async()=>null)
    .propose(ctx,new AbortController().signal,p=>{approveNarrative(ctx,p);});
  expect(calls).toHaveLength(1);
  expect(result.ruling?.exchanges).toEqual([{...loan,id:"item_1"}]);
});

it.each(["confirm","other","tamper","unanswered"])("rechecks one citation without changing prose or ruling: %s", async outcome=>{
  const ctx=context();
  const models=createModelService(offlineHttp,memorySecrets());
  const body = [n("守卫看向你。"),{kind:"dialogue",speaker:"guard",text:"你从哪里来？"},
    n(outcome==="unanswered" ? "等你答完，他才点头。" : "他停下等你回答。")];
  const first={blocks:body,ruling:{minutes:3,suggested_actions:[],
    response_point:{type:"npc_question_pending",question_from_block:9}}};
  const calls:string[]=[];
  models.generate=async (_s,system)=>{
    calls.push(JSON.stringify(system));
    if (calls.length===1) return JSON.stringify(first);
    if (calls.length===2) return JSON.stringify({question_from_block:outcome==="other"?1:2,
      ...(outcome==="tamper" && {minutes:100})});
    return wire({minutes:1,suggested_actions:[]});
  };
  const result=await createModelNarrator(models,createStoryIndex(storySource),async()=>null)
    .propose(ctx,new AbortController().signal,p=>{approveNarrative(ctx,p);});
  expect(calls[1]).toContain("局部修正");
  expect(calls).toHaveLength(outcome==="confirm"?2:3);
  expect(result.blocks).toEqual(outcome==="confirm"?body:blocks);
  expect(result.ruling?.minutes).toBe(outcome==="confirm"?3:1);
});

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

it("only tells OOC about already finished play, without exposing private ending conditions", () => {
  const ctx = context();
  ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "结束了么？" } };
  const prompt = () => buildWriterPrompt(ctx, { history: [], excerpts: [] });
  ctx.state.ending = { ...endingFor(ctx.state), outcome: "PE", phase: "afterword" };
  expect(JSON.parse(prompt().user)).not.toHaveProperty("本局已结束");
  expect(prompt().system).not.toContain("不复述片尾文字");
  ctx.state.ending.phase = "finished";
  expect(JSON.parse(prompt().user).本局已结束).toBe(true);
  expect(prompt().user).not.toMatch(/duoduo|fate_requested|ice_rescue|PE|不复述片尾文字/);
  expect(prompt().system).toContain("不复述片尾文字");
});

it("normalizes only unambiguous sleep fields without granting progress",()=>{
  const read=(sleep:object,rule:object={},done=false)=>parseWriterDraft(JSON.stringify({
    blocks:[n("你合上书。")],ruling:{...rule,sleep:{outcome:"overnight_completed",...sleep}}
  }),"story",undefined,undefined,{firstDreamDone:done});
  expect(read({minutes:345}).ruling).toEqual({minutes:345,sleep:{outcome:"overnight_completed"}});
  expect(read({minutes:345,first_dream_done:true,player_first_sleep:true},{minutes:345},true).ruling)
    .toEqual({minutes:345,sleep:{outcome:"overnight_completed"}});
  expect(()=>read({minutes:345},{minutes:30})).toThrow();
  expect(()=>read({minutes:"345"})).toThrow();
  expect(()=>read({first_dream_done:true})).toThrow();
  expect(()=>read({closed_day:15})).toThrow();
  const draft=read({minutes:345});
  expect(sleepClosureError(context(),{...draft,events:[],sources:[],response_point:{type:"free_action"}})).toBeTruthy();
});

it("resolves a unique dialogue ordinal but never guesses among questions or accepts a conflicting quote",()=>{
  const read=(blocks:unknown[],index:number,other={})=>parseWriterDraft(JSON.stringify({
    blocks,ruling:{response_point:{type:"npc_question_pending",question_from_block:index,...other}}
  })).ruling?.response_point;
  const blocks=[n("她停步。"),q("你去哪儿？"),n("她站着等。")];
  expect(read(blocks,1)).toMatchObject({question:"你去哪儿？"});
  const pause=[n("她转过身。"),q("外头冷。"),q("你去哪儿？"),n("她等你开口。")];
  expect(read(pause,4)).toMatchObject({question:"你去哪儿？"});
  expect(()=>read([n("她停步。"),q("你去哪儿？"),q("明日再说。"),n("她走了。")],4)).toThrow();
  expect(()=>read([n("她停步。"),q("你去哪儿？"),q("你要走？"),n("她等着。")],4)).toThrow();
  expect(read(blocks,2,{question:"你去哪儿？"})).toMatchObject({question:"你去哪儿？"});
  expect(()=>read(blocks,2,{question:"你不走了？"})).toThrow();
  expect(()=>read([...blocks,q("你还回来么？")],1)).toThrow();
  expect(()=>read([n("她摇头。"),q("我不走。")],1)).toThrow();
  expect(()=>read(blocks,4)).toThrow();
});

it("drops only complete illustration placeholders, never infers a cue",()=>{
  const read=(text:string)=>parseWriterDraft(JSON.stringify({blocks:[n(text)],ruling:{}}));
  expect(read("到此结束。 ![](插图/12.图)").blocks).toEqual([n("到此结束。")]);
  expect(read("到此结束。 ![](插图/12.图)").ruling).toEqual({});
  expect(()=>read("![](插图/12.图)")).toThrow();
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
  expect(()=>check("知宥，你愿不愿意同我走？")).not.toThrow();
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

it("reports the exact stop at a due appointment without changing its stage or silently clipping the turn",async()=>{
  const ctx=context();
  action(ctx,"我留在摊边，看街上的车马。");
  const plan={id:"temple",stage:"agreed" as const,at:d0,note:"庙门见",updated_clock:d0};
  ctx.state.host!.appointments=[plan];
  const hints=async()=> (await trackEvents(ctx,"","")).guidance.join("");
  expect(await hints()).toContain("ruling.minutes 必须为 0");
  expect(checkEventAdvance(ctx,1)).toContain("ruling.minutes 必须为 0");
  expect(checkEventAdvance(ctx,0)).toBeUndefined();
  expect(ctx.state.host!.appointments).toEqual([plan]);
  ctx.state.host!.appointments=[{...plan,at:storyMoment(2,23,9)}];
  expect(await hints()).toContain("不超过 60");
  expect(checkEventAdvance(ctx,60)).toBeUndefined();
  expect(checkEventAdvance(ctx,61)).toContain("不超过 60");
  for(const stage of ["proposed","cancelled","met"] as const) {
    ctx.state.host!.appointments=[{...plan,stage}];
    expect(await hints()).not.toContain("ruling.minutes 必须为 0");
  }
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

it("#16 allows a free response after a question and a clarifying statement",()=>{
  const check=(...lines:string[])=>checkPendingAnswer(context(),{
    ...draft({}),blocks:[...lines.map(q),n("她停下来，等你回答。")]
  });
  expect(()=>check("你愿意同我走吗？","我明早就走。")).not.toThrow();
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
