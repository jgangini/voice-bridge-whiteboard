export type Point = { x: number; y: number };
export const boardWidth = 960;
export const boardHeight = 540;
export const toPixels = (p: Point): Point => ({ x: p.x * boardWidth, y: p.y * boardHeight });

// Shape dimensions, fit tolerances and eraser distances use SVG viewBox units.
export type Shape =
  | { kind: "circle"; center: Point; radius: number }
  | { kind: "square" | "rectangle"; center: Point; width: number; height: number; angle: number };

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
function rotate(p: Point, angle: number): Point {
  const c = Math.cos(angle), s = Math.sin(angle);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

function bounds(points: Point[]) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  return { left, top, right, bottom, width: right - left, height: bottom - top,
    center: { x: (left + right) / 2, y: (top + bottom) / 2 } };
}

function sampleLoop(points: Point[]) {
  const samples: Point[] = [];
  const lengths = points.map((p, i) => distance(p, points[(i + 1) % points.length]));
  const perimeter = lengths.reduce((sum, n) => sum + n, 0);
  if (!perimeter) return { samples, perimeter };
  let along = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    // Equal arc lengths give the same weight to fast and slow parts of a gesture.
    while (samples.length < 64 && samples.length * perimeter / 64 < along + lengths[i]) {
      const t = (samples.length * perimeter / 64 - along) / lengths[i];
      samples.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    }
    along += lengths[i];
  }
  return { samples, perimeter };
}

type Closure = { points: Point[]; gap: number };

function closestEndJoin(path: Point[], length: number, best: Closure): Closure {
  const end = path[path.length - 1];
  let walked = 0;
  for (let i = 1; i < path.length && walked <= length * .15; i++) {
    const a = path[i - 1], b = path[i], lengthHere = distance(a, b);
    const t = projection(end, a, b);
    if (walked + t * lengthHere > length * .15) break;
    const join = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    const separation = distance(end, join);
    if (separation < Math.min(best.gap, length * .018)) best = { gap: separation, points: [join, ...path.slice(i)] };
    walked += lengthHere;
  }
  return best;
}

function trimOvershoot(points: Point[]) {
  const length = points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);
  const gap = distance(points[0], points[points.length - 1]);
  if (gap <= Math.min(12, length * .02)) return points;
  const forward = closestEndJoin(points, length, { points, gap });
  return closestEndJoin([...points].reverse(), length, forward).points;
}

type Box = ReturnType<typeof bounds>;
type Outline = { samples: Point[]; perimeter: number; area: number; pointCount: number; box: Box };

function loopArea(samples: Point[]) {
  return Math.abs(samples.reduce((sum, p, i) => {
    const q = samples[(i + 1) % samples.length];
    return sum + p.x * q.y - q.x * p.y;
  }, 0)) / 2;
}

function closedOutline(stroke: Point[]): Outline | null {
  if (stroke.length < 5) return null;
  const points = trimOvershoot(stroke.map(toPixels));
  const { samples, perimeter } = sampleLoop(points);
  if (!samples.length) return null;
  const box = bounds(samples), short = Math.min(box.width, box.height);
  if (short < 22 || distance(points[0], points[points.length - 1]) > Math.min(32, short * .25)) return null;
  return { samples, perimeter, area: loopArea(samples), pointCount: points.length, box };
}

type OrientedBox = { box: Box; local: Point[]; angle: number };

function enclosingBox({ box, samples }: Outline): OrientedBox {
  let best = { box, local: samples, angle: 0 };
  for (let degrees = 3; degrees < 90; degrees += 3) {
    const angle = degrees * Math.PI / 180;
    const local = samples.map(p => rotate(p, -angle));
    const candidate = bounds(local);
    if (candidate.width * candidate.height < best.box.width * best.box.height) best = { box: candidate, local, angle };
  }
  return best;
}

function fitCircle({ samples, perimeter, area, pointCount }: Outline, box: Box) {
  const aspect = Math.min(box.width, box.height) / Math.max(box.width, box.height);
  if (pointCount < 9 || aspect < .74 || 4 * Math.PI * area / perimeter ** 2 <= .74) return null;
  const center = samples.reduce((sum, p) => ({ x: sum.x + p.x / samples.length, y: sum.y + p.y / samples.length }), { x: 0, y: 0 });
  const radii = samples.map(p => distance(p, center));
  const radius = radii.reduce((sum, r) => sum + r, 0) / radii.length;
  const radialError = radii.reduce((sum, r) => sum + (r / radius - 1) ** 2, 0) / radii.length;
  if (radialError >= .17 ** 2 || radii.some(r => Math.abs(r / radius - 1) >= .40) ||
      Math.abs(area / (Math.PI * radius ** 2) - 1) >= .16) return null;
  return { shape: { kind: "circle", center, radius } as const, precise: radialError < .085 ** 2 && aspect >= .82 };
}

