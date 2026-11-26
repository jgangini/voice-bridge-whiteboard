import { orthogonalRoute, type LinkBounds } from "./boardLinkRouting";
import { connectorGap, boardHeight, boardLabelFontSize, boardWidth, hitsShape, hitsTriangle, defaultIconSize, iconBoundary, iconCaptionLines, serviceMark, serviceMetrics, toPixels, type Point, type Shape } from "./boardGeometry";
import { boardIcons, defaultBoardIcon, findBoardIcon, isBoardIcon, type BoardIcon } from "./boardIcons";
import type { BoardColor } from "./boardColors";
import { boardServiceInstance, readServiceInstance, serviceTagKey } from "./boardServiceInstances";
export type { BoardColor } from "./boardColors";

export type Service = "aidp" | "storage";
export const names = { aidp: boardIcons.aidp.name, storage: boardIcons.storage.name };
export type Card = { id: Service; at: Point; text?: string; size?: number; icon?: Service };
export type Arrow = { from: Service; to: Service; via?: Point; animated?: boolean };
export type BoardLink = { id: string; from: string; to: string; via?: Point; animated?: boolean };
export type BoardGroup = { id: string; label: string; members: string[] };
export type IdentifiedShape = Shape & { id: string; color?: BoardColor };
export type GroupOutline = Extract<IdentifiedShape, { width: number }> & { groupLabel: string };
type Positioned = { id: string; center: Point };
export type ExtraObject = Positioned & (
  | { kind: "triangle"; width: number; height: number; color?: BoardColor }
  | { kind: "line"; length: number; angle: number; color?: BoardColor }
  | { kind: "text"; text: string; size: number; color?: BoardColor }
  | { kind: "icon"; icon: BoardIcon; size: number; text?: string }
);
export type BoardObject = IdentifiedShape | ExtraObject;
export type ServiceItem = Positioned & { kind: "service"; service: Service; text: string; size: number; icon: Service };
export type ConnectionItem = Positioned & { kind: "connection"; route: Point[]; label: string; via?: Point; animated: boolean } & (
  | { linkType: "service"; from: Service; to: Service }
  | { linkType: "board"; from: string; to: string }
);
export type BoardItem = BoardObject | ServiceItem | ConnectionItem | GroupOutline;
export type BoardTool = BoardObject["kind"];
type LineItem = Extract<ExtraObject, { kind: "line" }>;
export type ObjectChanges = {
  width?: number; height?: number; size?: number; text?: string; icon?: BoardIcon;
  center?: Point; lineEnd?: Point; animated?: boolean; reverse?: boolean; anchorResize?: boolean;
};
export const maxBoardText = 60;

export function hasServiceTag(items: BoardItem[], label: string, except?: string) {
  const target = readServiceInstance(label);
  if (!target?.tag) return false;
  const key = serviceTagKey(target.tag);
  return items.filter(isIconItem).some(item => {
    if (item.id === except) return false;
    const instance = boardServiceInstance(item.text, item.icon);
    return instance?.service.id === target.service.id && Boolean(instance.tag && serviceTagKey(instance.tag) === key);
  });
}

export const serviceAliases: Record<Service, RegExp> = {
  aidp: /\b(?:a[.\s-]*i[.\s-]*d[.\s-]*p|ai data platform|a i de pe)\b/,
  storage: /\b(?:object storage|almacenamiento de objetos)\b/,
};

export function serviceItem({ id, at, size = serviceMark.iconSize, text = names[id], icon = id }: Card): ServiceItem {
  return { id: `service-${id}`, kind: "service", service: id, center: toPixels(at), size, text, icon };
}

function routeCenter(route: Point[]): Point {
  const lengths = route.slice(1).map((point, i) => Math.hypot(point.x - route[i].x, point.y - route[i].y));
  let half = lengths.reduce((sum, length) => sum + length, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (half <= length && length > 0) {
      const a = route[i], b = route[i + 1];
      return { x: a.x + (b.x - a.x) * half / length, y: a.y + (b.y - a.y) * half / length };
    }
    half -= length;
  }
  return route[0];
}

