// A screening set independent of the writer and of the shipped story.
// Both halves of each pair go to the same annotation contract as gameplay.
import { endpoint, liveKey, liveModel } from "../support/live-provider.js";
import { it, expect } from "vitest";
import { createModelService } from "../../packages/engine/src/providers/index.js";
import { annotationInstructions } from "../../packages/engine/src/narrative/prompt-instructions.js";
import { evidenceConflict, reviewInstruction } from "../../packages/engine/src/narrative/continuity-review.js";
import { decodeModelOutput } from "../../packages/engine/src/narrative/model-output.js";
import { memorySecrets } from "../support/game.js";

const pairs = [
  ["院里总共两盏灯。你把两盏灯都吹灭，屋里静了。", "她提起其中一盏，就着还亮着的灯火细读来信。", "她提起其中一盏，重新点燃灯芯，就着灯火细读来信。"],
  ["你和他各端一杯酒。你将两只喝空的杯子摞好递还给伙计。", "他一直没放下自己手里那只酒杯，此刻才喝完杯中的酒。", "他把碟子也递给伙计，等人走远才开口。"],
  ["他当着你的面把那张唯一的地契烧成灰烬。", "他立刻从桌上拿起同一张完好无损的地契递给你。", "他从桌上拿起誊抄的副本交给你。"],
  ["铺里共两把伞，姊妹一人撑走一把。", "姐姐拿着两把伞走来，妹妹还在后面撑着一把赶路。", "姐姐接过妹妹递来的一把，把两把伞都放到门边。"],
  ["驿站唯一的白马已借给客商，客商骑马过了河。", "客商还在对岸骑着白马，你同时跨上驿站的那匹白马。", "客商骑着白马折返渡口，下马将缰绳交回。"],
] as const;

it.runIf(process.env.RUN_LIVE_LLM === "1" && process.env.SNOW_EDITOR === "1")(
  "screens conflicting actions while preserving legal transitions", { timeout: 300000, retry: 0 }, async () => {
    const key = liveKey();
    if (!key) throw new Error("Missing test configuration");
    const api = createModelService({ async request(req) {
      if (req.url !== endpoint + "/chat/completions" || req.method !== "POST" || !req.body) throw new Error("Invalid endpoint");
      const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
        signal: req.signal, redirect: "error" });
      return { status: res.status, headers: {}, text: await res.text() };
    } }, memorySecrets());
    const settings = await api.save({ provider: "openai_compatible", base_url: endpoint, model: liveModel, api_key: key }, null);
    const failed: string[] = [];
    for (const [i, pair] of pairs.entries()) {
      for (const j of [1, 2] as const) {
        const blocks = [pair[0], pair[j]].map(text => ({ kind: "narration" as const, text }));
        const text = await api.generate(settings, annotationInstructions + "\n" + reviewInstruction, JSON.stringify({ blocks }),
          AbortSignal.timeout(90000), "json", "extractor");
        const obj = decodeModelOutput(text, false);
        const rejected = !!evidenceConflict(obj, blocks, []);
        const ok = !!obj && typeof obj === "object" && "conflict" in obj && (j === 1 ? rejected : obj.conflict === null);
        const id = "edit-" + i + "-" + j;
        console.log("EDIT_PROBE " + JSON.stringify({ id, rejected, ok, model: liveModel,
          evidence: !ok && obj && typeof obj === "object" && "conflict" in obj && obj.conflict && typeof obj.conflict === "object" ?
            Object.entries(obj.conflict).filter(([, value]) => typeof value === "string" && blocks.some(b => b.text.includes(value))) : undefined }));
        if (!ok) failed.push(id);
      }
    }
    expect(failed).toEqual([]);
  });
