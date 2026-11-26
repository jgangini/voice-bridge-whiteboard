import type { BoardAssistResult } from "./bridge";
import { boardHeight, boardWidth, defaultIconSize, toPixels, type Point } from "./boardGeometry";
import { boardIconProvider, diagramNodeLabel, isBoardIcon, normalizeOciSpeech, resolveDiagramIcon, type BoardIcon } from "./boardIcons";
import { boardItems, boardLabel, isGroupOutline, isIconItem, itemSize, maxBoardText, serviceItem, type BoardGroup, type BoardItem, type BoardLink, type BoardObject, type ExtraObject } from "./boardObjects";
import type { Diagram } from "./boardScene";
import { placeBoardGroup } from "./boardGroupLayout";
import { exactVoiceService } from "./boardVoiceServices";
import type { BoardMemory, TurnReferences } from "./boardMemory";
import { boardLocationKind, sameBoardLocation } from "./boardRegions";
import { instanceLabel, readServiceInstance } from "./boardServiceInstances";

const maxNodes = 6;
const maxLinks = 8;
const maxGroups = 4;
const maxGroupMembers = 8;
const contextLimit = 1200;
const exampleGrid = [0.35, 0.65, 0.15, 0.85].flatMap(y => [0.15, 0.38, 0.62, 0.85].map(x => toPixels({ x, y })));
const boardCenter = toPixels({ x: .5, y: .5 });
const grid = [.5, .35, .65, .15, .85].flatMap(y => [.5, .62, .38, .85, .15].map(x => toPixels({ x, y })))
  .sort((a, b) => Math.hypot(a.x - boardCenter.x, a.y - boardCenter.y) - Math.hypot(b.x - boardCenter.x, b.y - boardCenter.y));

function cleanLabel(value: unknown) {
  if (typeof value !== "string") return "";
  const text = value.slice(0, maxBoardText * 4).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim();
  const short = [...text].slice(0, maxBoardText).join("").trim();
  return text.length > short.length && (exactVoiceService(text) || readServiceInstance(text)?.tag) ? text : short;
}

function labelKey(label: string) {
  return label.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
}

function nodeKey(label: string) {
  const instance = readServiceInstance(label);
  if (instance?.tag) return labelKey(instanceLabel(instance.service.name, instance.tag));
  return labelKey(exactVoiceService(label)?.name ?? normalizeOciSpeech(label));
}

export function describesBoardGroup(text: string) {
  const words = labelKey(text);
  return /\b(?:dentro de|en |a (?:el |la )|al |inside|within|into|in ).{0,65}\b(?:region|tenancy|tenant|entorno|environment|vcn|vpc|subred|subnet|grupo|group)\b/.test(words)
    || /\b(?:agrupa\w*|encierra\w*|group\b|enclose\b)\s+/.test(words)
    || /\b(?:rectangulo|cuadrado|rectangle|square)\b.{0,35}\b(?:alrededor de|around)\b/.test(words);
}

function readNode(value: unknown, preserveLabel: boolean): { label: string; icon: BoardIcon } | undefined {
  if (!value || typeof value !== "object" || !("label" in value) || !("icon" in value)) return;
  const label = cleanLabel(value.label);
  const icon = value.icon;
  if (!label || (icon !== null && !isBoardIcon(icon))) return;
  const service = exactVoiceService(label);
  if (service) return { label: preserveLabel ? label : service.name, icon: service.icon };
  const instance = readServiceInstance(label, icon && boardIconProvider(icon) || undefined);
  if (instance?.tag) return { label, icon: instance.service.icon };
  const resolved = resolveDiagramIcon(label, icon);
  return { label: diagramNodeLabel(label, resolved), icon: resolved };
}

function readEdge(value: unknown) {
  if (!value || typeof value !== "object" || !("from" in value) || !("to" in value)) return;
  const from = nodeKey(cleanLabel(value.from)), to = nodeKey(cleanLabel(value.to));
  if (from && to && from !== to) return { from, to };
}

function readGroup(value: unknown) {
  if (!value || typeof value !== "object" || !("label" in value) || !("members" in value) || !Array.isArray(value.members)) return;
  const label = cleanLabel(value.label);
  if (!label || !value.members.length || value.members.length > maxGroupMembers) return;
  const members = [...new Set(value.members.map(member => nodeKey(cleanLabel(member))))];
  if (members.every(Boolean)) return { label, members };
}

