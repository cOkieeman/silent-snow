# Codex 协作交接单：支持后台解析模型（Extractor）使用独立跨站端点与密钥

- **需求背景**：玩家希望主模型（Writer）使用任意中转站（例如小站按次计费的 `克-25-claude-opus-5` / `X-30-gemini-4-argon` 或 Anthropic 接口），同时把后台解析模型（Extractor，每次仅 ~3K 输入）独立指向另一个接口地址与密钥（例如内置智谱官方 `glm-5.3`，仅需 ~2.6–3.5s 且 60 轮总费用不到 ¥0.3）。
- **分工边界（遵循 `AGENTS.md`）**：
  - Codex 仅修改 `packages/contracts/`、`packages/engine/`、`tests/`。
  - 前端组随后对接 `frontend/server/builtinModelLoader.mjs`、`frontend/src/contracts/public.ts`、`frontend/src/api/localEngineAdapter.ts`、`frontend/src/settings/SettingsView.tsx` 与内置线路配置并重新打包。

---

## 一、契约扩展（`packages/contracts/src/public.ts`）

保持 100% 向后兼容（未填独立解析端点时，完全沿用现有同站逻辑）：

1. `ModelSettingsSchema` 新增 2 个可选字段：
   - `extractor_provider: ModelProviderSchema.optional()`
   - `extractor_base_url: z.string().url().max(4096).optional()`
2. `PublicModelConfigSchema` 新增 1 个可选状态字段（绝不暴露密钥本身）：
   - `has_extractor_api_key: z.boolean().optional()`
3. `SaveModelConfigInputSchema` 新增 3 个可空可选字段（传 `null` 或空字符串表示清除独立端点、回退同站）：
   - `extractor_provider: ModelProviderSchema.nullable().optional()`
   - `extractor_base_url: z.string().max(4096).nullable().optional()`
   - `extractor_api_key: z.string().min(1).max(8192).nullable().optional()`
4. 保持既有 `public.json` / `internal.json` 公开边界检查与 `check:fixtures` 全绿。

---

## 二、引擎实现（`packages/engine/src/providers/index.ts`）

1. **规范化与校验（`normalize` & `userInput`）**：
   - `extractor_base_url` 合法性校验与 `base_url` 一致（仅允许 `http:` / `https:`、无凭证/查询串/锚点、去除末尾 `/`）；空字符串或 `null` 时清除 `extractor_base_url` 与 `extractor_provider`。
   - `extractor_api_key` 非空、无换行/NUL 字符校验与 `api_key` 一致。
   - 若仅传了 `extractor_model` 而未传 `extractor_base_url`，保持原有同站行为不变；若传了 `extractor_base_url`，默认 `extractor_provider = input.extractor_provider ?? input.provider`。
2. **独立密钥隔离（`SecretStore`）**：
   - 为独立解析端点生成独立密钥槽位，例如：
     `"xueluo.extractor." + effectiveExtractorProvider + "." + encodeURIComponent(extractorBaseUrl)`。
   - `save()` 遵循与主密钥相同的安全语义：
     - `extractor_api_key === null` 或独立解析端点变更/清除且未提供新密钥时，删除旧槽位或确保不串用旧站密钥；
     - `extractor_api_key` 为非空字符串时写入对应槽位；
     - `getPublic()` 返回 `has_extractor_api_key`（当配置了 `extractor_base_url` 时反映该独立槽位或同端点是否已有可用密钥；未配置独立端点时可省略或为 `false`）。
3. **跨站路由（`generate`）**：
   - 当 `role === "extractor"` 且 `settings.extractor_model` 存在时：
     - 若 `settings.extractor_base_url` 存在：构造独立的 `effective = { provider: settings.extractor_provider ?? settings.provider, base_url: settings.extractor_base_url, model: settings.extractor_model, timeout_seconds: settings.timeout_seconds }`，密钥优先取独立解析槽位（仅当 `effective` 与主模型属于同一 `provider + base_url` 时才允许复用主密钥），并直接交给 `ask(...)`（从而自动享受对应 provider 协议以及 `glm-5.*` 的 `thinking: disabled` + 跳过 `response_format` 规则！）。
     - 若未配置 `extractor_base_url`：保持原逻辑 `{ ...settings, model: settings.extractor_model }` + 主密钥。
4. **脱敏与连接测试（`diagnosticRedactor` & `test`）**：
   - `diagnosticRedactor()` 必须同时对**主密钥**和**独立解析密钥**做脱敏，严禁在诊断日志中泄漏任何一把 Key。
   - `test()`：先测试主模型；若配置了独立解析端点（`extractor_base_url` + `extractor_model`），也顺带测试独立解析端点连通性（两者皆通返回 `{ ok: true }`，任一失败返回清晰错误）。

---

## 三、测试与验收

1. 在 `tests/narrative/providers.test.ts` 补齐单测：
   - 跨协议/跨站点路由：例如主模型为站点 A（`anthropic` 或 `openai_compatible` + Key A），解析模型为站点 B（`openai_compatible` `glm-5.3` + Key B），验证 `role="writer"` 发往站点 A + Key A，`role="extractor"` 发往站点 B + Key B（且命中 `glm-5.*` 的 `thinking: disabled` 规则）；
   - 清除 `extractor_base_url: null` 后平滑回退同站解析；
   - `getPublic()` 与 `diagnosticRedactor()` 不泄漏 `extractor_api_key`；
   - `test()` 同时校验主模型与独立解析端点。
2. 跑通 `npm run check:fixtures`、`npm run typecheck`、`npm test` 后回报改动文件清单即可。
