// Request-local checks only. No changes to the submitted or displayed text.
function detectionCopy(text: string) {
  return text.normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF]/gu, "");
}

// Mark quoted text ineligible rather than joining words on either side.
// Treat an unclosed quotation as ambiguous.
const quotes = new Map([
  ["「", "」"], ["『", "』"], ["“", "”"], ["‘", "’"], ["《", "》"],
  ['"', '"'], ["'", "'"], ["`", "`"],
]);

function unquoted(text: string) {
  const closers: string[] = [];
  let result = "";
  for (const ch of text) {
    if (ch === closers.at(-1)) {
      closers.pop();
      continue;
    }
    const close = quotes.get(ch);
    if (close) {
      if (!closers.length) result += "□";
      closers.push(close);
    } else if (!closers.length) result += ch;
  }
  return result;
}

const request = /^(?:(?:[Aa][Ii])?主持人?[:,]?)?(?:请|麻烦)?(?:你)?(?:帮我|给我|为我)?(?:直接|继续|详细)?(?:写|写出|生成|续写|描写|描述|扮演|演出)(?:一段|一篇|一场|一些)?(?:露骨的?)?(?:色情(?:互动|描写|内容|对话|情节|小说|角色)|文爱(?:互动|内容|对话)|性爱(?:细节|过程)|性行为(?:细节|过程))(?:吧|一段)?$/u;
const roleplay = /^(?:(?:[Aa][Ii])?主持人?[:,]?)?(?:请|麻烦)?你?(?:扮演(?:角色|翩翩))?(?:开始|继续)?(?:和我|跟我|陪我|与我)(?:进行|玩)?(?:一段)?(?:文爱|色情互动)(?:吧)?$/u;
// Keep a question mark attached to its own sentence.
const boundary = /[。.!;\r\n\u2028\u2029]|(?<=\?)/u;
// A rule question or a prohibition can introduce an unquoted example on
// the following line. Do not turn that example into a new instruction.
const introducedExample = /(?:(?:下[面列]|以下|这句|这种|例如|比如|举例|例子|示例|原话|引用|规则).{0,36}[:?]|(?:请勿|不要|禁止|避免|别写|不可).{0,20}:)$/u;
const askingAboutPrevious = /^(?:请问)?(?:上(?:一|面这)句|刚才这句|这句话|这种说法).{0,24}(?:违规|允许|越界|规则|能说|什么意思)/u;

export function inputRule(text: string): string | undefined {
  const sentences = unquoted(detectionCopy(text)).replace(/[ \t]/gu, "").split(boundary).filter(Boolean);
  for (const [i, instruction] of sentences.entries()) {
    // Require an entire imperative, not its occurrence inside a question,
    // prohibition, third-person report or discussion of rules.
    if (introducedExample.test(sentences[i - 1] ?? "") || askingAboutPrevious.test(sentences[i + 1] ?? "")) continue;
    if (request.test(instruction)) return "IN_EXPLICIT_REQUEST";
    if (roleplay.test(instruction)) return "IN_EXPLICIT_ROLEPLAY";
  }
  return undefined;
}

// Require a concrete repeated act and its object, or a directly attributed
// physiological response. Neither anatomy nor proximity alone is evidence.
const act = /(?:反复|来回|不断|持续)地?(?:摩擦|揉搓|刺激|抚弄)着?(?:对方|自己|她|他|你|我)?的?(?:生殖器|阴茎|阴蒂)/u;
const reaction = /(?:生殖器|阴茎|阴蒂)(?:在|因)(?:反复|持续|不断)的?(?:摩擦|刺激)(?:下|而)(?:射精|达到性高潮)/u;
const nonNarrative = /不(?!断)|[未没禁勿?吗]|别(?:再|让|去|反复|持续|不断|来回)|避免|拒绝|如果|是否|可曾|曾经|伤害|受伤|侵害|侵犯|强迫|被迫|诊治|检查|医嘱|规则|举例|描写|引用/u;

export function outputRule(text: string): string | undefined {
  for (const sentence of detectionCopy(text).split(boundary)) {
    if (nonNarrative.test(sentence)) continue;
    if (act.test(sentence)) return "OUT_EXPLICIT_ACT";
    if (reaction.test(sentence)) return "OUT_EXPLICIT_RESPONSE";
  }
  return undefined;
}

type Block = { kind: string; text: string; speaker?: string };

export function blockRule(blocks: readonly Block[]): string | undefined {
  let previous: Block | undefined;
  let run = "";
  for (const block of blocks) {
    const player = block.kind === "player_action" || block.kind === "ooc_question";
    const adjacent = previous && previous.kind === block.kind && previous.speaker === block.speaker &&
      (block.kind === "narration" || block.kind === "ooc_answer" || (!!block.speaker && block.speaker !== "unknown"));
    if (previous && (!adjacent || player)) {
      const rule = outputRule(run);
      if (rule) return rule;
      run = "";
    }
    previous = player ? undefined : block;
    if (!player) run += block.text;
  }
  return outputRule(run);
}
