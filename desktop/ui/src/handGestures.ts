export type HandPoint = { x: number; y: number };
export type TrackedHand = { side: string; trackId?: number; landmarks: HandPoint[]; world?: (HandPoint & { z: number })[] };
type PinchFinger = 8 | 12;
export type HandPlacementTool = "icon" | "text";
type PointingTool = HandPlacementTool | "erase";
const pinchGraceMs = 120;
const indexPointingGraceMs = 120;

// Match the video's centered object-fit: cover and horizontal CSS reflection.
export function projectHand(point: HandPoint, width: number, height: number, frameWidth: number, frameHeight: number): HandPoint {
  const scale = Math.max(width / frameWidth, height / frameHeight);
  return {
    x: 0.5 + (0.5 - point.x) * frameWidth * scale / width,
    y: 0.5 + (point.y - 0.5) * frameHeight * scale / height,
  };
}

export class HandGestures {
  private activeHand?: number | string;
  private pinch?: PinchFinger;
  private contactFinger?: PinchFinger;
  private contactSince?: number;
  private lastContact = -Infinity;
  private middleReleasedSince?: number;
  private paused = false;
  private pointing?: { tool: PointingTool; since: number };
  private activeTool?: PointingTool;
  private indexPointingGap?: number;
  private motion: { x: number; y: number; time: number }[] = [];
  private lastSeen = -Infinity;
  private lastSwipe = -Infinity;

  get indexContact() { return this.contactFinger === 8; }

  selectHand(hands: TrackedHand[], aspect: number) {
    if (hands.length < 2) return hands[0];
    // Within the same gesture, keep the current hand even if detection order changes.
    const active = (hand: TrackedHand) => (hand.trackId ?? hand.side) === this.activeHand;
    const ordered = active(hands[1]) ? [hands[1], hands[0]] : hands;
    const poses = ordered.map(hand => fingerPose(hand, aspect, active(hand) ? this.fingerToTrack() : undefined));
    return poses.find(pose => this.pinch === 12 && active(pose.hand))?.hand
      ?? poses.find(pose => pose.contact)?.hand
      ?? poses.find(pose => this.pinch && active(pose.hand) && !pose.separated)?.hand
      ?? poses.find(pose => pose.pointing)?.hand
      ?? (this.activeTool === "icon" || this.activeTool === "text" ? hands.find(active) : undefined)
      ?? ordered.find(hand => hand.side === "Right") ?? ordered[0];
  }

  update(hand: TrackedHand | undefined, time: number, frameAspect: number) {
    const interrupted = this.trackingInterrupted(hand, time);
    const pose = hand && fingerPose(hand, frameAspect, interrupted ? undefined : this.fingerToTrack());
    this.paused = !interrupted && this.waitForPinch(pose, time);
    if (this.paused) return this.pauseFrame(hand, time);
    if (interrupted || !hand) {
      this.motion = [];
      this.pinch = undefined;
      this.contactFinger = undefined;
      this.contactSince = undefined;
      this.middleReleasedSince = undefined;
      this.pointing = undefined;
      this.activeTool = undefined;
      this.indexPointingGap = undefined;
    }
    this.lastSeen = time;
    this.activeHand = hand?.trackId ?? hand?.side;
    if (!hand || !pose) return { pinching: false, middlePinching: false, middleReleased: false,
      iconPointing: false, textPointing: false, reserveIcon: false, reserveText: false,
      erasing: false, holdIcon: false, visibility: undefined, interrupted, paused: false };

    const { contact, open, separated } = pose;
    const middleReleased = this.pinch === 12 && separated;
    if (contact) this.lastContact = time;
    if (contact !== this.contactFinger) {
      this.contactFinger = contact;
      this.contactSince = contact ? time : undefined;
    }
    this.pinch = this.contactSince !== undefined && time - this.contactSince >= 70 ? contact : undefined;
    const tools = this.updateTool(pose, time);
    const visibility = this.swipe(open, hand.landmarks[9], time);
    return { pinching: this.pinch === 8, middlePinching: this.pinch === 12, middleReleased,
      ...tools, visibility, interrupted, paused: false };
  }

