import { boardHeight, boardWidth, toPixels, type Point } from "./boardGeometry";

type Sample = { t: number; offset: number };

function followsChord(samples: Sample[]) {
  let progress = 0;
  for (const { t } of samples) {
    if (t < progress - .09 || t > 1.09) return false;
    progress = Math.max(progress, t);
  }
  return true;
}

function fitCurveOffsets(samples: Sample[]) {
  // Fit the two Bézier control offsets perpendicular to the start-to-end chord.
  let aa = 0, ab = 0, bb = 0, ay = 0, by = 0;
  for (const { t, offset } of samples) {
    const a = 3 * t * (1 - t) ** 2, b = 3 * t ** 2 * (1 - t);
    aa += a * a;
    ab += a * b;
    bb += b * b;
    ay += a * offset;
    by += b * offset;
  }
  const determinant = aa * bb - ab ** 2;
  if (determinant < .001) return;
  const first = (bb * ay - ab * by) / determinant;
  const second = (aa * by - ab * ay) / determinant;
  return (t: number) => 3 * t * (1 - t) * ((1 - t) * first + t * second);
}

export function fitOpenStroke(stroke: Point[]): Point[] {
  if (stroke.length < 3) return stroke;
  const points = stroke.map(toPixels);
  const start = points[0], end = points.at(-1)!;
  const span = Math.hypot(end.x - start.x, end.y - start.y);
  if (span < 45) return stroke;
  const dx = (end.x - start.x) / span, dy = (end.y - start.y) / span;
  const samples = points.map(p => {
    const x = p.x - start.x, y = p.y - start.y;
    return { t: (x * dx + y * dy) / span, offset: -x * dy + y * dx };
  });
  if (!followsChord(samples)) return stroke;
  const rms = (estimate: (t: number) => number) =>
    Math.sqrt(samples.reduce((sum, { offset, t }) => sum + (offset - estimate(t)) ** 2, 0) / samples.length);
  if (rms(() => 0) <= Math.min(18, 2 + span * .03) &&
      samples.every(({ offset }) => Math.abs(offset) <= Math.min(27, 5 + span * .055))) {
    return [stroke[0], stroke.at(-1)!];
  }
  const offsetAt = samples.length >= 6 ? fitCurveOffsets(samples) : undefined;
  if (!offsetAt) return stroke;
  const tolerance = Math.min(12, 2 + span * .022);
  if (rms(offsetAt) > tolerance || samples.some(({ offset, t }) => Math.abs(offset - offsetAt(t)) > 2.5 * tolerance)) return stroke;

  // Store samples on the fitted curve so the eraser hits the rendered line.
  const curve = Array.from({ length: 31 }, (_, i) => {
    const t = (i + 1) / 32, offset = offsetAt(t);
    const x = start.x + (end.x - start.x) * t - dy * offset;
    const y = start.y + (end.y - start.y) * t + dx * offset;
    return { x: x / boardWidth, y: y / boardHeight };
  });
  return [stroke[0], ...curve, stroke.at(-1)!];
}
