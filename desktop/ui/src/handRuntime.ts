import { FaceDetector, HandLandmarker } from "@mediapipe/tasks-vision";
import wasmLoaderPath from "@mediapipe/tasks-vision/vision_wasm_internal.js?url";
import wasmBinaryPath from "@mediapipe/tasks-vision/vision_wasm_internal.wasm?url";

export { HandLandmarker };
export const visionFiles = { wasmLoaderPath, wasmBinaryPath };

export function openHandModel() {
  return HandLandmarker.createFromOptions(visionFiles, {
    baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}hands/hand_landmarker.task` },
    runningMode: "VIDEO",
    numHands: 2,
  });
}

export function openFaceModel() {
  return FaceDetector.createFromOptions(visionFiles, {
    baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}hands/blaze_face_short_range.tflite` },
    runningMode: "VIDEO",
  });
}