// A hooked corner can dominate a bounding box. Fit each edge to its median sample.
function medianEdgeBox({ box, local }: OrientedBox): Box | null {
  const sides: number[][] = [[], [], [], []];
  for (const p of local) {
    const deltas = [p.x - box.left, box.right - p.x, p.y - box.top, box.bottom - p.y];
    const edge = deltas.indexOf(Math.min(...deltas));
    sides[edge].push(edge < 2 ? p.x : p.y);
  }
  if (sides.some(side => !side.length)) return null;
  const [left, right, top, bottom] = sides.map(side => side.sort((a, b) => a - b)[Math.floor(side.length / 2)]);
  return { left, right, top, bottom, width: right - left, height: bottom - top, center: { x: (left + right) / 2, y: (top + bottom) / 2 } };
}

function followsEdges(local: Point[], { left, right, top, bottom }: Box, side: number, perimeter: number) {
  const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
  if (!corners.every(corner => local.some(p => distance(corner, p) < side * .14 + perimeter / 128))) return false;
  const deviations = local.map(p => {
    const outside = Math.hypot(Math.max(0, left - p.x, p.x - right), Math.max(0, top - p.y, p.y - bottom));
    return (outside || Math.min(p.x - left, right - p.x, p.y - top, bottom - p.y)) / side;
  });
  return deviations.every(d => d < .32) && deviations.reduce((sum, d) => sum + d * d, 0) / local.length < .10 ** 2;
}

function fitRectangle({ area, perimeter }: Outline, oriented: OrientedBox): Shape | null {
  const box = medianEdgeBox(oriented);
  if (!box) return null;
  const { width, height } = box, side = Math.min(width, height);
  if (side < 22 || Math.abs(area / (width * height) - 1) >= .22 ||
      Math.abs(perimeter / (2 * (width + height)) - 1) >= .18) return null;
  if (!followsEdges(oriented.local, box, side, perimeter)) return null;
  const base = { center: rotate(box.center, oriented.angle), angle: oriented.angle * 180 / Math.PI };
  if (side / Math.max(width, height) < .86) return { ...base, kind: "rectangle", width, height };
  const size = (width + height) / 2;
  return { ...base, kind: "square", width: size, height: size };
}

export function recognizeShape(stroke: Point[]): Shape | null {
  const outline = closedOutline(stroke);
  if (!outline) return null;
  const oriented = enclosingBox(outline);
  const circle = fitCircle(outline, oriented.box);
  if (circle?.precise) return circle.shape;
  return fitRectangle(outline, oriented) ?? circle?.shape ?? null;
}

const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function joinArcs(first: Point[], second: Point[], tolerance: number) {
  const start = first[0], end = first.at(-1)!;
  if (distance(toPixels(end), toPixels(second[0])) > tolerance ||
      distance(toPixels(start), toPixels(second.at(-1)!)) > tolerance) return null;
  const closure = midpoint(start, second.at(-1)!);
  return [closure, ...first.slice(1, -1), midpoint(end, second[0]), ...second.slice(1, -1), closure];
}

function fitStretchedCircle({ box, angle, local }: OrientedBox) {
  if (Math.min(box.width, box.height) < .42 * Math.max(box.width, box.height)) return null;
  // Normalize a stretched outline before checking roundness. Scale the finished circle back by area.
  const normalized = local.map(p => ({ x: p.x * 100 / box.width, y: p.y * 100 / box.height }));
  const { samples, perimeter } = sampleLoop(normalized);
  const area = loopArea(samples);
  if (4 * Math.PI * area / perimeter ** 2 < .88) return null;
  const circularBox = bounds(samples);
  if (!fitCircle({ samples, perimeter, area, pointCount: local.length, box: circularBox }, circularBox)) return null;
  return { kind: "circle", center: rotate(box.center, angle), radius: Math.sqrt(box.width * box.height) / 2 } as const;
}

function fitJoinedOutline(joined: Point[] | null) {
  const outline = joined && closedOutline(joined);
  if (!outline) return null;
  const oriented = enclosingBox(outline);
  const circle = fitCircle(outline, oriented.box);
  if (circle?.precise) return circle.shape;
  return fitRectangle(outline, oriented) ?? circle?.shape ?? fitStretchedCircle(oriented);
}

