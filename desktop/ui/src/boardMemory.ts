import { boardLabel, serviceItem } from "./boardObjects";
import type { Diagram } from "./boardDocument";

export type TurnReferences = { ids: string[]; edges?: { from: string; to: string }[] };
type DirectedLink = { from: string; to: string };
type ManualEdit = { kind: "removedNode"; id: string; label: string } |
  (DirectedLink & { kind: "addedLink" | "removedLink"; fromLabel: string; toLabel: string });
export type BoardMemory = { lastAdded: string[]; lastEdited: string[]; turns?: (TurnReferences & { text: string })[]; manualEdits?: ManualEdit[] };

function labelledObjects(diagram: Diagram) {
  return [...diagram.objects, ...diagram.cards.map(serviceItem)].flatMap(item => {
    const label = boardLabel(item)?.trim();
    return label ? [{ id: item.id, label, icon: "icon" in item ? item.icon : undefined }] : [];
  });
}

function changedLabels(before: ReturnType<typeof labelledObjects>, current: ReturnType<typeof labelledObjects>) {
  const previous = new Map(before.map(item => [item.id, item]));
  const present = new Set(current.map(item => item.id));
  const added: string[] = [], edited: string[] = [];
  for (const item of current) {
    const prior = previous.get(item.id);
    if (!prior) added.push(item.id);
    else if (prior.label !== item.label || prior.icon !== item.icon) edited.push(item.id);
  }
  return { added, edited, present };
}

function captureTurn(utterance: string | undefined, references: TurnReferences, present: Set<string>) {
  const text = utterance?.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  if (!text) return;
  const ids = [...new Set(references.ids)].filter(id => present.has(id)).slice(0, 8);
  if (!ids.length) return;
  const edges = references.edges?.filter(edge => ids.includes(edge.from) && ids.includes(edge.to)).slice(0, 3);
  return { text: [...text].slice(0, 160).join(""), ids, edges };
}

function directedLinks({ links, arrow }: Diagram): DirectedLink[] {
  return [...(links ?? []), ...(arrow ? [{ from: `service-${arrow.from}`, to: `service-${arrow.to}` }] : [])];
}

function hasLink(links: DirectedLink[], { from, to }: DirectedLink) {
  return links.some(link => link.from === from && link.to === to);
}

function linkEdits(links: DirectedLink[], other: DirectedLink[], labels: Map<string, string>, kind: "addedLink" | "removedLink") {
  return links.flatMap(({ from, to }) => {
    const fromLabel = labels.get(from), toLabel = labels.get(to);
    return fromLabel && toLabel && !hasLink(other, { from, to })
      ? [{ kind, from, to, fromLabel, toLabel }] : [];
  });
}

function rememberManualEdits(previous: ReturnType<typeof labelledObjects>, current: ReturnType<typeof labelledObjects>,
  previousLinks: DirectedLink[], currentLinks: DirectedLink[], remembered: ManualEdit[], manual: boolean) {
  const before = new Map(previous.map(({ id, label }) => [id, label]));
  const after = new Map(current.map(({ id, label }) => [id, label]));
  const edits = remembered.filter(edit => edit.kind === "removedNode" ? !after.has(edit.id)
    : hasLink(currentLinks, edit) === (edit.kind === "addedLink"));
  if (!manual) return edits;
  const removedNodes = previous.flatMap(({ id, label }) => after.has(id) ? [] : [{ kind: "removedNode" as const, id, label }]);
  return [...edits, ...linkEdits(previousLinks, currentLinks, before, "removedLink"),
    ...linkEdits(currentLinks, previousLinks, after, "addedLink"), ...removedNodes].slice(-6);
}

function meaningfulChange(before: Diagram, after: Diagram) {
  return before.objects !== after.objects || before.cards !== after.cards || before.links !== after.links || before.arrow !== after.arrow;
}

export function rememberBoardChange(before: Diagram, after: Diagram, memory?: BoardMemory, utterance?: string, references?: TurnReferences, manual = false): BoardMemory | undefined {
  if (!utterance && !meaningfulChange(before, after)) return memory;
  const previous = labelledObjects(before), current = labelledObjects(after);
  const { added, edited, present } = changedLabels(previous, current);
  const turn = captureTurn(utterance, references ?? { ids: [...added, ...edited] }, present);
  if (!turn && before === after) return memory;
  const links = directedLinks(after);
  const manualEdits = rememberManualEdits(previous, current, directedLinks(before), links, memory?.manualEdits ?? [], manual);
  if (!turn && !memory && !added.length && !edited.length && !manualEdits.length) return;
  const turns = (memory?.turns ?? []).filter(entry => entry.ids.every(id => present.has(id)) &&
    (entry.edges?.every(edge => hasLink(links, edge)) ?? true));
  if (turn) turns.push(turn);
  return {
    lastAdded: added.length ? added.slice(-6) : (memory?.lastAdded ?? []).filter(id => present.has(id)),
    lastEdited: edited.length ? edited.slice(-1) : (memory?.lastEdited ?? []).filter(id => present.has(id)),
    ...(turns.length && { turns: turns.slice(-3) }),
    ...(manualEdits.length && { manualEdits }),
  };
}
