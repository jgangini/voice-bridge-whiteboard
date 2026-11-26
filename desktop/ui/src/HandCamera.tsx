import { useEffect, useRef } from "react";
import type { HandLandmarker } from "@mediapipe/tasks-vision";
import { HandFrames, type HandCameraProps, type HandConnections, type HandTracking } from "./handFrames";
import { HandMotion } from "./handMotion";
import { HandFaceFilter } from "./handFaceFilter";
import "./handCamera.css";

type CameraProps = HandCameraProps & { onResolution?: (width: number, height: number) => void };
const preferredVideo = { facingMode: "user", width: { ideal: 3840 }, height: { ideal: 2160 }, resizeMode: { ideal: "none" } };
const trackerMaxSide = 960;

async function preferNativeResolution(track: MediaStreamTrack | undefined) {
  if (!track?.getCapabilities || !track.applyConstraints) return;
  try {
    const { width, height } = track.getCapabilities();
    if (!width?.max || !height?.max) return;
    await track.applyConstraints({ ...preferredVideo, width: { ideal: width.max }, height: { ideal: height.max } });
  } catch {
    // Keep the working capture if the driver rejects a mode change.
  }
}

function startError(phase: string, error: unknown) {
  const detail = error instanceof DOMException || error instanceof Error ? error.message : String(error);
  if (phase === "Camera" && error instanceof DOMException && error.name === "NotAllowedError") {
    if (/denied by system/i.test(detail)) {
      return "Camera access is blocked by the system. On Windows, open Settings → Privacy & security → Camera and allow the app showing this board (Codex for the built-in Browser). Then restart camera and mic.";
    }
    return "Camera permission denied. Allow camera access for this page or app, then restart camera and mic.";
  }
  return `${phase} could not start. ${detail}`;
}

class CameraSession {
  private stopped = false;
  private stream?: MediaStream;
  private detector?: HandLandmarker;
  private faceFilter?: HandFaceFilter;
  private source = document.createElement("canvas");
  private thumbnail = document.createElement("canvas");
  private previousImage?: ImageData;
  private connections: HandConnections = [];
  private frame = 0;
  private previousTime = -1;
  private tracking?: HandTracking;
  private frames: HandFrames;

  constructor(
    private video: HTMLVideoElement,
    private canvas: HTMLCanvasElement,
    private callbacks: () => CameraProps,
  ) {
    this.frames = new HandFrames(video, canvas, callbacks);
  }

  stop = () => {
    if (this.stopped) return;
    this.stopped = true;
    if (this.video.cancelVideoFrameCallback) this.video.cancelVideoFrameCallback(this.frame);
    else cancelAnimationFrame(this.frame);
    for (const track of this.stream?.getTracks() ?? []) {
      track.removeEventListener("ended", this.disconnected);
      track.stop();
    }
    this.video.srcObject = null;
    this.detector?.close();
    this.faceFilter?.close();
    this.frames.releaseGestures();
  };

  private fail(message: string) {
    if (this.stopped) return;
    this.stop();
    this.callbacks().onError(message);
  }

  private disconnected = () => this.fail("Camera disconnected. Reconnect it and turn the camera on again.");

