import { ZodIssueCode, type ZodIssue } from "zod";

// Zod record keys and unrecognized keys can be arbitrary model or player text.
// Only field names declared by the engine may appear in a diagnostic path.
const fields = new Set(`
closed_day id episode_recap episode_recaps reflection_notes from_turn to_turn zhiyou_only anchors active_stage sleep authorization_quote at_date question_from_block key_items arsenic fan returned status exchanges key_item held_by sachet intent via
  ruling earlier_contact supplement_stage notes memories shared npc relationship items_received items_given maps request_fate gate_wine onset_day ice_rescue authored_passage
  dispatches appointments stage proposer place summary at
  host fate_requested fate_survived inspection_result suggested_actions
  blocks block_id turn_id candidate_id seq kind text speaker display_name speaker_id identity_confirmed
  events type minutes fact npc source observation item action specialty response_point question decision_id
  presentation expression observed evidence decision action_summary difficulty_dc specialty_key success_stakes failure_stakes sources
  milestone occurred_at basis accounts witness statement date year month day minute_of_day location method mode from to intent
  health via together outcome safe_reunion note settled survived phase
  campaign_id branch_id generation_attempt_id state_version session_revision operation_id story_version history state
  command command_type payload player_specialty raw_roll total bonus fate fact_edit original replacement
  scene scene_meta lunar_date time_of_day location_label visibility identity_known intro_pending gate_queue gate_tutorial_used
  elapsed_minutes relationships facts knowledge reflection inventory cg06_doorway calendar ending clock milestones wall site
  first_entry disguised_residence_visit recognized_pianpian inquiry verified_at original_records summons_attended illness_reported
  courtyard_moved sachet held_by last_handoff left_estate departed_via fate_due_at_departure zhiyou_alive duoduo duoduo_news_known
  closure_ready reconciliation reconciliation_notes
  asker_display_name until waited_minutes identified shared_knowledge publicly_known previously_disclosed
  choices candidates finish_reason finishReason message content parts thought stop_reason
  usage usageMetadata prompt_tokens prompt_tokens_details completion_tokens input_tokens cached_tokens output_tokens
  candidatesTokenCount cachedContentTokenCount promptTokenCount
  cache_read_input_tokens cache_creation_input_tokens max_completion_tokens max_tokens
`.trim().split(/\s+/));
const issueCodes = new Set<string>(Object.values(ZodIssueCode));

export function summarizeZodIssues(issues: readonly ZodIssue[]): string {
  const summaries = new Set<string>();
  function add(issue: ZodIssue) {
    if (summaries.size >= 5) return;
    let path = "$";
    for (const key of issue.path.slice(0, 8)) {
      if (typeof key === "number") path += Number.isSafeInteger(key) && key >= 0 && key <= 999999 ? "[" + key + "]" : "[*]";
      else path += fields.has(key) ? "." + key : ".[field]";
    }
    const code = issueCodes.has(issue.code) ? issue.code : "validation";
    summaries.add(path + "=" + code);
  }
  for (const issue of issues.slice(0, 5)) add(issue);
  // A union's top-level error can otherwise conceal the field that failed inside a variant.
  for (const issue of issues.slice(0, 5)) {
    if (issue.code === "invalid_union") for (const variant of issue.unionErrors.slice(0, 3)) {
      for (const nested of variant.issues.slice(0, 3)) add(nested);
    }
  }
  return [...summaries].join(", ") || "$=validation";
}

export async function sourceFingerprint(ref: string): Promise<string> {
  const shape = /^\d{1,2}[§#]\d/u.test(ref) ? "numbered" : /^(?:R[1-4]|CG\d\d)$/iu.test(ref) ? "named_id"
    : ref.includes("#") ? "qualified" : "other";
  const summary = "shape=" + shape + " length=" + ref.length;
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(ref));
    const fingerprint = Array.from(new Uint8Array(digest, 0, 8), byte => byte.toString(16).padStart(2, "0")).join("");
    return summary + " sha256=" + fingerprint;
  } catch {
    return summary;
  }
}
