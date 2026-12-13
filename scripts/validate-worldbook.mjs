// Shared by manuscript sync and native client builds. Inspect only, never rewrite the author's text.
export function validateWorldbook(text) {
  const errors = [];
  const warnings = [];
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    return { errors: ["04_原文世界书.json 解析失败 " + error.message], warnings };
  }
  if (!doc || typeof doc !== "object" || doc.version !== 1 || !Array.isArray(doc.entries)) {
    errors.push('04_原文世界书.json 顶层必须为 { "version": 1, "entries": [...] }');
  } else {
    const seenIds = new Set();
    const seenTitles = new Set();
    const seenContent = new Set();
    const junkTail = /([。！？…—”」』])\s*(?:[\]］]|[\\/`<>$+@!&:~^(){}|,;0-9A-Za-z"'])+$/u;
    const uiNoise = /關閉對話方塊|载入此存盘|是否初始化所有设定|解锁条件：阅读/u;
    for (const [idx, entry] of doc.entries.entries()) {
      if (!entry || typeof entry !== "object") {
        errors.push(`04_原文世界书.json entries[${idx}] 不是有效对象`);
        continue;
      }
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      const title = typeof entry.title === "string" ? entry.title.trim() : "";
      const content = typeof entry.content === "string" ? entry.content.trim() : "";
      if (!id) errors.push(`04_原文世界书.json entries[${idx}] 缺少非空 id`);
      else if (seenIds.has(id)) errors.push(`04_原文世界书.json 存在重复 id: ${id}`);
      else seenIds.add(id);
      if (!title) errors.push(`04_原文世界书.json [${id || idx}] 缺少非空 title`);
      if (typeof entry.enabled !== "boolean") errors.push(`04_原文世界书.json [${id || idx}] enabled 必须为布尔值`);
      if (!Array.isArray(entry.keywords) || entry.keywords.some(k => typeof k !== "string")) errors.push(`04_原文世界书.json [${id || idx}] keywords 必须为字符串数组`);
      if (entry.source_ref !== undefined && typeof entry.source_ref !== "string") {
        errors.push("04_原文世界书.json [" + (id || idx) + "] source_ref 必须为字符串");
      }
      if (!content) {
        errors.push(`04_原文世界书.json [${id || idx}] content 不能为空`);
        continue;
      }
      if (seenTitles.has(title)) warnings.push("04_原文世界书.json [" + id + "] 标题重复，同名词条同轮只取首个命中项");
      if (seenContent.has(content)) warnings.push("04_原文世界书.json [" + id + "] 与前面词条的正文相同");
      if (entry.content.length > 2400) warnings.push("04_原文世界书.json [" + id + "] 超过单轮世界书总预算 2400 字符，正文会被截断");
      seenTitles.add(title);
      seenContent.add(content);
      if (uiNoise.test(content)) errors.push(`04_原文世界书.json [${id || idx}] 含疑似菜单/UI解包噪声`);
      for (const [lno, line] of content.split(/\r?\n/).entries()) {
        if (junkTail.test(line)) {
          errors.push(`04_原文世界书.json [${id || idx}] 第 ${lno + 1} 行末尾含疑似解包残留字符`);
        }
      }
    }
  }
  return { errors, warnings };
}
