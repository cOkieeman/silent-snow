import { readFile, stat } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { preProcessFile } from "typescript";
import { describe, expect, it } from "vitest";

import {
  PlayerSnapshotSchema,
  PendingDecisionSchema,
  PresentationCueSchema,
  PublicModelConfigSchema,
  STORY_VERSION,
  StoryBlockSchema,
  StreamEventSchema,
  TurnDetailSchema,
} from "@xueluo/contracts";

const block = {
  block_id: "block-1",
  turn_id: "turn-1",
  candidate_id: "candidate-1",
  seq: 0,
  kind: "narration",
  text: "他听见门边有人开口。",
};

const cue = {
  cue_id: "cue-1",
  campaign_id: "campaign-1",
  branch_id: "branch-1",
  turn_id: "turn-1",
  state_version: 1,
  anchor_block_id: "block-1",
  channel: "character_stage",
  action: "show",
  asset_id: "char_pianpian_exp_01",
  visibility_mode: "face_to_face",
  timing: "on_block_visible",
  once_per_campaign: false,
  media_meta: { width: 967, height: 2160, orientation: "portrait" },
};

const snapshot = {
  campaign_id: "campaign-1",
  title: "雪落无声",
  story_version: STORY_VERSION,
  active_branch_id: "branch-1",
  branch_id: "branch-1",
  session_revision: 2,
  state_version: 1,
  turn_id: "turn-1",
  turn_phase: "committed",
  scene_meta: { lunar_date: "二月十一", time_of_day: "傍晚", location_label: "城内" },
  response_point: { type: "free_action" },
  intro_pending: false,
  specialty: null,
  pending_decision: null,
  allowed_commands: ["player_action"],
  latest_blocks: [block],
  cues: [cue],
  stage: { background_asset_id: "bg_courtyard_interior_quiet", character_asset_id: "char_pianpian_exp_01", visibility_mode: "face_to_face" },
  seen_cg_asset_ids: [],
  event_cursor: 1,
};

const privateMarkers = [
  "narrator_notes",
  "reflection",
  "future_events",
  "cg_conditions",
  "api_key",
  "original_text",
  "banquet_scene",
  "banquet_check",
  "banquet_wine",
  "departure_care_window",
  "host",
  "ruling",
  "host_recorded",
  "earlier_contact",
  "supplement_stage",
  "request_fate",
  "fate_survived",
  "authored_passage",
  "ice_rescue",
  "gate_wine",
  "onset_day",
  "closed_day", "sachet_received",
  "active_packs",
  "omitted_packs",
  "recalled_packs",
  "static_core_characters",
];

const contractsRoot = fileURLToPath(new URL("../../packages/contracts/", import.meta.url));

async function sourceFile(from: string, specifier: string): Promise<string> {
  const path = resolve(dirname(from), specifier);
  const possibilities = [path, path.replace(/\.js$/u, ".ts"), path + ".ts", resolve(path, "index.ts")];
  for (const candidate of new Set(possibilities)) {
    if ((await stat(candidate).catch(() => null))?.isFile()) {
      return candidate;
    }
  }
  throw new Error(`Could not resolve ${specifier} from ${from}`);
}

