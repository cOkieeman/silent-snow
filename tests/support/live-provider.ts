// Keep credentials tied to a fixed provider, even with both keys installed.
const selected = process.env.SNOW_LIVE_PROVIDER?.trim() || "glm";
if (selected !== "glm" && selected !== "deepseek" && selected !== "deepseek-pro") throw new Error("Unknown SNOW_LIVE_PROVIDER");
const deepseek = selected !== "glm";
export const endpoint = deepseek ? "https://api.deepseek.com/v1" : "https://open.bigmodel.cn/api/coding/paas/v4";
export const liveModel = selected === "deepseek" ? "deepseek-flash" : deepseek ? "deepseek-v4-pro" : "glm-5.3";
export const liveKey = () => (deepseek ? process.env.DEEPSEEK_API_KEY : process.env.GLM_API_KEY)?.trim();
