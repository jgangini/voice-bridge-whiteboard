import { boardHeight, boardWidth, type Point } from "./boardGeometry";
import { boardItems, isGroupOutline, isIconItem, itemSize, type BoardGroup, type GroupOutline } from "./boardObjects";
type GroupScene = Parameters<typeof boardItems>[0] & { lastFreehand?: Point[] };

const gap = 8;

function layoutItems(diagram: GroupScene) {
  return boardItems({ ...diagram, links: undefined, arrow: null });
}

type Block = { center: Point; width: number; height: number };

function blockersFor(group: BoardGroup, items: ReturnType<typeof layoutItems>, groups: BoardGroup[] = []): Block[] {
  const members = new Set(group.members);
  const peers = new Set(groups.filter(other => other.id !== group.id && !other.members.some(id => members.has(id)))
    .map(other => other.id));
  return items.filter(item => peers.has(item.id) || (isIconItem(item) && !members.has(item.id)))
    .map(item => ({ center: item.center, ...itemSize(item) }));
}

function overlaps(a: Block, b: Block) {
  return Math.abs(a.center.x - b.center.x) < (a.width + b.width) / 2 + gap &&
    Math.abs(a.center.y - b.center.y) < (a.height + b.height) / 2 + gap;
}

function translateGroup<T extends GroupScene>(diagram: T, group: BoardGroup, dx: number, dy: number): T {
  if (!dx && !dy) return diagram;
  const members = new Set(group.members);
  const move = (point: Point) => ({ x: point.x + dx, y: point.y + dy });
  const moveItem = <T extends { id: string; center: Point }>(item: T): T =>
    members.has(item.id) ? { ...item, center: move(item.center) } : item;
  const moveFraction = (point: Point) => ({ x: point.x + dx / boardWidth, y: point.y + dy / boardHeight });
  const arrow = diagram.arrow;
  return { ...diagram, lastFreehand: undefined,
    objects: diagram.objects.map(moveItem), shapes: diagram.shapes.map(moveItem),
    cards: diagram.cards.map(card => members.has(`service-${card.id}`) ? { ...card, at: moveFraction(card.at) } : card),
    links: diagram.links?.map(link => link.via && members.has(link.from) && members.has(link.to)
      ? { ...link, via: move(link.via) } : link),
    arrow: arrow?.via && members.has(`service-${arrow.from}`) && members.has(`service-${arrow.to}`)
      ? { ...arrow, via: move(arrow.via) } : arrow,
  };
}

function clampCenter(outline: GroupOutline, at: Point) {
  return {
    x: Math.max(2 + outline.width / 2, Math.min(boardWidth - 2 - outline.width / 2, at.x)),
    y: Math.max(2 + outline.height / 2, Math.min(boardHeight - 2 - outline.height / 2, at.y)),
  };
}

function moveTo<T extends GroupScene>(diagram: T, group: BoardGroup, outline: GroupOutline, at: Point, blockers: Block[]) {
  const next = translateGroup(diagram, group, at.x - outline.center.x, at.y - outline.center.y);
  const moved = layoutItems(next).filter(isGroupOutline).find(box => box.id === group.id);
  if (moved && !blockers.some(box => overlaps(moved, box))) return next;
}

export function moveBoardGroup<T extends GroupScene>(diagram: T, outline: GroupOutline, at?: Point) {
  const group = diagram.groups?.find(candidate => candidate.id === outline.id);
  if (!group || !at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return diagram;
  const blockers = blockersFor(group, layoutItems(diagram), diagram.groups);
  return moveTo(diagram, group, outline, clampCenter(outline, at), blockers) ?? diagram;
}

export function fitsMemberGroups(diagram: GroupScene, member: string) {
  const groups = diagram.groups?.filter(group => group.members.includes(member));
  if (!groups?.length) return true;
  const items = layoutItems(diagram);
  return groups.every(group => {
    const outline = items.find(item => item.id === group.id);
    return !outline || !blockersFor(group, items, diagram.groups).some(box =>
      overlaps({ center: outline.center, ...itemSize(outline) }, box));
  });
}

function placeOutline<T extends GroupScene>(diagram: T, group: BoardGroup): T | undefined {
  const items = layoutItems(diagram);
  const outline = items.filter(isGroupOutline).find(box => box.id === group.id);
  if (!outline) return;
  const blockers = blockersFor(group, items, diagram.groups);
  if (!blockers.some(box => overlaps(outline, box))) return diagram;

  const { center, width, height } = outline;
  const xs = [center.x, ...blockers.flatMap(box => [box.center.x - (box.width + width) / 2 - 2 * gap,
    box.center.x + (box.width + width) / 2 + 2 * gap])];
  const ys = [center.y, ...blockers.flatMap(box => [box.center.y - (box.height + height) / 2 - 2 * gap,
    box.center.y + (box.height + height) / 2 + 2 * gap])];
  const distance = (at: Point) => Math.hypot(at.x - center.x, at.y - center.y);
  const candidates = xs.flatMap(x => ys.map(y => clampCenter(outline, { x, y })))
    .sort((a, b) => distance(a) - distance(b));
  for (const at of candidates) {
    const next = moveTo(diagram, group, outline, at, blockers);
    if (next) return next;
  }
}

export function placeBoardGroup<T extends GroupScene>(diagram: T, group: BoardGroup): T | undefined {
  const translated = placeOutline(diagram, group);
  if (translated) return translated;

  const members = new Set(group.members);
  const nodes = diagram.objects.filter(item => members.has(item.id));
  if (nodes.length < 2 || nodes.length !== members.size || !nodes.every(isIconItem) ||
    diagram.groups?.some(other => other.id !== group.id && other.members.some(id => members.has(id))) ||
    diagram.links?.some(link => link.via && (members.has(link.from) || members.has(link.to)))) return;

  const sizes = nodes.map(itemSize);
  const stepX = Math.max(...sizes.map(size => size.width)) + 20;
  const stepY = Math.max(...sizes.map(size => size.height)) + 24;
  const center = nodes.reduce((sum, item) => ({ x: sum.x + item.center.x / nodes.length, y: sum.y + item.center.y / nodes.length }), { x: 0, y: 0 });
  for (const columns of [Math.ceil(Math.sqrt(nodes.length)), nodes.length, 1]) {
    const rows = Math.ceil(nodes.length / columns);
    if ((columns - 1) * stepX + 2 * (stepX / 2 + 22) > boardWidth ||
      (rows - 1) * stepY + 2 * (stepY / 2 + 34) > boardHeight) continue;
    const positions = new Map(nodes.map((item, i) => [item.id, {
      x: Math.max(columns * stepX / 2 + 22, Math.min(boardWidth - columns * stepX / 2 - 22, center.x)) + (i % columns - (columns - 1) / 2) * stepX,
      y: Math.max(rows * stepY / 2 + 34, Math.min(boardHeight - rows * stepY / 2 - 34, center.y)) + (Math.floor(i / columns) - (rows - 1) / 2) * stepY,
    }]));
    const placed = placeOutline({ ...diagram, objects: diagram.objects.map(item => {
      const position = positions.get(item.id);
      return position ? { ...item, center: position } : item;
    }) }, group);
    if (placed) return placed;
  }
}