describe("R02 public contract isolation", () => {
  it("only accepts unique player map asset IDs, including snapshots predating maps", () => {
    const maps = ["map_mansion_courtyard", "map_mansion_perimeter"];
    for (const ids of [undefined, [], maps.slice(0, 1), maps.slice(1), maps]) {
      expect(PlayerSnapshotSchema.safeParse({ ...snapshot, unlocked_map_asset_ids: ids }).success).toBe(true);
    }
    for (const ids of [[maps[0], maps[0]], ["王府图/主持用/豫王府平面图_主持全图.png"], ["map_mansion_full"],
      [{ asset_id: maps[1], unlocked_when: "private" }]]) {
      expect(PlayerSnapshotSchema.safeParse({ ...snapshot, unlocked_map_asset_ids: ids }).success).toBe(false);
    }
  });
  it("requires a stage and exposure list and rejects non-visible faces and unregistered asset IDs", () => {
    expect(PlayerSnapshotSchema.safeParse({ ...snapshot, stage: undefined }).success).toBe(false);
    expect(PlayerSnapshotSchema.safeParse({ ...snapshot, seen_cg_asset_ids: undefined }).success).toBe(false);
    for (const visibility_mode of ["offstage", "behind_wall", "unknown_voice"]) {
      expect(PlayerSnapshotSchema.safeParse({ ...snapshot, stage: { ...snapshot.stage, visibility_mode } }).success).toBe(false);
    }
    const all = Array.from({ length: 15 }, (_, i) => "cg_" + String(i + 1).padStart(2, "0"));
    expect(PlayerSnapshotSchema.safeParse({ ...snapshot, seen_cg_asset_ids: all }).success).toBe(true);
    for (const ids of [["cg_16"], ["cg_00"], ["images/cg_06"], ["cg_06", "cg_06"]]) {
      expect(PlayerSnapshotSchema.safeParse({ ...snapshot, seen_cg_asset_ids: ids }).success).toBe(false);
    }
    for (const stage of [{ ...snapshot.stage, background_asset_id: "bg_future_location" },
      { ...snapshot.stage, character_asset_id: "char_pianpian_exp_99" }]) {
      expect(PlayerSnapshotSchema.safeParse({ ...snapshot, stage }).success).toBe(false);
    }
  });
  it.each(privateMarkers)("rejects private field %s even deep inside a public snapshot", (field) => {
    expect(PlayerSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(PlayerSnapshotSchema.safeParse({ ...snapshot, [field]: "PRIVATE_SENTINEL" }).success).toBe(false);
    expect(PlayerSnapshotSchema.safeParse({
      ...snapshot,
      latest_blocks: [{ ...block, [field]: { text: "PRIVATE_SENTINEL" } }],
    }).success).toBe(false);
    expect(PlayerSnapshotSchema.safeParse({
      ...snapshot,
      cues: [{ ...cue, media_meta: { ...cue.media_meta, [field]: "PRIVATE_SENTINEL" } }],
    }).success).toBe(false);
  });

  it("only exposes an announced outcome and its player-facing phase", () => {
    const ending = { outcome: "HE", phase: "reconciliation" };
    expect(PlayerSnapshotSchema.safeParse({ ...snapshot, ending }).success).toBe(true);
    for (const extra of [{ phase: "playing" }, { reconciliation_notes: ["私记"] }, { duoduo_news_known: true },
      { care_received: true }, { departure_care_window: "open" }]) {
      expect(PlayerSnapshotSchema.safeParse({ ...snapshot, ending: { ...ending, ...extra } }).success).toBe(false);
    }
  });

  it("rejects private marker fields on notification, candidate preview, and model config returns", () => {
    const notification = {
      cursor: 1, campaign_id: "campaign-1", branch_id: "branch-1", turn_id: "turn-1",
      state_version: 1, session_revision: 2, type: "turn_committed", phase: "committed",
    };
    const detail = {
      campaign_id: "campaign-1", branch_id: "branch-1", turn_id: "turn-1",
      phase: "committed", job_status: "succeeded", decision: null,
      candidates: [{ candidate_id: "candidate-1", adopted: true, blocks: [block] }],
      response_point: { type: "free_action" }, error: null,
    };
    const config = {
      provider: "openai_compatible", base_url: "https://example.com/v1", model: "test-model",
      has_api_key: true,
    };
    expect(StreamEventSchema.safeParse(notification).success).toBe(true);
    expect(StreamEventSchema.safeParse({ ...notification, proposal: { reflection: "secret" } }).success).toBe(false);
    expect(TurnDetailSchema.safeParse(detail).success).toBe(true);
    expect(TurnDetailSchema.safeParse({
      ...detail, candidates: [{ ...detail.candidates[0], events: [{ fact: "PRIVATE_SENTINEL" }] }],
    }).success).toBe(false);
    expect(PublicModelConfigSchema.safeParse(config).success).toBe(true);
    expect(PublicModelConfigSchema.safeParse({ ...config, api_key: "never-return" }).success).toBe(false);
  });

  it("requires unknown speakers to be anonymous and prevents rendering markup in story text", () => {
    const unknown = { ...block, kind: "dialogue", speaker: { identity_confirmed: false, display_name: "未知声源" } };
    expect(StoryBlockSchema.safeParse(unknown).success).toBe(true);
    expect(StoryBlockSchema.safeParse({ ...unknown, speaker: { ...unknown.speaker, display_name: "林翩翩" } }).success).toBe(false);
    expect(StoryBlockSchema.safeParse({ ...unknown, speaker: { ...unknown.speaker, speaker_id: "pianpian" } }).success).toBe(false);
    expect(StoryBlockSchema.safeParse({ ...block, text: "<b>主持私记</b>" }).success).toBe(false);
  });

  it("rejects an unseen face cue, an early or labelled CG, and an undisclosed tutorial roll", () => {
    expect(PresentationCueSchema.safeParse(cue).success).toBe(true);
    for (const visibility_mode of ["behind_wall", "offstage", "unknown_voice"]) {
      expect(PresentationCueSchema.safeParse({ ...cue, visibility_mode }).success).toBe(false);
    }
    const cg = {
      ...cue, channel: "cg", asset_id: "cg_06", once_per_campaign: true,
      timing: "on_turn_end", media_meta: { ...cue.media_meta, label_hidden: true },
    };
    expect(PresentationCueSchema.safeParse(cg).success).toBe(true);
    for (const [asset_id, visibility_mode] of [["cg_13", "behind_wall"], ["cg_13", "unknown_voice"], ["cg_14", "face_to_face"], ["cg_15", "face_to_face"],
      ["cg_08", "behind_wall"], ["cg_08", "unknown_voice"], ["cg_11", "offstage"], ["cg_12", "offstage"]]) {
      const visible = { ...cg, asset_id, visibility_mode };
      expect(PresentationCueSchema.safeParse(visible).success).toBe(true);
      expect(PlayerSnapshotSchema.safeParse({ ...snapshot, cues: [visible] }).success).toBe(true);
      for (const key of ["observed", "view", "evidence", "cg_conditions", "ice_rescue"]) {
        expect(PlayerSnapshotSchema.safeParse({ ...snapshot, cues: [{ ...visible, [key]: "private" }] }).success).toBe(false);
      }
    }
    for (const [asset_id, visibility_mode] of [["cg_13", "offstage"], ["cg_14", "behind_wall"], ["cg_15", "unknown_voice"],
      ["cg_08", "offstage"], ["cg_09", "behind_wall"], ["cg_10", "offstage"], ["cg_11", "unknown_voice"], ["cg_12", "behind_wall"]])
      expect(PresentationCueSchema.safeParse({ ...cg, asset_id, visibility_mode }).success).toBe(false);
    expect(PresentationCueSchema.safeParse({ ...cg, timing: "on_block_visible" }).success).toBe(false);
    expect(PresentationCueSchema.safeParse({ ...cg, media_meta: { ...cg.media_meta, label_hidden: false } }).success).toBe(false);

    const locked = {
      decision_id: "decision-1", turn_id: "turn-1", status: "rolled_locked", action_summary: "偷听",
      difficulty_dc: 10, specialty_key: "cunning", bonus: 2, success_stakes: "听清", failure_stakes: "只闻片语",
      allow_gm_roll: true, allow_player_self_roll: true, rule_ref: "00§5.1", roll_source: "tutorial_scripted",
      raw_roll: 14, total: 16, succeeded: true, source_disclosure: "本次演示使用原作预设的成功结果。",
    };
    expect(PendingDecisionSchema.safeParse(locked).success).toBe(true);
    expect(PendingDecisionSchema.safeParse({ ...locked, source_disclosure: undefined }).success).toBe(false);
    expect(PendingDecisionSchema.safeParse({ ...locked, raw_roll: 13, total: 15 }).success).toBe(false);
    expect(PendingDecisionSchema.safeParse({ ...locked, status: "proposed" }).success).toBe(false);
  });

  it("keeps private dependencies outside the public and public-fixtures entry points", async () => {
    const manifest = JSON.parse(await readFile(resolve(contractsRoot, "package.json"), "utf8")) as {
      exports: Record<string, string>;
    };
    const toVisit = [".", "./public", "./fixtures"].map((entry) => {
      expect(manifest.exports[entry], entry).toEqual(expect.any(String));
      return resolve(contractsRoot, manifest.exports[entry]!);
    });
    const visited = new Set<string>();
    while (toVisit.length > 0) {
      const path = toVisit.pop()!;
      if (visited.has(path)) {
        continue;
      }
      visited.add(path);
      const insideContracts = relative(contractsRoot, path).split(sep).join("/");
      expect(insideContracts).not.toMatch(/^\.\.|(?:^|\/)internal(?:\/|\.)|02_原作文本/u);
      const raw = await readFile(path, "utf8");
      const imports = preProcessFile(raw, true, true).importedFiles;
      for (const { fileName } of imports) {
        if (fileName.startsWith(".")) {
          toVisit.push(await sourceFile(path, fileName));
        } else {
          expect(fileName).toBe("zod");
        }
      }
    }
  });
});