export function boardLabel(item: BoardItem): string | undefined {
  if (item.kind === "text" && item.text === "Text") return;
  if ("text" in item) return item.text;
}

function linkEndpoint(item: BoardItem, toward: Point): Point {
  const { width, height } = itemSize(item);
  const dx = toward.x - item.center.x, dy = toward.y - item.center.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return item.center;
  const factor = Math.min(.42, Math.min(width / (2 * Math.abs(dx)), height / (2 * Math.abs(dy))) + connectorGap / length);
  return { x: item.center.x + dx * factor, y: item.center.y + dy * factor };
}

type LinkAnchor = { center: Point; width: number; height: number; endpoint: (toward: Point, clearCaption: boolean) => Point; caption?: LinkBounds };
type IconMetrics = Parameters<typeof iconBoundary>[2];
const routeMargin = 6;

function iconLinkAnchor(center: Point, metrics: IconMetrics): LinkAnchor {
  const halfWidth = metrics.labelWidth / 2 + routeMargin;
  const caption = metrics.labelWidth > 0 ? {
    left: center.x - halfWidth, right: center.x + halfWidth,
    top: center.y + metrics.labelTop - routeMargin, bottom: center.y + metrics.labelBottom + routeMargin,
  } : undefined;
  const iconOnly = { ...metrics, labelWidth: 0 };
  return { center, width: metrics.iconSize, height: metrics.iconSize, caption, endpoint: (toward, clearCaption) => iconBoundary(center, toward, clearCaption ? metrics : iconOnly) };
}

function linkAnchor(item: BoardItem): LinkAnchor {
  if (item.kind === "service") {
    const metrics = serviceMetrics(item.service, item.size, item.text);
    return iconLinkAnchor(item.center, metrics);
  }
  if (item.kind === "icon") {
    const { top, baseline, caption } = iconLayout(item);
    const offset = top + item.size / 2;
    const center = { x: item.center.x, y: item.center.y + offset };
    const metrics = {
      iconSize: item.size, labelWidth: caption?.width ?? 0,
      labelTop: baseline - offset - (caption?.fontSize ?? 0),
      labelBottom: (caption?.height ?? item.size) / 2 - offset,
    };
    return iconLinkAnchor(center, metrics);
  }
  return { center: item.center, ...itemSize(item), endpoint: toward => linkEndpoint(item, toward) };
}

export function isIconItem(item: BoardItem | undefined): item is Extract<BoardItem, { kind: "icon" | "service" }> {
  return item?.kind === "icon" || item?.kind === "service";
}

function nearIconLabel(at: Point, caption: LinkBounds | undefined) {
  return caption && at.x >= caption.left - 8 && at.x <= caption.right + 8 &&
    at.y >= caption.top - 8 && at.y <= caption.bottom + 8;
}

export function iconAtPoint(items: BoardItem[], point: Point, includeLabel = false) {
  const at = toPixels(point);
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (!isIconItem(item)) continue;
    const { center, caption } = linkAnchor(item);
    const reach = item.size / 2 + (includeLabel ? 22 : 14);
    if (Math.abs(at.x - center.x) <= reach && Math.abs(at.y - center.y) <= reach) return item;
    if (includeLabel && nearIconLabel(at, caption)) return item;
  }
}

export function handLinkStart(item: BoardItem, towards: Point) {
  return linkAnchor(item).endpoint(towards, false);
}

type LinkObstacle = LinkBounds & { id: string };

function obstacleFor(item: BoardItem): LinkObstacle {
  const { width, height } = itemSize(item);
  const angle = "angle" in item ? item.angle * Math.PI / 180 : 0;
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
  const halfWidth = (width * cos + height * sin) / 2 + routeMargin;
  const halfHeight = (width * sin + height * cos) / 2 + routeMargin;
  const { x, y } = item.center;
  return { id: item.id, left: x - halfWidth, right: x + halfWidth, top: y - halfHeight, bottom: y + halfHeight };
}

