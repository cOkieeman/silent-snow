import type { TurnPromptUsage } from "../runtime/development-checkpoints.js";
import { z } from "zod";
import {
  SaveModelConfigInputSchema,
  type ConnectionTestResult, type PublicModelConfig, type RuntimeErrorDto, type SaveModelConfigInput,
} from "@xueluo/contracts";
import type { HttpTransport, SecretStore } from "@xueluo/contracts/ports";
import { summarizeZodIssues } from "../narrative/diagnostics.js";

export type ModelSettings = Omit<PublicModelConfig, "has_api_key" | "has_extractor_api_key">;
export type BuiltinWriter = Pick<SaveModelConfigInput, "provider" | "base_url" | "model" | "api_key">;
export type SystemPrompt = string | { stable: string; active?: string; recalled?: string };

/** The canonical string is shared by the trace, budget and plain-text transports. */
export function systemText(input: SystemPrompt): string {
  return typeof input === "string" ? input : [input.stable, input.active, input.recalled].filter(Boolean).join("\n\n");
}

function cachedSystem(input: SystemPrompt) {
  const { stable, active, recalled } = typeof input === "string" ? { stable: input } : input;
  const blocks = [stable, active].filter(Boolean).map(text => ({
    type: "text", text, cache_control: { type: "ephemeral" },
  }));
  return recalled ? [...blocks, { type: "text", text: recalled }] : blocks;
}

interface GenerationOptions {
  shortDeadline?: boolean;
  compactReview?: boolean;
  run?: import("../narrative/generation-run.js").GenerationRun;
}

interface GenerationObserver {
  usage(usage: TurnPromptUsage | null): void;
  answer(text: string): void;
}
type ModelSettingsInput = Omit<SaveModelConfigInput, "api_key" | "extractor_api_key">;
type Endpoint = Pick<ModelSettings, "provider" | "base_url">;
const defaults: ModelSettings = { provider: "openai_compatible", base_url: "https://api.openai.com/v1", model: "gpt-4o-mini" };
export const defaultModelTimeoutSeconds = 90;
const explanations = {
  MODEL_NOT_CONFIGURED: "请先填写模型地址、模型名和 API Key。",
  MODEL_NETWORK_ERROR: "模型服务未能完成连接，请检查地址和网络。",
  INVALID_INPUT: "请检查模型地址、模型名、超时和密钥格式。",
  INVALID_PROPOSAL: "主持提案格式或内容不符合本回合要求。",
  GENERATION_FAILED: "模型未能完成本次请求，请检查模型设置后重试。",
} as const;
type FailureCode = keyof typeof explanations;
export class ModelError extends Error {
  readonly internalReason?: string;
  constructor(readonly code: FailureCode, internalReason?: string) {
    super(code);
    Object.defineProperty(this, "internalReason", { value: internalReason, enumerable: false });
  }
  publicDetail(): RuntimeErrorDto {
    return {
      code: this.code, message: explanations[this.code],
      retryable: ["MODEL_NETWORK_ERROR", "GENERATION_FAILED", "INVALID_PROPOSAL"].includes(this.code),
      recovery: this.code === "INVALID_PROPOSAL" ? "get_turn" : "model_config",
    };
  }
}

class OutputTruncated extends ModelError {}
class EmptyCompletion extends ModelError {}

