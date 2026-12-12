import { z } from "zod";

const beat = z.enum([
  "cart_seen", "prop_received", "stores_seen", "plan_completed", "guard_recognized",
  "plan_exposed", "plan_blocked", "joint_deaths", "gate_question", "gate_cleared",
]);

export const BanquetWineEventSchema = z.strictObject({
  type: z.literal("banquet_wine"),
  beat,
  evidence: z.string().trim().min(1).max(320).optional(),
});
export type BanquetWineEvent = z.infer<typeof BanquetWineEventSchema>;
export const BanquetWineStateSchema = z.record(beat, z.literal(true));