type RequestedGroup = NonNullable<ReturnType<typeof readGroup>>;

type NodeReference = { id: string; label: string };
type NodeLabels = Map<string, NodeReference>;

function indexCatalogReference(item: BoardItem, reference: NodeReference, labels: NodeLabels, tagged: Map<string, NodeReference | null>) {
  const provider = isIconItem(item) && boardIconProvider(item.icon);
  if (!provider) return;
  const instance = readServiceInstance(reference.label, provider);
  if (instance?.service.provider !== provider) return;
  const canonical = labelKey(instance.service.name);
  if (instance.tag) {
    labels.set(labelKey(instanceLabel(instance.service.name, instance.tag)), reference);
    tagged.set(canonical, tagged.has(canonical) ? null : reference);
  } else if (!labels.has(canonical)) {
    labels.set(canonical, reference);
  }
}

function labelledItems(items: BoardItem[]) {
  const labels: NodeLabels = new Map();
  const tagged = new Map<string, NodeReference | null>();
  for (const item of items) {
    const label = cleanLabel(boardLabel(item));
    const key = nodeKey(label);
    if (!key || labels.has(key)) continue;
    const reference = { id: item.id, label };
    labels.set(key, reference);
    indexCatalogReference(item, reference, labels, tagged);
  }
  for (const [key, reference] of tagged) {
    if (reference && !labels.has(key)) labels.set(key, reference);
  }
  return { labels, tagged };
}

function currentLinks(items: BoardItem[]) {
  return items.filter(item => item.kind === "connection").map(item => item.linkType === "service"
    ? { from: `service-${item.from}`, to: `service-${item.to}` }
    : { from: item.from, to: item.to });
}

function isFree(at: Point, width: number, height: number, items: BoardItem[]) {
  return items.every(item => {
    const size = itemSize(item);
    return Math.abs(item.center.x - at.x) > (size.width + width) / 2 + 12 ||
      Math.abs(item.center.y - at.y) > (size.height + height) / 2 + 12;
  });
}

export function placeBoardObject<T extends BoardObject>(item: T, items: BoardItem[], aim?: Point, nearby: Point[] = []): T | undefined {
  const { width, height } = itemSize(item);
  const pointed = aim && Number.isFinite(aim.x) && Number.isFinite(aim.y) ? [toPixels(aim)] : [];
  const candidates = [...pointed, ...nearby, ...grid];
  for (const point of candidates) {
    const center = {
      x: Math.max(width / 2 + 12, Math.min(boardWidth - width / 2 - 12, point.x)),
      y: Math.max(height / 2 + 12, Math.min(boardHeight - height / 2 - 12, point.y)),
    };
    if (isFree(center, width, height, items)) return { ...item, center };
  }
}

function connectionPositions(node: ExtraObject, key: string, edges: ReturnType<typeof readEdge>[],
  items: BoardItem[], labels: NodeLabels) {
  const size = itemSize(node);
  return edges.flatMap(edge => {
    if (!edge || (edge.to !== key && edge.from !== key)) return [];
    const downstream = edge.to === key;
    const anchorId = labels.get(downstream ? edge.from : edge.to)?.id;
    const anchor = items.find(item => item.id === anchorId);
    if (!anchor) return [];
    const anchorSize = itemSize(anchor);
    const x = anchor.center.x + (downstream ? 1 : -1) * ((size.width + anchorSize.width) / 2 + 55);
    const y = (size.height + anchorSize.height) / 2 + 35;
    return [0, y, -y].map(offset => ({ x, y: anchor.center.y + offset }));
  });
}

