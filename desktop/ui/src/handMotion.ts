import type { HandPoint } from "./handGestures";

const radius = 2;
const searchRadius = 3;
const neighbors = [[-3, 0], [3, 0], [0, -3], [0, 3], [-2, -2], [-2, 2], [2, -2], [2, 2]];

// Compare 5 × 5 patches in the green channel of consecutive camera thumbnails.
export class HandMotion {
  private offsets: number[] = [];

  constructor(private before: ImageData, readonly after: ImageData, readonly previousTime: number) {
    for (let y = -radius; y <= radius; y++) {
      for (let x = -radius; x <= radius; x++) this.offsets.push(4 * (y * after.width + x));
    }
  }

  private difference(origin: number, shift: number, reverse = false) {
    const from = reverse ? this.after.data : this.before.data;
    const to = reverse ? this.before.data : this.after.data;
    let error = 0;
    for (const offset of this.offsets) {
      const p = origin + offset;
      error += Math.abs(from[p] - to[p + shift]);
    }
    return error / this.offsets.length;
  }

  changedAt(point: HandPoint) {
    const { width, height } = this.after;
    const x = Math.round(point.x * width), y = Math.round(point.y * height);
    if (x < radius || x >= width - radius || y < radius || y >= height - radius) return true;
    return this.difference(4 * (y * width + x) + 1, 0) > 7;
  }

  private hasTexture(origin: number) {
    const { width, data } = this.before;
    let xx = 0, yy = 0, xy = 0;
    for (const offset of this.offsets) {
      const p = origin + offset;
      const dx = data[p + 4] - data[p - 4];
      const dy = data[p + 4 * width] - data[p - 4 * width];
      xx += dx * dx;
      yy += dy * dy;
      xy += dx * dy;
    }
    // A flat patch or a single straight edge cannot distinguish motion in both axes.
    return xx * yy - xy * xy > this.offsets.length * 12 * (xx + yy);
  }

  private match(origin: number, reverse = false) {
    const { width } = this.after;
    let best = Infinity, offsetX = 0, offsetY = 0;
    for (let dy = -searchRadius; dy <= searchRadius; dy++) {
      for (let dx = -searchRadius; dx <= searchRadius; dx++) {
        const cost = this.difference(origin, 4 * (dx + dy * width), reverse) + .25 * (Math.abs(dx) + Math.abs(dy));
        if (cost < best) {
          best = cost;
          offsetX = dx;
          offsetY = dy;
        }
      }
    }
    return { best, offsetX, offsetY };
  }

  private patchOrigin(point: HandPoint) {
    const { width, height } = this.after;
    const x = Math.round(point.x * width), y = Math.round(point.y * height);
    const margin = radius + searchRadius + 1;
    if (x < margin || y < margin || x >= width - margin || y >= height - margin) return;
    return 4 * (y * width + x) + 1;
  }

  matchesReference(image: ImageData, from: HandPoint, to: HandPoint) {
    if (image.width !== this.after.width || image.height !== this.after.height) return false;
    const origin = this.patchOrigin(from), destination = this.patchOrigin(to);
    if (!origin || !destination) return false;
    let error = 0, darkest = 255, lightest = 0;
    for (const offset of this.offsets) {
      const value = image.data[origin + offset];
      darkest = Math.min(darkest, value);
      lightest = Math.max(lightest, value);
      error += Math.abs(this.after.data[destination + offset] - value);
    }
    return lightest - darkest > 15 && error < 12 * this.offsets.length;
  }

  // Compare mean color over the joint patch; smooth skin can provide color
  // evidence even when it has too few corners for optical flow.
  colorChange(from: HandPoint, to: HandPoint) {
    const start = this.patchOrigin(from), end = this.patchOrigin(to);
    if (!start || !end) return;
    let largest = 0;
    for (const channel of [-1, 0, 1]) {
      let delta = 0;
      for (const offset of this.offsets) {
        delta += this.after.data[end + offset + channel] - this.before.data[start + offset + channel];
      }
      largest = Math.max(largest, Math.abs(delta) / this.offsets.length);
    }
    return largest;
  }

  track(from: HandPoint): HandPoint | undefined {
    const direct = this.trackPatch(from);
    if (direct) return direct;
    // A joint may lie on smooth skin while nearby creases carry measurable motion.
    const {width, height} = this.after;
    const offsets: HandPoint[] = [];
    for (const [dx, dy] of neighbors) {
      const start = { x: from.x + dx / width, y: from.y + dy / height };
      const end = this.trackPatch(start);
      if (end) offsets.push({ x: Math.round((end.x - start.x) * width), y: Math.round((end.y - start.y) * height) });
    }
    for (const shift of offsets) {
      const agreeing = offsets.filter(s => Math.abs(s.x - shift.x) + Math.abs(s.y - shift.y) <= 1).length;
      if (agreeing >= 3 && agreeing > offsets.length * .6) {
        return { x: from.x + shift.x / width, y: from.y + shift.y / height };
      }
    }
  }

  private trackPatch(from: HandPoint): HandPoint | undefined {
    const origin = this.patchOrigin(from);
    if (!origin || !this.hasTexture(origin)) return;
    const { best, offsetX, offsetY } = this.match(origin);
    if (best > 7) return;
    const { width, height } = this.after;
    const next = { x: from.x + offsetX / width, y: from.y + offsetY / height };
    const end = this.patchOrigin(next);
    if (!end) return;
    // A patch from an occluding finger can look similar in only one direction.
    const back = this.match(end, true);
    if (Math.abs(back.offsetX + offsetX) + Math.abs(back.offsetY + offsetY) <= 1) return next;
  }

  follow(from: HandPoint, measured: HandPoint, elapsed: number): HandPoint {
    const { width, height } = this.after;
    const displacement = Math.hypot((measured.x - from.x) * width, (measured.y - from.y) * height);
    const origin = this.patchOrigin(from);
    if (displacement < 1 || !origin || this.changedAt(measured) || !this.hasTexture(origin)) return measured;
    const { best, offsetX, offsetY } = this.match(origin);
    if (best > 5 || Math.abs(offsetX) === searchRadius || Math.abs(offsetY) === searchRadius) return measured;
    const observed = { x: from.x + offsetX / width, y: from.y + offsetY / height };
    const correction = 1 - Math.exp(-elapsed / 260);
    return {
      x: observed.x + (measured.x - observed.x) * correction,
      y: observed.y + (measured.y - observed.y) * correction,
    };
  }
}