  private updateTool({ pointing, contact }: ReturnType<typeof fingerPose>, time: number) {
    if (this.keepIndexPointing(pointing, contact, time)) {
      return { iconPointing: false, textPointing: false, erasing: false, reserveIcon: false, reserveText: false, holdIcon: true };
    }
    const released = !pointing && !contact ? this.activeTool : undefined;
    if (pointing !== this.pointing?.tool) this.pointing = pointing ? { tool: pointing, since: time } : undefined;
    const pending = this.pointing;
    this.activeTool = pending && time - pending.since >= 200 ? pending.tool : undefined;
    return { iconPointing: this.activeTool === "icon", textPointing: this.activeTool === "text",
      erasing: this.activeTool === "erase", reserveIcon: released === "icon", reserveText: released === "text", holdIcon: false };
  }

  private keepIndexPointing(pointing: PointingTool | undefined, contact: PinchFinger | undefined, time: number) {
    if (this.activeTool === "icon" && !pointing && !contact) {
      this.indexPointingGap ??= time;
      return time - this.indexPointingGap < indexPointingGraceMs;
    }
    this.indexPointingGap = undefined;
    return false;
  }

  private pauseFrame(hand: TrackedHand | undefined, time: number) {
    if (hand) this.lastSeen = time;
    this.motion = [];
    return { pinching: this.pinch === 8, middlePinching: this.pinch === 12, middleReleased: false,
      iconPointing: false, textPointing: false, reserveIcon: false, reserveText: false,
      erasing: false, holdIcon: false, visibility: undefined, interrupted: false, paused: true };
  }

  private trackingInterrupted(hand: TrackedHand | undefined, time: number) {
    return (hand !== undefined && (hand.trackId ?? hand.side) !== this.activeHand) ||
      (hand === undefined && this.pinch === 12) ||
      time - this.lastSeen > 250 || (this.pinch === 8 && this.paused && time - this.lastContact > pinchGraceMs);
  }

  private fingerToTrack() {
    return this.pinch ?? (this.contactFinger === 12 ? 12 : undefined);
  }

  private waitForPinch(pose: ReturnType<typeof fingerPose> | undefined, time: number) {
    if (this.pinch === 12) return this.waitForMiddleRelease(pose, time);
    // Pause without sampling uncertain coordinates or closing the stroke.
    return this.pinch !== undefined && pose?.contact !== this.pinch && !pose?.separated &&
      !pose?.middlePreferred && time - this.lastContact <= pinchGraceMs;
  }

  private waitForMiddleRelease(pose: ReturnType<typeof fingerPose> | undefined, time: number) {
    // Require sustained separation before allowing another gesture to take over.
    if (!pose?.separated) {
      this.middleReleasedSince = undefined;
      return pose?.contact !== 12;
    }
    this.middleReleasedSince ??= time;
    if (time - this.middleReleasedSince < 32) return true;
    this.middleReleasedSince = undefined;
    return false;
  }

  private swipe(open: boolean, palm: HandPoint, time: number) {
    if (!open || time - this.lastSwipe < 650) {
      this.motion = [];
      return;
    }
    const current = { x: 1 - palm.x, y: palm.y, time };
    this.motion = this.motion.filter(sample => time - sample.time <= 550);
    const start = this.motion.find(sample =>
      Math.abs(current.x - sample.x) >= 0.19 && Math.abs(current.y - sample.y) < 0.13 &&
      time - sample.time >= 65);
    if (!start) {
      this.motion.push(current);
      return;
    }
    this.lastSwipe = time;
    this.motion = [];
    return current.x < start.x;
  }
}

function pointingTool(extension: (tip: number) => number, gap: number): PointingTool | undefined {
  if (extension(8) <= .28 || extension(20) >= .05) return;
  const middle = extension(12), ring = extension(16);
  if (middle <= .28) return;
  if (ring > .28) return "text";
  if (ring < .05 && gap < .30) return "erase";
}

function onlyIndexPoints(hand: TrackedHand, aspect: number, palm: number, extension: (tip: number) => number) {
  return extension(8) > .28 && [12, 16, 20].every(tip => {
    const reach = extension(tip);
    return reach < .10 || (reach < .28 && fingerStraightness(hand.landmarks, tip, aspect, palm) < .56);
  });
}

function closedFist(thumbToPalm: number, extension: (tip: number) => number, contactGap?: number) {
  // Preserve close contact. A wider projected gap can be incidental when all four fingers curl deeply.
  if (contactGap !== undefined && contactGap < .08) return false;
  const maxReach = contactGap === undefined ? .05 : -.08;
  return thumbToPalm < .65 && [8, 12, 16, 20].every(tip => extension(tip) < maxReach);
}

