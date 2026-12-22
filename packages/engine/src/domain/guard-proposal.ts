import type { NarrativeProposal } from "@xueluo/contracts/internal";
import { blockRule, outputRule } from "./content-guard.js";
import { InvalidProposal, suggestionText } from "./narrative.js";

export class ContentRejection extends InvalidProposal {}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function suggestionHit(item: unknown) {
  const text = suggestionText(item);
  return text ? outputRule(text) : undefined;
}

// Inspect textual values one at a time. Some legacy events become private
// notes verbatim, including structured testimony and messages. Do not join
// values, interpret IDs, or walk the parent state or the prompt.
export function fieldRule(value: unknown) {
  const pending: unknown[] = [value];
  while (pending.length) {
    const field = pending.pop();
    if (typeof field === "string") {
      const rule = outputRule(field);
      if (rule) return rule;
    } else if (field && typeof field === "object") {
      for (const nested of Object.values(field)) pending.push(nested);
    }
  }
}

// Only inspect the new draft and changes. Never traverse state, references,
// the user's action, or an entire serialized reply as one paragraph.
export function proposalRule(value: unknown): string | undefined {
  const draft = object(value);
  if (Array.isArray(draft.blocks)) {
    // A malformed neighbour breaks the paragraph, never the entire check.
    const rule = blockRule(draft.blocks.map(b => typeof b?.text === "string" && typeof b.kind === "string"
      ? b : { kind: "", text: "" }));
    if (rule) return rule;
  }
  const { suggested_actions: _suggestions, presentation: _cues, ...change } = object(draft.ruling);
  return fieldRule([change, draft.events, draft.decision, draft.response_point]);
}

export function suggestionRule(value: unknown) {
  const record = object(value);
  for (const list of [record.suggested_actions, object(record.ruling).suggested_actions]) {
    for (const item of Array.isArray(list) ? list : [list]) {
      const rule = suggestionHit(item);
      if (rule) return rule;
    }
  }
}

export function guardProposal(proposal: NarrativeProposal): NarrativeProposal {
  const rule = proposalRule(proposal);
  if (rule) throw new ContentRejection(rule);
  const actions = proposal.suggested_actions;
  return Array.isArray(actions) && suggestionRule(proposal)
    ? { ...proposal, suggested_actions: actions.filter(item => !suggestionHit(item)) } : proposal;
}
