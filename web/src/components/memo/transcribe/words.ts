/** 엔진이 주는 조각. 낱말이 아니라 글자 하나일 때도 많다. join 이면 앞에 붙인다. 줄바꿈도 조각으로 온다. */
export type Word = { text: string; join?: boolean };

export function joinWords(words: Word[]): string {
  let text = "";
  for (const word of words) text += word.join || !text || text.endsWith("\n") ? word.text : ` ${word.text}`;
  return text
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
