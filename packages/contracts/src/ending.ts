import { z } from "zod";

const evidence = z.string().trim().min(1).max(1000);
const health = z.enum(["no_symptoms","ill_at_risk","care_secured","risk_resolved","dead"]);
const duoduo = z.enum(["unknown","alive_confirmed","illness","by_zhiyou","other_death"]);
const via = z.enum(["gate","boat","other"]);
const departureCareWindow = z.enum(["awaiting_settlement","open","spent"]);
export const EndingOutcomeSchema = z.enum(["BE","NE","HE","PE","UNNAMED","OTHER"]);
export const EndingPhaseSchema = z.enum(["playing","announced","reconciliation","afterword","finished"]);
export const EndingStateSchema = z.strictObject({
  health, left_estate:z.boolean(), departed_via:via.nullable(), fate_due_at_departure:z.boolean().optional(),
  care_received:z.literal(true).optional(), departure_care_window:departureCareWindow.optional(),
  together:z.boolean(), zhiyou_alive:z.boolean(),
  duoduo, duoduo_news_known:z.boolean(), closure_ready:z.boolean(), safe_reunion:z.boolean(),
  reconciliation:z.enum(["unspoken","in_progress","spoken"]), reconciliation_notes:z.array(evidence).max(1000),
  outcome:EndingOutcomeSchema.nullable(), phase:EndingPhaseSchema,
});
export const endingEvents = [
  z.strictObject({type:z.literal("pianpian_cared_for"),evidence}),
  z.strictObject({type:z.literal("pianpian_settled_after_departure"),evidence}),
  z.strictObject({type:z.literal("departure_care_window"),status:departureCareWindow}),
  z.strictObject({type:z.literal("pianpian_health_observed"),health:z.enum(["ill_at_risk","care_secured","risk_resolved","dead"]),
    death_cause:z.enum(["illness","other"]).optional(),evidence}),
  z.strictObject({type:z.literal("pianpian_left_estate"),together:z.boolean().optional(),passage_fact:z.string().min(1).max(4096).optional(),evidence}),
  z.strictObject({type:z.literal("pianpian_departed"),via,together:z.boolean(),evidence}),
  z.strictObject({type:z.literal("zhiyou_died"),evidence}),
  z.strictObject({type:z.literal("duoduo_outcome_known"),outcome:z.enum(["alive_confirmed","illness","by_zhiyou","other_death"]),evidence}),
  z.strictObject({type:z.literal("ending_opportunity"),safe_reunion:z.boolean(),evidence}),
  z.strictObject({type:z.literal("reconciliation_spoken"),note:evidence,settled:z.boolean()}),
  z.strictObject({type:z.literal("fate_resolved"),survived:z.boolean()}),
  z.strictObject({type:z.literal("ending_announced"),outcome:EndingOutcomeSchema}),
  z.strictObject({type:z.literal("ending_phase_changed"),phase:EndingPhaseSchema}),
] as const;
export const FateRecordSchema = z.strictObject({
  decision_id:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), self_roll:z.boolean(),
  rule_ref:z.literal("00§2.5"),
  raw_roll:z.number().int().min(1).max(20).nullable(), source:z.enum(["gm","player"]).nullable(),
}).refine(row => (row.raw_roll === null) === (row.source === null), "Fate record is incomplete");
export type FateRecord = z.infer<typeof FateRecordSchema>;
export type EndingState = z.infer<typeof EndingStateSchema>;
export type EndingOutcome = z.infer<typeof EndingOutcomeSchema>;
export type EndingEvent = z.infer<(typeof endingEvents)[number]>;
