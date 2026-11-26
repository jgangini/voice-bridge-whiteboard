import { Fragment } from "react";
import { boardServiceMentions } from "./boardVoiceServices";
import "./boardCaptions.css";

type ServiceMention = { start: number; end: number; name: string };

export function BoardCaptions({ text, mentions }: { text?: string; mentions?: ServiceMention[] }) {
  if (!text) return null;
  let offset = 0;
  const segments = (mentions ?? boardServiceMentions(text)).map(({ start, end, name }) => {
    const before = text.slice(offset, start);
    offset = end;
    return <Fragment key={`${start}-${name}`}>
      {before}<mark className="board-caption-service">{name}</mark>
    </Fragment>;
  });
  return <div className="board-captions" role="region" aria-label="Live captions">
    <p>{segments}{text.slice(offset)}</p>
  </div>;
}
