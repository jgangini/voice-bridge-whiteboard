import { boardHeight, boardWidth, hitsArrow, hitsCard, hitsInk, hitsShape, recognizeJoinedShape, recognizeShape, serviceMark, serviceMetrics, toPixels, type Point } from "./boardGeometry";
import { sketchArrow } from "./boardArrowSketch";
import { fitOpenStroke } from "./boardStrokeFit";
import { fitsMemberGroups, moveBoardGroup } from "./boardGroupLayout";
import { applyObjectChanges, boardItems, hitsExtraObject, isGroupOutline, isIconItem, isShape, names } from "./boardObjects";
import type { Arrow, BoardGroup, BoardLink, BoardObject, Card, ConnectionItem, ExtraObject, IdentifiedShape, ObjectChanges, ServiceItem } from "./boardObjects";
import type { BoardColor } from "./boardColors";
export type { Point } from "./boardGeometry";
export type { Arrow, Card, Service } from "./boardObjects";
export { names };
type StrokeColors = (BoardColor | undefined)[];
export type Diagram = { cards: Card[]; arrow: Arrow | null; ink: Point[][]; shapes: IdentifiedShape[]; sketchArrows: Point[][];
  objects: ExtraObject[]; links?: BoardLink[]; groups?: BoardGroup[];
  lastFreehand?: Point[]; inkColors?: StrokeColors; sketchArrowColors?: StrokeColors };
export const emptyDiagram: Diagram = { cards: [], arrow: null, ink: [], shapes: [], sketchArrows: [], objects: [] };

export function addObject(diagram: Diagram, item: BoardObject): Diagram {
  return isShape(item) ? { ...diagram, shapes: [...diagram.shapes, item], lastFreehand: undefined }
    : { ...diagram, objects: [...diagram.objects, item], lastFreehand: undefined };
}

export function connectIcons(diagram: Diagram, link: BoardLink): Diagram {
  const { from, to } = link;
  if (from === to) return diagram;
  const items = boardItems(diagram);
  if (![from, to].every(id => isIconItem(items.find(item => item.id === id)))) return diagram;
  if (hasDirectedLink(diagram, from, to)) return diagram;
  return { ...diagram, links: [...(diagram.links ?? []), link], lastFreehand: undefined };
}

function hasDirectedLink(diagram: Diagram, from: string, to: string) {
  const arrow = diagram.arrow;
  if (arrow && from === `service-${arrow.from}` && to === `service-${arrow.to}`) return true;
  return diagram.links?.some(link => link.from === from && link.to === to) ?? false;
}

export function changeObject(diagram: Diagram, id: string, changes: ObjectChanges): Diagram {
  const item = boardItems(diagram).find(object => object.id === id);
  if (!item) return diagram;
  if (isGroupOutline(item)) return moveBoardGroup(diagram, item, changes.center);
  const updated = applyObjectChanges(item, changes);
  if (updated === item) return diagram;
  if (updated.kind === "connection") {
    const { from, to, linkType } = updated;
    const duplicate = changes.reverse && (linkType === "board"
      ? hasDirectedLink(diagram, from, to)
      : hasDirectedLink(diagram, `service-${from}`, `service-${to}`));
    return duplicate ? diagram : updateConnection(diagram, updated);
  }
  const next = updated.kind === "service" ? updateService(diagram, updated)
    : isShape(updated) ? { ...diagram, shapes: diagram.shapes.map(object => object === item ? updated : object) }
    : { ...diagram, objects: diagram.objects.map(object => object === item ? updated : object) };
  return fitsMemberGroups(next, id) ? next : diagram;
}

