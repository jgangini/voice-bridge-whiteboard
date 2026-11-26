import type { BoundingBox, FaceDetector, HandLandmarkerResult } from "@mediapipe/tasks-vision";

function liesOnFace(hand: HandLandmarkerResult["landmarks"][number], face: BoundingBox, frame: HTMLCanvasElement) {
  const { originX, originY, width, height } = face;
  const left = (originX - width * .1) / frame.width, right = (originX + width * 1.1) / frame.width;
  const top = originY / frame.height, bottom = (originY + height * 1.18) / frame.height;
  const inside = ({ x, y }: { x: number; y: number }) => x >= left && x <= right && y >= top && y <= bottom;
  // Tips can spill outside the face estimate. Keep hands entering from outside it.
  return inside(hand[0]) && [5, 9, 13, 17].filter(joint => inside(hand[joint])).length >= 3 &&
    hand.filter(inside).length >= 17;
}

export class HandFaceFilter {
  private faces: BoundingBox[] = [];
  private lastScan = -Infinity;

  constructor(private detector: FaceDetector) {}

  close() { this.detector.close(); }

  filter(result: HandLandmarkerResult, source: HTMLCanvasElement, time: number): HandLandmarkerResult {
    if (!result.landmarks.length) {
      this.lastScan = -Infinity;
      return result;
    }
    if (time - this.lastScan >= 120) {
      this.faces = this.detector.detectForVideo(source, time).detections.flatMap(face => face.boundingBox ?? []);
      this.lastScan = time;
    }
    const rejected = new Set(result.landmarks.flatMap((hand, i) => this.faces.some(face => liesOnFace(hand, face, source)) ? [i] : []));
    if (!rejected.size) return result;
    const keep = (_: unknown, i: number) => !rejected.has(i);
    const handedness = result.handedness.filter(keep);
    return {
      landmarks: result.landmarks.filter(keep), worldLandmarks: result.worldLandmarks.filter(keep),
      handedness, handednesses: handedness,
    };
  }
}
