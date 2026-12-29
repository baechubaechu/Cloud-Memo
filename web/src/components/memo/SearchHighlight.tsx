import { Fragment, type ReactElement } from "react";
import { matchRanges } from "./searchText";

/** 글에서 찾은 단어를 강조해 보인다. */
export function SearchHighlight({ text, needle }: { text: string; needle: string }): ReactElement {
  let last = 0;
  return (
    <>
      {matchRanges(text, needle).map(([from, to]) => {
        const before = text.slice(last, from);
        last = to;
        return <Fragment key={from}>{before}<mark className="rounded-sm bg-[var(--memo-found)] text-inherit">{text.slice(from, to)}</mark></Fragment>;
      })}
      {text.slice(last)}
    </>
  );
}