function newNodes(rawNodes: unknown[], edges: ReturnType<typeof readEdge>[], items: BoardItem[], { labels, tagged }: ReturnType<typeof labelledItems>,
  groupLabels: ReadonlySet<string>, requested: RequestedGroup[], nextId: () => string, aim?: Point, preserveLabels = false) {
  const occupied = items.filter(item => item.kind !== "connection");
  const nodes: ExtraObject[] = [];
  for (const value of rawNodes.slice(0, maxNodes)) {
    const node = readNode(value, preserveLabels);
    if (!node) continue;
    const key = nodeKey(node.label);
    if (labels.has(key) || tagged.has(key) || groupLabels.has(key)) continue;
    const matching = requested.filter(group => group.members.includes(key));
    const obstacles = occupied.filter(item => !isGroupOutline(item) || !matching.some(group => sameBoardLocation(group.label, item.groupLabel)));
    const candidate: ExtraObject = {
      id: "", center: { x: 0, y: 0 }, kind: "icon", icon: node.icon, size: defaultIconSize, text: node.label,
    };
    const nearby = preserveLabels ? exampleGrid : connectionPositions(candidate, key, edges, occupied, labels);
    const item = placeBoardObject(candidate, obstacles, nodes.length ? undefined : aim, nearby);
    if (!item) continue;
    const inserted = { ...item, id: nextId() };
    nodes.push(inserted);
    occupied.push(inserted);
    labels.set(key, { id: inserted.id, label: node.label });
  }
  return nodes;
}

function newLinks(rawLinks: unknown[], items: BoardItem[], labels: NodeLabels, nextId: () => string) {
  const identities = new Set(currentLinks(items).map(({ from, to }) => JSON.stringify([from, to])));
  const links: BoardLink[] = [];
  for (const value of rawLinks.slice(0, maxLinks)) {
    const edge = readEdge(value);
    if (!edge) continue;
    const from = labels.get(edge.from)?.id, to = labels.get(edge.to)?.id;
    if (!from || !to || from === to) continue;
    const identity = JSON.stringify([from, to]);
    if (identities.has(identity)) continue;
    identities.add(identity);
    links.push({ id: nextId(), from, to });
  }
  return links;
}

function regionMembers(label: string, groups: BoardGroup[], target?: BoardGroup) {
  const kind = boardLocationKind(label);
  return new Set(kind ? groups.filter(group => group !== target && boardLocationKind(group.label) === kind)
    .flatMap(group => group.members) : []);
}

function updateGroups(
  requested: RequestedGroup[],
  diagram: Diagram,
  labels: NodeLabels,
  nextId: () => string,
) {
  let next = diagram;
  for (const { label, members } of requested) {
    const ids = members.map(member => labels.get(member)?.id);
    if (!ids.every(id => id !== undefined)) continue;
    const groups = next.groups ?? [];
    const group = groups.find(candidate => sameBoardLocation(candidate.label, label));
    const elsewhere = regionMembers(label, groups, group);
    const combined = [...new Set([...(group?.members ?? []), ...ids.filter(id => !elsewhere.has(id))])];
    if (!combined.length || combined.length === group?.members.length) continue;
    const boundary: BoardGroup = group ? { ...group, members: combined } : { id: nextId(), label, members: combined };
    const updated = group ? groups.map(candidate => candidate === group ? boundary : candidate) : [...groups, boundary];
    next = placeBoardGroup({ ...next, groups: updated, lastFreehand: undefined }, boundary) ?? next;
  }
  return next;
}

export function applyAssistantPlan(diagram: Diagram, plan: BoardAssistResult, nextId: () => string, at?: Point, preserveLabels = false): Diagram {
  if (!plan || !Array.isArray(plan.nodes) || !Array.isArray(plan.edges)) return diagram;
  const items = boardItems(diagram);
  const references = labelledItems(items);
  const { labels } = references;
  const requested = Array.isArray(plan.groups) ? plan.groups.slice(0, maxGroups).map(readGroup).filter(group => group !== undefined) : [];
  const groupLabels = new Set([...(diagram.groups ?? []), ...requested].map(group => nodeKey(group.label)));
  const anchors = preserveLabels ? [] : plan.edges.slice(0, maxLinks).map(readEdge);
  const nodes = newNodes(plan.nodes, anchors, items, references, groupLabels, requested, nextId, at, preserveLabels);
  const links = newLinks(plan.edges, items, new Map([...labels].filter(([key]) => !groupLabels.has(key))), nextId);
  const next = nodes.length || links.length ? { ...diagram, objects: nodes.length ? [...diagram.objects, ...nodes] : diagram.objects,
    links: links.length ? [...(diagram.links ?? []), ...links] : diagram.links, lastFreehand: undefined } : diagram;
  return updateGroups(requested, next, labels, nextId);
}

