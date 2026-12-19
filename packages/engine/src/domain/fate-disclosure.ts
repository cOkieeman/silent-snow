// The writer receives only survival, so even a correct guess would disclose a roll.
// Keep a number next to a die/result cue. Dates, quantities and the name "d20"
// can all occur in the same scene without reporting the face of the die.
const numeral = /(?:\d{1,2}|[零一二三四五六七八九十两兩壹贰貳叁參肆伍陆陸柒捌玖拾]{1,3})/u.source;
const face = numeral + /(?=$|[点點](?![点點钟鐘半刻儿兒])|[上,。.!?、:;…—/()【】])/u.source;
const label = /骰[子面值点點]?|色子|[点點][数數]|[报報][点點]|d20|rawroll/u.source;
const action = /[掷擲](?:出|得|到|了|的)|[投摇搖扔]出/u.source;
const landing = /(?:骰|色子|d20)[^。.!?]{0,32}?(?:停在|落在|定在|落地|落定|停下|朝上|向上|翻出|[显顯]示|[给給]出)/u.source;
const link = /(?:[结結]果|[点點][数數]|一[个個]|[的为為是得出了个個来來:=,—…→()【】]){0,8}/u.source;
const report = new RegExp(`(?:${label}|${action}|${landing})${link}${face}`, "iu");
// A terse "十五点。" can stand on its own. In isolation 一点 and 两点
// are also everyday quantities, so require a cue for those two forms.
const standalone = new RegExp(`(?:^|[。.!?])(?!(?:一|两|兩)[点點])${numeral}[点點](?=$|[。,.!?、:;…—])`, "u");

export function reportsFateRoll(text: string): boolean {
  const plain = text.normalize("NFKC").replace(/[\s\u200b-\u200d*_~\x60"'「」『』“”]/gu, "");
  return report.test(plain) || standalone.test(plain);
}