function endpointBox(anchor: LinkAnchor) {
  const { x, y } = anchor.center;
  const halfWidth = anchor.width / 2 + connectorGap + routeMargin;
  const halfHeight = anchor.height / 2 + connectorGap + routeMargin;
  return { left: x - halfWidth, right: x + halfWidth, top: y - halfHeight, bottom: y + halfHeight, portCenter: anchor.center };
}

function clipRouteEnd(anchor: LinkAnchor, toward: Point, hasBend: boolean) {
  if (hasBend) {
    const dx = toward.x - anchor.center.x, dy = toward.y - anchor.center.y;
    // Clip against the full icon even when its first bend is immediately outside the border.
    const face = (dx ? anchor.width : anchor.height) / 2;
    const gap = connectorGap + (dy > 0 && anchor.caption
      ? Math.max(face, anchor.caption.bottom - routeMargin - anchor.center.y) : face);
    if (Math.abs(dx) + Math.abs(dy) > gap) {
      return { x: anchor.center.x + Math.sign(dx) * gap, y: anchor.center.y + Math.sign(dy) * gap };
    }
  }
  return anchor.endpoint(toward, true);
}

function routeForLink(source: LinkAnchor, target: LinkAnchor, obstacles: LinkBounds[], via?: Point) {
  if (via) return [source.endpoint(via, true), via, target.endpoint(via, true)];
  const captions = [source.caption, target.caption].filter(box => box !== undefined);
  const route = orthogonalRoute(source.center, target.center, [...obstacles, ...captions, endpointBox(source), endpointBox(target)]);
  const last = route.length - 1;
  const start = clipRouteEnd(source, route[1], last > 1);
  route[last] = clipRouteEnd(target, route[last - 1], last > 1);
  route[0] = start;
  return route;
}

function boardLinkItem(link: BoardLink, items: Map<string, BoardItem>, obstacles: LinkObstacle[]): ConnectionItem | undefined {
  const source = items.get(link.from), target = items.get(link.to);
  if (!source || !target) return;
  const route = routeForLink(linkAnchor(source), linkAnchor(target),
    obstacles.filter(box => box.id !== link.from && box.id !== link.to), link.via);
  return { ...link, kind: "connection", linkType: "board", animated: link.animated ?? true, route, center: link.via ?? routeCenter(route),
    label: `${boardLabel(source) ?? "Component"} to ${boardLabel(target) ?? "component"}` };
}

function groupOutlines(groups: BoardGroup[], items: BoardItem[]): GroupOutline[] {
  if (!groups.length) return [];
  const bounds = new Map(items.map(item => {
    const { width, height } = itemSize(item);
    const { x, y } = item.center;
    return [item.id, { left: x - width / 2, top: y - height / 2, right: x + width / 2, bottom: y + height / 2 }];
  }));
  return groups.flatMap(group => {
    const members = group.members.map(id => bounds.get(id)).filter(box => box !== undefined);
    if (!members.length) return [];
    const left = Math.max(2, Math.min(...members.map(box => box.left)) - 22);
    const top = Math.max(2, Math.min(...members.map(box => box.top)) - 34);
    const right = Math.min(boardWidth - 2, Math.max(...members.map(box => box.right)) + 22);
    const bottom = Math.min(boardHeight - 2, Math.max(...members.map(box => box.bottom)) + 20);
    const width = Math.min(boardWidth - 4, Math.max(right - left, 24 + group.label.length * boardLabelFontSize * .68));
    const height = Math.max(28, bottom - top);
    return [{ id: group.id, kind: "rectangle", angle: 0, width, height, groupLabel: group.label,
      center: { x: Math.min(left, boardWidth - 2 - width) + width / 2, y: Math.min(top, boardHeight - 2 - height) + height / 2 } }];
  });
}

export function isGroupOutline(item: BoardItem): item is GroupOutline {
  return "groupLabel" in item;
}

