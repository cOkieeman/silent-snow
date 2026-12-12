import { z } from "zod";

const approach = z.enum(["quiet", "direct"]);
export const BanquetCheckSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("ice_entry") }),
  z.strictObject({ kind: z.literal("confrontation"), approach, intent: z.enum(["fatal", "other"]) }),
  z.strictObject({ kind: z.literal("street_exit") }),
]);
export const BanquetSceneSchema = z.strictObject({
  opportunity: z.enum(["open", "spent"]).optional(),
  entry: z.enum(["street", "arranged", "ice", "fell_in"]).optional(),
  confrontation: z.strictObject({ approach, succeeded: z.boolean() }).optional(),
  exit: z.strictObject({ route: z.enum(["ice", "street"]), succeeded: z.boolean() }).optional(),
});
export const banquetSceneEvents = [
  z.strictObject({ type: z.literal("banquet_opening_offered") }),
  z.strictObject({ type: z.literal("banquet_opening_declined") }),
  z.strictObject({ type: z.literal("banquet_entered"), arrangement_fact: z.string().min(1).max(4096).optional(),
    evidence: z.string().trim().min(4).max(240).optional() }),
  z.strictObject({ type: z.literal("banquet_ice_exit") }),
  z.strictObject({ type: z.literal("banquet_check_resolved"), check: BanquetCheckSchema, succeeded: z.boolean() }),
] as const;
export type BanquetCheck = z.infer<typeof BanquetCheckSchema>;
export type BanquetSceneEvent = z.infer<(typeof banquetSceneEvents)[number]>;
