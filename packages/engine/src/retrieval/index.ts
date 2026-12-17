import { z } from "zod";
import type { StorySourceLoader } from "@xueluo/contracts/ports";
import { charactersPath, manualPath, originalPath, sourceInventory } from "./manifest.js";
export * from "./manifest.js";

type Book = typeof manualPath | typeof charactersPath;
export const supplementRulesPath = "03_编剧补充规则.md";
export const worldbookPath = "04_原文世界书.json";

const worldbookEntry = z.object({
  id: z.string().trim().min(1), title: z.string().trim().min(1), enabled: z.boolean(),
  keywords: z.array(z.string().trim()), source_ref: z.string().trim().optional(),
  content: z.string().refine(text => text.trim().length > 0),
});
const worldbookFile = z.object({ version: z.literal(1), entries: z.array(z.unknown()) });
export type WorldbookEntry = z.infer<typeof worldbookEntry>;

export interface SourceSection {
  path: Book;
  title: string;
  depth: number;
  line: number;
  anchor?: string;
  start: number;
  end: number;
}

function indexChapters(path: Book, text: string) {
  const sections: SourceSection[] = [];
  const open: SourceSection[] = [];
  let line = 0;
  let offset = 0;
  let anchor: string | undefined;
  for (const row of text.split("\n")) {
    line += 1;
    const heading = /^(#{1,6}) +(.+?)\r?$/.exec(row);
    const marker = /^<a id="([^"]+)"><\/a>\s*$/.exec(row);
    const anchoredLabel = anchor ? /^\*\*(.+?)\*\*(?:\s|$)/u.exec(row) : null;
    const title = heading?.[2] ?? anchoredLabel?.[1];
    if (marker) anchor = marker[1];
    else if (title) {
      const depth = heading ? heading[1]!.length : Math.min(6, (open.at(-1)?.depth ?? 0) + 1);
      while (open.length && open[open.length - 1]!.depth >= depth) open.pop()!.end = offset;
      const section: SourceSection = { path, depth, title, line, start: offset, end: text.length };
      if (anchor) section.anchor = anchor;
      anchor = undefined;
      sections.push(section);
      open.push(section);
    } else if (row.trim()) anchor = undefined;
    offset += row.length + 1;
  }
  return { text, sections, chapterRefs: sections.map(({ title }) => path + "#" + title) };
}