export function removeBoardContent(diagram: Diagram, id: string | null): Diagram {
  if (id === null) return emptyDiagram;
  const item = boardItems(diagram).find(candidate => candidate.id === id);
  if (!item) return diagram;
  if (item.kind === "connection") {
    return item.linkType === "service" ? { ...diagram, arrow: null }
      : { ...diagram, links: diagram.links?.filter(link => link.id !== id) };
  }
  const groups = retainGroups(diagram.groups, new Set([id]));
  if (isGroupOutline(item)) return { ...diagram, groups };
  const links = diagram.links?.filter(link => link.from !== id && link.to !== id);
  if (item.kind === "service") return { ...diagram, links, groups, arrow: null,
    cards: diagram.cards.filter(card => card.id !== item.service), lastFreehand: undefined };
  return isShape(item)
    ? { ...diagram, links, groups, lastFreehand: undefined, shapes: diagram.shapes.filter(shape => shape.id !== id) }
    : { ...diagram, links, groups, lastFreehand: undefined, objects: diagram.objects.filter(object => object.id !== id) };
}

function retainGroups(groups: BoardGroup[] | undefined, removed: ReadonlySet<string>) {
  if (!groups?.length || !removed.size) return groups;
  const kept = groups.flatMap(group => {
    if (removed.has(group.id)) return [];
    const members = group.members.filter(id => !removed.has(id));
    return members.length === group.members.length ? [group] : members.length ? [{ ...group, members }] : [];
  });
  return kept.length === groups.length && kept.every((group, index) => group === groups[index]) ? groups : kept;
}

function updateService(diagram: Diagram, item: ServiceItem): Diagram {
  const { service: id, center, icon, size, text } = item;
  const card: Card = { id, at: { x: center.x / boardWidth, y: center.y / boardHeight } };
  if (icon !== id) card.icon = icon;
  if (size !== serviceMark.iconSize) card.size = size;
  if (text !== names[id]) card.text = text;
  return { ...diagram, cards: diagram.cards.map(original => original.id === id ? card : original) };
}

function updateConnection(diagram: Diagram, item: ConnectionItem): Diagram {
  const { id, via, animated } = item;
  if (item.linkType === "board") {
    const { from, to } = item;
    const links = (diagram.links ?? []).map(link => link.id === id ? { id, from, to, via, animated } : link);
    return { ...diagram, links };
  }
  const { from, to } = item;
  const arrow: Arrow = { from, to };
  if (via) arrow.via = via;
  if (!animated) arrow.animated = false;
  return { ...diagram, arrow };
}

function unusedShapeId(shapes: IdentifiedShape[]) {
  let index = shapes.length;
  while (shapes.some(shape => shape.id === `shape-${index}`)) index++;
  return `shape-${index}`;
}

function appendStrokeColor(colors: StrokeColors | undefined, index: number, color?: BoardColor) {
  if (!color) return colors;
  const next = colors?.slice() ?? [];
  next[index] = color;
  return next;
}

function retainedStrokeColors(before: Point[][], after: Point[][], colors?: StrokeColors) {
  if (!colors || !after.length) return;
  if (before.length === after.length) return colors;
  let index = 0;
  return after.map(stroke => {
    index = before.indexOf(stroke, index);
    return colors[index++];
  });
}

export function addStroke(diagram: Diagram, stroke: Point[], fitHandStroke = false, id?: string, color?: BoardColor): Diagram {
  if (!stroke.length) return diagram;
  const fitted = finishOutline(diagram, stroke, id, color);
  if (fitted) return fitted;
  const sketch = sketchArrow(stroke, diagram.shapes, diagram.ink, diagram.sketchArrows);
  if (!sketch) return { ...diagram, ink: [...diagram.ink, fitHandStroke ? fitOpenStroke(stroke) : stroke], lastFreehand: stroke,
    inkColors: appendStrokeColor(diagram.inkColors, diagram.ink.length, color) };
  if (sketch.arrows === diagram.sketchArrows) return diagram;
  const ink = sketch.usedInk ? diagram.ink.filter(mark => mark !== sketch.usedInk) : diagram.ink;
  const shaftColor = diagram.inkColors?.[diagram.ink.length - 1] ?? color;
  const sketchArrowColors = sketch.arrows.length > diagram.sketchArrows.length
    ? appendStrokeColor(diagram.sketchArrowColors, diagram.sketchArrows.length, sketch.usedInk ? shaftColor : color)
    : diagram.sketchArrowColors;
  return { ...diagram, sketchArrows: sketch.arrows, sketchArrowColors, ink,
    inkColors: retainedStrokeColors(diagram.ink, ink, diagram.inkColors), lastFreehand: undefined };
}

