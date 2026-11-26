import type { HandPoint, TrackedHand } from "./handGestures";
import type { HandMotion } from "./handMotion";

type Thumb = { measured: HandPoint[]; displayed: HandPoint[]; stableMs: number; travelMs: number };
type Sample = { thumb: Thumb; landmarks: HandPoint[]; displayed?: HandPoint[]; time: number };
const thumbSmoothingMs = 85;
const thumbPalmTravelMs = 250;
const thumbConfirmationMs = 70;
const thumbJump = .24;

function gap(from: HandPoint, to: HandPoint, aspect: number) {
  return Math.hypot((to.x - from.x) * aspect, to.y - from.y);
}

function blend(from: HandPoint, to: HandPoint, fraction: number) {
  return { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction };
}

function smoothLandmark(from: HandPoint, to: HandPoint, elapsed: number, aspect: number) {
  // Follow deliberate motion quickly and damp small landmark changes while holding still.
  const speed = gap(from, to, aspect) * 50 / elapsed;
  const timeConstant = 100 / (1 + speed * 140);
  return blend(from, to, 1 - Math.exp(-elapsed / timeConstant));
}

function palmFrame(points: HandPoint[], aspect: number) {
  const wrist = points[0];
  const dx = (points[9].x - wrist.x) * aspect, dy = points[9].y - wrist.y;
  const length = Math.hypot(dx, dy);
  const span = Math.max(length, gap(points[5], points[17], aspect), .001);
  const xAxis = length >= .001 ? dx / length : 1;
  const yAxis = length >= .001 ? dy / length : 0;
  return {
    local(point: HandPoint) {
      const x = (point.x - wrist.x) * aspect / span, y = (point.y - wrist.y) / span;
      return { x: x * xAxis + y * yAxis, y: y * xAxis - x * yAxis };
    },
    screen(point: HandPoint) {
      return { x: wrist.x + (point.x * xAxis - point.y * yAxis) * span / aspect,
        y: wrist.y + (point.x * yAxis + point.y * xAxis) * span };
    },
  };
}

function thumbDistance(a: HandPoint[], b: HandPoint[]) {
  return Math.max(...a.map((point, index) => gap(point, b[index], 1)));
}

function preservesThumbBones(measured: HandPoint[], previous: HandPoint[]) {
  return [1, 2].every(index => {
    const before = gap(previous[index], previous[index + 1], 1);
    const length = gap(measured[index], measured[index + 1], 1);
    return length >= before * .7 && length <= before * 1.3;
  });
}

function flexSpeed(measured: HandPoint[], previous: HandPoint[]) {
  const tip = { x: measured[3].x - previous[3].x, y: measured[3].y - previous[3].y };
  const joint = { x: measured[2].x - previous[2].x, y: measured[2].y - previous[2].y };
  const speed = Math.hypot(tip.x, tip.y);
  if (speed < .045 || gap(measured[0], previous[0], 1) > speed * .6) return 0;
  if (tip.x * joint.x + tip.y * joint.y < speed * speed * .2) return 0;
  // Fast flexion moves adjacent joints together without stretching the distal chain.
  return preservesThumbBones(measured, previous) ? speed : 0;
}

function smoothThumb(measured: HandPoint[], previous: Thumb, elapsed: number, imageMoved: boolean): Thumb {
  const delta = thumbDistance(previous.displayed, measured);
  const stableMs = thumbDistance(previous.measured, measured) <= .12 ? previous.stableMs + elapsed : 0;
  const anchor = previous.displayed[3], last = previous.measured[3], tip = measured[3];
  const sameDirection = (last.x - anchor.x) * (tip.x - anchor.x) + (last.y - anchor.y) * (tip.y - anchor.y) > 0;
  const travelMs = delta > thumbJump ? (sameDirection ? previous.travelMs : 0) + elapsed : 0;
  // During opposition the thumb turns towards the camera and its projected bones shorten.
  // When successive images are available, their texture independently checks these estimates.
  const flex = imageMoved ? delta : flexSpeed(measured, previous.measured);
  // Follow a real flex quickly. An isolated jump still needs confirmation.
  const fraction = flex ? 1 - Math.exp(-elapsed / (thumbSmoothingMs / (1 + flex * 35)))
    : travelMs > 0 && stableMs < thumbConfirmationMs && travelMs <= 100 ? 0
    : Math.min(1 - Math.exp(-elapsed / thumbSmoothingMs), elapsed / (thumbPalmTravelMs * Math.max(delta, thumbJump)));
  return { measured, stableMs, travelMs, displayed: measured.map((point, index) => blend(previous.displayed[index], point, fraction)) };
}

function flippedThumb(before: HandPoint[], after: HandPoint[], aspect: number) {
  const span = Math.max(gap(before[0], before[9], aspect), gap(before[5], before[17], aspect));
  if (span < .001 || gap(before[0], after[0], aspect) > span * .4) return false;
  const dx = (before[4].x - before[0].x) * (after[4].x - after[0].x) * aspect * aspect;
  const dy = (before[4].y - before[0].y) * (after[4].y - after[0].y);
  return dx + dy < 0 && gap(before[4], after[4], aspect) > span &&
    gap(before[2], after[2], aspect) > span * .65;
}