export function boardItems(diagram: { shapes: IdentifiedShape[]; objects: ExtraObject[]; cards: Card[]; arrow: Arrow | null; links?: BoardLink[]; groups?: BoardGroup[] }): BoardItem[] {
  const cards = diagram.cards.map(serviceItem);
  const items: BoardItem[] = [...diagram.shapes, ...diagram.objects, ...cards];
  const groups = groupOutlines(diagram.groups ?? [], items);
  if (diagram.links?.length || diagram.arrow) {
    const byId = new Map(items.map(item => [item.id, item]));
    const obstacles = items.filter(item => item.kind !== "line").map(obstacleFor);
    for (const link of diagram.links ?? []) {
      const item = boardLinkItem(link, byId, obstacles);
      if (item) items.push(item);
    }
    const arrow = diagram.arrow;
    if (arrow) {
      const route = boardLinkItem({ ...arrow, id: "connection", from: `service-${arrow.from}`, to: `service-${arrow.to}` }, byId, obstacles);
      if (route) items.push({ ...route, linkType: "service", from: arrow.from, to: arrow.to });
    }
  }
  return groups.length ? [...groups, ...items] : items;
}

export function isShape(item: BoardItem): item is IdentifiedShape {
  return item.kind === "square" || item.kind === "rectangle" || item.kind === "circle";
}

function serviceSize(item: ServiceItem) {
  const { iconSize, labelWidth, labelBottom } = serviceMetrics(item.service, item.size, item.text === names[item.service] ? undefined : item.text);
  return { width: Math.max(iconSize, labelWidth), height: labelBottom * 2 };
}

function iconCaption(size: number, text: string) {
  const scale = size / defaultIconSize;
  const fontSize = boardLabelFontSize * scale;
  const lineHeight = fontSize * 1.2;
  const lines = iconCaptionLines(text).map(line => ({
    text: line, width: Math.min(boardWidth - 20, [...line].length * fontSize * .68),
  }));
  const extraHeight = (lines.length - 1) * lineHeight;
  const height = size + fontSize * 1.35 + extraHeight;
  return {
    fontSize, lineHeight, lines, height, width: Math.max(...lines.map(line => line.width)),
    firstBaseline: height / 2 - fontSize * .2 - extraHeight,
  };
}

export function iconLayout({ size, text }: Extract<ExtraObject, { kind: "icon" }>) {
  const name = text?.includes(" · ") ? readServiceInstance(text)?.service.name ?? text : text;
  const caption = name ? iconCaption(size, name) : undefined;
  return {
    caption, top: -(caption?.height ?? size) / 2,
    baseline: caption?.firstBaseline ?? 0,
  };
}

export function itemSize(item: BoardItem): { width: number; height: number } {
  switch (item.kind) {
    case "square":
    case "rectangle":
    case "triangle": return { width: item.width, height: item.height };
    case "circle": return { width: item.radius * 2, height: item.radius * 2 };
    case "line": return { width: item.length, height: 0 };
    case "text": return { width: Math.min(boardWidth - 20, Math.max(item.size, [...item.text].length * item.size * .6)), height: item.size };
    case "icon": {
      const { caption } = iconLayout(item);
      return { width: Math.max(item.size, caption?.width ?? 0), height: caption?.height ?? item.size };
    }
    case "service": return serviceSize(item);
    case "connection": return { width: 16, height: 16 };
  }
}

export function createBoardObject(tool: BoardTool, id: string, at: Point): BoardObject {
  const center = toPixels(at);
  const item: BoardObject = tool === "icon"
    ? { id, center, kind: tool, icon: defaultBoardIcon, size: defaultIconSize, text: "" }
    : defaultObject(tool, { id, center });
  const { width, height } = itemSize(item);
  return { ...item, center: {
    x: Math.min(boardWidth - width / 2, Math.max(width / 2, center.x)),
    y: Math.min(boardHeight - height / 2, Math.max(height / 2, center.y)),
  } };
}

function defaultObject(tool: Exclude<BoardTool, "icon">, position: Positioned): BoardObject {
  switch (tool) {
    case "square": return { ...position, kind: tool, width: 94, height: 94, angle: 0 };
    case "rectangle": return { ...position, kind: tool, width: 150, height: 88, angle: 0 };
    case "circle": return { ...position, kind: tool, radius: 48 };
    case "triangle": return { ...position, kind: tool, width: 112, height: 100 };
    case "line": return { ...position, kind: tool, length: 132, angle: 0 };
    case "text": return { ...position, kind: tool, text: "Text", size: 24 };
  }
}