function finishOutline(diagram: Diagram, stroke: Point[], id?: string, color?: BoardColor) {
  const shape = recognizeShape(stroke);
  const shapeId = id ?? unusedShapeId(diagram.shapes);
  if (shape) return addObject(diagram, { ...shape, id: shapeId, color });
  if (!diagram.lastFreehand) return;
  const joined = recognizeJoinedShape(diagram.lastFreehand, stroke);
  if (joined) return addObject({ ...diagram, ink: diagram.ink.slice(0, -1), inkColors: diagram.inkColors?.slice(0, diagram.ink.length - 1) },
    { ...joined, id: shapeId, color: diagram.inkColors?.[diagram.ink.length - 1] ?? color });
}

export function eraseMarks(diagram: Diagram, from: Point, to: Point): Diagram {
  const a = toPixels(from), b = toPixels(to);
  const ink = diagram.ink.filter(stroke => !hitsInk(a, b, stroke));
  const shapes = diagram.shapes.filter(shape => !hitsShape(a, b, shape));
  const objects = diagram.objects.filter(object => !hitsExtraObject(a, b, object));
  const sketchArrows = diagram.sketchArrows.filter(shaft => !hitsArrow(a, b, shaft));
  const remaining = diagram.cards.filter(card =>
    !hitsCard(a, b, toPixels(card.at), card.id, serviceMetrics(card.id, card.size, card.text)));
  const cards = remaining.length === diagram.cards.length ? diagram.cards : remaining;
  // Test the displayed path before removing any objects under the eraser.
  const connections = diagram.arrow || diagram.links?.length ? boardItems(diagram).filter(item => item.kind === "connection") : [];
  const service = connections.find(item => item.linkType === "service");
  const arrow = service && cards === diagram.cards && !hitsArrow(a, b, service.route) ? diagram.arrow : null;
  const links = eraseLinks(diagram, connections, a, b, { shapes, objects, cards });
  const groups = eraseGroups(diagram, a, b, objects, cards);
  const remainingMarks = ink.length + shapes.length + objects.length + sketchArrows.length;
  const original = diagram.ink.length + diagram.shapes.length + diagram.objects.length + diagram.sketchArrows.length;
  if (remainingMarks === original && cards === diagram.cards && arrow === diagram.arrow && links === diagram.links && groups === diagram.groups) return diagram;
  return { ink, shapes, cards, arrow, sketchArrows, objects, ...(links ? { links } : {}), ...(groups ? { groups } : {}),
    inkColors: retainedStrokeColors(diagram.ink, ink, diagram.inkColors),
    sketchArrowColors: retainedStrokeColors(diagram.sketchArrows, sketchArrows, diagram.sketchArrowColors) };
}

function eraseGroups(diagram: Diagram, from: Point, to: Point, objects: ExtraObject[], cards: Card[]) {
  if (!diagram.groups?.length) return diagram.groups;
  const removed = new Set([
    ...diagram.objects.filter(item => !objects.includes(item)).map(item => item.id),
    ...diagram.cards.filter(card => !cards.includes(card)).map(card => `service-${card.id}`),
    ...boardItems(diagram).filter(isGroupOutline).filter(group => hitsShape(from, to, group)).map(group => group.id),
  ]);
  return retainGroups(diagram.groups, removed);
}

function eraseLinks(diagram: Diagram, connections: ConnectionItem[], a: Point, b: Point, { shapes, objects, cards }: Pick<Diagram, "shapes" | "objects" | "cards">) {
  if (!diagram.links?.length) return diagram.links;
  const endpointIds = new Set([...shapes, ...objects].map(item => item.id).concat(cards.map(card => `service-${card.id}`)));
  const retained = new Set(connections.filter(item => item.linkType === "board" && endpointIds.has(item.from) &&
    endpointIds.has(item.to) && !hitsArrow(a, b, item.route))
    .map(item => item.id));
  const links = diagram.links.filter(link => retained.has(link.id));
  return links.length === diagram.links.length ? diagram.links : links;
}

