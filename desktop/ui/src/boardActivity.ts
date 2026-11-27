import { boardItems, isGroupOutline, isIconItem, type BoardItem } from "./boardObjects";
import { defaultBoardIcon, iconInfo } from "./boardIcons";
import type { Diagram } from "./boardDocument";

export type BoardActivity = { id: number; text: string; expiresAt: number; delay: number; showWhenHidden?: boolean };

const addedShape = { square: "Added a square.", rectangle: "Added a rectangle.", circle: "Added a circle.",
  triangle: "Added a triangle.", line: "Added a line.", text: "Added text." };

function connectionActivity(item: Extract<BoardItem, { kind: "connection" }>, previous?: BoardItem) {
  if (previous?.kind === "connection" && previous.from === item.from && previous.to === item.to) return;
  return `Connected ${item.label}.`;
}

function describeChange(item: BoardItem, previous?: BoardItem) {
  if (item.kind === "connection") return connectionActivity(item, previous);
  if (item.kind === "icon") {
    if (item.icon === defaultBoardIcon) return;
    if (previous?.kind === "icon" && previous.icon !== defaultBoardIcon) return;
    return `Added the ${item.text || iconInfo(item.icon).name} icon.`;
  }
  if (previous) return;
  if (isGroupOutline(item)) return `Grouped services in ${item.groupLabel}.`;
  if (item.kind === "service") return `Added ${item.text}.`;
  return addedShape[item.kind];
}

const activityFields = ["shapes", "objects", "cards", "arrow", "links", "sketchArrows", "groups"] as const;

type ActivityChange = { item: BoardItem; message: string };

function planMessages(changes: ActivityChange[], before: Map<string, BoardItem>) {
  const nodes = changes.map(({ item }) => item).filter(isIconItem)
    .filter(item => !before.has(item.id)).map(item => item.text ?? iconInfo(item.icon).name);
  if (!nodes.length) {
    const messages = changes.map(({ message }) => message);
    if (changes.some(({ item }) => isGroupOutline(item))) messages.push("Arranged diagram.");
    return messages;
  }
  const names = nodes.join(", ");
  const relationships = changes.filter(({ item }) => item.kind === "connection" || isGroupOutline(item))
    .map(({ message }) => message).join("\n");
  return [`Found: ${names}.`, `Added: ${names}.`, ...(relationships ? [relationships] : []), "Arranged diagram."];
}

export function recordActivity(previous: Diagram, next: Diagram, activity: BoardActivity[], now: number, planned: boolean) {
  if (activityFields.every(field => previous[field] === next[field])) return activity;
  const before = new Map(boardItems(previous).map(item => [item.id, item]));
  const after = boardItems(next);
  const changes = after.flatMap(item => {
    const message = describeChange(item, before.get(item.id));
    return message ? [{ item, message }] : [];
  });
  const messages = planned ? planMessages(changes, before) : changes.map(({ message }) => message);
  if (next.sketchArrows.length > previous.sketchArrows.length) messages.push("Added an arrow.");
  return appendActivity(activity, messages, now);
}

export function appendActivity(activity: BoardActivity[], messages: string[], now: number, showWhenHidden?: boolean) {
  if (!messages.length) return activity;
  const lastId = activity.at(-1)?.id ?? 0;
  return [...activity, ...messages.map((text, index) => ({
    text, id: lastId + index + 1, expiresAt: now + 5200, delay: index * 230, showWhenHidden,
  }))].slice(-4);
}