function acceptedEdges(diagram: Diagram, requested: BoardAssistResult["edges"], labels: NodeLabels) {
  const edges: NonNullable<TurnReferences["edges"]> = [];
  const links: { from: string; to: string }[] = [...diagram.links ?? []];
  if (diagram.arrow) links.push({ from: `service-${diagram.arrow.from}`, to: `service-${diagram.arrow.to}` });
  for (const raw of requested.slice(0, maxLinks)) {
    const edge = readEdge(raw);
    if (!edge) continue;
    const from = labels.get(edge.from)?.id, to = labels.get(edge.to)?.id;
    const link = links.find(link => link.from === from && link.to === to);
    if (link) edges.push({ from: link.from, to: link.to });
  }
  return edges;
}

export function unplacedBoardGroups(diagram: Diagram, plan: BoardAssistResult) {
  if (!plan.groups?.length) return [];
  const { labels } = labelledItems(boardItems(diagram));
  return plan.groups.flatMap(requested => {
    const group = readGroup(requested);
    if (!group) return [];
    const placed = diagram.groups?.find(entry => sameBoardLocation(entry.label, group.label));
    return placed && group.members.every(key => placed.members.some(id => id === labels.get(key)?.id))
      ? [] : [group.label];
  });
}

export function planTurnReferences(diagram: Diagram, plan: BoardAssistResult): TurnReferences {
  if (!plan || !Array.isArray(plan.nodes) || !Array.isArray(plan.edges)) return { ids: [] };
  const { labels } = labelledItems([...diagram.objects, ...diagram.cards.map(serviceItem)]);
  const edges = acceptedEdges(diagram, plan.edges, labels);
  const ids = new Set(edges.flatMap(edge => [edge.from, edge.to]));
  for (const raw of plan.nodes.slice(0, maxNodes)) {
    const node = readNode(raw, false);
    const id = node && labels.get(nodeKey(node.label))?.id;
    if (id) ids.add(id);
  }
  for (const raw of Array.isArray(plan.groups) ? plan.groups.slice(0, maxGroups) : []) {
    const group = readGroup(raw);
    if (!group) continue;
    const live = diagram.groups?.find(candidate => sameBoardLocation(candidate.label, group.label));
    const members = group.members.map(key => labels.get(key)?.id);
    if (live && members.every((id): id is string => id !== undefined && live.members.includes(id))) members.forEach(id => ids.add(id));
  }
  return { ids: [...ids], edges };
}

function rememberedLabels(items: BoardItem[], memory: BoardMemory) {
  const byId = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const item of items) {
    const label = cleanLabel(boardLabel(item));
    if (!label) continue;
    const key = nodeKey(label);
    byId.set(item.id, label);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const resolve = (ids: string[]) => ids.flatMap(id => {
    const label = byId.get(id);
    return label && counts.get(nodeKey(label)) === 1 ? [label] : [];
  });
  const turns = (memory.turns ?? []).flatMap(turn => {
    const labels = resolve(turn.ids);
    if (labels.length !== turn.ids.length) return [];
    const edges = turn.edges?.map(({ from, to }) => ({ from: byId.get(from)!, to: byId.get(to)! }));
    return [{ text: turn.text, labels, ...(edges?.length && { edges }) }];
  });
  const manualEdits = (memory.manualEdits ?? []).flatMap<NonNullable<BoardMemory["manualEdits"]>[number]>(edit => {
    if (edit.kind === "removedNode") {
      const label = cleanLabel(edit.label);
      return label && !counts.has(nodeKey(label)) ? [{ ...edit, label }] : [];
    }
    const fromLabel = byId.get(edit.from) ?? cleanLabel(edit.fromLabel);
    const toLabel = byId.get(edit.to) ?? cleanLabel(edit.toLabel);
    return fromLabel && toLabel ? [{ ...edit, fromLabel, toLabel }] : [];
  });
  return { lastAdded: resolve(memory.lastAdded), lastEdited: resolve(memory.lastEdited), turns, manualEdits };
}

type ContextMemory = ReturnType<typeof rememberedLabels>;

