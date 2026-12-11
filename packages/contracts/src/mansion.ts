import { z } from "zod";
import { StoryMomentSchema } from "./calendar.js";

const note = z.string().trim().min(1).max(1000);
const scene = z.enum(["dance", "chess"]);
const beat = z.enum(["exchange", "reflection_completed", "guard_approaches"]);
const participant = z.enum(["laolintou", "zhiyou"]);
const message = z.enum(["entrusted", "missed", "intermediary", "delivered"]);
const chaseKind = z.enum(["private_meeting", "assassination", "banquet_wine"]);
const report = { participant, word: note, address: note.optional() };

// Optional on old branches. Only established events add entries to this private history.
export const MansionStateSchema = z.strictObject({
  front_courtyard_seen: z.literal(true).optional(),
  doorway_side: z.enum(["inside", "outside"]).optional(),
  day_visits: z.array(z.strictObject({ scene, at: StoryMomentSchema })).max(2).optional(),
  current_visit: scene.optional(),
  private_talk: z.array(z.strictObject({ beat, summary: note, at: StoryMomentSchema })).optional(),
  current_talk_start: z.number().int().nonnegative().optional(),
  guards_returned_at: StoryMomentSchema.optional(),
  gate_reports: z.array(z.strictObject({ ...report, at: StoryMomentSchema })).optional(),
  messages: z.array(z.strictObject({ outcome: message, word: note, at: StoryMomentSchema, report_index: z.number().int().nonnegative() })).optional(),
  chase: z.strictObject({
    kind: chaseKind, rounds: z.number().int().min(0).max(3),
    status: z.enum(["active", "escaped", "caught"]),
  }).optional(),
});

export const mansionEvents = [
  z.strictObject({ type: z.literal("mansion_front_entered") }),
  z.strictObject({ type: z.literal("wall_opened") }),
  z.strictObject({ type: z.literal("mansion_day_visit"), scene }),
  z.strictObject({ type: z.literal("mansion_guards_returned") }),
  z.strictObject({ type: z.literal("mansion_private_talk"), beat, summary: note }),
  z.strictObject({ type: z.literal("mansion_gate_report"), ...report }),
  z.strictObject({ type: z.literal("mansion_message"), outcome: message, word: note }),
  z.strictObject({ type: z.literal("mansion_chase_started"), kind: z.enum(["private_meeting", "assassination"]) }),
  z.strictObject({ type: z.literal("mansion_chase_step"), via: z.enum(["roll", "plan"]), success: z.boolean() }),
] as const;
export type MansionState = z.infer<typeof MansionStateSchema>;
export type MansionEvent = z.infer<(typeof mansionEvents)[number]>;