function fingerLeftSurface(before: HandPoint[], after: HandPoint[], tip: number, aspect: number, motion: HandMotion) {
  const span = Math.max(gap(before[0], before[9], aspect), gap(before[5], before[17], aspect), .001);
  if (gap(before[tip], after[tip], aspect) < .35 * span) return false;
  for (let i = tip - 2; i <= tip; i++) {
    const length = gap(before[i - 1], before[i], aspect);
    if (gap(after[i - 1], after[i], aspect) < length * 1.6 + .12 * span) continue;
    const original = motion.colorChange(before[i], before[i]);
    const proposed = motion.colorChange(before[i], after[i]);
    if (original !== undefined && proposed !== undefined && original < 20 && proposed > original + 35) return true;
  }
  return false;
}

export class HandPosition {
  private previous?: Sample;
  private guide?: { points: HandPoint[]; time: number };
  private reference?: { points: HandPoint[]; image: ImageData };
  private uncertainSince = new Map<number, number>();
  get uncertainGesture() { return [4, 8, 12].some(tip => this.uncertainSince.has(tip)); }
  get visualOnly() { return this.guide?.time !== this.previous?.time; }

  canFollow(time: number) {
    return !!this.guide && !!this.previous && time - this.guide.time <= 160 && time - this.previous.time <= 1800;
  }

  followImage(time: number, motion?: HandMotion) {
    const last = this.guide;
    if (!last || !motion || motion.previousTime !== last.time || !this.canFollow(time)) return;
    const observed = last.points.map(p => motion.track(p));
    const offsets = observed.flatMap((p, i) => p ? [{ x: p.x - last.points[i].x, y: p.y - last.points[i].y }] : []);
    if (offsets.length < 5 || ![4, 8, 12, 16, 20].some(i => observed[i])) return;
    const median = (axis: "x" | "y") => offsets.map(d => d[axis]).sort((a, b) => a - b)[Math.floor(offsets.length / 2)];
    const dx = median("x"), dy = median("y");
    const points = last.points.map((p, i) => observed[i] ?? { x: p.x + dx, y: p.y + dy });
    if (this.previous && time - this.previous.time > 200 && !this.matchesHand(points, motion)) return;
    this.guide = { points, time };
    return points;
  }

  private matchesHand(points: HandPoint[], motion: HandMotion) {
    const reference = this.reference;
    if (!reference) return false;
    // Check against the last measured hand so small frame-to-frame errors cannot accumulate unchecked.
    const matches = points.map((point, i) => motion.matchesReference(reference.image, reference.points[i], point));
    return matches.filter(Boolean).length >= 8 && (matches[3] || matches[4]) &&
      [0, 5, 9, 13, 17].filter(i => matches[i]).length >= 2 &&
      [8, 12, 16, 20].filter(i => matches[i]).length >= 2;
  }

  private checkFingers(hand: TrackedHand, time: number, aspect: number, motion?: HandMotion) {
    const points = hand.landmarks.slice();
    const last = this.guide;
    if (last && motion?.previousTime === last.time && time - last.time <= 160) {
      for (const tip of [4, 8, 12, 16, 20]) {
        if (fingerLeftSurface(last.points, points, tip, aspect, motion)) {
          const since = this.uncertainSince.get(tip) ?? time;
          this.uncertainSince.set(tip, since);
          if (time - since < 200) {
            for (let i = tip - 3; i <= tip; i++) points[i] = motion.track(last.points[i]) ?? last.points[i];
            continue;
          }
        }
        this.uncertainSince.delete(tip);
      }
    } else this.uncertainSince.clear();
    return points;
  }

  update(hand: TrackedHand, time: number, aspect: number, motion?: HandMotion): HandPoint[] {
    if (this.guide && flippedThumb(this.guide.points, hand.landmarks, aspect)) {
      const tracked = this.followImage(time, motion);
      if (tracked) return tracked;
    }
    const previous = this.visualOnly ? undefined : this.previous;
    const sameFrame = previous && motion?.previousTime === previous.time ? motion : undefined;
    const checked = this.checkFingers(hand, time, aspect, motion);
    const sample = this.smooth(checked, previous, time, aspect, sameFrame);
    if (previous && sameFrame && sample.landmarks !== checked) {
      const last = previous.displayed ?? previous.landmarks;
      sample.displayed = sample.landmarks.map((point, i) => sameFrame.follow(last[i], point, time - previous.time));
    }
    this.previous = sample;
    const points = sample.displayed ?? sample.landmarks;
    this.guide = { points, time };
    this.reference = motion ? { points, image: motion.after } : undefined;
    return points;
  }

  private smooth(points: HandPoint[], previous: Sample | undefined, time: number, aspect: number, motion?: HandMotion): Sample {
    const measured = points.slice(1, 5).map(palmFrame(points, aspect).local);
    if (!previous || time - previous.time > 160 || gap(previous.landmarks[0], points[0], aspect) > .18) {
      return { thumb: { measured, displayed: measured, stableMs: 0, travelMs: 0 }, landmarks: points, time };
    }
    const elapsed = Math.max(1, time - previous.time);
    const imageMoved = !!motion && [3, 4].some(i => motion.changedAt(previous.landmarks[i]) || motion.changedAt(points[i]));
    const thumb = smoothThumb(measured, previous.thumb, elapsed, imageMoved);
    const landmarks = points.map((point, i) => smoothLandmark(previous.landmarks[i], point, elapsed, aspect));
    const displayPalm = palmFrame(landmarks, aspect);
    landmarks.splice(1, 4, ...thumb.displayed.map(displayPalm.screen));
    return { thumb, landmarks, time };
  }
}