function fingerPose(hand: TrackedHand, aspect: number, holding?: PinchFinger) {
  const points = hand.landmarks;
  const distance = (a: number, b: number) => Math.hypot(
    (points[a].x - points[b].x) * aspect, points[a].y - points[b].y,
  );
  const palm = Math.max(distance(0, 9), distance(5, 17), 0.001);
  // The pads touch while the tracked fingertip centers are still apart.
  const indexGap = distance(4, 8) / palm;
  const middleGap = distance(4, 12) / palm;
  const middlePreferred = prefersMiddle(hand, { middleGap, indexGap, aspect, palm });
  const extension = (tip: number) => (distance(tip, 0) - distance(tip - 2, 0)) / palm;
  const indexPoints = onlyIndexPoints(hand, aspect, palm, extension);
  const rawContact = middlePreferred ? 12 : pinchContact(hand.world, indexGap, middleGap, holding);
  // The thumb can rest on the curled middle finger while the index points.
  const incidentalMiddle = rawContact === 12 && indexPoints && indexGap >= .32;
  const contact = incidentalMiddle ? undefined : rawContact;
  if (closedFist(distance(4, 9) / palm, extension, contact && distance(4, contact) / palm)) {
    return { hand, contact: undefined, pointing: undefined, open: false, middlePreferred: false, separated: true };
  }
  const pointing = contact ? undefined : indexPoints ? "icon" : pointingTool(extension, distance(8, 12) / palm);
  const open = hand.side === "Right" && !contact && [8, 12, 16, 20].every(tip => extension(tip) > 0.12);
  const separation = holding === 12 && !incidentalMiddle ? middleGap : indexGap;
  return { hand, contact, pointing, open, middlePreferred, separated: separation >= 0.32 };
}

function prefersMiddle(hand: TrackedHand, { middleGap, indexGap, aspect, palm }: {
  middleGap: number; indexGap: number; aspect: number; palm: number;
}) {
  // A foreshortened index can look closer to the thumb than the curled finger that is touching it.
  return middleGap < 0.23 && indexGap > 0.06 &&
    fingerStraightness(hand.landmarks, 8, aspect, palm) > 0.78 &&
    fingerStraightness(hand.landmarks, 12, aspect, palm) < 0.65 &&
    closeInDepth(hand.world, 12, 0.5);
}

function pinchContact(world: TrackedHand["world"], indexGap: number, middleGap: number, holding?: PinchFinger): PinchFinger | undefined {
  const [gapLimit, depthLimit] = indexPinchLimits(holding, middleGap);
  const indexContact = indexGap < gapLimit && closeInDepth(world, 8, depthLimit);
  const middleContact = touchesMiddle(world, middleGap, indexGap, holding === 12);
  if (indexContact && middleContact) return holding ?? (indexGap <= middleGap ? 8 : 12);
  if (indexContact) return 8;
  if (middleContact) return 12;
}

function indexPinchLimits(holding: PinchFinger | undefined, middleGap: number) {
  if (holding === 8) return [0.23, 0.36];
  // Pad-to-pad contact can leave visible space between fingertip centers.
  return middleGap >= .32 ? [0.21, 0.33] : [0.16, 0.30];
}

function fingerStraightness(points: HandPoint[], tip: number, aspect: number, palm: number) {
  const base = points[tip - 3], joint = points[tip - 2], end = points[tip];
  const ax = (joint.x - base.x) * aspect, ay = joint.y - base.y;
  const bx = (end.x - joint.x) * aspect, by = end.y - joint.y;
  const a = Math.hypot(ax, ay), b = Math.hypot(bx, by);
  if (Math.min(a, b) < palm * 0.08) return NaN;
  return (ax * bx + ay * by) / (a * b);
}

function touchesMiddle(world: TrackedHand["world"], gap: number, indexGap: number, holding: boolean) {
  if (gap >= (holding ? 0.26 : 0.19)) return false;
  // When the index is well clear and the pads are close on screen, the depth estimate can drift on the curled finger.
  const clearlyMiddle = indexGap >= 0.32 && gap < (holding ? 0.23 : 0.16);
  return closeInDepth(world, 12, clearlyMiddle ? 0.60 : holding ? 0.36 : 0.30);
}

// Two fingertips can overlap on screen while one is still well behind the other.
function closeInDepth(points: TrackedHand["world"], finger: PinchFinger, limit: number) {
  if (!points?.length) return true;
  const distance = (a: number, b: number) => Math.hypot(
    points[a].x - points[b].x, points[a].y - points[b].y, points[a].z - points[b].z,
  );
  const palm = Math.max(distance(0, 9), distance(5, 17));
  return Math.abs(points[4].z - points[finger].z) <= palm * limit;
}