function indexOriginal(text: string) {
  type Entry = { id: number; order: number; start: number; bodyStart: number; end: number; chunk: string };
  const entries = new Map<number, Entry>();
  const order: Entry[] = [];
  let previous: Entry | undefined;
  let chunk = "";
  for (const match of text.matchAll(/^(?:## \[(\d+)\]|<a id="(chunk-\d+)"><\/a>)\r?$/gm)) {
    if (previous) previous.end = match.index!;
    previous = undefined;
    if (match[2]) { chunk = match[2]; continue; }
    const id = Number(match[1]);
    if (!chunk || entries.has(id)) throw new Error("INVALID_STORY_SOURCE");
    previous = { id, order: order.length, start: match.index!, bodyStart: match.index! + match[0].length + 1, end: text.length, chunk };
    entries.set(id, previous);
    order.push(previous);
  }
  return { text, entries, order };
}

// Failed reads are evicted so a temporarily unavailable asset can be retried.
function lazy<T>(read: () => Promise<T>) {
  let result: Promise<T> | undefined;
  return () => (result ??= read().catch(() => { result = undefined; throw new Error("STORY_SOURCE_UNAVAILABLE"); }));
}

export function createStoryIndex(loader: StorySourceLoader) {
  function readByContent<T>(path: string, parse: (text: string) => T) {
    let cached: { text: string; value: T } | undefined;
    return async () => {
      let text: string;
      try { text = await loader.readText(path); }
      catch { throw new Error("STORY_SOURCE_UNAVAILABLE"); }
      if (!cached || cached.text !== text) cached = { text, value: parse(text) };
      return cached.value;
    };
  }
  const books = {
    [manualPath]: readByContent(manualPath, text => indexChapters(manualPath, text)),
    [charactersPath]: readByContent(charactersPath, text => indexChapters(charactersPath, text)),
  };
  const readWorldbook = readByContent(worldbookPath, (text): WorldbookEntry[] => {
    try {
      const parsed = worldbookFile.parse(JSON.parse(text));
      return parsed.entries.flatMap(value => {
        const entry = worldbookEntry.safeParse(value);
        return entry.success ? [entry.data] : [];
      });
    } catch { return []; }
  });
  const original = lazy(async () => indexOriginal(await loader.readText(originalPath)));

  async function section(path: Book, headingOrAnchor: string) {
    const book = await books[path]();
    const found = book.sections.find(item => item.title === headingOrAnchor || item.anchor === headingOrAnchor);
    if (!found) throw new Error("STORY_SECTION_NOT_FOUND");
    return { ...found, text: book.text.slice(found.start, found.end).trimEnd() };
  }

  async function originalEntry(entry: number, neighbors = 1) {
    const book = await original();
    const direct = book.entries.get(entry);
    if (!direct || !Number.isInteger(neighbors) || neighbors < 0 || neighbors > 5) throw new RangeError("INVALID_STORY_ENTRY");
    return book.order.slice(Math.max(0, direct.order - neighbors), direct.order + neighbors + 1).map(found => {
      return { id: found.id, chunk: found.chunk, text: book.text.slice(found.start, found.end).trimEnd() };
    });
  }

  async function quotedPassage(anchor: string): Promise<string[]> {
    const chapter = await section(manualPath, anchor).catch(error => {
      // Workbench overrides can predate the passage. Do not swallow a failed read.
      if (error instanceof Error && error.message === "STORY_SECTION_NOT_FOUND") return null;
      throw error;
    });
    const quoted = chapter?.text.split(/\r?\n/u)
      .map(line => line.startsWith(">") ? line.replace(/^> ?/u, "").replace(/\*\*/gu, "") : "")
      .join("\n").trim();
    return quoted ? quoted.split(/\n\s*\n/u) : [];
  }

  async function fixedIntro() {
    const raw = (await section(manualPath, "fixed-intro")).text;
    // Markdown specifies presentation. Keep the author's words, numbered paragraphs and blank lines.
    const quoted = raw.split(/\r?\n/).filter(line => line.startsWith(">"));
    if (quoted.length === 0) throw new Error("INVALID_STORY_SOURCE");
    return quoted.map(line => line.replace(/^> ?/, "").replace(/^## /, "").replace(/\*\*/g, "")).join("\n");
  }

  return {
    section, originalEntry, fixedIntro,
    heInvitation: () => quotedPassage("he-again"),
    async banquetAfterword(partOnePrinted = false): Promise<string[]> {
      const paragraphs = await quotedPassage("banquet-pe-epilogue");
      if (!paragraphs.length) return ["次年冬至，桂林守住了。永历六年，李定国率军大举反攻。永历八年夏末，扬州光复。"];
      if (!partOnePrinted) return paragraphs;
      // §7.4 gives this one alternate paragraph outside the public quote.
      // Never expose the adjacent instructions or overwrite unrelated editor prose.
      return paragraphs.map(line => line === "当初在北京未能刊印的那部《狮驼国》，终于有一家书坊愿意替你刻了。为了这桩事，你们便在桂林住了下来。"
        ? "桂林有家书坊，正等着你写完《狮驼国》的下半部。为了这桩事，你们便在桂林住了下来。" : line);
    },
    async fullBook(path: Book) { return (await books[path]()).text; },
    async fullBookWithRefs(path: Book) {
      const { text, chapterRefs } = await books[path]();
      return { text, chapterRefs: [...chapterRefs] };
    },
    async supplementRules(): Promise<string | null> {
      // Read through the host each time so hot-loaded rules take effect on the next turn.
      try {
        const text = await loader.readText(supplementRulesPath);
        return text.trim() ? text : null;
      } catch {
        return null;
      }
    },
    async worldbook(): Promise<WorldbookEntry[]> {
      try {
        return (await readWorldbook()).map(entry => ({ ...entry, keywords: [...entry.keywords] }));
      } catch {
        return [];
      }
    },
    async opening() { return { intro: await fixedIntro(), narration: gateOpening }; },
    async chapters(path: Book) { return (await books[path]()).sections.map(item => ({ ...item })); },
    async verifySourceFiles() {
      if (!loader.readBytes) throw new Error("STORY_BYTES_UNAVAILABLE");
      const results: { path: string; matches: boolean }[] = [];
      for (const entry of sourceInventory) {
        const bytes = await loader.readBytes(entry.path);
        const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer);
        const sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
        results.push({ path: entry.path, matches: bytes.length === entry.size && entry.sha256 === sha256 });
      }
      return results;
    },
    async searchOriginal(keyword: string, limit = 8) {
      if (!keyword.trim() || keyword.length > 200 || !Number.isInteger(limit) || limit < 1 || limit > 40) throw new RangeError("INVALID_STORY_QUERY");
      const book = await original();
      const hits: { id: number; chunk: string }[] = [];
      let from = 0;
      while (hits.length < limit) {
        const match = book.text.indexOf(keyword, from);
        if (match < 0) break;
        // Map a literal hit to its indexed source entry, without allocating 117,621 substrings.
        let low = 0;
        let high = book.order.length;
        while (low < high) {
          const mid = Math.floor((low + high) / 2);
          if (book.order[mid]!.start <= match) low = mid + 1;
          else high = mid;
        }
        const found = book.order[low - 1];
        from = match + keyword.length;
        if (found && match >= found.bodyStart && from <= found.end) {
          hits.push({ id: found.id, chunk: found.chunk });
          from = found.end;
        }
      }
      return hits;
    },
  };
}

export type StoryIndex = ReturnType<typeof createStoryIndex>;

const gateOpeningLeadV245 = [
  "顺治六年二月初十，傍晚。你叫方知宥，今年二十五岁，头一回来北京。永定门外落着小雪，队伍才往前挪了一步，路旁木栏上又积了一层白。",
  "这几年，你在南边替人抄书、写信，得空就写自己的《狮驼国》。上半部已经写完，听说京城书坊多，你想打听打听，有没有哪家肯先印这半部。",
  "扬州城破那年，你和林翩翩分别，算来已经四年。她如今在哪儿，你没有消息。偶尔想起扬州，也只是些零零碎碎的影子。",
  "从山东地界过来，你身上就有些发热。风钻进领口，后颈倒是凉的。你本打算进城先找家客店，好生睡一晚。",
];

const gateOpeningLeadLegacy = [
  "顺治六年二月初十，傍晚。你叫方知宥，今年二十五岁，头一回来北京。永定门外落着小雪，队伍才往前挪了一步，路旁木栏上又积了一层白。",
  "这几年，你在南边替人抄书、写信，得空就写自己的《狮驼国》。上半部已经写完，听说京城书坊多，你想带稿子去问问，有没有哪家肯先印这半部。",
  "扬州城破那年，你和林翩翩分别，算来已经四年。她如今在哪儿，你没有消息。偶尔想起扬州，也只是些零零碎碎的影子。",
  "《狮驼国》的手稿和你手抄的禁书《扬州十日记》分开收着。你穿一领有夹层的旧棉袍，行囊里有旧毡帽、秃笔、半块墨。盘缠够在京里住些日子，还留得出回南的路费。",
  "从山东地界过来，你身上就有些发热。风钻进领口，后颈倒是凉的。你本打算进城先找家客店，好生睡一晚。",
];

const gateOpeningTail = (guest: string) => [
  "门洞里支着一张桌子。当差的问过" + guest + "，挥手让他过去。轮到下一人，那只手才贴上额头，就把人叫到桌旁等着。前头的高个子踮脚看了看：「近来进城怎么查得这样严？」矮个子凑到他跟前，回话时声音压得很低，隔着风，你听不清。",
  "你要不要凑近一点偷听？",
];

// Keep the already delivered opening recognizable after a save upgrade.
export const gateOpening = [
  ...gateOpeningLeadV245,
  ...gateOpeningTail("桌前那汉子的姓名、来处，伸手探了探他的额头"),
].join("\n\n");

const gateOpeningV245 = [
  ...gateOpeningLeadV245,
  ...gateOpeningTail("姓名、来处，伸手探了探那人的额头"),
].join("\n\n");

const gateOpeningV24 = [
  ...gateOpeningLeadLegacy,
  ...gateOpeningTail("姓名、来处，伸手探了探那人的额头"),
].join("\n\n");

const gateOpeningV22 = [
  ...gateOpeningLeadLegacy,
  "门洞里支着一张桌子。当差的问了姓名、来处，挥手放过一人。下一人脸上烧得通红，被叫到桌旁等着。前头的高个子踮脚看了看：「近来进城怎么查得这样严？」矮个子凑到他跟前，回话时声音压得很低，隔着风，你听不清。",
  "你就在他俩身后，你要不要偷听？",
].join("\n\n");

export function isGateOpening(text: string): boolean {
  if (text === gateOpening || text === gateOpeningV245 || text === gateOpeningV24 || text === gateOpeningV22) return true;
  // v19.0 and v20.0 saved the engine's rendition of the six opening beats.
  return text.startsWith("顺治六年二月初十，傍晚。你叫方知宥，今年二十五岁，头一回来北京。城南永定门外，你随着队伍往前挪了一步。\n\n") &&
    text.endsWith("你前头还有几个人，尚未轮到你。你想怎么做？");
}