function normalizedBox(item: BoardItem) {
  const { width, height } = itemSize(item), { x, y } = item.center;
  return [(x - width / 2) / boardWidth, (y - height / 2) / boardHeight, width / boardWidth, height / boardHeight]
    .map(value => Math.round(value * 1000) / 1000);
}

function projectDiagram(items: BoardItem[], boundaries: BoardGroup[], pinned: Set<string>) {
  const labelled = [...new Set(labelledItems(items).labels.values())];
  const recent = labelled.filter(({ label }) => !pinned.has(label));
  const byLabel = new Map(labelled.map(item => [item.label, item]));
  const selected = [...recent, ...[...pinned].reverse().flatMap(label => byLabel.get(label) ?? [])].slice(-12);
  const byId = new Map(selected.map(({ id, label }) => [id, label]));
  const nodes = selected.map(({ label }) => label);
  const layout = new Map(items.flatMap(item => {
    const label = byId.get(item.id);
    return label ? [[label, normalizedBox(item)] as const] : [];
  }));
  const edges = currentLinks(items).flatMap(edge => {
    const from = byId.get(edge.from), to = byId.get(edge.to);
    return from && to ? [{ from, to }] : [];
  }).slice(-8);
  const groups = boundaries.flatMap(group => {
    const members = group.members.flatMap(id => byId.get(id) ?? []);
    return members.length ? [{ label: group.label, members }] : [];
  }).slice(-maxGroups);
  return { nodes, edges, groups, layout };
}

function visibleMemory(references: ContextMemory, nodes: string[]) {
  const visible = (label: string) => nodes.includes(label);
  const turns = references.turns.filter(turn => turn.labels.every(visible));
  return {
    lastAdded: references.lastAdded.filter(visible), lastEdited: references.lastEdited.filter(visible),
    turns: turns.length ? turns : undefined,
    manualEdits: references.manualEdits.length ? references.manualEdits : undefined,
  };
}

function shortenDiagram({ nodes, edges, groups }: ReturnType<typeof projectDiagram>, pinned: Set<string>) {
  const connected = new Set(edges.flatMap(edge => [edge.from, edge.to]));
  const grouped = new Set(groups.flatMap(group => group.members));
  const isolated = nodes.findIndex(label => !pinned.has(label) && !connected.has(label) && !grouped.has(label));
  if (isolated >= 0) nodes.splice(isolated, 1);
  else if (groups.length) groups.shift();
  else if (edges.length) edges.shift();
  else nodes.splice(Math.max(0, nodes.findIndex(label => !pinned.has(label))), 1);
}

function fitContext(project: ReturnType<typeof projectDiagram>, pinned: Set<string>, references?: ContextMemory) {
  const { nodes, edges, groups, layout } = project;
  const serialize = () => {
    const retainedEdges = edges.filter(edge => nodes.includes(edge.from) && nodes.includes(edge.to));
    const retainedGroups = groups.map(group => ({ ...group, members: group.members.filter(member => nodes.includes(member)) }))
      .filter(group => group.members.length);
    return JSON.stringify({ nodes, edges: retainedEdges, groups: retainedGroups.length ? retainedGroups : undefined,
      layout: nodes.length ? Object.fromEntries(nodes.map(label => [label, layout.get(label)])) : undefined,
      memory: references && visibleMemory(references, nodes) });
  };
  let context = serialize();
  while (context.length > contextLimit) {
    if (references && references.turns.length > 1) references.turns.shift();
    else if (references && references.manualEdits.length > 1) references.manualEdits.shift();
    else if (nodes.length || groups.length || edges.length) shortenDiagram(project, pinned);
    else if (references?.manualEdits.length) references.manualEdits.shift();
    context = serialize();
  }
  return context;
}

export function assistantContext(diagram: Diagram, memory?: BoardMemory): string {
  const items = boardItems(diagram);
  const references = memory && rememberedLabels(items, memory);
  const mentions = references ? [...references.lastAdded, ...references.lastEdited, ...references.turns.flatMap(turn => turn.labels),
    ...references.manualEdits.flatMap(edit => edit.kind === "removedNode" ? [] : [edit.fromLabel, edit.toLabel])] : [];
  const pinned = new Set(mentions.reverse());
  return fitContext(projectDiagram(items, diagram.groups ?? [], pinned), pinned, references);
}