function dimension(value: number | undefined, current: number, maximum: number, minimum = 16) {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.min(maximum, Math.max(minimum, value))
    : current;
}

function resizeShape(item: IdentifiedShape, changes: ObjectChanges): IdentifiedShape {
  const equalSize = changes.width ?? changes.height ?? changes.size;
  switch (item.kind) {
    case "square": {
      const size = dimension(equalSize, item.width, boardHeight);
      return size === item.width ? item : { ...item, width: size, height: size };
    }
    case "rectangle": return resizeRectangle(item, changes);
    case "circle": {
      const radius = dimension(equalSize, item.radius * 2, boardHeight) / 2;
      return radius === item.radius ? item : { ...item, radius };
    }
  }
}

function resizeRectangle<T extends { width: number; height: number }>(item: T, changes: ObjectChanges): T {
  const width = dimension(changes.width ?? changes.size, item.width, boardWidth);
  const uniformHeight = changes.size === undefined ? undefined : item.height * width / item.width;
  const height = dimension(changes.height ?? uniformHeight, item.height, boardHeight);
  return width === item.width && height === item.height ? item : { ...item, width, height };
}

function editText<T extends { text?: string; size: number }>(item: T, content: string | undefined, size: number, optional = false): T {
  const fallback = optional ? undefined : item.text;
  const trimmed = content?.trim();
  const text = trimmed === undefined ? item.text
    : (trimmed.length > maxBoardText && readServiceInstance(trimmed)?.tag ? trimmed : [...trimmed].slice(0, maxBoardText).join("")) || fallback;
  return text === item.text && size === item.size ? item : { ...item, text, size };
}

export function lineEndpoints(item: LineItem) {
  const angle = item.angle * Math.PI / 180;
  const x = Math.cos(angle) * item.length / 2;
  const y = Math.sin(angle) * item.length / 2;
  return {
    start: { x: item.center.x - x, y: item.center.y - y },
    end: { x: item.center.x + x, y: item.center.y + y },
  };
}

function editLine(item: LineItem, changes: ObjectChanges): LineItem {
  if (!changes.lineEnd) {
    const length = dimension(changes.width ?? changes.size, item.length, Math.hypot(boardWidth, boardHeight));
    return length === item.length ? item : { ...item, length };
  }
  const { start, end } = lineEndpoints(item);
  const next = editedCenter(end, changes.lineEnd);
  const dx = next.x - start.x, dy = next.y - start.y;
  const length = Math.hypot(dx, dy);
  if (next === end || length < 16) return item;
  return { ...item, length, angle: Math.atan2(dy, dx) * 180 / Math.PI,
    center: { x: start.x + dx / 2, y: start.y + dy / 2 } };
}

function editBoardObject(item: BoardObject, changes: ObjectChanges): BoardObject {
  if (isShape(item)) return resizeShape(item, changes);
  if (item.kind === "triangle") return resizeRectangle(item, changes);
  if (item.kind === "line") return editLine(item, changes);
  const size = dimension(changes.size, item.size, 120, 10);
  if (item.kind === "text") return editText(item, changes.text, size);
  const icon = isBoardIcon(changes.icon) ? changes.icon : item.icon;
  const edited = editText(item, changes.text, size, true);
  return icon === item.icon ? edited : { ...edited, icon };
}

function editedCenter(current: Point, next?: Point) {
  if (!next || !Number.isFinite(next.x) || !Number.isFinite(next.y)) return current;
  const x = Math.min(boardWidth, Math.max(0, next.x));
  const y = Math.min(boardHeight, Math.max(0, next.y));
  return current.x === x && current.y === y ? current : { x, y };
}

function editService(item: ServiceItem, changes: ObjectChanges): ServiceItem {
  const icon = changes.icon === "aidp" || changes.icon === "storage" ? changes.icon : item.icon;
  const edited = editText(item, changes.text, dimension(changes.size, item.size, 120, 10));
  return icon === edited.icon ? edited : { ...edited, icon };
}

