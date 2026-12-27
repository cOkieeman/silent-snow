import type { Narrator } from "@xueluo/contracts/internal";
import { ModelError } from "../providers/index.js";

// One budget spans context, writing, extraction and every transport fallback.
// The last minute is for completing work in progress, not starting another draft.
const retryWindowMs = 180_000;
const generationLimitMs = 240_000;
type Stage = "context" | "writing" | "extracting" | "validating" | "repairing" | "commit" | "done";
type Failure = "timeout" | "http" | "network" | "empty" | "truncated" | "format"
  | "context" | "validation" | "storage" | "cancelled" | "unknown";
type Step = { stage: Stage; at_ms: number; model?: "astra" | "glm" | "flash" | "other"; http_status?: number };
export interface AttemptDiagnostics {
  started_at: string;
  finished_at?: string;
  elapsed_ms: number;
  stage: Stage;
  failure?: Failure;
  writer_requests: number;
  extractor_requests: number;
  used_fallback: boolean;
  http_status?: number;
  steps: Step[];
}
export interface TimedNarrator {
  propose(...args: [...Parameters<Narrator["propose"]>, run?: GenerationRun]): ReturnType<Narrator["propose"]>;
}

export class TurnTimeout extends ModelError {
  constructor() { super("GENERATION_FAILED", "turn time budget exhausted"); }
}

export function failureCategory(error: unknown, storage: boolean, invalid: boolean): Failure {
  if (storage) return "storage";
  if (error instanceof TurnTimeout) return "timeout";
  // Classify only engine-owned errors. Never save exception text, URLs, user
  // model names, raw prompts, hidden events or model output in this record.
  if (error instanceof ModelError) {
    const reason = error.internalReason ?? "";
    if (reason.includes("timed out")) return "timeout";
    if (reason.includes("HTTP status=")) return "http";
    if (reason.includes("no answer text")) return "empty";
    if (/=length|=MAX_TOKENS|=max_tokens/.test(reason)) return "truncated";
    if (/context|prompt exceeds/i.test(reason)) return "context";
    if (error.code === "MODEL_NETWORK_ERROR") return "network";
    if (/schema|envelope|JSON|format/i.test(reason)) return "format";
  }
  return invalid ? "validation" : "unknown";
}

export class GenerationRun {
  private readonly start = Date.now();
  private readonly monotonic = performance.now();
  private readonly data: AttemptDiagnostics = {
    started_at: new Date(this.start).toISOString(), elapsed_ms: 0, stage: "context",
    writer_requests: 0, extractor_requests: 0, used_fallback: false, steps: [{ stage: "context", at_ms: 0 }],
  };
  checkpoint?: (data: AttemptDiagnostics) => void;

  private elapsed() {
    return Math.floor(Math.max(0, performance.now() - this.monotonic, Date.now() - this.start));
  }
  get remaining() { return Math.max(0, generationLimitMs - this.elapsed()); }
  get retryRemaining() { return Math.max(0, retryWindowMs - this.elapsed()); }
  get canRetry() { return this.retryRemaining > 0; }
  ensureTime(retry = false) {
    if (!this.remaining || (retry && !this.canRetry)) throw new TurnTimeout();
  }
  mark(stage: Stage, model?: Step["model"]) {
    if (this.data.stage === stage && !model) return;
    this.data.stage = stage;
    this.data.steps.push({ stage, at_ms: this.elapsed(), ...(model && { model }) });
    if (this.data.steps.length > 24) this.data.steps.splice(1, 1);
  }
  request(role: "writer" | "extractor", name: string, fallback: boolean) {
    this.data[role === "writer" ? "writer_requests" : "extractor_requests"]++;
    this.data.used_fallback ||= fallback;
    const model = /astra|gpt-6[.-]3/i.test(name) ? "astra" : /glm/i.test(name) ? "glm"
      : /deepseek.*flash/i.test(name) ? "flash" : "other";
    this.mark(this.data.stage === "repairing" ? "repairing" : role === "writer" ? "writing" : "extracting", model);
    this.checkpoint?.(this.snapshot());
  }
  response(status: number) {
    if (Number.isInteger(status) && status >= 100 && status <= 599) {
      this.data.http_status = status;
      this.data.steps.at(-1)!.http_status = status;
    }
  }
  snapshot(finished = false, failure?: Failure): AttemptDiagnostics {
    return { ...this.data, elapsed_ms: this.elapsed(), steps: this.data.steps.map(step => ({ ...step })),
      ...(finished && { finished_at: new Date().toISOString() }), ...(failure && { failure }) };
  }
  async bounded<T>(controller: AbortController, generate: () => Promise<T>): Promise<T> {
    this.ensureTime();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new TurnTimeout());
        controller.abort();
      }, this.remaining);
    });
    try {
      const result = await Promise.race([generate(), timeout]);
      this.ensureTime();
      return result;
    } finally {
      clearTimeout(timer);
      this.checkpoint = undefined;
    }
  }
}
