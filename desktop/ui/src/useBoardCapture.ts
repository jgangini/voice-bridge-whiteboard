import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useBoardSpeech } from "./boardSpeech";
import type { BoardCaption } from "./boardTranscript";
import type { HandTracking } from "./handFrames";

export type CameraStatus = "off" | "starting" | HandTracking;
const captionHoldMs = 5_000;

export function useBoardCapture({ active, language, cameraStatus, setCameraStatus, onPhrase, resetAim, onStart, discard, assistantEnabled }: {
  active: boolean; language: string; assistantEnabled: boolean;
  cameraStatus: CameraStatus; setCameraStatus: (status: CameraStatus) => void;
  onPhrase: (text: string) => void; resetAim: () => void; onStart: () => void; discard: () => void;
}) {
  const [cameraError, setCameraError] = useState("");
  const [resolution, setResolution] = useState("");
  const [caption, setCaption] = useState<BoardCaption>();
  const camera = cameraStatus !== "off";
  const voiceEnabled = active && camera && assistantEnabled;
  const { listening, start, stop, error: speechError } = useBoardSpeech(onPhrase, language, voiceEnabled ? setCaption : undefined);

  useLayoutEffect(() => {
    if (!voiceEnabled) return;
    start();
    return stop;
  }, [voiceEnabled, start, stop]);

  useEffect(() => {
    if (!voiceEnabled) {
      setCaption(undefined);
      return;
    }
    if (!caption) return;
    const timer = setTimeout(() => setCaption(current => current === caption ? undefined : current), captionHoldMs);
    return () => clearTimeout(timer);
  }, [caption, voiceEnabled]);

  useEffect(() => {
    if (active) return;
    setCameraStatus("off");
    resetAim();
  }, [active, resetAim, setCameraStatus]);

  const fail = useCallback((message: string) => {
    resetAim();
    setCameraError(message);
    setCameraStatus("off");
  }, [resetAim, setCameraStatus]);

  function toggle() {
    resetAim();
    if (camera) {
      discard();
      setCameraStatus("off");
      return;
    }
    setCameraError("");
    setResolution("");
    onStart();
    setCameraStatus("starting");
  }

  return { camera, listening: voiceEnabled && listening, caption: voiceEnabled ? caption : undefined, toggle, fail,
    resolution: camera ? resolution : "", cameraError, speechError: voiceEnabled ? speechError : "",
    onResolution: (width: number, height: number) => setResolution(`${width} × ${height}`) };
}