function trimArcTip(arc: Point[], target: Point, limit: number) {
  const end = toPixels(target);
  let remaining = limit;
  let closest = { gap: distance(toPixels(arc[0]), end), next: 1, join: arc[0] };
  for (let i = 1; i < arc.length && remaining > 0; i++) {
    const a = toPixels(arc[i - 1]), b = toPixels(arc[i]);
    const length = distance(a, b);
    const t = Math.min(projection(end, a, b), remaining / (length || 1));
    const gap = distance(end, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    if (gap < closest.gap) {
      const start = arc[i - 1], finish = arc[i];
      closest = { gap, next: i, join: { x: start.x + t * (finish.x - start.x), y: start.y + t * (finish.y - start.y) } };
    }
    remaining -= length;
  }
  return [closest.join, ...arc.slice(closest.next)];
}

function fitRectangleAtJoins(outline: Point[], closing: Point[], tolerance: number) {
  // Start and end hooks can extend past the closing edge. Search only near the two tips.
  const length = outline.slice(1).reduce((sum, point, i) => sum + distance(toPixels(outline[i]), toPixels(point)), 0);
  const limit = Math.min(56, length * .16);
  const start = trimArcTip(outline, closing.at(-1)!, limit);
  const trimmed = trimArcTip([...start].reverse(), closing[0], limit).reverse();
  const joined = joinArcs(trimmed, closing, tolerance);
  const loop = joined && closedOutline(joined);
  return loop && fitRectangle(loop, enclosingBox(loop));
}

export function recognizeJoinedShape(first: Point[], second: Point[]) {
  if (first.length < 2 || second.length < 2) return null;
  const chord = (stroke: Point[]) => distance(toPixels(stroke[0]), toPixels(stroke.at(-1)!));
  const span = Math.min(chord(first), chord(second));
  if (span < 24) return null;
  const tolerance = Math.min(36, 4 + span * .18);
  const reversed = [...second].reverse();
  return fitJoinedOutline(joinArcs(first, second, tolerance)) ??
    fitJoinedOutline(joinArcs(first, reversed, tolerance)) ??
    fitRectangleAtJoins(first, second, tolerance) ?? fitRectangleAtJoins(first, reversed, tolerance) ??
    fitRectangleAtJoins(second, first, tolerance) ?? fitRectangleAtJoins(reversed, first, tolerance);
}

export const eraserRadius = 15;
function projection(p: Point, a: Point, b: Point) {
  const x = b.x - a.x, y = b.y - a.y;
  return Math.min(1, Math.max(0, ((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1)));
}
export function pointSegmentDistance(p: Point, a: Point, b: Point) {
  const t = projection(p, a, b);
  return distance(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}

function sideOfLine(a: Point, b: Point, p: Point) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function hitsEdge(from: Point, to: Point, a: Point, b: Point, radius = eraserRadius) {
  if (sideOfLine(from, to, a) * sideOfLine(from, to, b) < 0 &&
      sideOfLine(a, b, from) * sideOfLine(a, b, to) < 0) return true;
  return Math.min(pointSegmentDistance(a, from, to), pointSegmentDistance(b, from, to),
    pointSegmentDistance(from, a, b), pointSegmentDistance(to, a, b)) <= radius;
}

export function hitsInk(from: Point, to: Point, stroke: Point[]) {
  return stroke.some((p, i) => hitsEdge(from, to, toPixels(stroke[Math.max(0, i - 1)]), toPixels(p)));
}

export function hitsShape(from: Point, to: Point, shape: Shape) {
  if (shape.kind === "circle") {
    return pointSegmentDistance(shape.center, from, to) <= shape.radius + eraserRadius &&
      Math.max(distance(shape.center, from), distance(shape.center, to)) >= shape.radius - eraserRadius;
  }
  const local = (p: Point) => rotate({ x: p.x - shape.center.x, y: p.y - shape.center.y }, -shape.angle * Math.PI / 180);
  const a = local(from), b = local(to), x = shape.width / 2, y = shape.height / 2;
  const corners = [{ x: -x, y: -y }, { x, y: -y }, { x, y }, { x: -x, y }];
  return corners.some((p, i) => hitsEdge(a, b, p, corners[(i + 1) % 4]));
}

export function iconCaptionLines(text: string) {
  const characters = [...text.trim()];
  if (characters.length <= 20 && !characters.some(character => /\s/.test(character))) return [characters.join("")];

  const middle = Math.ceil(characters.length / 2);
  let split = middle;
  let closest = Infinity;
  for (const [index, character] of characters.entries()) {
    const distance = Math.abs(index - middle);
    if (!/\s/.test(character) || distance >= closest) continue;
    split = index;
    closest = distance;
  }
  return [characters.slice(0, split).join("").trimEnd(), characters.slice(split).join("").trimStart()];
}

export const defaultIconSize = 28;
export const boardLabelFontSize = 9.8;
const serviceLabels = { aidp: "AIDP", storage: "Object Storage" };
export const serviceMark = { iconSize: defaultIconSize, labelBaselineOffset: 12 };
type ServiceId = keyof typeof serviceLabels;

export function serviceMetrics(id: ServiceId, size = serviceMark.iconSize, text = serviceLabels[id]) {
  const scale = size / defaultIconSize;
  const labelBaseline = size / 2 + serviceMark.labelBaselineOffset * scale;
  const labelFontSize = boardLabelFontSize * scale;
  const lineHeight = labelFontSize * 1.2;
  const lines = iconCaptionLines(text).map(line => ({
    text: line, width: Math.min(boardWidth - 20, Math.max(labelFontSize, [...line].length * labelFontSize * .6)),
  }));
  const labelWidth = Math.max(...lines.map(line => line.width));
  return { iconSize: size, labelBaseline, labelFontSize, labelWidth, lines, lineHeight,
    labelTop: labelBaseline - labelFontSize + 2 * scale,
    labelBottom: labelBaseline + 4 * scale + (lines.length - 1) * lineHeight };
}
export const arrowStrokeWidth = 2.5;
export const arrowHead = [{ x: -11, y: -6 }, { x: 1, y: 0 }, { x: -11, y: 6 }];

function hitsFilledRect(from: Point, to: Point, center: Point, halfWidth: number, halfHeight: number, radius: number) {
  if (Math.abs(from.x - center.x) <= halfWidth && Math.abs(from.y - center.y) <= halfHeight) return true;
  const left = center.x - halfWidth, right = center.x + halfWidth;
  const top = center.y - halfHeight, bottom = center.y + halfHeight;
  const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
  return corners.some((p, i) => hitsEdge(from, to, p, corners[(i + 1) % 4], radius));
}

export function hitsCard(from: Point, to: Point, center: Point, id: ServiceId, metrics = serviceMetrics(id)) {
  const { iconSize, labelTop, labelBottom, labelWidth } = metrics;
  const iconRadius = iconSize / 2;
  const label = { x: center.x, y: center.y + (labelTop + labelBottom) / 2 };
  return hitsFilledRect(from, to, center, iconRadius, iconRadius, eraserRadius) ||
    hitsFilledRect(from, to, label, labelWidth / 2, (labelBottom - labelTop) / 2, eraserRadius);
}

export const connectorGap = 7;

export function iconBoundary(at: Point, toward: Point, { iconSize, labelWidth, labelTop, labelBottom }:
  Pick<ReturnType<typeof serviceMetrics>, "iconSize" | "labelWidth" | "labelTop" | "labelBottom">): Point {
  const dx = toward.x - at.x, dy = toward.y - at.y;
  const length = Math.hypot(dx, dy);
  if (!length) return at;
  const ux = dx / length, uy = dy / length;
  let exit = iconSize / 2 / Math.max(Math.abs(ux), Math.abs(uy));
  if (uy > 0 && labelWidth > 0) {
    const labelExit = Math.min(labelWidth / 2 / Math.abs(ux), labelBottom / uy);
    if (labelTop / uy <= labelExit) exit = Math.max(exit, labelExit);
  }
  const gap = Math.min(exit + connectorGap, length / 2);
  return { x: at.x + ux * gap, y: at.y + uy * gap };
}

function hitsArrowEnd(from: Point, to: Point, start: Point, end: Point): boolean {
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const local = (p: Point) => rotate({ x: p.x - end.x, y: p.y - end.y }, -angle);
  const a = local(from), b = local(to), halfLength = distance(start, end) / 2;
  return hitsFilledRect(a, b, { x: -halfLength, y: 0 }, halfLength, arrowStrokeWidth / 2, eraserRadius) ||
    arrowHead.some((p, i) => hitsEdge(a, b, p, arrowHead[(i + 1) % arrowHead.length]));
}

export function hitsArrow(from: Point, to: Point, shaft: Point[]) {
  const end = shaft.length - 1;
  return shaft.slice(1, end).some((p, i) => hitsEdge(from, to, shaft[i], p, eraserRadius + arrowStrokeWidth / 2)) ||
    hitsArrowEnd(from, to, shaft[end - 1], shaft[end]);
}

export function hitsTriangle(from: Point, to: Point, center: Point, width: number, height: number) {
  const halfWidth = width / 2, halfHeight = height / 2;
  const points = [
    { x: center.x, y: center.y - halfHeight },
    { x: center.x - halfWidth, y: center.y + halfHeight },
    { x: center.x + halfWidth, y: center.y + halfHeight },
  ];
  return points.some((point, index) => hitsEdge(from, to, point, points[(index + 1) % points.length]));
}