function editConnection<T extends ConnectionItem>(item: T, changes: ObjectChanges, center: Point): T {
  const animated = changes.animated ?? item.animated;
  if (center === item.center && animated === item.animated && !changes.reverse) return item;
  const via = center === item.center ? item.via : center;
  const { from, to } = item;
  return { ...item, center, via, animated, from: changes.reverse ? to : from, to: changes.reverse ? from : to };
}

export function applyObjectChanges(item: BoardItem, changes: ObjectChanges): BoardItem {
  if (item.kind === "connection") return editConnection(item, changes, editedCenter(item.center, changes.center));
  const edited = item.kind === "service" ? editService(item, changes) : editBoardObject(item, changes);
  if (changes.anchorResize && edited !== item) {
    return { ...edited, center: anchoredResizeCenter(item, edited) };
  }
  const center = editedCenter(item.center, changes.center);
  return center === item.center ? edited : { ...edited, center };
}

function anchoredResizeCenter(before: BoardItem, after: BoardItem): Point {
  const start = itemSize(before), end = itemSize(after);
  const dx = (end.width - start.width) / 2;
  const dy = before.kind === "service" && after.kind === "service"
    ? (after.size - before.size) / 2
    : (end.height - start.height) / 2;
  const angle = "angle" in before ? before.angle * Math.PI / 180 : 0;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return { x: before.center.x + dx * cos - dy * sin, y: before.center.y + dx * sin + dy * cos };
}

export function hitsExtraObject(from: Point, to: Point, item: ExtraObject) {
  if (item.kind === "triangle") return hitsTriangle(from, to, item.center, item.width, item.height);
  const { width, height } = itemSize(item);
  if (item.kind !== "line" && Math.abs(from.x - item.center.x) <= width / 2 && Math.abs(from.y - item.center.y) <= height / 2) return true;
  return hitsShape(from, to, { kind: "rectangle", center: item.center, width, height, angle: item.kind === "line" ? item.angle : 0 });
}

const editPrefix = /^(?:set(?: the)?|change(?: the)?|(?:cambia|ajusta|pon)(?: el| la)?)\s+/i;
const objectProperty = /^(?:text|label|texto|etiqueta|icon|[ií]cono|width|height|size|font size|length|ancho|altura|alto|tama(?:ñ|n)o|largo|longitud)\b/i;
const numberCommand = /^(width|height|size|font size|length|ancho|altura|alto|tama(?:ñ|n)o(?: de (?:fuente|letra))?|largo|longitud)\s+(?:to|a|en)\s+(\d{1,4}(?:[.,]\d{1,2})?)(?:\s+(?:px|p[ií]xeles?|pixels?))?\s*[.!?]?$/i;
const reverseCommand = /^(?:reverse (?:the )?(?:arrow|connection)|invierte (?:la )?(?:flecha|conexi[oó]n))\s*[.!?]?$/i;
const animateCommand = /^(?:(enable|disable) (?:the )?animation|(activa|desactiva) (?:la )?animaci[oó]n)\s*[.!?]?$/i;

export function isObjectVoiceCommand(phrase: string) {
  const text = phrase.trim();
  return reverseCommand.test(text) || animateCommand.test(text) || (editPrefix.test(text) && objectProperty.test(text.replace(editPrefix, "")));
}

export function spokenIconName(phrase: string) {
  const words = phrase.trim();
  const addition = words.replace(insertionVerb, "");
  const command = addition === words ? words.replace(editPrefix, "") : addition;
  const match = /^(?:icon|[ií]cono)\s+(?:(?:of|for|to|de|del|para|a|en)\s+)?(.+)$/i.exec(command);
  const name = (match?.[1] ?? command).replace(/[.!?]+$/, "").trim();
  if (match || (addition !== words && findBoardIcon(name))) return name;
}