  private async openVideo() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access is unavailable in this window.");
    const stream = await navigator.mediaDevices.getUserMedia({
      video: preferredVideo, audio: false,
    });
    if (this.stopped) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.stream = stream;
    const [track] = stream.getVideoTracks();
    track?.addEventListener("ended", this.disconnected);
    await preferNativeResolution(track);
    if (this.stopped) return;
    this.video.srcObject = stream;
    await this.video.play();
  }

  private async openTracker() {
    const runtime = await import("./handRuntime");
    if (this.stopped) return;
    const detector = await runtime.openHandModel();
    if (this.stopped) return detector.close();
    this.detector = detector;
    // Close the palm outline from the thumb base to the index knuckle.
    this.connections = [...runtime.HandLandmarker.HAND_CONNECTIONS, { start: 1, end: 5 }];
    const face = await runtime.openFaceModel().catch(error => {
      console.warn("Face filter could not start.", error);
      return undefined;
    });
    if (!face) return;
    if (this.stopped) return face.close();
    this.faceFilter = new HandFaceFilter(face);
  }

  async start() {
    let phase = "Camera";
    try {
      await this.openVideo();
      if (this.stopped) return;
      phase = "Hand tracking";
      await this.openTracker();
      if (this.stopped) return;
      this.schedule();
    } catch (error) {
      this.fail(startError(phase, error));
    }
  }

  private captureFrame() {
    const { videoWidth, videoHeight } = this.video;
    if (!videoWidth || !videoHeight) return;
    if (this.previousTime === -1 || this.canvas.width !== videoWidth || this.canvas.height !== videoHeight) {
      this.canvas.width = videoWidth;
      this.canvas.height = videoHeight;
      const scale = Math.min(1, trackerMaxSide / Math.max(videoWidth, videoHeight));
      this.source.width = Math.max(1, Math.round(videoWidth * scale));
      this.source.height = Math.max(1, Math.round(videoHeight * scale));
      this.thumbnail.width = Math.max(1, Math.round(this.source.width / 3));
      this.thumbnail.height = Math.max(1, Math.round(this.source.height / 3));
      this.previousImage = undefined;
      this.callbacks().onResolution?.(videoWidth, videoHeight);
    }
    const ctx = this.canvas.getContext("2d");
    const sample = this.source.getContext("2d");
    if (!ctx || !sample) throw new Error("Camera canvas unavailable.");
    ctx.drawImage(this.video, 0, 0, videoWidth, videoHeight);
    sample.drawImage(this.canvas, 0, 0, this.source.width, this.source.height);
    return ctx;
  }

  private infer(time: number) {
    if (!this.detector || !this.canvas.clientWidth || !this.canvas.clientHeight) return;
    if (this.video.readyState < 2 || time <= this.previousTime) return;
    // The tracker samples the displayed frame before the hand overlay is painted.
    const ctx = this.captureFrame();
    if (!ctx) return;
    const observed = this.detector.detectForVideo(this.source, time);
    const result = this.faceFilter?.filter(observed, this.source, time) ?? observed;
    const sample = (result.landmarks.length || result === observed && this.frames.needsMotion(time)) &&
      this.thumbnail.getContext("2d", { willReadFrequently: true });
    let image: ImageData | undefined;
    if (sample) {
      sample.drawImage(this.source, 0, 0, this.thumbnail.width, this.thumbnail.height);
      image = sample.getImageData(0, 0, this.thumbnail.width, this.thumbnail.height);
    }
    const motion = image && this.previousImage && new HandMotion(this.previousImage, image, this.previousTime);
    this.previousImage = image;
    this.frames.render(ctx, result, this.connections, time, motion);
    this.previousTime = time;
    const tracking = result.landmarks.length ? "detected" : "searching";
    if (this.tracking !== tracking) {
      this.tracking = tracking;
      this.callbacks().onTracking(tracking);
    }
  }

  private schedule() {
    this.frame = this.video.requestVideoFrameCallback
      ? this.video.requestVideoFrameCallback(this.tick)
      : requestAnimationFrame(this.tick);
  }

  private tick = (_now: number, frame?: VideoFrameCallbackMetadata) => {
    if (this.stopped) return;
    try {
      this.infer((frame?.mediaTime ?? this.video.currentTime) * 1000);
      if (!this.stopped) this.schedule();
    } catch (error) {
      this.fail(`Camera processing stopped. ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}

export function HandCamera(props: CameraProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const callbacks = useRef(props);
  useEffect(() => { callbacks.current = props; }, [props]);

  useEffect(() => {
    const session = new CameraSession(videoRef.current!, canvasRef.current!, () => callbacks.current);
    void session.start();
    return session.stop;
  }, []);

  return <div className="hand-camera" aria-hidden="true">
    <video ref={videoRef} hidden muted playsInline />
    <canvas ref={canvasRef} />
  </div>;
}