function normalizeUrl(value: string) {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new ModelError("INVALID_INPUT", "provider endpoint invalid"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      /[?#]/.test(url.href) || /[\r\n\0]/.test(value)) {
    throw new ModelError("INVALID_INPUT", "provider endpoint invalid");
  }
  return url.toString().replace(/\/+$/, "");
}

function normalize(input: ModelSettingsInput): ModelSettings {
  const rawExtractor = typeof input.extractor_model === "string" ? input.extractor_model.trim() : undefined;
  const extractorModel = rawExtractor ? rawExtractor : undefined;
  const parsed = SaveModelConfigInputSchema.safeParse({
    provider: input.provider, base_url: input.base_url, model: input.model,
    extractor_provider: input.extractor_provider, extractor_base_url: input.extractor_base_url,
    ...(extractorModel !== undefined ? { extractor_model: extractorModel } : {}),
    timeout_seconds: input.timeout_seconds,
  });
  if (!parsed.success) throw new ModelError("INVALID_INPUT", "provider settings failed validation");
  if (!input.model.trim() || /[\r\n\0]/.test(input.model) ||
      (extractorModel !== undefined && /[\r\n\0]/.test(extractorModel))) {
    throw new ModelError("INVALID_INPUT", "provider endpoint or model name invalid");
  }
  const { provider, model, timeout_seconds, extractor_provider, extractor_base_url } = parsed.data;
  return { provider, base_url: normalizeUrl(parsed.data.base_url), model: model.trim(),
    ...(extractorModel !== undefined ? { extractor_model: extractorModel } : {}),
    ...(extractor_base_url ? { extractor_base_url: normalizeUrl(extractor_base_url), extractor_provider: extractor_provider ?? provider } : {}),
    ...(timeout_seconds !== undefined ? { timeout_seconds } : {}) };
}

function extractorEndpoint(settings: ModelSettings | null): Endpoint | undefined {
  if (settings?.extractor_base_url) return {
    provider: settings.extractor_provider ?? settings.provider, base_url: settings.extractor_base_url,
  };
}

function credentialId(endpoint: Endpoint, slot: "model" | "extractor") {
  return "xueluo." + slot + "." + endpoint.provider + "." + encodeURIComponent(endpoint.base_url);
}

function sameEndpoint(left: Endpoint | null | undefined, right: Endpoint) {
  return left?.provider === right.provider && left.base_url === right.base_url;
}

function route(base: string, suffix: string, version: string) {
  const url = new URL(base);
  if (url.pathname === "/") url.pathname = "/" + version;
  const root = url.toString().replace(/\/+$/, "");
  return root.endsWith("/" + suffix) ? root : root + "/" + suffix;
}

const openAiEnvelope = z.object({ choices: z.array(z.object({
  finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish() }).optional(),
})).min(1) });
const geminiEnvelope = z.object({ candidates: z.array(z.object({
  finishReason: z.string().optional(),
  content: z.object({ parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })).optional() }).optional(),
})).min(1) });
const anthropicEnvelope = z.object({
  stop_reason: z.string().nullish(), content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

const tokenCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().catch(undefined);
const usageEnvelope = z.object({
  usage: z.object({
    prompt_tokens: tokenCount, input_tokens: tokenCount, cache_read_input_tokens: tokenCount,
    completion_tokens: tokenCount, output_tokens: tokenCount,
    prompt_tokens_details: z.object({ cached_tokens: tokenCount }).nullish().catch(undefined),
    cache_creation_input_tokens: tokenCount,
  }).nullish().catch(undefined),
  usageMetadata: z.object({
    promptTokenCount: tokenCount, cachedContentTokenCount: tokenCount, candidatesTokenCount: tokenCount,
  }).nullish().catch(undefined),
});

function usageFor(provider: ModelSettings["provider"], json: unknown): TurnPromptUsage | null {
  const parsed = usageEnvelope.safeParse(json);
  if (!parsed.success) return null;
  const { usage, usageMetadata } = parsed.data;
  const cached = usage?.cache_read_input_tokens ?? usage?.prompt_tokens_details?.cached_tokens ??
    usageMetadata?.cachedContentTokenCount;
  const reportedInput = usage?.input_tokens ?? usage?.prompt_tokens ?? usageMetadata?.promptTokenCount;
  // Anthropic counts uncached, cache-write and cache-read input separately.
  const input = provider === "anthropic" && reportedInput !== undefined
    ? reportedInput + (cached ?? 0) + (usage?.cache_creation_input_tokens ?? 0) : reportedInput;
  const output = usage?.output_tokens ?? usage?.completion_tokens ?? usageMetadata?.candidatesTokenCount;
  if (input === undefined && cached === undefined && output === undefined) return null;
  return { ...(input === undefined ? {} : { input_tokens: input }),
    ...(cached === undefined ? {} : { cached_input_tokens: cached }),
    ...(output === undefined ? {} : { output_tokens: output }) };
}

function output(settings: ModelSettings, json: unknown, observeAnswer: (answer: string) => void) {
  const origin = "provider " + settings.provider;
  const stopError = (field: string, value: string, limit: string, otherKnown: string[]) => {
    if (value === limit) return new OutputTruncated("GENERATION_FAILED", origin + " " + field + "=" + value);
    return new ModelError("GENERATION_FAILED", origin + " " + field + "=" + (otherKnown.includes(value) ? value : "other"));
  };
  try {
    if (settings.provider === "openai_compatible") {
      const first = openAiEnvelope.parse(json).choices[0]!;
      const answer = first.message?.content;
      if (answer?.trim()) observeAnswer(answer);
      if (first.finish_reason && first.finish_reason !== "stop") {
        throw stopError("finish_reason", first.finish_reason, "length", ["content_filter", "tool_calls", "function_call"]);
      }
      if (answer?.trim()) return answer;
      if (first.finish_reason === "stop" && typeof answer === "string") {
        throw new EmptyCompletion("GENERATION_FAILED", origin + " envelope contains no answer text");
      }
    } else if (settings.provider === "gemini") {
      const first = geminiEnvelope.parse(json).candidates[0]!;
      const answer = first.content?.parts?.filter(part => !part.thought).map(part => part.text ?? "").join("") ?? "";
      if (answer.trim()) observeAnswer(answer);
      if (first.finishReason && first.finishReason !== "STOP") {
        throw stopError("finishReason", first.finishReason, "MAX_TOKENS", ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT",
          "SPII", "MALFORMED_FUNCTION_CALL", "OTHER"]);
      }
      if (answer.trim()) return answer;
    } else {
      const body = anthropicEnvelope.parse(json);
      const answer = body.content.filter(part => part.type === "text").map(part => part.text ?? "").join("");
      if (answer.trim()) observeAnswer(answer);
      if (body.stop_reason && !["stop_sequence", "end_turn"].includes(body.stop_reason)) {
        throw stopError("stop_reason", body.stop_reason, "max_tokens", ["tool_use", "pause_turn", "refusal", "model_context_window_exceeded"]);
      }
      if (answer.trim()) return answer;
    }
  } catch (error) {
    if (error instanceof ModelError) throw error;
    const detail = error instanceof z.ZodError ? summarizeZodIssues(error.issues) : "could not read envelope";
    throw new ModelError("GENERATION_FAILED", origin + " envelope: " + detail);
  }
  throw new ModelError("GENERATION_FAILED", origin + " envelope contains no answer text");
}

const unsupportedOption = /unsupported|not supported|do(?:es)? not support|unknown|unrecognized|unexpected|not (?:allowed|permitted)|cannot find|不支持|未知字段/i;
const glmWithOptionalThinking = /(?:^|\/)glm-(?:4\.(?:[5-9]|[1-9]\d+)|(?<glm5>5))(?:\.\d+)*v?(?:-[a-z0-9]+)*$/i;
const miniMaxAnthropicHosts = new Set(["api.minimaxi.com", "api.minimax.cn", "api.minimax.io"]);
const rejectionBeforeField = /(?:unsupported|unknown|unrecognized|unexpected|do(?:es)? not support|cannot find)(?:\s+(?:request|arguments?|fields?|parameters?|param|name|options?|property|input|supplied)){0,5}[\s'"`:=]+$|(?:不支持|未知字段)[\s'"`:=]*(?:参数|字段)?[\s'"`:=]*$/i;
const rejectionAfterField = /^[\s'"`]*(?:(?:parameters?|fields?|options?)\s+)?(?:(?:is|are|was)\s+)?(?:unsupported|not (?:supported|allowed|permitted)|不支持)/i;

function rejectedOption(reason: string, option: RegExp) {
  for (const match of reason.matchAll(option)) {
    const before = reason.slice(Math.max(0, match.index - 100), match.index);
    const after = reason.slice(match.index + match[0].length);
    if (rejectionBeforeField.test(before) || rejectionAfterField.test(after)) return true;
    // Some proxies identify the rejected param separately, or report a field path for extra inputs.
    if (/"(?:param|field)"\s*:\s*"$/i.test(before) && unsupportedOption.test(reason)) return true;
    if (/"loc"\s*:\s*\[\s*"body"\s*,\s*"$/i.test(before) && /extra_forbidden|extra inputs are not permitted/i.test(reason)) return true;
  }
  return false;
}

function rejectsCachedSystem(reason: string): boolean {
  return rejectedOption(reason, /\b(?:cache_control|system\s+(?:array|blocks?))\b/gi) ||
    /\bsystem\b[^\r\n;]{0,90}\b(?:must be (?:a )?string|expected (?:a )?string|should be (?:a )?valid string)\b/i.test(reason) ||
    (/"loc"\s*:\s*\[\s*"body"\s*,\s*"system"\s*\]/i.test(reason) && /"type"\s*:\s*"string_type"/i.test(reason));
}

function credentialForms(key: string): string[] {
  return [...new Set([key, JSON.stringify(key).slice(1, -1)])];
}

const transientStatuses = new Set([429, 502, 503, 504]);
const resetCodes = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "ERR_CONNECTION_RESET"]);

function connectionWasReset(error: unknown): boolean {
  const cause = typeof error === "object" && error !== null && "cause" in error ? error.cause : undefined;
  return [error, cause].some(part => {
    if (typeof part !== "object" || part === null) return false;
    if ("code" in part && typeof part.code === "string" && resetCodes.has(part.code)) return true;
    return "message" in part && typeof part.message === "string" &&
      /\b(?:connection reset|socket hang up|software caused connection abort)\b/i.test(part.message);
  });
}

function retryAfterMs(headers: Record<string, string>): number {
  const header = Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after")?.[1].trim();
  if (!header) return 0;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  return Math.max(0, Date.parse(header) - Date.now()) || 0;
}

export function createModelService(http: HttpTransport, secrets: SecretStore, defaultTimeoutMs = defaultModelTimeoutSeconds * 1000,
  builtinWriters: readonly BuiltinWriter[] = []) {
  if (!Number.isFinite(defaultTimeoutMs) || defaultTimeoutMs <= 0) throw new ModelError("INVALID_INPUT", "provider timeout setting invalid");
  const astraBase = "https://api.iiiiitoken.com/v1";
  const flashBase = "https://api.deepseek.com/v1";
  const builtinKey = (base: string, name: string) => builtinWriters.find(p =>
    p.provider === "openai_compatible" && p.base_url === base && p.model === name)?.api_key;
  const astraKey = builtinKey(astraBase, "gpt-6.3-astra");
  const flashKey = builtinKey(flashBase, "deepseek-flash");
  const fallbackFor = (settings: ModelSettings | null, key: string | null) =>
    settings?.provider === "openai_compatible" && settings.base_url === astraBase &&
    settings.model === "gpt-6.3-astra" && settings.extractor_provider === "openai_compatible" &&
    settings.extractor_base_url === "https://open.bigmodel.cn/api/coding/paas/v4" &&
    settings.extractor_model === "glm-5.3" && key && key === astraKey && flashKey !== key ? flashKey : null;
  const plainJsonOnly = new Set<string>();
  const defaultThinkingOnly = new Set<string>();
  const plainSystemOnly = new Set<string>();
  const maxCompletionTokensOnly = new Set<string>();
  // A generation can span a settings edit. Keep its credentials attached to the loaded
  // settings in memory only, including for diagnostic redaction and the second model call.
  const snapshots = new WeakMap<ModelSettingsInput, Map<string, string | null | ModelError>>();

  async function ask(
    settings: ModelSettings, key: string | null, input: SystemPrompt, user: string, tokenLimit: number, signal?: AbortSignal,
    format: "text" | "json" = "text",
    observer?: GenerationObserver,
    role?: "writer" | "extractor",
    options?: GenerationOptions,
    parentDeadline?: number,
  ): Promise<string> {
    if (!key) throw new ModelError("MODEL_NOT_CONFIGURED", "provider credential missing");
    if (/[\r\n\0]/.test(key)) throw new ModelError("INVALID_INPUT", "provider credential format invalid");
    const { provider, base_url, model } = settings;
    const system = systemText(input);
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    let url: string;
    let body: object;
    const capability = JSON.stringify([provider, base_url, model]);
    if (provider === "gemini") {
      const modelId = model.replace(/^models\//, "");
      if (!modelId || !/^[A-Za-z0-9._:-]+$/.test(modelId)) throw new ModelError("INVALID_INPUT", "provider gemini model identifier invalid");
      headers["x-goog-api-key"] = key;
      url = route(base_url, "models/" + encodeURIComponent(modelId) + ":generateContent", "v1beta");
      body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }] };
    } else if (provider === "anthropic") {
      headers["x-api-key"] = key;
      headers["anthropic-version"] = "2023-06-01";
      url = route(base_url, "messages", "v1");
      // Connection probes have no generation role. M4 can exhaust their short budget on reasoning alone.
      const tuneEffort = (format === "json" || role === undefined) && /^minimax-m4$/i.test(model) &&
        miniMaxAnthropicHosts.has(new URL(base_url).hostname);
      body = { model, system, messages: [{ role: "user", content: user }],
        ...(tuneEffort ? { output_config: { effort: "low" } } : {}) };
    } else {
      headers.Authorization = "Bearer " + key;
      url = route(base_url, "chat/completions", "v1");
      const lowEffort = url === astraBase + "/chat/completions" &&
        (model === "gpt-6.2-sol" || model === "gpt-6.3-astra");
      body = { model, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: user }],
        ...(lowEffort ? { reasoning_effort: "low" } : {}) };
    }
    const glm = provider === "openai_compatible" ? glmWithOptionalThinking.exec(model) : null;
    // GLM-5 can emit corrupt JSON keys with native JSON mode on long prompts.
    let requestJson = format === "json" && provider !== "anthropic" && !glm?.groups?.glm5 && !plainJsonOnly.has(capability);
    // Short auxiliary calls can opt out of reasoning on a supported endpoint.
    // The writer retains its own reasoning and token budget.
    const deepseek = provider === "openai_compatible" && new URL(base_url).hostname === "api.deepseek.com" &&
      /^deepseek-(?:v4-(?:pro|flash)|flash)$/i.test(model);
    let disableThinking = (format === "json" && glm !== null || deepseek && (role === undefined || options?.shortDeadline)) &&
      !defaultThinkingOnly.has(capability);
    let cacheSystem = role !== "extractor" && provider === "anthropic" && system.length >= 2048 && !plainSystemOnly.has(capability);
    let tokenLimitField = maxCompletionTokensOnly.has(capability) ? "max_completion_tokens" : "max_tokens";
    const review = role === "extractor" && options?.compactReview;
    let outputTokens = review ? 1280 : tokenLimit;
    let retries = 0;
    const configuredTimeout = settings.timeout_seconds === undefined ? defaultTimeoutMs : settings.timeout_seconds * 1000;
    // An optional suggestion pass must not use the whole turn and discard an
    // already approved draft if its endpoint stalls.
    const timeoutMs = options?.shortDeadline && options.run ? Math.min(configuredTimeout, 30_000) : configuredTimeout;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    const run = options?.run;
    const deadline = parentDeadline ?? performance.now() + Math.min(timeoutMs, run?.remaining ?? timeoutMs);
    const remaining = () => Math.min(timeoutMs, Math.ceil(deadline - performance.now()));
    const timer = setTimeout(cancel, Math.max(0, remaining()));
    try {
      if (signal?.aborted) throw new ModelError("GENERATION_FAILED", "provider request cancelled");
      const interruption = () => signal?.aborted
        ? new ModelError("GENERATION_FAILED", "provider request cancelled")
        : new ModelError("MODEL_NETWORK_ERROR", "provider request timed out");
      // Some native transports cannot cancel an in-flight request. Drop late responses in either case.
      const interrupted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(interruption()), { once: true });
      });
      let sent = false;
      const send = () => {
        run?.ensureTime(sent || parentDeadline !== undefined);
        const budget = remaining();
        if (controller.signal.aborted || budget <= 0) throw interruption();
        const payload = { ...body,
          ...(provider === "gemini" ? { generationConfig: { maxOutputTokens: outputTokens,
            ...(requestJson ? { responseMimeType: "application/json" } : {}) } } : { [tokenLimitField]: outputTokens }),
          ...(requestJson && provider === "openai_compatible" ? { response_format: { type: "json_object" } } : {}),
          ...(disableThinking ? { thinking: { type: "disabled" } } : {}),
          ...(cacheSystem ? { system: cachedSystem(input) } : {}) };
        if (role) run?.request(role, model, parentDeadline !== undefined);
        sent = true;
        return Promise.race([
          http.request({ url, method: "POST", headers, body: JSON.stringify(payload), timeoutMs: budget, signal: controller.signal }), interrupted,
        ]);
      };
      const backoff = async (minimumDelay = 0) => {
        if (controller.signal.aborted) throw interruption();
        if (!role || parentDeadline !== undefined || retries >= 2) return false;
        const delay = Math.max(250 * 2 ** retries, minimumDelay);
        if (delay >= remaining() || (run && delay >= run.retryRemaining)) return false;
        retries++;
        let pause: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([new Promise<void>(resolve => { pause = setTimeout(resolve, delay); }), interrupted]);
        } finally { clearTimeout(pause); }
        return true;
      };
      for (;;) {
        let result;
        try { result = await send(); }
        catch (error) {
          if (connectionWasReset(error) && await backoff()) continue;
          throw error;
        }
        run?.response(result.status);
        if (controller.signal.aborted || remaining() <= 0) throw interruption();
        // A single writer request can change provider once. Rebuild headers and
        // options for Flash, keeping the original deadline, abort and GLM settings.
        const backup = result.status === 502 && role === "writer" && parentDeadline === undefined
          ? fallbackFor(settings, key) : null;
        if (backup && (!run || run.canRetry)) {
          return await ask({ ...settings, base_url: flashBase, model: "deepseek-flash" },
            backup, input, user, tokenLimit, signal, format, observer, role, options, deadline);
        }
        if (transientStatuses.has(result.status) && await backoff(retryAfterMs(result.headers))) continue;
        // Only explicit option rejections on 400/422 can change the cached capabilities.
        if (result.status === 400 || result.status === 422) {
          const reason = result.text.slice(0, 8192).replace(/\\"/g, '"');
          const jsonField = provider === "gemini" ? /\bresponse_?mime_?type\b/gi : /\b(?:response_format|json_object)\b/gi;
          const rejectedJson = requestJson && rejectedOption(reason, jsonField);
          const rejectedThinking = disableThinking && rejectedOption(reason, /\bthinking(?:\.type)?\b/gi);
          const rejectedSystem = cacheSystem && rejectsCachedSystem(reason);
          const rejectedMaxTokens = provider === "openai_compatible" && tokenLimitField === "max_tokens" &&
            /\bmax_completion_tokens\b/i.test(reason) && rejectedOption(reason, /\bmax_tokens\b/gi);
          if (rejectedJson) {
            plainJsonOnly.add(capability);
            requestJson = false;
          }
          if (rejectedThinking) {
            defaultThinkingOnly.add(capability);
            disableThinking = false;
          }
          if (rejectedSystem) {
            plainSystemOnly.add(capability);
            cacheSystem = false;
          }
          if (rejectedMaxTokens) {
            maxCompletionTokensOnly.add(capability);
            tokenLimitField = "max_completion_tokens";
          }
          if (rejectedJson || rejectedThinking || rejectedSystem || rejectedMaxTokens) continue;
        }
        if (result.status < 200 || result.status >= 300) {
          const status = Number.isInteger(result.status) && result.status >= 100 && result.status <= 599 ? result.status : "invalid";
          throw new ModelError("GENERATION_FAILED", "provider " + provider + " HTTP status=" + status);
        }
        const origin = "provider " + provider;
        if (result.text.length > 1_000_000) throw new ModelError("GENERATION_FAILED", origin + " response exceeds size limit");
        let json: unknown;
        try { json = JSON.parse(result.text); }
        catch { throw new ModelError("GENERATION_FAILED", origin + " envelope JSON.parse failed"); }
        observer?.usage(usageFor(provider, json));
        try {
          return output(settings, json, answer => {
            if (key.length >= 8 && credentialForms(key).some(form => answer.includes(form))) {
              throw new ModelError("GENERATION_FAILED", "provider answer matched configured credential");
            }
            observer?.answer(answer);
          });
        } catch (error) {
          // Some successful JSON-mode responses are blank. Retry once
          // without the server formatter, under the original deadline and
          // local schema checks. Never cache this as a capability rejection.
          if (error instanceof EmptyCompletion && requestJson && (deepseek || (run && role === "writer" &&
              provider === "openai_compatible" && model === "gpt-6.3-astra")) && await backoff()) {
            requestJson = false;
            continue;
          }
          if (!(error instanceof OutputTruncated) || review || !role || outputTokens !== tokenLimit) throw error;
          // Providers can spend the initial budget on hidden reasoning. Never accept the partial answer.
          outputTokens = tokenLimit * 2;
        }
      }
    } catch (error) {
      throw error instanceof ModelError ? error : new ModelError("MODEL_NETWORK_ERROR", "provider transport failed");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  function userInput(input: SaveModelConfigInput, previous: ModelSettings | null) {
    const result = SaveModelConfigInputSchema.safeParse(input);
    if (!result.success) throw new ModelError("INVALID_INPUT");
    const { api_key, extractor_api_key, ...fields } = result.data;
    if ([api_key, extractor_api_key].some(key => key != null && (!key.trim() || /[\r\n\0]/.test(key)))) {
      throw new ModelError("INVALID_INPUT");
    }
    const settings = normalize({
      ...fields,
      extractor_model: fields.extractor_model === undefined ? previous?.extractor_model : fields.extractor_model,
      extractor_base_url: fields.extractor_base_url === undefined ? previous?.extractor_base_url : fields.extractor_base_url,
      extractor_provider: fields.extractor_base_url === undefined && fields.extractor_provider === undefined
        ? previous?.extractor_provider : fields.extractor_provider,
      timeout_seconds: fields.timeout_seconds ?? previous?.timeout_seconds,
    });
    return { settings, api_key, extractor_api_key };
  }

  function normalizedStored(input: ModelSettingsInput) {
    const settings = normalize(input);
    const keys = snapshots.get(input);
    if (keys) snapshots.set(settings, keys);
    return settings;
  }

  async function readKey(id: string, settings?: ModelSettings | null) {
    const snapshot = settings && snapshots.get(settings);
    if (snapshot) {
      const key = snapshot.get(id);
      if (key instanceof ModelError) throw key;
      return key ?? null;
    }
    try { return await secrets.get(id); }
    catch { throw new ModelError("MODEL_NOT_CONFIGURED", "provider credential store unavailable"); }
  }

  // An unsaved override may use stored credentials only for an exact protocol and base URL match.
  async function keyFor(settings: ModelSettings, previous: ModelSettings | null, role: "writer" | "extractor",
    overrides?: Pick<SaveModelConfigInput, "api_key" | "extractor_api_key">) {
    const endpoint = role === "extractor" ? extractorEndpoint(settings) : undefined;
    if (endpoint) {
      let key = overrides?.extractor_api_key;
      if (key === undefined && sameEndpoint(extractorEndpoint(previous), endpoint)) {
        key = await readKey(credentialId(endpoint, "extractor"), previous);
      }
      if (key || !sameEndpoint(settings, endpoint)) return key ?? null;
    }
    if (overrides?.api_key !== undefined) return overrides.api_key;
    return sameEndpoint(previous, settings) ? readKey(credentialId(settings, "model"), previous) : null;
  }

  async function publicConfig(settings: ModelSettings, stored: ModelSettings | null): Promise<PublicModelConfig> {
    return { ...settings, has_api_key: !!await keyFor(settings, stored, "writer"),
      ...(settings.extractor_base_url ? { has_extractor_api_key: !!await keyFor(settings, stored, "extractor") } : {}) };
  }

  async function saveKey(endpoint: Endpoint, previous: Endpoint | null | undefined,
    slot: "model" | "extractor", key: string | null | undefined) {
    const id = credentialId(endpoint, slot);
    if (key === null || (key === undefined && !sameEndpoint(previous, endpoint))) await secrets.delete(id);
    else if (key !== undefined) await secrets.set(id, key);
  }

  return {
    async captureCredentials(stored: ModelSettings | null) {
      if (!stored) return null;
      const settings = normalize(stored);
      const ids = [credentialId(settings, "model")];
      const endpoint = extractorEndpoint(settings);
      if (endpoint) ids.push(credentialId(endpoint, "extractor"));
      const keys = new Map<string, string | null | ModelError>();
      for (const id of ids) {
        try { keys.set(id, await readKey(id)); }
        catch { keys.set(id, new ModelError("MODEL_NOT_CONFIGURED", "provider credential store unavailable")); }
      }
      snapshots.set(settings, keys);
      return settings;
    },
    async diagnosticRedactor(stored: ModelSettings | null) {
      const settings = stored ? normalizedStored(stored) : null;
      const endpoint = extractorEndpoint(settings);
      const keys = await Promise.all([
        settings ? readKey(credentialId(settings, "model"), settings) : null,
        endpoint ? readKey(credentialId(endpoint, "extractor"), settings) : null,
      ]);
      const forms = [...keys, fallbackFor(settings, keys[0] ?? null)]
        .flatMap(key => key ? credentialForms(key) : []).sort((a, b) => b.length - a.length);
      return (text: string) => forms.reduce((safe, form) => safe.replaceAll(form, "[redacted]"), text);
    },
    async getPublic(stored: ModelSettingsInput | null): Promise<PublicModelConfig> {
      const settings = stored ? normalize(stored) : null;
      return publicConfig(settings ?? defaults, settings);
    },
    async save(input: SaveModelConfigInput, previous: ModelSettingsInput | null): Promise<PublicModelConfig> {
      const stored = previous ? normalize(previous) : null;
      const { settings, api_key, extractor_api_key } = userInput(input, stored);
      const endpoint = extractorEndpoint(settings);
      const oldEndpoint = extractorEndpoint(stored);
      try {
        await saveKey(settings, stored, "model", api_key);
        if (endpoint) await saveKey(endpoint, oldEndpoint, "extractor", extractor_api_key);
        if (oldEndpoint && !sameEndpoint(endpoint, oldEndpoint)) await secrets.delete(credentialId(oldEndpoint, "extractor"));
      } catch { throw new ModelError("MODEL_NOT_CONFIGURED"); }
      return publicConfig(settings, settings);
    },
    async test(stored: ModelSettingsInput | null, override?: SaveModelConfigInput): Promise<ConnectionTestResult> {
      let label = "";
      try {
        if (!stored && !override) throw new ModelError("MODEL_NOT_CONFIGURED");
        const prevNormalized = stored ? normalizedStored(stored) : null;
        const draft = override ? userInput(override, prevNormalized) : undefined;
        const settings = draft?.settings ?? prevNormalized!;
        const endpoint = extractorEndpoint(settings);
        if (endpoint && settings.extractor_model) label = "主模型：";
        await ask(settings, await keyFor(settings, prevNormalized, "writer", draft), "只回复 OK。", "连接测试", 256);
        if (endpoint && settings.extractor_model) {
          label = "后台解析模型：";
          const effective = { ...settings, ...endpoint, model: settings.extractor_model };
          await ask(effective, await keyFor(settings, prevNormalized, "extractor", draft),
            '只回复 JSON 对象 {"ok":true}。', "连接测试", 256, undefined, "json");
        }
        return { ok: true };
      } catch (error) {
        const detail = (error instanceof ModelError ? error : new ModelError("GENERATION_FAILED")).publicDetail();
        return { ok: false, error: { ...detail, message: label + detail.message } };
      }
    },
    async generate(
      stored: ModelSettingsInput | null,
      system: SystemPrompt,
      user: string,
      signal?: AbortSignal,
      format: "text" | "json" = "text",
      role: "writer" | "extractor" = "writer",
      observer?: GenerationObserver,
      options?: GenerationOptions,
    ) {
      if (!stored) throw new ModelError("MODEL_NOT_CONFIGURED", "provider settings missing");
      const settings = normalizedStored(stored);
      if (role === "extractor" && settings.extractor_model) {
        const effective = { ...settings, ...extractorEndpoint(settings), model: settings.extractor_model };
        return ask(effective, await keyFor(settings, settings, role), system, user, 8192, signal, format, observer, role, options);
      }
      return ask(settings, await keyFor(settings, settings, "writer"), system, user, 8192, signal, format, observer, role, options);
    },
  };
}

export type ModelService = ReturnType<typeof createModelService>;