const insertionVerb = /^(?:(?:por favor|please)[,\s]+)?(?:agrega(?:r)?|agregue|añade|añadir|añada|inserta(?:r)?|inserte|coloca(?:r)?|pon|dibuja(?:r)?|dibuje|crea(?:r)?|add|insert|place|draw|create)\s+(?:(?:un|una|el|la|an?|the)\s+)?/i;
const spokenShapes = {
  cuadrado: "square", square: "square", rectangulo: "rectangle", rectangle: "rectangle",
  triangulo: "triangle", triangle: "triangle", circulo: "circle", circle: "circle", linea: "line", line: "line",
} as const;
export type SpokenBoardInsertion = { tool: typeof spokenShapes[keyof typeof spokenShapes] } |
  { tool: "text"; text: string; title?: boolean };

export function spokenBoardInsertion(phrase: string): SpokenBoardInsertion | undefined {
  const words = phrase.trim();
  const title = /^(?:el\s+t[ií]tulo\s+es|(?:the\s+)?title\s+is)\s+(.+)$/i.exec(words);
  if (title) return { tool: "text", text: title[1].replace(/\.$/, "").trim(), title: true };
  const command = words.replace(insertionVerb, "");
  if (command === words) return;
  const caption = /^(?:text|texto|title|t[ií]tulo)(?=$|[\s:,.!?])\s*[:,]?\s*(?:(?:que\s+diga|that\s+says|que\s+sea|con\s+el\s+texto)\s+)?(.*)$/i.exec(command);
  if (caption) return { tool: "text", text: caption[1].replace(/^[«“"](.+)[»”"][.!?]?$/, "$1").replace(/^[.!?]+$/, "").trim(),
    title: /^(?:title|t[ií]tulo)\b/i.test(command) };
  const shape = command.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/^figura\s+/, "").replace(/\s*(?:,?\s+por favor|,?\s+please)?[.!?]*$/, "").trim();
  if (Object.hasOwn(spokenShapes, shape)) return { tool: spokenShapes[shape as keyof typeof spokenShapes] };
}

function voiceDimensions(command: string, item: BoardItem): ObjectChanges | null {
  const match = numberCommand.exec(command);
  if (!match) return null;
  const value = Number(match[2].replace(",", "."));
  if (value <= 0) return null;
  const property = match[1].toLowerCase();
  if (/^(?:width|ancho|length|largo|longitud)$/.test(property)) {
    return isShape(item) || item.kind === "line" || item.kind === "triangle" ? { width: value } : null;
  }
  if (/^(?:height|alto|altura)$/.test(property)) {
    return isShape(item) || item.kind === "triangle" ? { height: value } : null;
  }
  return { size: value };
}

function connectionVoiceChanges(command: string): ObjectChanges | null {
  if (reverseCommand.test(command)) return { reverse: true };
  const animation = animateCommand.exec(command);
  if (!animation) return null;
  return { animated: /^(?:enable|activa)$/i.test(animation[1] ?? animation[2]) };
}

function voiceIcon(command: string, kind: "icon" | "service"): BoardIcon | undefined {
  const request = /^(?:icon|[ií]cono)\s+(?:to|a|en)\s+(.+)$/i.exec(command)?.[1];
  if (!request) return;
  const symbol = request.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[.!?]+$/, "");
  const service = (Object.keys(serviceAliases) as Service[]).find(id => symbol.match(serviceAliases[id])?.[0] === symbol);
  return service ?? (kind === "icon" ? findBoardIcon(request) : undefined);
}

export function objectVoiceChanges(phrase: string, item: BoardItem): ObjectChanges | null {
  if (!isObjectVoiceCommand(phrase)) return null;
  const command = phrase.trim().replace(editPrefix, "");
  if (item.kind === "connection") return connectionVoiceChanges(command);
  if ("text" in item) {
    const content = /^(?:text|label|texto|etiqueta)\s+(?:to|a|en)\s+(.+)$/i.exec(command);
    if (content) return { text: content[1] };
  }
  if (item.kind === "icon" || item.kind === "service") {
    const icon = voiceIcon(command, item.kind);
    if (icon) return { icon };
  }
  return voiceDimensions(command, item);
}
