import { z } from "zod";
import { SceneMetaSchema, VisibilitySchema } from "./public.js";

// Qing civil calendar for 順治六年. Use recorded month starts, not the host ICU calendar.
// https://ytliu0.github.io/ChineseCalendar/QingSouthernMingZheng_calendars_chinese.html
export const STORY_MONTH_LENGTHS = [30, 30, 29, 30, 30, 29, 30, 29, 29, 30, 29, 30] as const;
export const StoryDateSchema = z.strictObject({
  year: z.literal(1649), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(30),
}).refine(({ month, day }) => day <= (STORY_MONTH_LENGTHS[month - 1] ?? 0), "Invalid lunar day");
export const StoryMomentSchema = z.strictObject({
  date: StoryDateSchema, minute_of_day: z.number().int().min(0).max(1439),
});

export const LocationSchema = z.enum([
  "yongding_gate", "road", "reception_shelter", "observation_ward", "pox_temple",
  "pox_temple_laundry", "huode_temple", "lumberyard", "city_street", "clothing_shop", "theater",
  "prince_residence", "prince_residence_doorway", "prince_residence_grooming",
  "courtyard", "courtyard_outer_wall", "outside_beijing",
  "qianhai_shore", "qianhai_banquet",
]);

export const CalendarMilestoneSchema = z.enum([
  "player_first_sleep", "observation_inspected", "gu_fu_arranged", "pianpian_old_clothes_obtained",
  "laolintou_gate_dispute", "laolintou_huode_stay", "huode_rite", "laolintou_met_pianpian",
  "residence_admitted_in_disguise", "pianpian_plan_paused", "pianpian_plan_resumed",
  "pianpian_cost_taken", "flower_festival_grooming", "flower_festival_feast", "pianpian_danced",
  "pianpian_summons_sent", "pianpian_summons_attended", "pianpian_original_action_completed",
  "pianpian_illness_reported", "pianpian_initial_exam", "pianpian_courtyard_moved",
  "laolintou_received_funds", "laolintou_departed", "laolintou_notified_of_move",
  "doduo_onset", "physician_reassigned", "report_sent", "report_received", "return_order_sent",
  "return_order_received", "supplement_sent", "supplement_received", "inquiry_order_sent", "inquiry_order_received",
  "courtyard_notified", "courtyard_handover", "courtyard_rules_enforced",
  "chunxing_questioned", "chunxing_statement", "statement_received", "pianpian_questioned",
  "courtyard_guard_tightened", "courtyard_crack_blocked", "doduo_illness_death",
  "death_report_received", "dorgon_mourning_arrival", "investigation_reported",
]);

const EntryMethodSchema = z.enum(["city_admitted", "observation_transfer", "sick_entry", "recovered_entry"]);
export const SceneMethodSchema = z.enum([
  ...EntryMethodSchema.options, "travel", "shelter_transfer", "residence_authorized", "residence_disguise",
  "courtyard_authorized", "city_departure",
]);
export const HolderSchema = z.enum(["pianpian", "chunxing", "laolintou", "player"]);
export const SachetIntentSchema = z.enum(["retain", "hold", "return_to_pianpian", "deliver_to_player", "deliver_if_lost"]);

const InquiryWitnessSchema = z.enum(["chunxing", "physician", "steward", "summons_attendant"]);
const InquiryFactSchema = z.string().trim().min(1).max(1000);
const VerifiedAccountSchema = z.strictObject({ witness: InquiryWitnessSchema, fact: InquiryFactSchema });
const InquiryBasisSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("original") }),
  z.strictObject({ kind: z.literal("corroborated"), accounts: z.tuple([VerifiedAccountSchema, VerifiedAccountSchema]) }),
]);
const VerifiedInquirySchema = z.strictObject({
  verified_at: StoryMomentSchema,
  basis: InquiryBasisSchema,
  original_records: z.strictObject({
    summons_attended: StoryMomentSchema, illness_reported: StoryMomentSchema, courtyard_moved: StoryMomentSchema,
  }).optional(),
  statement: InquiryFactSchema.optional(),
});
const WardInspectionResultSchema = z.enum(["fever_only", "rash", "recovered"]);
export const CalendarStateSchema = z.strictObject({
  clock: StoryMomentSchema,
  milestones: z.record(CalendarMilestoneSchema, StoryMomentSchema),
  // Absent on legacy inspections, null when the patient has already left this stay.
  inspection_result: WardInspectionResultSchema.nullable().optional(),
  wall: z.strictObject({
    site: z.enum(["main_residence", "courtyard", "blocked_courtyard"]),
    discovered_at: StoryMomentSchema.nullable(),
    discovered_place: z.enum(["west_wall_south", "separate_courtyard_wall"]).optional(),
    opened_at: StoryMomentSchema.optional(),
  }),
  first_entry: z.strictObject({ occurred_at: StoryMomentSchema, method: EntryMethodSchema }).nullable(),
  disguised_residence_visit: z.boolean(),
  recognized_pianpian: z.boolean().optional(),
  inquiry: VerifiedInquirySchema.optional(),
  sachet: z.strictObject({ held_by: HolderSchema, intent: SachetIntentSchema, last_handoff: StoryMomentSchema.nullable() }),
});

const MilestoneEventSchema = z.strictObject({
  type: z.literal("calendar_milestone"), milestone: CalendarMilestoneSchema,
  occurred_at: StoryMomentSchema.optional(), basis: z.literal("independent_onset").optional(),
  inspection_result: WardInspectionResultSchema.optional(),
  statement: InquiryFactSchema.optional(),
});
const InquiryVerifiedSchema = z.strictObject({ type: z.literal("inquiry_verified"), basis: InquiryBasisSchema });
const StoryTimeAdvancedSchema = z.strictObject({
  type: z.literal("story_time_advanced"), minutes: z.number().int().positive().max(10_080),
});
const SceneMovedSchema = z.strictObject({
  type: z.literal("scene_moved"), location: LocationSchema, method: SceneMethodSchema,
  location_label: SceneMetaSchema.shape.location_label.optional(),
  mansion_side: z.enum(["inside", "outside"]).optional(),
});
const SceneContactSchema = z.strictObject({
  type: z.literal("scene_contact"), mode: VisibilitySchema, identified: z.boolean().optional(),
});
const WallDiscoveredSchema = z.strictObject({
  type: z.literal("wall_discovered"), place: CalendarStateSchema.shape.wall.shape.discovered_place,
});
const SachetTransferSchema = z.strictObject({
  type: z.literal("sachet_transfer"), from: HolderSchema, to: HolderSchema, intent: SachetIntentSchema,
  via: z.enum(["in_person", "wall_crack"]).optional(),
});
export const CalendarEventSchemas = [
  MilestoneEventSchema, InquiryVerifiedSchema, StoryTimeAdvancedSchema, SceneMovedSchema, SceneContactSchema,
  WallDiscoveredSchema, SachetTransferSchema,
] as const;
export const CalendarEventSchema = z.discriminatedUnion("type", CalendarEventSchemas);

export type StoryDate = z.infer<typeof StoryDateSchema>;
export type StoryMoment = z.infer<typeof StoryMomentSchema>;
export type CalendarMilestone = z.infer<typeof CalendarMilestoneSchema>;
export type CalendarState = z.infer<typeof CalendarStateSchema>;
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;
export type StoryLocation = z.infer<typeof LocationSchema>;
