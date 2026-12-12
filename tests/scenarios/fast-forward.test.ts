import { describe, expect, it, vi } from "vitest";

import type { NarrativeProposal, WorldEvent, WorldState } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { createGameRuntime } from "@xueluo/engine";
import { advanceStoryClock, compareStoryMoments, getStoryMoment, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { openingState } from "../../packages/engine/src/domain/reducer.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { command, memorySecrets, offlineHttp, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const narration = (text: string, events: WorldEvent[]): NarrativeProposal => ({
  blocks: [{ kind: "narration", text }], events, sources: [], response_point: { type: "free_action" },
});

describe("R24 bounded fast forward", () => {
  it.each([
    { elapsed: 1320, end: "顺治六年二月十二", time: "卯正", minute: 360 },
    { elapsed: 15, end: "顺治六年二月十一", time: "辰正一刻", minute: 495 },
  ])("waits from 辰正 to the next dawn or an earlier interruption ($elapsed minutes)", async ({ elapsed, end, time, minute }) => {
    const database = await createSqliteSandbox();
    try {
      const seed = advanceStoryClock(openingState(), 14 * 60);
      const runtime = await createFixtureRuntime({ sqlite: database.open(), storySource,
        http: offlineHttp, secrets: memorySecrets(), narrator: { async propose() {
          return { ...narration(elapsed === 15 ? "有人在窗下轻轻唤你。" : "翌日天光照进窗来。", []),
            ruling: { minutes: elapsed } };
        } } }, { ...seed, gate_queue: false, intro_pending: false, response_point: { type: "free_action" } });
      const start = await runtime.createCampaign({});
      expect(start.scene_meta).toMatchObject({ traditional_time: "辰正", minute_of_day: 480 });
      const reply = await submit(runtime, start, { command_type: "fast_forward", payload: { minutes: 1320, until: "次日卯正" } });
      const turn = await waitTurn(runtime, start.campaign_id, reply.turn_id!, t => t.phase === "committed" || t.phase === "failed");
      expect(turn.phase).toBe("committed");
      const after = await runtime.getPlayerState(start.campaign_id);
      expect(after.scene_meta).toMatchObject({ lunar_date: end, traditional_time: time, minute_of_day: minute });
    } finally { await database.dispose(); }
  });

  it.each(["bystanders", "indexed", "legacy"])("uses the production narrator with the full player-authorized limit (%s)", async mode => {
    const database = await createSqliteSandbox();
    try {
      const sqlite = database.open();
      const { blocks, ...metadata } = narration("你在原处等了 120 分钟，街边的铺子熄了灯。", [{ type: "story_time_advanced", minutes: 120 }]);
      blocks.unshift({ kind: "narration", text: "前头排队的互相问了句：「这时候还没轮上？」" },
        { kind: "dialogue", speaker: "guard", text: "那一摞查验簿可拿齐了？" });
      const question = "你寻的可是这家铺子？";
      const pending = mode !== "bystanders";
      if (pending) blocks.push({ kind: "dialogue", speaker: "guard", text: question });
      const response_point = mode === "indexed" ? { type: "npc_question_pending", question_from_block: blocks.length }
        : mode === "legacy" ? { type: "npc_question_pending", question_from: "last_dialogue" } : metadata.response_point;
      const http = {
        request: vi.fn(async (request: HttpRequest) => {
          const { messages } = JSON.parse(request.body!);
          const extraction = { ...metadata, response_point };
          const reply = messages[0].content.startsWith("【正文生成】") ? { blocks } : extraction;
          return { status: 200, headers: {},
            text: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] }) };
        }),
      };
      const shared = { storySource, http, secrets: memorySecrets() };
      const runtime = await createGameRuntime({ ...shared, sqlite });
      await runtime.saveModelConfig({
        provider: "openai_compatible", base_url: "https://fast-forward.example.test",
        model: "loopback-fixture", api_key: "test-only-authorized-time-key",
      });
      const intro = await runtime.createCampaign({});
      expect(intro.allowed_commands).not.toContain("fast_forward");
      await submit(runtime, intro, { command_type: "confirm_intro", payload: {} });
      const start = await runtime.getPlayerState(intro.campaign_id);
      expect(start.allowed_commands).toContain("fast_forward");
      const request = command(start, { command_type: "fast_forward", payload: { minutes: 600 } });
      const accepted = await runtime.submitCommand(start.campaign_id, request);
      expect(accepted.ok).toBe(true);
      if (!accepted.ok || !accepted.turn_id) throw new Error("The runtime did not accept the timed interval");
      const turn = await waitTurn(runtime, start.campaign_id, accepted.turn_id,
        ({ phase }) => phase === "committed" || phase === "failed");
      expect(turn).toMatchObject({ phase: "committed", error: null });
      const ended = await runtime.getPlayerState(start.campaign_id);
      expect(ended.scene_meta.time_of_day).toBe("夜里");
      expect(ended.allowed_commands).toContain("regenerate_latest");
      expect(ended.response_point).toEqual(pending
        ? { type: "npc_question_pending", question, asker_display_name: "守卫" } : { type: "free_action" });
      if (pending) expect(ended.allowed_commands).not.toContain("fast_forward");
      expect(ended.scene_meta.location_label).toBe(start.scene_meta.location_label);
      expect(ended.latest_blocks.map(({ text }) => text).join("\n")).toContain("街边的铺子熄了灯");
      expect(JSON.stringify(ended)).not.toContain("player_first_sleep");
      expect(JSON.stringify({ ended, turn })).not.toContain("question_from_block");
      expect(http.request).toHaveBeenCalledTimes(2);
      const outbound = http.request.mock.calls[1]![0];
      const requestBody = JSON.parse(outbound.body!) as { messages: { role: string; content: string }[] };
      const context = JSON.parse(requestBody.messages.find(({ role }) => role === "user")!.content);
      expect(context.fast_forward_limit_minutes).toBe(600);
      expect(context.command.payload.minutes).toBe(600);

      expect(await runtime.submitCommand(start.campaign_id, request)).toEqual(accepted);
      const stored = await sqlite.query<{ payload: string }>(
        "SELECT payload FROM xl_events WHERE campaign_id=? ORDER BY rowid", [start.campaign_id],
      );
      const events = stored.map(({ payload }) => JSON.parse(payload).event);
      expect(events.filter(e => e.type === "host_recorded")).toContainEqual({ type: "host_recorded", change: { minutes: 120 } });
      expect(events.some(e => e.change?.milestones?.includes("player_first_sleep"))).toBe(false);
      await sqlite.close();
      const reopened = await createGameRuntime({ ...shared, sqlite: database.open() });
      expect(await reopened.getPlayerState(start.campaign_id)).toEqual(ended);
      expect(http.request).toHaveBeenCalledTimes(2);
    } finally { await database.dispose(); }
  });

  it.each([
    { label: "an invalid numbered reference", legacy: false, guard: false, minutes: 30, accepted: true },
    { label: "an invalid legacy reference", legacy: true, guard: false, minutes: 30, accepted: true },
    { label: "an earlier tagged guard question", legacy: false, guard: true, minutes: 30, accepted: false },
    { label: "an elapsed event that does not match the close", legacy: false, guard: false, minutes: 20, accepted: false },
  ])("checks a completed wait with $label", async ({ legacy, guard, minutes, accepted: shouldCommit }) => {
    const database = await createSqliteSandbox();
    try {
      const sqlite = database.open();
      const blocks = [
        { kind: "narration", text: "前头排队的两人低声交谈。" },
        { kind: "dialogue", ...(guard ? { speaker: "guard" } : {}),
          text: guard ? "轮到你了，你叫什么名字？" : "你昨夜也在这里等？" },
        { kind: "dialogue", text: "我刚从东边过来。" },
        { kind: "narration", text: "你在原处等了 30 分钟，队伍缓缓往前挪。" },
      ];
      const response_point = legacy ? { type: "npc_question_pending", question_from: "last_dialogue" }
        : { type: "npc_question_pending", question_from_block: blocks.length };
      const elapsed = { type: "story_time_advanced", minutes };
      const http = { request: vi.fn(async (request: HttpRequest) => {
        const { messages } = JSON.parse(request.body!);
        const reply = messages[0].content.startsWith("【正文生成】") ? { blocks } : { events: [elapsed], response_point };
        return { status: 200, headers: {}, text: JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }],
        }) };
      }) };
      const runtime = await createGameRuntime({ sqlite, storySource, http, secrets: memorySecrets() });
      await runtime.saveModelConfig({
        provider: "openai_compatible", base_url: "https://fast-forward.example.test",
        model: "loopback-fixture", api_key: "test-only-authorized-time-key",
      });
      const intro = await runtime.createCampaign({});
      const { snapshot: start } = await submit(runtime, intro, { command_type: "confirm_intro", payload: {} });
      const accepted = await submit(runtime, start, { command_type: "fast_forward", payload: { minutes: 30 } });
      const turn = await waitTurn(runtime, start.campaign_id, accepted.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      const state = await runtime.getPlayerState(start.campaign_id);
      expect(state.response_point).toEqual({ type: "free_action" });
      const rows = await sqlite.query<{ payload: string }>(
        "SELECT payload FROM xl_events WHERE campaign_id=? ORDER BY rowid", [start.campaign_id],
      );
      expect(rows.map(row => JSON.parse(row.payload).event.change?.minutes).filter(Boolean))
        .toEqual(shouldCommit ? [elapsed.minutes] : []);
      if (shouldCommit) {
        expect(turn).toMatchObject({ phase: "committed", error: null });
        expect(state.latest_blocks.map(block => block.text)).toEqual(blocks.map(block => block.text));
        expect(http.request).toHaveBeenCalledTimes(2);
        const { messages } = JSON.parse(http.request.mock.calls[1]![0].body!);
        expect(JSON.parse(messages.find(({ role }: { role: string }) => role === "user").content))
          .toMatchObject({ fast_forward_question_option: null });
      } else {
        expect(turn).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
        expect(state.state_version).toBe(start.state_version);
      }
    } finally { await database.dispose(); }
  });

  it.each([
    { label: "an immediate guard question", lead: "守卫立刻抬起头。", claimed: 30, observed: false, minutes: 0 },
    { label: "an immediate guard request with no question mark", lead: "守卫立刻抬起头。", question: "姓名，哪里人氏。",
      claimed: 30, observed: false, minutes: 0 },
    { label: "a guard question after the stated wait", lead: "你等了 6 分钟，守卫才抬起头。", claimed: 30, observed: false, minutes: 6 },
    { label: "an extractor exceeding the time budget", lead: "你等了 6 分钟，守卫才抬起头。", claimed: 31, observed: false, minutes: null },
    { label: "an overlong interval following an observation", lead: "你瞥见守卫立刻抬起头。", claimed: 31, observed: true, minutes: null },
  ])("grounds the elapsed time at $label", async ({ lead, question = "轮到你了，叫什么名字？", claimed, observed, minutes }) => {
    const database = await createSqliteSandbox();
    try {
      const sqlite = database.open();
      const blocks = [{ kind: "narration", text: lead }, { kind: "dialogue", speaker: "guard", text: question }];
      const extraction = { events: [...(observed ? [{ type: "player_observed", fact: "守卫抬起头。" }] : []),
        { type: "story_time_advanced", minutes: claimed }],
        response_point: { type: "npc_question_pending", question_from_block: 2 } };
      const http = { request: vi.fn(async (request: HttpRequest) => {
        const { messages } = JSON.parse(request.body!);
        const reply = messages[0].content.startsWith("【正文生成】") ? { blocks } : extraction;
        return { status: 200, headers: {}, text: JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }],
        }) };
      }) };
      const runtime = await createGameRuntime({ sqlite, storySource, http, secrets: memorySecrets() });
      await runtime.saveModelConfig({
        provider: "openai_compatible", base_url: "https://fast-forward.example.test",
        model: "loopback-fixture", api_key: "test-only-authorized-time-key",
      });
      const intro = await runtime.createCampaign({});
      const { snapshot: start } = await submit(runtime, intro, { command_type: "confirm_intro", payload: {} });
      const branch = async () => {
        const [row] = await sqlite.query<{ payload: string }>(
          "SELECT payload FROM xl_branches WHERE campaign_id=? AND id=?", [start.campaign_id, start.branch_id],
        );
        return (JSON.parse(row!.payload) as { state: WorldState }).state;
      };
      const before = getStoryMoment(await branch());
      const accepted = await submit(runtime, start, { command_type: "fast_forward", payload: { minutes: 30 } });
      const turn = await waitTurn(runtime, start.campaign_id, accepted.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      if (minutes === null) {
        expect(turn).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
        expect(await runtime.getPlayerState(start.campaign_id)).toMatchObject({
          response_point: start.response_point, state_version: start.state_version,
        });
        expect(getStoryMoment(await branch())).toEqual(before);
        return;
      }
      expect(turn).toMatchObject({ phase: "committed", error: null });
      const ended = await runtime.getPlayerState(start.campaign_id);
      expect(ended.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "守卫" });
      expect(ended.latest_blocks.map(block => block.text)).toEqual([lead, question]);
      expect(compareStoryMoments(getStoryMoment(await branch()), before)).toBe(minutes);
      expect(http.request).toHaveBeenCalledTimes(2);
      const rows = await sqlite.query<{ payload: string }>(
        "SELECT payload FROM xl_events WHERE campaign_id=? ORDER BY rowid", [start.campaign_id],
      );
      expect(rows.map(row => JSON.parse(row.payload).event.change?.minutes).filter(Boolean))
        .toEqual(minutes ? [minutes] : []);
    } finally { await database.dispose(); }
  });

  it("rewrites an unauthorized player answer and uses the host’s actual stop", async () => {
    const database = await createSqliteSandbox();
    try {
      const label = "你等了 3 分钟，前头的人彼此问：「今日还开门么？」";
      const question = "该你了，你姓什么？";
      const blocks = [{ kind: "narration", text: label }, { kind: "dialogue", speaker: "guard", text: question }];
      const elapsed = { type: "story_time_advanced", minutes: 3 };
      const answered = "你报了姓名，守卫把名字写在册上。";
      const ruling = { minutes: elapsed.minutes, response_point: { type: "npc_question_pending", question }, suggested_actions: [] };
      const replies = [
        { blocks: [...blocks, { kind: "narration", text: answered }], ruling },
        { blocks, ruling },
      ];
      const http = { request: vi.fn(async () => ({ status: 200, headers: {}, text: JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(replies.shift()) } }],
      }) })) };
      const sqlite = database.open();
      const runtime = await createGameRuntime({ sqlite, storySource, http, secrets: memorySecrets() });
      await runtime.saveModelConfig({
        provider: "openai_compatible", base_url: "https://fast-forward.example.test",
        model: "loopback-fixture", api_key: "test-only-authorized-time-key",
      });
      const intro = await runtime.createCampaign({});
      const { snapshot } = await submit(runtime, intro, { command_type: "confirm_intro", payload: {} });
      const accepted = await submit(runtime, snapshot, { command_type: "fast_forward", payload: { minutes: 30 } });
      const turn = await waitTurn(runtime, intro.campaign_id, accepted.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      expect(turn).toMatchObject({ phase: "committed", error: null });
      const current = await runtime.getPlayerState(intro.campaign_id);
      expect(current.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "守卫" });
      expect(current.latest_blocks.map(block => block.text)).toEqual([label, question]);
      expect(JSON.stringify(current)).not.toContain(answered);
      expect(http.request).toHaveBeenCalledTimes(2);
      const rows = await sqlite.query<{ payload: string }>(
        "SELECT payload FROM xl_events WHERE campaign_id=? ORDER BY rowid", [intro.campaign_id]);
      expect(rows.map(row => JSON.parse(row.payload).event.change?.minutes).filter(Boolean)).toEqual([elapsed.minutes]);
    } finally { await database.dispose(); }
  });

  it.each([
    { label: "going past the user budget in one step", minutes: 30, events: [{ type: "story_time_advanced", minutes: 31 }] },
    { label: "accumulating time beyond the authorized duration", minutes: 120, events: [
      { type: "story_time_advanced", minutes: 60 }, { type: "story_time_advanced", minutes: 61 },
    ] },
    { label: "automatic sleep when only waiting was authorized", minutes: 120, events: [
      { type: "story_time_advanced", minutes: 120 }, { type: "calendar_milestone", milestone: "player_first_sleep" },
    ] },
    { label: "automatically moving the player with the clock", minutes: 45, events: [
      { type: "story_time_advanced", minutes: 30 }, { type: "scene_moved", method: "city_admitted", location: "city_street" },
    ] },
  ] satisfies { label: string; minutes: number; events: WorldEvent[] }[])("rolls back $label", async ({ minutes, events }) => {
    const database = await createSqliteSandbox();
    try {
      const sqlite = database.open();
      const runtime = await createFixtureRuntime({
        sqlite, http: offlineHttp, secrets: memorySecrets(), storySource,
        narrator: { propose: async () => narration("灯火渐暗，守卫似乎让人过去。", events) },
      }, { ...openingState(), intro_pending: false });
      const start = await runtime.createCampaign({});
      const accepted = await submit(runtime, start, { command_type: "fast_forward", payload: { minutes } });
      const turn = await waitTurn(runtime, start.campaign_id, accepted.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      expect(turn).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
      const current = await runtime.getPlayerState(start.campaign_id);
      expect(current.scene_meta).toEqual(start.scene_meta);
      expect(current.state_version).toBe(start.state_version);
      expect(await runtime.getHistory(start.campaign_id, start.branch_id)).toMatchObject({ blocks: [] });
    } finally { await database.dispose(); }
  });

  it.each([false, true])("stops at a genuine new question and rejects time beyond the requested cap after contact (%s)", async (overshoot) => {
    const database = await createSqliteSandbox();
    try {
      const opening = { ...openingState(), intro_pending: false, location: "pox_temple" as const };
      const moment = storyMoment(2, 11, 10);
      const seed = advanceStoryClock(opening, compareStoryMoments(moment, getStoryMoment(opening)));
      const question = "你为何来这里？";
      const events: WorldEvent[] = [
        { type: "story_time_advanced", minutes: 10 }, { type: "scene_contact", mode: "face_to_face" },
      ];
      if (overshoot) events.push({ type: "story_time_advanced", minutes: 21 });
      const narrator = { propose: vi.fn(async (): Promise<NarrativeProposal> => ({
        blocks: [{ kind: "dialogue", speaker: "pianpian", text: question }],
        events, response_point: { type: "npc_question_pending", question }, sources: [],
      })) };
      const runtime = await createFixtureRuntime({
        sqlite: database.open(), http: offlineHttp, secrets: memorySecrets(), storySource, narrator,
      }, seed);
      const start = await runtime.createCampaign({});
      const accepted = await submit(runtime, start, { command_type: "fast_forward", payload: { minutes: 30 } });
      const turn = await waitTurn(runtime, start.campaign_id, accepted.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      const current = await runtime.getPlayerState(start.campaign_id);
      if (overshoot) {
        expect(turn).toMatchObject({ phase: "failed", error: { code: "INVALID_PROPOSAL" } });
        expect(current.state_version).toBe(start.state_version);
      } else {
        expect(turn.phase).toBe("committed");
        expect(current.response_point).toEqual({ type: "npc_question_pending", question, asker_display_name: "未知声源" });
        expect(current.latest_blocks.at(-1)?.text).toBe(question);
        expect(current.allowed_commands).not.toContain("fast_forward");
        const cid = start.campaign_id;
        expect(await runtime.submitCommand(cid, command(current, { command_type: "fast_forward", payload: { minutes: 60 } })))
          .toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
        expect(await runtime.submitCommand(cid, command(current, { command_type: "continue_narration", payload: {} })))
          .toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
        expect(narrator.propose).toHaveBeenCalledTimes(1);
      }
    } finally { await database.dispose(); }
  });

  it("rejects prose that silently answers an NPC's new question during the wait", async () => {
    const database = await createSqliteSandbox();
    try {
      const runtime = await createFixtureRuntime({
        sqlite: database.open(), http: offlineHttp, secrets: memorySecrets(), storySource,
        narrator: { propose: async () => ({
          ...narration("", [{ type: "story_time_advanced", minutes: 10 }]),
          blocks: [
            { kind: "dialogue", speaker: "guard", text: "你要不要跟我走？" },
            { kind: "narration", text: "你点头应允。" },
          ],
        }) },
      }, { ...openingState(), intro_pending: false });
      const start = await runtime.createCampaign({});
      const accepted = await submit(runtime, start, { command_type: "fast_forward", payload: { minutes: 10 } });
      const turn = await waitTurn(runtime, start.campaign_id, accepted.turn_id!, t => t.phase === "failed" || t.phase === "committed");
      expect(turn.error?.code).toBe("INVALID_PROPOSAL");
      expect((await runtime.getPlayerState(start.campaign_id)).state_version).toBe(start.state_version);
    } finally { await database.dispose(); }
  });

  it("allows the host to set elapsed time for continuation without player actions", async () => {
    const database = await createSqliteSandbox();
    try {
      const runtime = await createFixtureRuntime({
        sqlite: database.open(), http: offlineHttp, secrets: memorySecrets(), storySource,
        narrator: { propose: async () => narration("一日过去，雨还未停。", [{ type: "time_elapsed", minutes: 1440 }]) },
      }, { ...openingState(), intro_pending: false, response_point: { type: "continue_allowed" } });
      const start = await runtime.createCampaign({});
      const accepted = await submit(runtime, start, { command_type: "continue_narration", payload: {} });
      const turn = await waitTurn(runtime, start.campaign_id, accepted.turn_id!,
        ({ phase }) => phase === "committed" || phase === "failed");
      expect(turn.phase).toBe("committed");
      expect((await runtime.getPlayerState(start.campaign_id)).scene_meta.lunar_date).toContain("十一");
    } finally { await database.dispose(); }
  });

  it.each([
    { label: "the campaign is finished", ending: { outcome: "HE", phase: "finished" } },
  ] satisfies { label: string; ending: Partial<ReturnType<typeof endingFor>> }[])("rejects a direct request when $label", async ({ ending }) => {
    const database = await createSqliteSandbox();
    try {
      const initial = { ...openingState(), intro_pending: false };
      const narrator = { propose: vi.fn(async () => narration("窗外的风停了。", [])) };
      const runtime = await createFixtureRuntime({
        sqlite: database.open(), http: offlineHttp, secrets: memorySecrets(), storySource, narrator,
      }, { ...initial, ending: { ...endingFor(initial), ...ending } });
      const start = await runtime.createCampaign({});
      expect(start.allowed_commands).not.toContain("fast_forward");
      const called = await runtime.submitCommand(start.campaign_id,
        command(start, { command_type: "fast_forward", payload: { minutes: 30 } }));
      expect(called).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
      expect(await runtime.getPlayerState(start.campaign_id)).toEqual(start);
      expect(narrator.propose).not.toHaveBeenCalled();
    } finally { await database.dispose(); }
  });
});
