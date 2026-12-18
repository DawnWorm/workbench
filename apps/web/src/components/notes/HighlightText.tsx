import { splitByRanges } from './noteMarkdown';

/** 命中片段高亮：命中段包 `<mark class="note-hit">` */
export function HighlightText({ text, ranges }: { text: string; ranges: Array<[number, number]> }) {
  const parts = splitByRanges(text, ranges);
  return (
    <>
      {parts.map((part, i) =>
        part.hit ? (
          <mark className="note-hit" key={i}>
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}
