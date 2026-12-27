import { expect, it, describe, vi } from "vitest";
import type { HttpRequest, HttpTransport, SecretStore } from "@xueluo/contracts/ports";
import { PublicModelConfigSchema, SaveModelConfigInputSchema, STORY_VERSION } from "@xueluo/contracts";
import type { ModelProvider, SaveModelConfigInput } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { createGameRuntime } from "@xueluo/engine";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { createModelNarrator, validateProposal } from "../../packages/engine/src/narrative/index.js";
import { GenerationRun } from "../../packages/engine/src/narrative/generation-run.js";
import { summarizeZodIssues } from "../../packages/engine/src/narrative/diagnostics.js";
import { InvalidProposal } from "../../packages/engine/src/domain/narrative.js";
import { createModelService, ModelError } from "../../packages/engine/src/providers/index.js";
import { charactersPath, createStoryIndex, ruleSources } from "../../packages/engine/src/retrieval/index.js";
import { deferred, expectPromptRepair, storySource } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

function secretStore(): SecretStore {
  const values = new Map<string,string>();
  return { get: async k => values.get(k) ?? null, set: async (k,v) => { values.set(k,v); }, delete: async k => { values.delete(k); } };
}
function config(provider: ModelProvider): SaveModelConfigInput {
  return { provider, base_url:"https://example.test", model:"example-model", api_key:"sample-local-test-credential" };
}
const envelopes = {
  openai_compatible: (text:string) => ({ choices:[{ finish_reason:"stop", message:{ content:text } }] }),
  gemini: (text:string) => ({ candidates:[{ finishReason:"STOP", content:{ parts:[{ thought:true, text:"private" },{ text }] } }] }),
  anthropic: (text:string) => ({ stop_reason:"end_turn", content:[{ type:"thinking", thinking:"private" },{ type:"text", text }] }),
};
function transport(body: unknown, status = 200) {
  return { request: vi.fn(async (_req: HttpRequest) => ({ status, headers:{}, text:JSON.stringify(body) })) };
}
describe("BYOK requests over the injected local transport", () => {
  const astra: SaveModelConfigInput = {
    ...config("openai_compatible"), base_url:"https://api.iiiiitoken.com/v1", model:"gpt-6.3-astra",
    api_key:"fixture-primary", extractor_provider:"openai_compatible",
    extractor_model:"glm-5.3", extractor_base_url:"https://open.bigmodel.cn/api/coding/paas/v4",
    extractor_api_key:"fixture-extractor",
  };
  const flash = { ...astra, model:"deepseek-flash", base_url:"https://api.deepseek.com/v1", api_key:"fixture-backup" };
  const badGateway = {status:502,headers:{},text:"{}"};

  it("allows a single empty Astra JSON retry without weakening filtered response handling", async () => {
    const http = transport(envelopes.openai_compatible("{}"));
    const service = createModelService(http, secretStore());
    const settings = await service.save(astra, null);
    const run = new GenerationRun();
    http.request.mockResolvedValueOnce({ status: 200, headers: {}, text: JSON.stringify(envelopes.openai_compatible("")) });
    const generate = () => service.generate(settings, "契约", "正文", undefined, "json", "writer", undefined, { run });
    expect(await generate()).toBe("{}");
    const requests = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(requests.map(r => r.response_format)).toEqual([{ type: "json_object" }, undefined]);
    expect(run.snapshot()).toMatchObject({ writer_requests: 2, extractor_requests: 0, used_fallback: false });
    http.request.mockResolvedValueOnce({ status: 200, headers: {}, text: JSON.stringify({
      choices: [{ finish_reason: "content_filter", message: { content: "" } }],
    }) });
    await expect(generate()).rejects.toBeInstanceOf(ModelError);
    expect(http.request).toHaveBeenCalledTimes(3);
  });

  it("counts a real fallback and never starts a backup after the turn retry cutoff", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const http = transport(envelopes.openai_compatible("{}"));
      const service = createModelService(http, secretStore(), undefined, [astra, flash]);
      const settings = await service.captureCredentials(await service.save(astra, null));
      const generate = (run: GenerationRun) =>
        service.generate(settings, "契约", "正文", undefined, "json", "writer", undefined, { run });
      const first = new GenerationRun();
      http.request.mockResolvedValueOnce(badGateway);
      await generate(first);
      expect(first.snapshot()).toMatchObject({ writer_requests: 2, used_fallback: true,
        steps: [{ stage: "context" }, { model: "astra", http_status: 502 }, { model: "flash", http_status: 200 }] });
      const second = new GenerationRun();
      http.request.mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 180_001);
        return badGateway;
      });
      await expect(generate(second)).rejects.toBeInstanceOf(ModelError);
      expect(second.snapshot()).toMatchObject({ writer_requests: 1, http_status: 502, used_fallback: false });
      expect(http.request).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });

  it("routes one built-in Astra 502 to official Flash, keeps GLM and returns to Astra", async () => {
    const http = transport(envelopes.openai_compatible("{}"));
    http.request.mockResolvedValueOnce(badGateway);
    const service = createModelService(http,secretStore(),undefined,[astra,flash]);
    const saved = await service.save(astra,null);
    const settings = await service.captureCredentials(saved);
    const observer = {answer:vi.fn(),usage:vi.fn()};
    await service.generate(settings,"契约","玩家输入",undefined,"json","writer",observer);
    expect(observer.answer).toHaveBeenCalledTimes(1);
    await service.generate(settings,"解析","剧情",undefined,"json","extractor");
    await service.generate(settings,"契约","下一轮",undefined,"json","writer");
    const requests = http.request.mock.calls.map(([request])=>request);
    const bodies = requests.map(request=>JSON.parse(request.body!));
    expect(requests.map(r=>r.url)).toEqual([astra.base_url,flash.base_url,astra.extractor_base_url,astra.base_url]
      .map(base=>base+"/chat/completions"));
    expect(bodies.map(b=>b.model)).toEqual([astra.model,flash.model,"glm-5.3",astra.model]);
    expect(bodies[1].messages).toEqual(bodies[0].messages);
    expect(bodies[1].reasoning_effort).toBeUndefined();
    expect(bodies[1].response_format).toEqual({type:"json_object"});
    expect(requests.every((r,i)=>r.headers.Authorization==="Bearer "+[astra.api_key,flash.api_key,astra.extractor_api_key,astra.api_key][i])).toBe(true);
    expect(requests[1]!.timeoutMs!).toBeLessThanOrEqual(requests[0]!.timeoutMs!);
    const redact = await service.diagnosticRedactor(settings);
    expect(redact(flash.api_key)==="[redacted]").toBe(true);
    expect((await service.getPublic(settings)).model).toBe(astra.model);
  });

  it("does not loop or accept reflected credentials from the backup", async () => {
    const http = transport({},502);
    const service = createModelService(http,secretStore(),undefined,[astra,flash]);
    const settings = await service.save(astra,null);
    await expect(service.generate(settings,"系统","正文")).rejects.toMatchObject({code:"GENERATION_FAILED"});
    expect(http.request).toHaveBeenCalledTimes(2);
    http.request.mockResolvedValueOnce(badGateway).mockResolvedValueOnce({
      status:200,headers:{},text:JSON.stringify(envelopes.openai_compatible(flash.api_key)),
    });
    const observer = {answer:vi.fn(),usage:vi.fn()};
    await expect(service.generate(settings,"系统","正文",undefined,"json","writer",observer))
      .rejects.toMatchObject({code:"GENERATION_FAILED"});
    expect(observer.answer).not.toHaveBeenCalled();
  });

  it("never substitutes a provider for BYOK, missing backup, GLM, probes or other HTTP failures", async () => {
    for (const mode of ["byok","missing","glm","probe","forbidden","cancel"]) {
      const http = transport(envelopes.openai_compatible("{}"));
      const controller = new AbortController();
      http.request.mockImplementationOnce(async () => {
        if (mode==="cancel") controller.abort();
        return {...badGateway,status:mode==="forbidden"?403:502};
      });
      const service = createModelService(http,secretStore(),undefined,mode==="missing"?[astra]:[astra,flash]);
      const saved = await service.save(mode==="byok"?{...astra,api_key:"fixture-personal"}:astra,null);
      if (mode==="probe") expect((await service.test(saved)).ok).toBe(false);
      else await service.generate(saved,"契约","正文",controller.signal,"json",mode==="glm"?"extractor":"writer").catch(()=>null);
      expect(http.request.mock.calls.every(([r])=>!r.url.startsWith(flash.base_url))).toBe(true);
    }
  });

  it("requests low reasoning for the two aimami routes only, leaving GLM unchanged", async () => {
    const http = transport(envelopes.openai_compatible("{}"));
    const service = createModelService(http,secretStore());
    const input = { ...config("openai_compatible"), base_url: "https://api.iiiiitoken.com/v1", model: "gpt-6.2-sol" };
    const settings = await service.save({ ...input, extractor_model:"glm-5.3",
      extractor_provider:"openai_compatible", extractor_base_url:"https://open.bigmodel.cn/api/coding/paas/v4",
      extractor_api_key:config("openai_compatible").api_key },null);
    await service.generate(settings,"主持","正文",undefined,"json","writer");
    await service.generate(settings,"整理","提取",undefined,"json","extractor");
    for (const other of [{base_url:"https://example.org/v1"},{model:"gpt-6.3-astra"},
      {base_url:"https://example.org/v1",model:"gpt-6.3-astra"},{model:"gpt-6-sol"}]) {
      const alternate = await service.save({...input,...other},null);
      await service.generate(alternate,"主持","正文",undefined,"json","writer");
    }
    const bodies = http.request.mock.calls.map(([request])=>JSON.parse(request.body!));
    expect(bodies.map(b=>b.reasoning_effort)).toEqual(["low",undefined,undefined,"low",undefined,undefined]);
    expect(bodies[1].model).toBe("glm-5.3");
  });

  it.each([
    ["openai_compatible", { usage: { prompt_tokens: 117, prompt_tokens_details: { cached_tokens: 64 }, completion_tokens: 11 } }],
    ["gemini", { usageMetadata: { promptTokenCount: 117, cachedContentTokenCount: 64, candidatesTokenCount: 11 } }],
  ] as const)("reports actual token counts for %s without changing the text result", async (provider, telemetry) => {
    const service = createModelService(transport({ ...envelopes[provider]("OK"), ...telemetry }), secretStore());
    const settings = await service.save(config(provider), null);
    const usage = vi.fn();
    const answer = vi.fn();
    await expect(service.generate(settings, "system", "user", undefined, "text", "writer", { usage, answer }))
      .resolves.toBe("OK");
    expect(usage).toHaveBeenCalledExactlyOnceWith({ input_tokens: 117, cached_input_tokens: 64, output_tokens: 11 });
    expect(answer).toHaveBeenCalledExactlyOnceWith("OK");
  });

  it("retains a truncated answer for diagnostics while rejecting a credential echo", async () => {
    const configInput = config("openai_compatible");
    const service = createModelService(transport({ choices: [{
      finish_reason: "length", message: { content: '{"blocks":[' },
    }] }), secretStore());
    const settings = await service.save(configInput, null);
    const answer = vi.fn();
    await expect(service.generate(settings, "system", "user", undefined, "json", "writer", { usage: vi.fn(), answer }))
      .rejects.toMatchObject({ internalReason: expect.stringContaining("finish_reason=length") });
    expect(answer.mock.calls).toEqual([['{"blocks":['], ['{"blocks":[']]);

    const echo = createModelService(transport(envelopes.openai_compatible(configInput.api_key!)), secretStore());
    const echoSettings = await echo.save(configInput, null);
    answer.mockClear();
    await expect(echo.generate(echoSettings, "system", "user", undefined, "text", "writer", { usage: vi.fn(), answer }))
      .rejects.toMatchObject({ internalReason: "provider answer matched configured credential" });
    expect(answer).not.toHaveBeenCalled();
  });

  it.each([
    ["openai_compatible","/v1/chat/completions","Authorization"],
    ["gemini","/v1beta/models/example-model:generateContent","x-goog-api-key"],
    ["anthropic","/v1/messages","x-api-key"],
  ] as const)("forms a %s request, tests before saving and returns redacted settings", async (provider, path, header) => {
    const http = transport(envelopes[provider]("OK"));
    const service = createModelService(http,secretStore());
    const input = config(provider);
    expect(await service.test(null,input)).toEqual({ok:true});
    expect((await service.getPublic(input)).has_api_key).toBe(false);
    const saved = await service.save(input,null);
    expect(saved.has_api_key).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(input.api_key!);
    expect(await service.generate(saved,"SYSTEM","CURRENT TURN")).toBe("OK");
    const req = http.request.mock.lastCall![0];
    expect(req.headers[header]).toContain(input.api_key);
    expect(req.url).toBe(input.base_url+path);
    expect(req.body).toContain("CURRENT TURN");
    expect(req.url+req.body).not.toContain(input.api_key!);
  });
  it("fails closed on foreign endpoints, credential-bearing URLs and explicitly cleared keys", async () => {
    const http = transport(envelopes.openai_compatible("OK"));
    const service = createModelService(http,secretStore());
    const input = config("openai_compatible");
    const saved = await service.save(input,null);
    expect(await service.test(saved,{ ...input,base_url:"https://unrelated.test",api_key:undefined })).toMatchObject({ok:false,error:{code:"MODEL_NOT_CONFIGURED"}});
    await expect(service.save({...input,base_url:"https://example.test/v1?key=unsafe"},saved)).rejects.toThrow("INVALID_INPUT");
    expect((await service.save({...input,api_key:null},saved)).has_api_key).toBe(false);
    expect(http.request).not.toHaveBeenCalled();
  });
  it("maps transport hangs, abort, echoed secrets and upstream errors to bounded safe results", async () => {
    const input = config("anthropic");
    const hanging: HttpTransport = { request: () => new Promise(() => {}) };
    const service = createModelService(hanging,secretStore(),10);
    const saved = await service.save(input,null);
    expect(await service.test(saved)).toMatchObject({ok:false,error:{code:"MODEL_NETWORK_ERROR"}});
    const signal = new AbortController();
    const request = service.generate(saved,"s","u",signal.signal);
    signal.abort();
    await expect(request).rejects.toThrow("GENERATION_FAILED");
    const failure = await createModelService(transport(input.api_key,403),secretStore()).test(null,input);
    expect(JSON.stringify(failure)).not.toContain(input.api_key!);
    const echo = await createModelService(transport(envelopes.anthropic(input.api_key!)),secretStore()).test(null,input);
    expect(echo).toMatchObject({ok:false});
  });
  it("rejects a response marked truncated by the provider", async () => {
    const input = config("openai_compatible");
    const capped = transport({choices:[{ finish_reason:"length", message:{ content:"{}" } }]});
    expect(await createModelService(capped,secretStore()).test(null,input)).toMatchObject({ok:false,error:{code:"GENERATION_FAILED"}});
  });
  it("marks only long Anthropic systems as ephemeral without changing the original text", async () => {
    const http = transport(envelopes.anthropic("OK"));
    const service = createModelService(http, secretStore());
    const settings = await service.save(config("anthropic"), null);
    const short = "甲".repeat(2047);
    const long = short + "乙";
    await service.test(settings);
    await service.generate(settings, short, "两个请求的用户文本相同");
    await service.generate(settings, long, "两个请求的用户文本相同");
    const [probe, small, large] = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(probe.system).toBe("只回复 OK。");
    expect(small.system).toBe(short);
    expect(large.system).toEqual([{ type: "text", text: long, cache_control: { type: "ephemeral" } }]);
    expect(large.messages).toEqual(small.messages);
  });
  it.each([
    [400, { error: { message: "Unknown field: cache_control" } }],
    [400, { error: { message: "Invalid type for 'system': expected a string, but got an array." } }],
    [422, { detail: [{ type: "string_type", loc: ["body", "system"], msg: "Input should be a valid string" }] }],
  ])("retries once for a %i proxy rejecting Anthropic prompt caching, then remembers by endpoint and model", async (status, body) => {
    const ok = { status: 200, headers: {}, text: JSON.stringify(envelopes.anthropic("OK")) };
    const http = { request: vi.fn(async (_req: HttpRequest) => ok)
      .mockResolvedValueOnce({ status, headers: {}, text: JSON.stringify(body) }) };
    const service = createModelService(http, secretStore());
    const input = config("anthropic");
    const settings = await service.save(input, null);
    const system = "稳定原稿".repeat(800);
    await expect(service.generate(settings, system, "首次")).resolves.toBe("OK");
    await expect(service.generate(settings, system, "再次")).resolves.toBe("OK");
    const other = await service.save({ ...input, model: "other-model" }, settings);
    await expect(service.generate(other, system, "另一模型")).resolves.toBe("OK");
    const requests = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(requests.map(req => Array.isArray(req.system))).toEqual([true, false, false, true]);
    expect(requests[1]).toEqual({ ...requests[0], system });
  });
  it("does not remove Anthropic system caching for an unrelated request error", async () => {
    const http = transport({ error: { message: "Invalid model" } }, 400);
    const service = createModelService(http, secretStore());
    const settings = await service.save(config("anthropic"), null);
    await expect(service.generate(settings, "甲".repeat(2048), "问题")).rejects.toMatchObject({ code: "GENERATION_FAILED" });
    expect(http.request).toHaveBeenCalledTimes(1);
  });
  it.each([429, 502, 503, 504])("retries transient HTTP %i with the same payload and deadline", async status => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const http = transport(envelopes.openai_compatible("{}"));
      http.request.mockResolvedValueOnce({ status, headers: {}, text: '{"error":"Unknown parameter: thinking"}' });
      const service = createModelService(http, secretStore());
      const settings = await service.save({ ...config("openai_compatible"), model: "glm-4.7" }, null);
      const result = expect(service.generate(settings, "JSON", "故事", undefined, "json")).resolves.toBe("{}");
      await vi.advanceTimersByTimeAsync(249);
      expect(http.request).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(http.request).toHaveBeenCalledTimes(2);
      const [first, second] = http.request.mock.calls.map(([request]) => request);
      expect(second).toEqual({ ...first, timeoutMs: 89_750 });
      expect(JSON.parse(second!.body!).thinking).toEqual({ type: "disabled" });
    } finally { vi.useRealTimers(); }
  });
  it("caps mixed HTTP and connection-reset retries at two with exponential delays", async () => {
    vi.useFakeTimers();
    try {
      const http = transport({ error: "unavailable" }, 504);
      http.request
        .mockResolvedValueOnce({ status: 502, headers: {}, text: "{}" })
        .mockRejectedValueOnce(new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }));
      const service = createModelService(http, secretStore());
      const settings = await service.save(config("openai_compatible"), null);
      const result = expect(service.generate(settings, "JSON", "故事", undefined, "json"))
        .rejects.toMatchObject({ internalReason: "provider openai_compatible HTTP status=504" });
      await vi.advanceTimersByTimeAsync(250);
      expect(http.request).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(499);
      expect(http.request).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(http.request).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });
  it("honors Retry-After and aborts the wait without sending another request", async () => {
    vi.useFakeTimers();
    try {
      const http = transport(envelopes.anthropic("OK"));
      http.request.mockResolvedValueOnce({ status: 429, headers: { "Retry-After": "2" }, text: "{}" });
      const service = createModelService(http, secretStore());
      const settings = await service.save(config("anthropic"), null);
      const controller = new AbortController();
      const result = expect(service.generate(settings, "主持规则", "本轮剧情", controller.signal))
        .rejects.toMatchObject({ internalReason: "provider request cancelled" });
      await vi.advanceTimersByTimeAsync(1999);
      expect(http.request).toHaveBeenCalledTimes(1);
      controller.abort();
      await result;
      expect(vi.getTimerCount()).toBe(0);
      expect(http.request).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it("leaves connection probes single-shot and skips a retry that cannot fit the deadline", async () => {
    const http = transport({ error: "rate limited" }, 429);
    http.request.mockResolvedValueOnce({ status: 429, headers: {}, text: "{}" })
      .mockResolvedValue({ status: 429, headers: { "retry-after": "60" }, text: "{}" });
    const service = createModelService(http, secretStore(), 500);
    const settings = await service.save(config("anthropic"), null);
    await expect(service.test(settings)).resolves.toMatchObject({ ok: false, error: { code: "GENERATION_FAILED" } });
    expect(http.request).toHaveBeenCalledTimes(1);
    await expect(service.generate(settings, "规则", "本轮剧情")).rejects
      .toMatchObject({ internalReason: "provider anthropic HTTP status=429" });
    expect(http.request).toHaveBeenCalledTimes(2);
  });
  it.each([
    ["openai_compatible", { choices: [{ finish_reason: "length", message: { content: null, reasoning_content: "hidden" } }] }],
    ["gemini", { candidates: [{ finishReason: "MAX_TOKENS" }] }],
    ["anthropic", { stop_reason: "max_tokens", content: [{ type: "thinking", thinking: "hidden" }] }],
  ] as const)("retries explicit token truncation on %s even if only reasoning was produced", async (provider, truncated) => {
    const http = transport(envelopes[provider]('{"events":[]}'));
    http.request.mockResolvedValueOnce({ status: 200, headers: {}, text: JSON.stringify(truncated) });
    const service = createModelService(http, secretStore());
    const settings = await service.save(config(provider), null);
    const answer = vi.fn();
    await expect(service.generate(settings, "提取", "正文", undefined, "json", "extractor", { usage: vi.fn(), answer }))
      .resolves.toBe('{"events":[]}');
    const payloads = http.request.mock.calls.map(([request]) => JSON.parse(request.body!));
    expect(payloads.map(payload => payload.max_tokens ?? payload.generationConfig?.maxOutputTokens)).toEqual([8192, 16_384]);
    expect(answer).toHaveBeenCalledExactlyOnceWith('{"events":[]}');
  });
  it.each([
    ["openai_compatible", { choices: [{ finish_reason: "length", message: { content: "private model output" } }] }, "finish_reason=length"],
    ["gemini", { candidates: [{ finishReason: "UPSTREAM_PRIVATE_STOP", content: { parts: [] } }] }, "finishReason=other"],
    ["anthropic", { stop_reason: "max_tokens", content: [] }, "stop_reason=max_tokens"],
    ["openai_compatible", { choices: [{ message: { content: { private_field: "private model output" } } }] }, "$.choices[0].message.content=invalid_type"],
  ] as const)("keeps %s envelope diagnostics internal and bounded", async (provider,body,cause) => {
    const http = transport(body);
    const service = createModelService(http,secretStore());
    const settings = await service.save(config(provider),null);
    const error = await service.generate(settings,"s","u").catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ModelError);
    if (!(error instanceof ModelError)) throw new Error("Missing provider error");
    expect(error.message).toBe("GENERATION_FAILED");
    expect(error.internalReason).toContain(cause);
    expect(error.internalReason).not.toMatch(/UPSTREAM_PRIVATE_STOP|private model output|private_field/);
    expect(JSON.stringify(error)).not.toContain("internalReason");
    expect(JSON.stringify(error.publicDetail())).not.toContain(cause);
  });
  it.each(["openai_compatible","gemini","anthropic"] as const)("requests provider JSON mode only for %s narrative calls", async provider => {
    const http = transport(envelopes[provider]("OK"));
    const service = createModelService(http, secretStore());
    const input = config(provider);
    const settings = await service.save(input,null);
    await service.test(settings);
    await service.generate(settings,"主持 JSON","测试",undefined,"json");
    const [probe, generation] = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(probe.response_format ?? probe.generationConfig?.responseMimeType).toBeUndefined();
    if (provider === "openai_compatible") expect(generation.response_format).toEqual({ type:"json_object" });
    else if (provider === "gemini") expect(generation.generationConfig.responseMimeType).toBe("application/json");
    else expect(generation.response_format ?? generation.generationConfig).toBeUndefined();
  });
  it.each([
    ["anthropic", "https://api.minimaxi.com/anthropic/v1", "MiniMax-M4", true],
    ["anthropic", "https://api.minimax.cn/anthropic/v1", "MiniMax-M4", true],
    ["anthropic", "https://api.minimax.io/anthropic/v1", "MiniMax-M4", true],
    ["anthropic", "https://api.minimax.io/anthropic/v1", "claude-example", false],
    ["anthropic", "https://example.test", "MiniMax-M4", false],
    ["openai_compatible", "https://api.minimaxi.com/v1", "MiniMax-M4", false],
  ] as const)("scopes M4 effort to native Anthropic model calls (%s, %s, %s)", async (provider, base_url, model, tuned) => {
    const http = transport(envelopes[provider]("OK"));
    const service = createModelService(http, secretStore());
    const settings = await service.save({ ...config(provider), base_url, model, extractor_model: model }, null);
    expect(await service.test(settings)).toEqual({ ok: true });
    expect(http.request).toHaveBeenCalledTimes(1);
    await service.generate(settings, "正文", "玩家输入", undefined, "json", "writer");
    await service.generate(settings, "提取", "正文", undefined, "json", "extractor");
    const [probe, ...storyCalls] = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(probe.max_tokens).toBe(256);
    expect(probe.output_config).toEqual(tuned ? { effort: "low" } : undefined);
    for (const storyCall of storyCalls) {
      expect(storyCall.output_config).toEqual(tuned ? { effort: "low" } : undefined);
      expect(storyCall.max_tokens).toBe(8192);
      expect(storyCall.thinking).toBeUndefined();
    }
  });
  it.each([
    ["openai_compatible","response_format","Unsupported parameter: response_format."],
    ["gemini","responseMimeType",'Unknown name "responseMimeType" at generation_config.'],
  ] as const)("falls back once for a %s proxy rejecting the JSON option", async (provider, option, reason) => {
    const http = transport(envelopes[provider]("{}"));
    http.request.mockResolvedValueOnce({status:400,headers:{},text:JSON.stringify({error:{message:reason}})});
    const service = createModelService(http,secretStore());
    const settings = await service.save(config(provider),null);
    const generate = () => service.generate(settings,"JSON","故事",undefined,"json");
    await expect(generate()).resolves.toBe("{}");
    await expect(generate()).resolves.toBe("{}");
    expect(http.request.mock.calls.map(([req]) => req.body?.includes(option))).toEqual([true,false,false]);
    expect(http.request.mock.calls[0]![0].url).toBe(http.request.mock.calls[1]![0].url);
  });

  it.each([400, 422])("retries HTTP %i with max_completion_tokens and remembers the endpoint and model", async status => {
    const http = transport(envelopes.openai_compatible("{}"));
    http.request.mockResolvedValueOnce({ status, headers: {}, text: JSON.stringify({ error: {
      message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
      param: "max_tokens", code: "unsupported_parameter",
    } }) });
    const service = createModelService(http, secretStore());
    const input = { ...config("openai_compatible"), model: "gpt-6.2-astra" };
    const settings = await service.save(input, null);
    await expect(service.test(settings)).resolves.toEqual({ ok: true });
    const otherEndpoint = await service.save({ ...input, base_url: "https://other.example.test" }, settings);
    for (const target of [settings, { ...settings, model: "other-model" }, otherEndpoint]) {
      await expect(service.generate(target, "JSON", "故事", undefined, "json")).resolves.toBe("{}");
    }
    const budgets = http.request.mock.calls.map(([req]) => {
      const body = JSON.parse(req.body!);
      return [body.max_tokens, body.max_completion_tokens];
    });
    expect(budgets).toEqual([
      [256, undefined], [undefined, 256], [undefined, 8192], [8192, undefined], [8192, undefined],
    ]);
  });

  it.each([
    [401,"response_format is unsupported"],[403,"response_format is unsupported"],[500,"response_format is unsupported"],
    [400,"Unknown model id"],[422,"Prompt exceeded maximum length"],
  ] as const)("does not retry unrelated provider failure %i %s", async (status, message) => {
    const http = transport({error:{message}},status);
    const service = createModelService(http,secretStore());
    const settings = await service.save(config("openai_compatible"),null);
    await expect(service.generate(settings,"JSON","故事",undefined,"json")).rejects.toMatchObject({code:"GENERATION_FAILED"});
    expect(http.request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["glm-4.5", true], ["z-ai/GLM-4.5-AirX", true], ["glm-4.6v-flash", true],
    ["glm-4.7", true], ["z-ai/glm-4.7-flash", true], ["glm-4.7-flashx", true],
    ["glm-5", false], ["glm-5-turbo", false], ["glm-5.1", false], ["glm-5.2", false], ["glm-5.3", false],
    ["glm-5.3-flash", false], ["glm-5.3-flashx", false], ["z-ai/glm-5.4", false],
  ])("disables thinking for %s JSON generation (native JSON mode: %s)", async (model, nativeJson) => {
    const http = transport(envelopes.openai_compatible("{}"));
    const service = createModelService(http,secretStore());
    const settings = await service.save({...config("openai_compatible"),model},null);
    await service.test(settings);
    await service.generate(settings,"主持","本轮剧情",undefined,"text");
    await service.generate(settings,"主持 JSON","本轮剧情",undefined,"json","writer");
    await service.generate(settings,"提取 JSON","本轮正文",undefined,"json","extractor");
    const [probe, plainText, writer, extractor] = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(probe.thinking).toBeUndefined();
    expect(plainText.thinking).toBeUndefined();
    for (const generation of [writer, extractor]) {
      expect(generation.thinking).toEqual({type:"disabled"});
      expect(generation.response_format).toEqual(nativeJson ? {type:"json_object"} : undefined);
    }
  });

  it.each([
    ["https://api.deepseek.com/v1", "deepseek-v4-pro", true],
    ["https://api.deepseek.com", "deepseek-flash", true],
    ["https://relay.example/v1", "deepseek-v4-pro", false],
    ["https://api.deepseek.com/v1", "deepseek-reasoner", false],
  ] as const)("budgets structured requests and probes for %s %s", async (base_url, model, supported) => {
    const http = transport(envelopes.openai_compatible("{}"));
    const service = createModelService(http, secretStore());
    const settings = await service.save({ ...config("openai_compatible"), base_url, model }, null);
    await service.test(settings);
    await service.generate(settings, "主持", "本轮剧情", undefined, "text");
    await service.generate(settings, "主持 JSON", "本轮剧情", undefined, "json", "writer");
    await service.generate(settings, "提取 JSON", "本轮正文", undefined, "json", "extractor");
    await service.generate(settings, "整理 JSON", "分日", undefined, "json", "extractor", undefined, { shortDeadline: true });
    const [probe, plainText, writer, extractor, compact] = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(plainText.thinking).toBeUndefined();
    expect(writer.thinking).toBeUndefined();
    expect(extractor.thinking).toBeUndefined();
    for (const generation of [probe, compact]) {
      expect(generation.thinking).toEqual(supported ? { type: "disabled" } : undefined);
    }
    expect(writer.response_format).toEqual({ type: "json_object" });
    expect(extractor.response_format).toEqual({ type: "json_object" });
  });

  it("caps only the short review, including truncation, without changing the next draft", async () => {
    const http = transport(envelopes.openai_compatible("{}"));
    const service = createModelService(http, secretStore());
    const settings = await service.save({ ...config("openai_compatible"), base_url: "https://api.deepseek.com/v1",
      model: "deepseek-flash" }, null);
    http.request.mockResolvedValueOnce({ status: 200, headers: {}, text: JSON.stringify({
      choices: [{ finish_reason: "length", message: { content: "{" } }] }) });
    await expect(service.generate(settings, "核对", "正文", undefined, "json", "extractor", undefined,
      { shortDeadline: true, compactReview: true })).rejects.toThrow();
    expect(http.request).toHaveBeenCalledTimes(1);
    await service.generate(settings, "主持", "下一轮", undefined, "json", "writer");
    const [review, draft] = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(review).toMatchObject({ thinking: { type: "disabled" }, max_tokens: 1280 });
    expect(draft.max_tokens).toBe(8192);
    expect(draft.thinking).toBeUndefined();
  });

  it.each(["glm-4", "glm-4.1v", "glm-4.4-flash", "glm-50", "custom/my-glm-5.4"])("omits the thinking option for %s", async model => {
    const http = transport(envelopes.openai_compatible("{}"));
    const service = createModelService(http,secretStore());
    const settings = await service.save({...config("openai_compatible"),model},null);
    await service.generate(settings,"JSON","本轮剧情",undefined,"json");
    expect(JSON.parse(http.request.mock.calls[0]![0].body!)).not.toHaveProperty("thinking");
  });

  it("caches each rejected optional capability separately for the same endpoint and model", async () => {
    const http = transport(envelopes.openai_compatible("{}"));
    http.request
      .mockResolvedValueOnce({status:422,headers:{},text:JSON.stringify({detail:[{
        type:"extra_forbidden",loc:["body","thinking"],msg:"Extra inputs are not permitted. Use response_format for output.",
      }]})})
      .mockResolvedValueOnce({status:400,headers:{},text:JSON.stringify({error:{message:"Unknown parameter: response_format"}})});
    const service = createModelService(http,secretStore());
    const input = {...config("openai_compatible"), model:"glm-4.7"};
    const first = await service.save(input,null);
    const otherModel = await service.save({...input,model:"z-ai/glm-4.7-flash"},first);
    const otherEndpoint = await service.save({...input,base_url:"https://other.example.test/v1"},first);
    for (const settings of [first,first,otherModel,otherEndpoint]) {
      await expect(service.generate(settings,"JSON","故事",undefined,"json")).resolves.toBe("{}");
    }
    expect(http.request.mock.calls.map(([req]) => {
      const payload = JSON.parse(req.body!);
      return [payload.thinking?.type ?? null,payload.response_format?.type ?? null];
    })).toEqual([
      ["disabled","json_object"], [null,"json_object"], [null,null], [null,null],
      ["disabled","json_object"], ["disabled","json_object"],
    ]);
  });

  it("caches a GLM-5 relay rejecting thinking while keeping native JSON mode off", async () => {
    const http = transport(envelopes.openai_compatible("{}"));
    http.request.mockResolvedValueOnce({status:422,headers:{},text:'{"error":"Unknown parameter: thinking"}'});
    const service = createModelService(http,secretStore());
    const settings = await service.save({...config("openai_compatible"),model:"glm-5.4"},null);
    const generate = () => service.generate(settings,"JSON","故事",undefined,"json");
    await expect(generate()).resolves.toBe("{}");
    await expect(generate()).resolves.toBe("{}");
    const payloads = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(payloads.map(body => body.thinking?.type)).toEqual(["disabled", undefined, undefined]);
    expect(payloads.every(body => !Object.hasOwn(body, "response_format"))).toBe(true);
  });

  it("does not downgrade thinking for an unrelated HTTP 400 error", async () => {
    const http = transport({error:{message:"Unknown model name. The thinking parameter accepts an object."}},400);
    const service = createModelService(http,secretStore());
    const settings = await service.save({...config("openai_compatible"),model:"glm-4.7"},null);
    await expect(service.generate(settings,"JSON","故事",undefined,"json")).rejects.toMatchObject({code:"GENERATION_FAILED"});
    expect(http.request).toHaveBeenCalledTimes(1);
  });

  it("shares the total timeout between transient retries and capability negotiation", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const request = vi.fn<HttpTransport["request"]>(() => new Promise(() => {}));
      const http: HttpTransport = { request };
      request
        .mockResolvedValueOnce({ status: 503, headers: {}, text: "{}" })
        .mockImplementationOnce(async () => {
          await new Promise<void>(resolve => setTimeout(resolve, 14_000));
          return { status: 422, headers: {}, text: '{"error":"thinking is not supported"}' };
        });
      const service = createModelService(http,secretStore());
      const settings = await service.save({...config("openai_compatible"),model:"glm-4.7",timeout_seconds:15},null);
      const result = expect(service.generate(settings,"JSON","故事",undefined,"json")).rejects.toMatchObject({code:"MODEL_NETWORK_ERROR"});
      await vi.advanceTimersByTimeAsync(14_250);
      expect(request).toHaveBeenCalledTimes(3);
      expect(request.mock.calls.map(([req]) => req.timeoutMs)).toEqual([15_000, 14_750, 750]);
      expect(request.mock.lastCall![0].signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(750);
      await result;
      expect(request.mock.lastCall![0].signal?.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("enforces the 90-second default deadline even if the transport never returns", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const request = vi.fn<HttpTransport["request"]>(() => new Promise(() => {}));
      const service = createModelService({request},secretStore());
      const settings = await service.save(config("openai_compatible"),null);
      const failure = expect(service.generate(settings,"JSON","故事",undefined,"json"))
        .rejects.toMatchObject({code:"MODEL_NETWORK_ERROR",internalReason:"provider request timed out"});
      await vi.advanceTimersByTimeAsync(89_999);
      expect(request).toHaveBeenCalledTimes(1);
      const req = request.mock.calls[0]![0];
      expect(req.timeoutMs).toBe(90_000);
      expect(req.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await failure;
      expect(req.signal?.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("reports the effective default and persists explicit timeouts over SQLite reopen", async () => {
    const sqlite = await createSqliteSandbox();
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      const http = transport(envelopes.openai_compatible("OK"));
      const shared = { http, secrets:secretStore(), storySource };
      const db = sqlite.open();
      const first = await createGameRuntime({...shared,sqlite:db});
      const input = config("openai_compatible");
      expect((await first.getModelConfig()).timeout_seconds).toBe(90);
      const inherited = await first.saveModelConfig(input);
      expect(inherited.timeout_seconds).toBe(90);
      expect(await db.query("SELECT json_type(payload, '$.timeout_seconds') AS configured FROM xl_settings WHERE id='model_config'"))
        .toEqual([{ configured: null }]);
      expect(await first.testModelConnection()).toEqual({ok:true});
      const saved = await first.saveModelConfig({...input,api_key:undefined,timeout_seconds:75});
      expect(PublicModelConfigSchema.parse(saved).timeout_seconds).toBe(75);
      expect(saved.has_api_key).toBe(true);

      const reopened = await createGameRuntime({...shared,sqlite:sqlite.open()});
      expect(await reopened.getModelConfig()).toEqual(saved);
      expect(await reopened.saveModelConfig({...input,api_key:undefined})).toEqual(saved);
      expect(await reopened.testModelConnection({...input,api_key:undefined,timeout_seconds:15})).toEqual({ok:true});
      expect(await reopened.testModelConnection()).toEqual({ok:true});
      const provider = createModelService(http,shared.secrets);
      await provider.generate(saved,"JSON","故事",undefined,"json");
      expect(http.request.mock.calls.map(([request]) => request.timeoutMs)).toEqual([90_000,15_000,75_000,75_000]);
    } finally {
      clock.mockRestore();
      await sqlite.dispose();
    }
  });

  it.each([14,180.1,181,"60"])("rejects invalid timeout %s before contacting a provider", async timeout_seconds => {
    const input = {...config("openai_compatible"),timeout_seconds};
    expect(SaveModelConfigInputSchema.safeParse(input).success).toBe(false);
    const http = transport(envelopes.openai_compatible("OK"));
    const service = createModelService(http,secretStore());
    expect(await service.test(null,input as SaveModelConfigInput)).toMatchObject({ok:false,error:{code:"INVALID_INPUT"}});
    expect(http.request).not.toHaveBeenCalled();
  });
});

describe("independent extractor endpoint", () => {
  const main = { provider: "anthropic", base_url: "https://writer.test", model: "writer-pro" } as const;
  const extractor = { extractor_provider: "openai_compatible", extractor_base_url: "https://extractor.test",
    extractor_model: "glm-5.3" } as const;
  const keys = { api_key: "test-only-writer-key", extractor_api_key: "test-only-extractor-key" };
  const crossSite = { ...main, ...extractor, ...keys };

  function endpoints() {
    return { request: vi.fn(async (request: HttpRequest) => ({
      status: 200, headers: {}, text: JSON.stringify(request.url.endsWith("/messages")
        ? envelopes.anthropic("主模型应答") : envelopes.openai_compatible("{}")),
    })) };
  }

  it("persists only routing settings and sends each role its own protocol and credentials after reopening", async () => {
    const sqlite = await createSqliteSandbox();
    try {
      const http = endpoints();
      const secrets = secretStore();
      const db = sqlite.open();
      const first = await createGameRuntime({ http, secrets, storySource, sqlite: db });
      const saved = await first.saveModelConfig({ ...crossSite, extractor_base_url: extractor.extractor_base_url + "/" });
      const restarted = await createGameRuntime({ http, secrets, storySource, sqlite: sqlite.open() });
      const settings = await restarted.getModelConfig();
      expect(PublicModelConfigSchema.parse(settings)).toEqual(saved);
      expect(settings).toMatchObject({ ...main, ...extractor, has_api_key: true, has_extractor_api_key: true });
      const rows = await db.query<{ payload: string }>("SELECT payload FROM xl_settings WHERE id = 'model_config'");
      expect(rows).toHaveLength(1);
      const persisted = JSON.parse(rows[0]!.payload);
      expect(persisted).toMatchObject({ ...main, ...extractor });
      expect(persisted).not.toHaveProperty("extractor_api_key");
      expect(persisted).not.toHaveProperty("has_extractor_api_key");
      for (const key of Object.values(keys)) {
        expect(JSON.stringify([rows, settings])).not.toContain(key);
      }

      const models = createModelService(http, secrets);
      await expect(models.generate(settings, "系统", "写作", undefined, "json", "writer")).resolves.toBe("主模型应答");
      await expect(models.generate(settings, "系统", "解析", undefined, "json", "extractor")).resolves.toBe("{}");
      const requests = http.request.mock.calls.map(([request]) => request);
      expect(requests.map(request => request.url)).toEqual([main.base_url + "/v1/messages", extractor.extractor_base_url + "/v1/chat/completions"]);
      const [writer, parser] = requests;
      expect(writer!.headers["x-api-key"]).toBe(keys.api_key);
      expect(JSON.stringify(writer)).not.toContain(keys.extractor_api_key);
      expect(JSON.parse(writer!.body!)).toMatchObject({ model: main.model, system: "系统" });
      expect(parser!.headers.Authorization).toBe("Bearer " + keys.extractor_api_key);
      expect(JSON.stringify(parser)).not.toContain(keys.api_key);
      const payload = JSON.parse(parser!.body!);
      expect(payload).toMatchObject({ model: extractor.extractor_model, thinking: { type: "disabled" } });
      expect(payload).not.toHaveProperty("response_format");
    } finally { await sqlite.dispose(); }
  });

  it.each([null, ""])("clears the independent endpoint with %j and keeps same-site extraction", async clear => {
    const http = endpoints();
    const models = createModelService(http, secretStore());
    const saved = await models.save(crossSite, null);
    const edited = await models.save({ ...main, model: "writer-new" }, saved);
    expect(edited).toMatchObject({ ...extractor, has_extractor_api_key: true });
    const fallback = await models.save({ ...main, extractor_base_url: clear }, edited);
    expect(fallback.extractor_base_url).toBeUndefined();
    expect(fallback.extractor_provider).toBeUndefined();
    expect(fallback.has_extractor_api_key).toBeFalsy();
    await models.generate(fallback, "系统", "解析", undefined, "json", "extractor");
    const request = http.request.mock.lastCall![0];
    expect(request.url).toBe(main.base_url + "/v1/messages");
    expect(request.headers["x-api-key"]).toBe(keys.api_key);
    expect(JSON.parse(request.body!)).toMatchObject({ model: extractor.extractor_model });
    expect(await models.test(fallback)).toEqual({ ok: true });
    expect(http.request).toHaveBeenCalledTimes(2);
  });

  it("uses the separate key first, and allows main-key fallback only for the exact protocol and endpoint", async () => {
    const http = endpoints();
    const models = createModelService(http, secretStore());
    const matched = { ...main, extractor_model: "reader", extractor_base_url: main.base_url + "/" };
    const first = await models.save({ ...matched, ...keys }, null);
    expect(first.extractor_provider).toBe(main.provider);
    await models.generate(first, "系统", "解析", undefined, "json", "extractor");
    expect(http.request.mock.lastCall![0].headers["x-api-key"]).toBe(keys.extractor_api_key);
    const shared = await models.save({ ...matched, extractor_api_key: null }, first);
    expect(shared.has_extractor_api_key).toBe(true);
    await models.generate(shared, "系统", "解析", undefined, "json", "extractor");
    expect(http.request.mock.lastCall![0].headers["x-api-key"]).toBe(keys.api_key);

    for (const override of [{ ...matched, extractor_base_url: main.base_url + "/other" },
      { ...matched, extractor_provider: "openai_compatible" as const }]) {
      const foreign = await models.save(override, shared);
      expect(foreign.has_extractor_api_key).toBe(false);
      await expect(models.generate(foreign, "系统", "解析", undefined, "json", "extractor"))
        .rejects.toMatchObject({ code: "MODEL_NOT_CONFIGURED" });
    }
    expect(http.request).toHaveBeenCalledTimes(2);
  });

  it("does not send a stored foreign-site credential to an edited site or reuse it after explicit removal", async () => {
    const http = endpoints();
    const models = createModelService(http, secretStore());
    const saved = await models.save(crossSite, null);
    const edit = { ...main, extractor_base_url: "https://other.test" };
    expect(await models.test(saved, edit)).toMatchObject({ ok: false, error: { code: "MODEL_NOT_CONFIGURED" } });
    const changed = await models.save(edit, saved);
    expect(changed.has_extractor_api_key).toBe(false);
    await expect(models.generate(changed, "s", "u", undefined, "json", "extractor"))
      .rejects.toMatchObject({ code: "MODEL_NOT_CONFIGURED" });
    const restored = await models.save(crossSite, changed);
    const removed = await models.save({ ...main, extractor_api_key: null }, restored);
    expect(removed).toMatchObject({ ...extractor, has_extractor_api_key: false, has_api_key: true });
    await expect(models.generate(removed, "s", "u", undefined, "json", "extractor"))
      .rejects.toMatchObject({ code: "MODEL_NOT_CONFIGURED" });
    expect(http.request.mock.calls.map(([request]) => request.url)).toEqual([main.base_url + "/v1/messages"]);
  });

  it("scrubs both raw and JSON-escaped credentials from diagnostics, including overlapping values", async () => {
    const models = createModelService(endpoints(), secretStore());
    const key = 'test-only-"secret';
    const longer = key + "-second";
    const saved = await models.save({ ...crossSite, api_key: key, extractor_api_key: longer }, null);
    const scrub = await models.diagnosticRedactor(saved);
    const values = [key, longer, JSON.stringify(key).slice(1, -1), JSON.stringify(longer).slice(1, -1)];
    expect(scrub(values.join(" / "))).toBe(values.map(() => "[redacted]").join(" / "));
  });

  it("tests both unsaved endpoints in order without updating credentials and identifies the failing role", async () => {
    const http = endpoints();
    const models = createModelService(http, secretStore());
    expect(await models.test(null, crossSite)).toEqual({ ok: true });
    expect(http.request.mock.calls.map(([request]) => [request.url, Object.values(request.headers)])).toEqual([
      [main.base_url + "/v1/messages", expect.arrayContaining([keys.api_key])],
      [extractor.extractor_base_url + "/v1/chat/completions", expect.arrayContaining(["Bearer " + keys.extractor_api_key])],
    ]);
    expect(await models.getPublic(crossSite)).toMatchObject({ has_api_key: false, has_extractor_api_key: false });
    const upstream = { status: 401, headers: {}, text: JSON.stringify(keys) };
    http.request.mockClear().mockResolvedValueOnce(upstream);
    const writerFailure = await models.test(null, crossSite);
    expect(writerFailure).toMatchObject({ ok: false, error: { message: expect.stringMatching(/主|作家|写作|writer/i) } });
    expect(http.request).toHaveBeenCalledTimes(1);
    http.request.mockClear()
      .mockResolvedValueOnce({ status: 200, headers: {}, text: JSON.stringify(envelopes.anthropic("OK")) })
      .mockResolvedValueOnce(upstream);
    const extractorFailure = await models.test(null, crossSite);
    expect(extractorFailure).toMatchObject({ ok: false, error: { message: expect.stringMatching(/解析|extractor/i) } });
    expect(http.request).toHaveBeenCalledTimes(2);
    for (const key of Object.values(keys)) expect(JSON.stringify([writerFailure, extractorFailure])).not.toContain(key);
  });

  it("rejects malformed independent settings before transport or credential updates", async () => {
    const http = endpoints();
    const models = createModelService(http, secretStore());
    const saved = await models.save(crossSite, null);
    for (const extractor_base_url of ["ftp://bad.test", "https://bad.test/path?key=value",
      "https://user:password@bad.test", "https://bad.test/#frag", "not a URL"]) {
      await expect(models.save({ ...main, extractor_base_url }, saved)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    for (const extractor_api_key of ["line\nbreak", "line\rbreak", "contains\0nul"]) {
      await expect(models.save({ ...main, extractor_api_key }, saved)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    expect(http.request).not.toHaveBeenCalled();
    await models.generate(saved, "系统", "解析", undefined, "json", "extractor");
    expect(http.request.mock.lastCall![0].headers.Authorization).toBe("Bearer " + keys.extractor_api_key);
  });
});

describe("model proposal parsing", () => {
  const sourced = { ...internalFixtures.S01.proposals[0]!, sources: [ruleSources.gateTutorial.path + "#第三段 偷听教学"] };
  const { blocks, ...fields } = sourced;
  const writerJson = JSON.stringify({ blocks });
  const json = JSON.stringify(fields);
  const ctx: StoryContext = { story_version: STORY_VERSION, campaign_id: "c", branch_id: "b", turn_id: "t", generation_attempt_id: "a",
    state_version: 0, session_revision: 0, command: internalFixtures.S01.commands[0]!, state: internalFixtures.S01.initial_state, history: [] };
  const index = createStoryIndex(storySource);

  function response(content: string) {
    return { status: 200, headers: {}, text: JSON.stringify(envelopes.openai_compatible(content)) };
  }
  function replies(first: string, ...rest: string[]) {
    const answers = [first, ...rest];
    const http = transport(envelopes.openai_compatible(answers.pop()!));
    for (const answer of answers) http.request.mockResolvedValueOnce(response(answer));
    return http;
  }
  function outboundMessages(http: ReturnType<typeof transport>) {
    return http.request.mock.calls.map(([req]) => JSON.parse(req.body!).messages as Array<{ content: string }>);
  }
  function stage(messages: Array<{ content: string }>) {
    return messages[0]!.content.match(/^【[^】]+】/u)?.[0];
  }

  it("handles a literal echo locally without changing the host request, reply, or helper call", async () => {
    const text = "您这儿收信么？";
    const action: StoryContext = { ...ctx, command: { ...ctx.command, command_type: "player_action",
      payload: { text: "我问：「" + text + "」" } } };
    const reply = { kind: "dialogue", speaker: "guard", text: "只查路引。" };
    const echo = { kind: "dialogue", speaker: "知宥", text };
    async function run(first: unknown[], firstRuling: unknown) {
      const http = replies(JSON.stringify({ blocks: first, ruling: firstRuling }), '{"suggested_actions":[]}');
      const service = createModelService(http, secretStore());
      const settings = await service.save(config("openai_compatible"), null);
      const rejected = vi.fn();
      const result = await createModelNarrator(service, index, async () => settings, undefined, rejected).propose(action);
      expect(rejected).not.toHaveBeenCalled();
      const requests = outboundMessages(http);
      expect(requests.map(stage)).toEqual(["【正文生成】", "【协议提取】"]);
      return { result, requests };
    }
    const canonical = await run([reply], { items_received: ["信封"] });
    const wrapped = await run([echo, reply], { items_received: [{ item: "信封" }] });
    expect(wrapped).toEqual(canonical);
    expect(wrapped.result.blocks).toEqual([reply]);
    expect(wrapped.result.ruling?.items_received).toEqual(["信封"]);
  });

  it("keeps the usual rewrite path and discards consequences when a player line adds a promise", async () => {
    const action: StoryContext = { ...ctx, command: { ...ctx.command, command_type: "player_action",
      payload: { text: "「我只问问。」" } } };
    const reply = { kind: "dialogue", speaker: "guard", text: "请便。" };
    const bad = { blocks: [{ kind: "dialogue", speaker: "知宥", text: "我只问问。我答应了。" }, reply],
      ruling: { facts: ["已经答应"], items_received: [{ item: "信封" }] } };
    const http = replies(JSON.stringify(bad), JSON.stringify({ blocks: [reply], ruling: {} }), '{"suggested_actions":[]}');
    const service = createModelService(http, secretStore());
    const settings = await service.save(config("openai_compatible"), null);
    const rejected = vi.fn();
    const result = await createModelNarrator(service, index, async () => settings, undefined, rejected).propose(action);
    expect(rejected).toHaveBeenCalledTimes(1);
    expect(outboundMessages(http).map(stage)).toEqual(["【正文生成】", "【正文生成】", "【协议提取】"]);
    expect(result.blocks).toEqual([reply]);
    expect(result.ruling).toEqual({});
  });

  it.each(["{", '{"events":"wrong shape","response_point":{"type":"free_action"}}'])("repairs one invalid form in the same task without rewriting blocks: %s", async invalid => {
    const http = replies(writerJson, invalid, json);
    const service = createModelService(http,secretStore());
    const stored = await service.save(config("openai_compatible"),null);
    const getSettings = vi.fn(async () => stored);
    const trace = vi.fn();
    const failed = vi.fn(async (_context: StoryContext, _reason: string) => {});
    const narrator = createModelNarrator(service,index,getSettings,trace,failed);
    await expect(narrator.propose(ctx)).resolves.toEqual(sourced);
    expect(getSettings).toHaveBeenCalledTimes(1);
    expect(trace).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0]![0]).toBe(ctx);
    expect(failed.mock.calls[0]![1]).toContain(invalid === "{" ? "proposal JSON.parse:" : "$.events=invalid_type");
    expect(trace.mock.calls[0]![0]).toMatchObject({generation_attempt_id:ctx.generation_attempt_id});
    expect(http.request).toHaveBeenCalledTimes(3);
    const [writer, first, retry] = outboundMessages(http);
    expect([writer!, first!, retry!].map(stage)).toEqual(["【正文生成】", "【协议提取】", "【协议提取】"]);
    expect(JSON.parse(first![1]!.content).blocks).toEqual(blocks);
    expectPromptRepair(first![1]!.content, retry![1]!.content);
    expect(retry![0]!.content).toBe(first![0]!.content);
  });

  it("rejects blocks added by the extractor and retries with the same writer text", async () => {
    const changed = "这一句来自填表回复，不能覆盖作者正文。";
    const http = replies(writerJson, JSON.stringify({ ...fields,
      blocks: [{ kind: "narration", text: changed }],
    }), json);
    const service = createModelService(http, secretStore());
    const settings = await service.save(config("openai_compatible"), null);
    const record = vi.fn(async () => {});
    const narrator = createModelNarrator(service, index, async () => settings, undefined, record);
    await expect(narrator.propose(ctx)).resolves.toEqual(sourced);
    const outbound = outboundMessages(http);
    expect(outbound.map(stage)).toEqual(["【正文生成】", "【协议提取】", "【协议提取】"]);
    expectPromptRepair(outbound[1]![1]!.content, outbound[2]![1]!.content);
    expect(JSON.stringify(outbound)).not.toContain(changed);
    expect(record).toHaveBeenCalledWith(ctx, expect.stringContaining("attempts to replace blocks"));
  });
  it("retains three failures and stops after two repairs even when the diagnostics sink fails", async () => {
    const http = replies(writerJson, "private raw response", JSON.stringify({ ...fields, events: 0 }));
    const service = createModelService(http,secretStore());
    const settings = await service.save(config("openai_compatible"),null);
    const failed = vi.fn(async (_context: StoryContext, _reason: string) => { throw new Error("unavailable sink"); });
    const result = createModelNarrator(service,index,async () => settings,undefined,failed).propose(ctx);
    await expect(result).rejects.toMatchObject({code:"INVALID_PROPOSAL",message:"INVALID_PROPOSAL",
      internalReason:expect.stringContaining("$.events=invalid_type")});
    expect(failed).toHaveBeenCalledTimes(2);
    expect(failed.mock.calls[0]![1]).toContain("proposal JSON.parse:");
    expect(failed.mock.calls[0]![1]).not.toContain("private raw response");
    expect(failed.mock.calls[1]![1]).toContain("$.events=invalid_type");
    expect(http.request).toHaveBeenCalledTimes(4);
    expect(outboundMessages(http).map(stage)).toEqual(["【正文生成】", "【协议提取】", "【协议提取】", "【协议提取】"]);
  });
  it.each([
    ["short key shaped like a source", "CG99", "unknown or unloaded", "named_id"],
    ["unknown free text", "private-topic/api_key=secret-value\n", "unknown or unloaded", "other"],
    ["ambiguous loaded sources", "00§5.1", "ambiguous", "numbered"],
  ])("identifies %s by position, match count and digest without disclosing the value", async (_case,ref,issue,shape) => {
    const http = replies(writerJson, JSON.stringify({ ...fields, sources:[sourced.sources[0],ref] }));
    const service = createModelService(http,secretStore());
    const settings = await service.save({...config("openai_compatible"),api_key:"CG99"},null);
    const failed = vi.fn(async () => {});
    const result = await createModelNarrator(service,index,async () => settings,undefined,failed).propose(ctx).catch((e:unknown) => e);
    expect(result).toBeInstanceOf(ModelError);
    if (!(result instanceof ModelError)) throw new Error("Missing narrative error");
    expect(result.internalReason).toContain("proposal sources[1] " + issue + " matches=" + (issue === "ambiguous" ? 4 : 0));
    expect(result.internalReason).toContain("shape=" + shape);
    expect(result.internalReason).toMatch(/sha256=[a-f0-9]{16}$/);
    expect(result.internalReason).not.toContain(ref!.trim());
    expect(failed).toHaveBeenCalledTimes(2);
    expect(http.request).toHaveBeenCalledTimes(4);
    if (shape === "other") for (const [req] of http.request.mock.calls) expect(req.body).not.toContain("secret-value");
  });
  it("redacts unknown Zod paths and arbitrary issue messages while preserving schema positions", () => {
    const summary = summarizeZodIssues([{code:"custom",path:["events",3,"forged-secret-key"],message:"private issue data"}]);
    expect(summary).toBe("$.events[3].[field]=custom");
    const result = () => validateProposal({...sourced,blocks:[{kind:"narration",text:"secret",super_secret_key:"private"}]},ctx);
    expect(result).toThrow(expect.objectContaining({message:"INVALID_PROPOSAL", internalReason: "proposal unexpected fields: $.blocks[0]=unrecognized_keys"}));
  });
  it("reports known usage and budget paths while masking unrecognized telemetry keys and values", () => {
    const paths = [
      ["usage", "prompt_tokens"], ["usage", "prompt_tokens_details", "cached_tokens"],
      ["usage", "input_tokens"], ["usage", "output_tokens"], ["usage", "completion_tokens"],
      ["usage", "cache_read_input_tokens"], ["usage", "cache_creation_input_tokens"],
      ["usageMetadata", "promptTokenCount"], ["usageMetadata", "candidatesTokenCount"],
      ["usageMetadata", "cachedContentTokenCount"], ["max_completion_tokens"], ["max_tokens"],
    ];
    for (const path of paths) {
      const summary = summarizeZodIssues([{ code: "custom", path: [...path, "untrusted-key"], message: "private value" }]);
      expect(summary).toBe("$." + path.join(".") + ".[field]=custom");
    }
  });
  it("preserves distinct reasons for speaker ownership and hidden identity", () => {
    const base = { ...sourced, decision:undefined };
    expect(() => validateProposal({...base,blocks:[{kind:"narration",speaker:"player",text:"密文"}]},ctx))
      .toThrow(expect.objectContaining({internalReason:"proposal blocks[0].speaker speaks for player"}));
    const hidden: StoryContext = {...ctx,state:{ ...ctx.state, identity_known:false,visibility:"unknown_voice" }};
    expect(() => validateProposal({...base,blocks:[{kind:"narration",text:"林姑娘在门后。"}]},hidden))
      .toThrow(expect.objectContaining({internalReason:"proposal block reveals unknown speaker identity"}));
  });
  it("keeps a locked roll through capability fallback and format repair", async () => {
    const resolved = { ...internalFixtures.S01.proposals[1], sources:[] };
    const { blocks: resolvedBlocks, ...resolvedFields } = resolved;
    const http = transport(envelopes.openai_compatible(JSON.stringify(resolvedFields)));
    http.request
      .mockResolvedValueOnce({status:422,headers:{},text:'{"error":"unsupported response_format"}'})
      .mockResolvedValueOnce(response(JSON.stringify({ blocks: resolvedBlocks })))
      .mockResolvedValueOnce(response("{"));
    const service = createModelService(http,secretStore());
    const settings = await service.save(config("openai_compatible"),null);
    const locked: StoryContext = { ...ctx, decision:{
      decision_id:"locked",turn_id:ctx.turn_id,status:"rolled_locked",action_summary:"听清话语",difficulty_dc:10,
      specialty_key:"cunning",bonus:2,success_stakes:"听清",failure_stakes:"被风声盖住",allow_gm_roll:true,allow_player_self_roll:true,
      rule_ref:"00§5.1",roll_source:"player_self_report",raw_roll:8,total:10,succeeded:true,
    } };
    expect(() => validateProposal(sourced,locked))
      .toThrow(expect.objectContaining({internalReason:"proposal decision attempts to reopen locked roll"}));
    await expect(createModelNarrator(service,index,async () => settings).propose(locked)).resolves.toEqual(resolved);
    expect(http.request).toHaveBeenCalledTimes(4);
    const outbound = outboundMessages(http);
    expect(outbound.map(stage)).toEqual(["【正文生成】", "【正文生成】", "【协议提取】", "【协议提取】"]);
    expect(outbound[0]![1]!.content).toBe(outbound[1]![1]!.content);
    expect(JSON.parse(outbound[0]![1]!.content).已定判定).toMatchObject({ 动作: "听清话语" });
    expect(outbound[0]![1]!.content).not.toMatch(/raw_roll|decision_id/u);
    for (const messages of outbound.slice(2)) {
      const user = messages[1]!.content;
      expect(JSON.parse(user).decision).toEqual(locked.decision);
      expect(JSON.parse(user).blocks).toEqual(resolvedBlocks);
    }
  });

  it("reports allowlisted source and context validation failures before any model request", async () => {
    const http = transport(envelopes.openai_compatible(json));
    const service = createModelService(http,secretStore());
    const unavailable = createStoryIndex({ readText: async () => { throw new Error("sensitive local path"); } });
    const narrator = createModelNarrator(service,unavailable,async () => null);
    await expect(narrator.propose(ctx)).rejects.toMatchObject({
      code:"GENERATION_FAILED", message:"GENERATION_FAILED", internalReason:"story context source: STORY_SOURCE_UNAVAILABLE",
    });
    await expect(narrator.propose({...ctx,state_version:-1})).rejects.toMatchObject({
      code:"GENERATION_FAILED", internalReason:"story context schema: $.state_version=too_small",
    });
    expect(http.request).not.toHaveBeenCalled();
  });
  it.each([
    ["absent", undefined, []],
    ["title", ["第三段 偷听教学"], sourced.sources],
    ["qualified alias", ["00§5.1 第三段"], sourced.sources],
    ["numbered chapter", ["00§1.1"], [ruleSources.ordinaryRoll.path + "#1.1 玩家授权与NPC行动"]],
    ["Reflection R8", ["ref-r8"], [charactersPath + "#R8　知宥独自完成刺杀以后，翩翩听见了他的名字"]],
    ["Reflection R0 and R7", ["ref-r0", "01§R7"], [charactersPath + "#R0　她也认出了知宥", charactersPath + "#R7　临别才答的那一句"]],
  ] as const)("normalizes %s source references", async (_label,sources,normalized) => {
    await expect(propose(JSON.stringify({...fields,sources}))).resolves.toEqual({...sourced,sources:normalized});
  });
  it.each([
    ["invented", { ...fields, sources:["private/01#R1"] }],
    ["unloaded", { ...fields, sources:["R99"] }],
    ["ambiguous", { ...fields, sources:["00§5.1"] }],
    ["private field", { ...fields, narrator_notes:"只供主持" }],
    ["forged event", { ...fields, events:[{type:"tutorial_used"}] }],
  ])("continues rejecting %s on both repair attempts", async (_label, payload) => {
    const http = replies(writerJson, JSON.stringify(payload));
    const service = createModelService(http,secretStore());
    const settings = await service.save(config("openai_compatible"),null);
    await expect(createModelNarrator(service,index,async () => settings).propose(ctx)).rejects.toMatchObject({code:"INVALID_PROPOSAL"});
    expect(http.request).toHaveBeenCalledTimes(4);
    expect(outboundMessages(http).map(stage)).toEqual(["【正文生成】", "【协议提取】", "【协议提取】", "【协议提取】"]);
  });

  it.each(["obsolete","aborted"] as const)("sends no next request for an %s attempt", async mode => {
    const http = transport(envelopes.openai_compatible("{"));
    const service = createModelService(http,secretStore());
    const settings = await service.save(config("openai_compatible"),null);
    const abort = new AbortController();
    const record = vi.fn(async () => {
      if (mode === "obsolete") return false;
      abort.abort();
    });
    const narrator = createModelNarrator(service,index,async () => settings,undefined,record);
    await expect(narrator.propose(ctx,abort.signal)).rejects.toMatchObject({
      code: mode === "obsolete" ? "INVALID_PROPOSAL" : "GENERATION_FAILED",
    });
    expect(record).toHaveBeenCalledTimes(1);
    expect(http.request).toHaveBeenCalledTimes(1);
  });

  it.each(["【正文生成】", "【协议提取】"] as const)("cancels an in-flight %s request without starting any more model work", async target => {
    const started = deferred<HttpRequest>();
    const request = vi.fn((req: HttpRequest) => {
      const messages = JSON.parse(req.body!).messages as Array<{ content: string }>;
      if (stage(messages) !== target) return Promise.resolve(response(writerJson));
      started.resolve(req);
      return new Promise<ReturnType<typeof response>>(() => {});
    });
    const service = createModelService({ request }, secretStore());
    const settings = await service.save(config("openai_compatible"), null);
    const cancellation = new AbortController();
    const validate = vi.fn();
    const narrator = createModelNarrator(service, index, async () => settings);
    const result = narrator.propose(ctx, cancellation.signal, validate);
    const sent = await started.promise;
    expect(sent.signal?.aborted).toBe(false);
    cancellation.abort();
    await expect(result).rejects.toMatchObject({ code: "GENERATION_FAILED" });
    expect(sent.signal?.aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(target === "【正文生成】" ? 1 : 2);
    expect(validate).not.toHaveBeenCalled();
  });

  it("answers an out-of-character question without an extractor request or proposed events", async () => {
    const reply = { kind: "ooc_answer", text: "判定结果由本局骰值决定。" };
    const http = replies(JSON.stringify({ blocks: [reply] }));
    const service = createModelService(http, secretStore());
    const settings = await service.save(config("openai_compatible"), null);
    const narrator = createModelNarrator(service, index, async () => settings);
    const ooc: StoryContext = { ...ctx, command: { ...ctx.command,
      command_type: "ooc_question", payload: { text: "这个判定如何处理？" } } };
    await expect(narrator.propose(ooc)).resolves.toMatchObject({ blocks: [reply], events: [] });
    expect(http.request).toHaveBeenCalledTimes(1);
    expect(outboundMessages(http).map(stage)).not.toContain("【协议提取】");
  });

  it("routes a body correction back to the writer and a question correction back to the extractor", async () => {
    const rejectedText = "不应回传的模型草稿";
    const draft = JSON.stringify({ blocks: [{ kind: "narration", text: rejectedText }] });
    const blankQuestion = JSON.stringify({ ...fields, response_point: { type: "npc_question_pending", question: " " } });
    const http = replies(draft, json, writerJson, blankQuestion, json);
    const service = createModelService(http,secretStore());
    const settings = await service.save(config("openai_compatible"),null);
    const privateRule = "Block projection: speaker offstage";
    const validate = vi.fn()
      .mockImplementationOnce(() => { throw new InvalidProposal("Absent character speech",privateRule); });
    const record = vi.fn(async (_ctx: StoryContext, _reason: string) => {});
    const narrator = createModelNarrator(service,index,async () => settings,undefined,record);
    await expect(narrator.propose(ctx,undefined,validate)).resolves.toEqual(sourced);
    expect(validate).toHaveBeenCalledTimes(2);
    expect(record.mock.calls.map(([,reason]) => reason)).toEqual([privateRule,"proposal response_point.question is blank"]);
    const outbound = outboundMessages(http);
    expect(outbound.map(stage)).toEqual(["【正文生成】", "【协议提取】", "【正文生成】", "【协议提取】", "【协议提取】"]);
    expect(expectPromptRepair(outbound[0]![1]!.content, outbound[2]![1]!.content)).toContain("林翩翩此刻没有可见可闻的接触");
    expect(expectPromptRepair(outbound[3]![1]!.content, outbound[4]![1]!.content)).toContain("用非空 question 概括现场的问题");
    expect(outbound[2]![0]!.content).toBe(outbound[0]![0]!.content);
    expect(outbound[4]![0]!.content).toBe(outbound[3]![0]!.content);
    expect(JSON.parse(outbound[1]![1]!.content).blocks).toEqual(JSON.parse(draft).blocks);
    expect(JSON.parse(outbound[3]![1]!.content).blocks).toEqual(blocks);
    expect(JSON.stringify(outbound)).not.toContain(privateRule);
    expect(JSON.stringify(outbound.slice(2))).not.toContain(rejectedText);
  });

  it.each(["GENERATION_FAILED","MODEL_NETWORK_ERROR"] as const)("ends immediately on %s during repair", async code => {
    const service = createModelService(transport(envelopes.openai_compatible("{}")),secretStore());
    const generate = vi.spyOn(service,"generate").mockResolvedValueOnce(writerJson).mockResolvedValueOnce("{")
      .mockRejectedValueOnce(new ModelError(code));
    const record = vi.fn(async () => {});
    const narrator = createModelNarrator(service,index,async () => null,undefined,record);
    await expect(narrator.propose(ctx)).rejects.toMatchObject({code});
    expect(generate).toHaveBeenCalledTimes(3);
    expect(record).toHaveBeenCalledTimes(1);
  });

  async function propose(text: string, target: "writer" | "extractor" = "extractor") {
    const input = config("openai_compatible");
    const http = target === "writer" ? replies(text) : replies(writerJson, text);
    const models = createModelService(http,secretStore());
    const saved = await models.save(input,null);
    const narrator = createModelNarrator(models,index,async () => saved);
    return narrator.propose(ctx);
  }
  const fenced = (body: string, lang = "json") => "```" + lang + "\n" + body + "\n```";
  it.each([
    ["padded JSON", "  \r\n" + json + "\t "],
    ["JSON fence", fenced(json)],
    ["unlabelled fence", fenced(json, "")],
    ["compact JSON fence", "```json " + json + " ```"],
    ["closing fence beside JSON", "```\n" + json + "```"],
    ["padded CRLF fence", "\t\r\n```JSON \t\r\n\r\n" + json + "\r\n\r\n```  \r\n"],
  ])("accepts %s", async (_label, response) => {
    await expect(propose(response!)).resolves.toEqual(sourced);
  });
  it.each([
    ["truncated JSON", json.slice(0, -1)],
    ["truncated JSON inside a fence", fenced(json.slice(0, -1))],
    ["unclosed fence", "```json\n" + json],
    ["wrong language", fenced(json, "javascript")],
    ["leading explanation", "提案如下。\n" + fenced(json)],
    ["trailing explanation", fenced(json) + "\n完。"],
    ["two fences", fenced(json) + "\n" + fenced(json)],
    ["two JSON values", fenced(json + "\n" + json)],
    ["incomplete schema", fenced('{"events":[]}')],
    ["private proposal field", fenced(JSON.stringify({ ...fields, narrator_notes: "只供主持查阅" }))],
    ["private field nested in a block", fenced(JSON.stringify({
      blocks: [{ ...blocks[0], reflection: "私有资料" }],
    })), "writer"],
    ["unknown source", fenced(JSON.stringify({ ...fields, sources: ["invented"] }))],
  ])("rejects %s", async (_label, result, target?: string) => {
    await expect(propose(result!, target === "writer" ? "writer" : "extractor")).rejects.toMatchObject({ code: "INVALID_PROPOSAL" });
  });

  it("routes Stage 2 extraction to optional extractor_model and reports live generation stages", async () => {
    const http = replies(writerJson, json);
    const secrets = secretStore();
    const models = createModelService(http, secrets);
    const saved = await models.save({ ...config("openai_compatible"), model: "writer-pro", extractor_model: "glm-5.3-flash" }, null);
    expect(saved.extractor_model).toBe("glm-5.3-flash");
    const stages: string[] = [];
    const narrator = createModelNarrator(models, index, async () => saved);
    await expect(narrator.propose(ctx, undefined, undefined, stage => stages.push(stage))).resolves.toEqual(sourced);
    expect(stages).toEqual(["writing", "extracting"]);
    const [writer, extractor] = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(writer).toMatchObject({ model: "writer-pro", response_format: { type: "json_object" } });
    expect(extractor).toMatchObject({ model: "glm-5.3-flash", thinking: { type: "disabled" } });
    expect(extractor).not.toHaveProperty("response_format");

    const cleared = await models.save({ ...config("openai_compatible"), model: "writer-pro", extractor_model: null }, saved);
    expect(cleared.extractor_model).toBeUndefined();
  });
});

describe("phase-aware system prompts", () => {
  const parts = { stable: "不变核".repeat(800), active: "今日台本", recalled: "酒车旧事" };
  const flattened = [parts.stable, parts.active, parts.recalled].join("\n\n");
  const cached = (text: string) => ({ type: "text", text, cache_control: { type: "ephemeral" } });

  it("caches the core and current act separately while a recalled act stays uncached", async () => {
    const http = transport(envelopes.anthropic("OK"));
    const service = createModelService(http, secretStore());
    const saved = await service.save(config("anthropic"), null);
    await service.generate(saved, parts, "追问");
    await service.generate(saved, { ...parts, active: "次日台本", recalled: "" }, "换幕");
    await service.generate(saved, { stable: parts.stable, recalled: parts.recalled }, "仅旧事");
    await service.generate(saved, parts, "后台", undefined, "json", "extractor");
    const systems = http.request.mock.calls.map(([req]) => JSON.parse(req.body!).system);
    const tail = { type: "text", text: parts.recalled };
    expect(systems).toEqual([
      [cached(parts.stable), cached(parts.active), tail],
      [cached(parts.stable), cached("次日台本")],
      [cached(parts.stable), tail],
      flattened,
    ]);
  });

  it("retries the same canonical text after rejection and remembers the proxy constraint", async () => {
    const http = transport(envelopes.anthropic("OK"));
    http.request.mockResolvedValueOnce({ status: 400, headers: {}, text: "system must be a string" });
    const service = createModelService(http, secretStore());
    const saved = await service.save(config("anthropic"), null);
    await service.generate(saved, parts, "追问");
    await service.generate(saved, { stable: parts.stable, active: "新幕" }, "继续");
    const [first, fallback, next] = http.request.mock.calls.map(([req]) => JSON.parse(req.body!));
    expect(first.system).toHaveLength(3);
    expect(fallback).toEqual({ ...first, system: flattened });
    expect(next.system).toBe(parts.stable + "\n\n新幕");
  });

  it.each(["gemini", "openai_compatible"] as const)("joins nonempty blocks for %s", async provider => {
    const http = transport(envelopes[provider]("OK"));
    const service = createModelService(http, secretStore());
    const saved = await service.save(config(provider), null);
    await service.generate(saved, parts, "追问");
    await service.generate(saved, { ...parts, active: "" }, "只追问");
    const systems = http.request.mock.calls.map(([req]) => {
      const body = JSON.parse(req.body!);
      return provider === "gemini" ? body.systemInstruction.parts[0].text : body.messages[0].content;
    });
    expect(systems).toEqual([flattened, parts.stable + "\n\n" + parts.recalled]);
  });
});

it("retries one empty DeepSeek JSON completion without mutating subsequent requests", async () => {
  const http = transport(envelopes.openai_compatible("{}"));
  http.request.mockResolvedValueOnce({ status: 200, headers: {}, text: JSON.stringify(envelopes.openai_compatible("  ")) });
  const service = createModelService(http, secretStore());
  const settings = await service.save({ ...config("openai_compatible"), base_url: "https://api.deepseek.com/v1", model: "deepseek-flash" }, null);
  for (let i = 0; i < 2; i++) await expect(service.generate(settings, "JSON", "一幕", undefined, "json")).resolves.toEqual("{}");
  expect(http.request.mock.calls.map(([req]) => JSON.parse(req.body!).response_format?.type)).toEqual(["json_object", undefined, "json_object"]);
});

it("keeps a bounded retry and never treats a filter as an empty stop", async () => {
  const http = transport(envelopes.openai_compatible(""));
  const service = createModelService(http, secretStore());
  const settings = await service.save({ ...config("openai_compatible"), base_url: "https://api.deepseek.com", model: "deepseek-flash" }, null);
  await expect(service.generate(settings, "JSON", "一幕", undefined, "json")).rejects.toMatchObject({code: "GENERATION_FAILED"});
  expect(http.request).toHaveBeenCalledTimes(2);
  http.request.mockResolvedValueOnce({ status: 200, headers: {}, text: JSON.stringify({ choices: [{ finish_reason: "content_filter", message: { content: "" } }] }) });
  await expect(service.generate(settings, "JSON", "两幕", undefined, "json")).rejects.toMatchObject({code: "GENERATION_FAILED"});
  expect(http.request).toHaveBeenCalledTimes(3);
});
