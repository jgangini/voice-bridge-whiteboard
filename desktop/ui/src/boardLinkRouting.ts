import { boardHeight, boardWidth, type Point } from "./boardGeometry";

export type LinkBounds = { left: number; right: number; top: number; bottom: number };
// Endpoint boxes admit a straight approach to the center of each face.
type Obstacle = LinkBounds & { portCenter?: Point };
const distance = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

function clear(a: Point, b: Point, obstacles: Obstacle[]) {
  if (a.x === b.x) return !obstacles.some(({ left, right, top, bottom, portCenter }) =>
    a.x !== portCenter?.x && a.x > left && a.x < right && Math.max(a.y, b.y) > top && Math.min(a.y, b.y) < bottom);
  return !obstacles.some(({ left, right, top, bottom, portCenter }) =>
    a.y !== portCenter?.y && a.y > top && a.y < bottom && Math.max(a.x, b.x) > left && Math.min(a.x, b.x) < right);
}

function lanes(start: number, end: number, edges: number[], limit: number) {
  return [...new Set([start, end, ...edges.filter(edge => edge >= 1 && edge <= limit - 1)])].sort((a, b) => a - b);
}

type Step = { x: number; y: number; axis: number; cost: number; estimate: number; previous?: Step };

function corners(end: Step, xs: number[], ys: number[]) {
  const result: Point[] = [];
  let nextAxis = 0;
  for (let step: Step | undefined = end; step; step = step.previous) {
    if (step.axis !== nextAxis || !step.previous) {
      result.push({ x: xs[step.x], y: ys[step.y] });
    }
    nextAxis = step.axis;
  }
  return result.reverse();
}

export function orthogonalRoute(start: Point, end: Point, obstacles: Obstacle[]): Point[] {
  if (start.x === end.x && start.y === end.y) return [start, end];
  if ((start.x === end.x || start.y === end.y) && clear(start, end, obstacles)) return [start, end];
  const elbows = [{ x: end.x, y: start.y }, { x: start.x, y: end.y }];
  if (start.x !== end.x && start.y !== end.y) {
    const elbow = elbows.find(point => clear(start, point, obstacles) && clear(point, end, obstacles));
    if (elbow) return [start, elbow, end];
  }

  const detour = searchLanes(start, end, obstacles);
  if (detour) return detour;
  // An object can cover an endpoint. Keep a visible orthogonal link in that case.
  return start.x === end.x || start.y === end.y ? [start, end] : [start, elbows[0], end];
}

function searchLanes(start: Point, end: Point, obstacles: Obstacle[]) {
  // Rectangular obstacles only require lanes along their edges and through the endpoints.
  const xs = lanes(start.x, end.x, obstacles.flatMap(box => [box.left, box.right]), boardWidth);
  const ys = lanes(start.y, end.y, obstacles.flatMap(box => [box.top, box.bottom]), boardHeight);
  const queue: Step[] = [{ x: xs.indexOf(start.x), y: ys.indexOf(start.y), axis: 0, cost: 0, estimate: distance(start, end) }];
  const costs = new Map<number, number>();
  const key = (x: number, y: number, axis: number) => (y * xs.length + x) * 3 + axis;
  while (queue.length) {
    const step = queue.pop()!;
    if (step.cost > (costs.get(key(step.x, step.y, step.axis)) ?? Infinity)) continue;
    const here = { x: xs[step.x], y: ys[step.y] };
    if (here.x === end.x && here.y === end.y) return corners(step, xs, ys);
    for (const [dx, dy, axis] of [[1, 0, 1], [-1, 0, 1], [0, 1, 2], [0, -1, 2]]) {
      const x = step.x + dx, y = step.y + dy;
      if (x < 0 || y < 0 || x >= xs.length || y >= ys.length) continue;
      const next = { x: xs[x], y: ys[y] };
      const cost = step.cost + distance(here, next) + (step.axis && step.axis !== axis ? 12 : 0);
      const id = key(x, y, axis);
      if (cost >= (costs.get(id) ?? Infinity) || !clear(here, next, obstacles)) continue;
      costs.set(id, cost);
      const estimate = cost + distance(next, end);
      const index = queue.findIndex(entry => entry.estimate <= estimate);
      queue.splice(index < 0 ? queue.length : index, 0, { x, y, axis, cost, estimate, previous: step });
    }
  }

}
