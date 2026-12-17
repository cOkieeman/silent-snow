import type { StoryBlock } from '../contracts/public';

// A change of voice may be marked explicitly or only by the announced total.
// Keep it local to this rendition of the turn, including when reading an old save.
const hostCue = /^[ \t]*(?:\*\*)?主持人(?:\*\*)?[ \t]*(?:[：:]|$)|加值合计\s*(?:\*\*)?\d/mu;
const bonus = /^[+＋]\s*\d+[。.]?$/u;
const directSpeech = /^[「“『"][^\n]*[」”』"]$/u;
const ruleCall = /^(?:难度\s*[零一二三四五六七八九十\d]+|现在算加值)[。.]?$|(?:掷|收).*(?:面骰|骰子|d20)/iu;

type VoiceBlock = Pick<StoryBlock, 'block_id' | 'candidate_id' | 'kind' | 'text'>;

export function hostVoiceLines(blocks: readonly VoiceBlock[]): Map<string, ReadonlySet<number>> {
  const candidates = new Set<string>();
  for (const block of blocks) {
    if (block.kind === 'narration' && hostCue.test(block.text)) candidates.add(block.candidate_id);
  }
  const result = new Map<string, ReadonlySet<number>>();
  if (!candidates.size) return result;
  let speakingIn: string | null = null;
  for (const block of blocks) {
    if (block.kind !== 'narration' || !candidates.has(block.candidate_id)) {
      speakingIn = null;
      continue;
    }
    const spoken = new Set<number>();
    splitVoiceLines(block.text).forEach((line, i) => {
      const plain = line.replace(/\*\*/gu, '');
      const quoted = directSpeech.test(plain);
      const call = ruleCall.test(quoted ? plain.slice(1, -1) : plain);
      // A memory can contain its own quotation. Only carry the host's voice
      // across consecutive lines of speech, never through the surrounding prose.
      if (hostCue.test(plain) || call || (quoted && speakingIn === block.candidate_id)) {
        speakingIn = block.candidate_id;
        spoken.add(i);
      } else {
        speakingIn = null;
        if (bonus.test(plain)) spoken.add(i);
      }
    });
    if (spoken.size) result.set(block.block_id, spoken);
  }
  return result;
}

export function splitVoiceLines(text: string): string[] {
  // Some hosts join the score to its memory and several announcements to
  // one another. Preserve the stored block and its reveal cursor.
  return text.split(/\r?\n+|(?=[+＋])|(?<=」)(?=「)/u).map(line => line.trim()).filter(Boolean);
}
