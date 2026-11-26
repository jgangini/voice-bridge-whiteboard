import type { HandLandmarker, HandLandmarkerResult } from "@mediapipe/tasks-vision";
import { HandGestures, projectHand, type HandPlacementTool, type HandPoint, type TrackedHand } from "./handGestures";
import { HandPosition } from "./handPosition";
import { HandTracks } from "./handTracks";
import type { HandMotion } from "./handMotion";

export type HandTracking = "searching" | "detected";

export type HandCameraProps = {
  showOverlay: boolean;
  onTracking: (status: HandTracking) => void;
  onPoint: (point: HandPoint) => void;
  onPinch: (point: HandPoint | null, start?: HandPoint) => void;
  onErase: (point: HandPoint | null) => void;
  onPlacementPoint: (tool: HandPlacementTool, point: HandPoint | null) => void;
  onPlace: (tool: HandPlacementTool, point: HandPoint) => void;
  onVisibility: (visible: boolean) => void;
  onError: (error: string) => void;
};

export type HandConnections = typeof HandLandmarker.HAND_CONNECTIONS;

function drawSkeleton(ctx: CanvasRenderingContext2D, hands: HandPoint[][], connections: HandConnections) {
  const {width, height} = ctx.canvas;
  const scale = Math.max(ctx.canvas.clientWidth / width, ctx.canvas.clientHeight / height);
  ctx.lineWidth = 2 / scale;
  ctx.strokeStyle = "#8cf4de";
  ctx.fillStyle = "#e5fff9";
  for (const points of hands) {
    ctx.beginPath();
    for (const { start, end } of connections) {
      ctx.moveTo(points[start].x * width, points[start].y * height);
      ctx.lineTo(points[end].x * width, points[end].y * height);
    }
    ctx.stroke();
    for (const { x, y } of points) {
      ctx.beginPath();
      ctx.arc(x * width, y * height, 2.6 / scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function insideStage(tip: HandPoint) {
  return tip.x >= 0 && tip.x <= 1 && tip.y >= 0 && tip.y <= 1;
}

export class HandFrames {
  private gestures = new HandGestures();
  private tracks = new HandTracks();
  private positions = new Map<number, HandPosition>();
  private pinching = false;
  private pinchStart?: HandPoint;
  private erasing = false;
  private placement?: { tool: HandPlacementTool; at: HandPoint };
  private placementCancelled = false;

  constructor(
    private video: HTMLVideoElement,
    private canvas: HTMLCanvasElement,
    private callbacks: () => HandCameraProps,
  ) {}

  needsMotion(time: number) {
    return this.callbacks().showOverlay && [...this.positions.values()].some(position => position.canFollow(time));
  }

  releaseGestures() {
    if (this.pinching) this.callbacks().onPinch(null);
    if (this.erasing) this.callbacks().onErase(null);
    this.pinching = false;
    this.pinchStart = undefined;
    this.erasing = false;
    this.clearPlacement();
  }

  private clearPlacement() {
    if (!this.placement) return;
    this.callbacks().onPlacementPoint(this.placement.tool, null);
    this.placement = undefined;
  }

  private trackPinchStart(tip: HandPoint) {
    if (!this.gestures.indexContact) this.pinchStart = undefined;
    else if (!this.pinching) this.pinchStart ??= tip;
    return this.pinchStart;
  }

  private moveHand(tip: HandPoint, pinching: boolean, erasing: boolean) {
    if (!insideStage(tip)) return this.releaseGestures();
    const pinchStart = this.trackPinchStart(tip);
    const callbacks = this.callbacks();
    callbacks.onPoint(tip);
    if (this.pinching !== pinching || this.erasing !== erasing) this.releaseGestures();
    this.pinching = pinching;
    this.erasing = erasing;
    if (pinching) {
      if (pinchStart && (pinchStart.x !== tip.x || pinchStart.y !== tip.y)) callbacks.onPinch(tip, pinchStart);
      else callbacks.onPinch(tip);
    }
    if (erasing) callbacks.onErase(tip);
  }

  private trackPlacement(tool: HandPlacementTool, tip: HandPoint, rawTip: HandPoint) {
    if (!insideStage(tip) || !insideStage(rawTip)) {
      this.placementCancelled = true;
      this.releaseGestures();
      return;
    }
    if (this.placementCancelled) return;
    this.moveHand(tip, false, false);
    if (this.placement?.tool !== tool) this.clearPlacement();
    this.placement = { tool, at: tip };
    this.callbacks().onPlacementPoint(tool, tip);
  }

  private finishPlacement(released?: HandPlacementTool) {
    const placement = this.placement;
    this.placementCancelled = false;
    this.clearPlacement();
    if (placement && placement.tool === released) this.callbacks().onPlace(placement.tool, placement.at);
  }

  private updateGuides(hands: (TrackedHand & { trackId: number })[], time: number, aspect: number, motion?: HandMotion) {
    for (const [id, position] of this.positions) {
      if (!this.tracks.has(id) && (hands.length || !position.canFollow(time))) this.positions.delete(id);
    }
    const displayHands = hands.map(candidate => {
      const id = candidate.trackId;
      let position = this.positions.get(id);
      if (!position) {
        position = new HandPosition();
        this.positions.set(id, position);
      }
      return position.update(candidate, time, aspect, motion);
    });
    if (!hands.length) {
      for (const position of this.positions.values()) {
        const points = position.followImage(time, motion);
        if (points) displayHands.push(points);
      }
    }
    return displayHands;
  }

  render(ctx: CanvasRenderingContext2D, result: HandLandmarkerResult, connections: HandConnections, time: number, motion?: HandMotion) {
    const { clientWidth, clientHeight } = this.canvas;
    const { videoWidth, videoHeight } = this.video;
    const project = (point: HandPoint) => projectHand(point, clientWidth, clientHeight, videoWidth, videoHeight);
    const observations: TrackedHand[] = result.landmarks.map((landmarks, i) => ({
      landmarks, world: result.worldLandmarks[i], side: result.handedness[i]?.[0]?.categoryName ?? "",
    }));
    const callbacks = this.callbacks();
    const aspect = videoWidth / videoHeight;
    const hands = this.tracks.updateVisible(observations, time, aspect);
    const displayHands = this.updateGuides(hands, time, aspect, motion);
    if (callbacks.showOverlay) drawSkeleton(ctx, displayHands, connections);
    const measured = hands.filter(h => {
      const position = this.positions.get(h.trackId);
      return position && !position.visualOnly && !position.uncertainGesture;
    });
    const hand = this.gestures.selectHand(measured, aspect);
    const state = this.gestures.update(hand, time, aspect);
    if (state.interrupted) this.releaseGestures();
    if (state.visibility !== undefined) callbacks.onVisibility(state.visibility);
    const display = hand && displayHands[hands.findIndex(candidate => candidate.trackId === hand.trackId)];
    if (state.paused || state.holdIcon) return;
    const tool = state.iconPointing ? "icon" : state.textPointing ? "text" : undefined;
    if (hand && display && tool) return this.trackPlacement(tool, project(display[8]), project(hand.landmarks[8]));
    this.finishPlacement(state.reserveIcon ? "icon" : state.reserveText ? "text" : undefined);
    if (!display) return this.releaseGestures();
    const index = display[8], middle = display[12];
    const tip = state.erasing ? { x: (index.x + middle.x) / 2, y: (index.y + middle.y) / 2 } : index;
    this.moveHand(project(tip), state.pinching, state.erasing);
  }
}
