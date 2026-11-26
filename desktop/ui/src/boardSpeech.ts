import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { isPreviewFixture, previewProjectKey } from "./previewProjectKey";

import { transcriptionHandler, type BoardCaption } from "./boardTranscript";

type Session = {
  signal: AbortSignal;
  language: string;
  ready: () => void;
  final: (text: string) => void;
  caption: (caption?: BoardCaption) => void;
  end: (error?: string) => void;
};

async function issueSessionKey() {
  const request = { action: "board_speech_key" } as const;
  const token = isTauri() ? await invoke<string>("voice_bridge", { request }) : await previewProjectKey(request);
  if (!token || !/^snx_temp_[A-Za-z0-9._~-]{1,2039}$/.test(token)) {
    throw new Error("Could not obtain a temporary Soniox session. Check the project API key in Settings.");
  }
  return token;
}

async function sonioxSpeech(session: Session) {
  if (!isTauri() && isPreviewFixture(new URLSearchParams(window.location.search).get("scenario"))) {
    return session.end("Open the standard local preview to use the saved project key for dictation.");
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined" ||
      !MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) {
    return session.end("This browser needs a microphone and WebM/Opus recording support. Open the desktop app or Chrome.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  const stopTracks = () => stream.getTracks().forEach((track) => track.stop());
  if (session.signal.aborted) return stopTracks();
  session.signal.addEventListener("abort", stopTracks, { once: true });
  const token = await issueSessionKey();
  if (!session.signal.aborted) streamToSoniox(session, stream, token);
}

function streamToSoniox(session: Session, stream: MediaStream, token: string) {
  const recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
  const socket = new WebSocket("wss://stt-rt.soniox.com/transcribe-websocket", ["soniox-api-key", token]);
  const deadline = setTimeout(() => session.end("Could not connect to Soniox. Check your network and retry."), 15_000);
  session.signal.addEventListener("abort", () => {
    clearTimeout(deadline);
    if (recorder.state !== "inactive") recorder.stop();
    socket.close();
  }, { once: true });
  recorder.ondataavailable = ({ data }) => {
    if (session.signal.aborted || socket.readyState !== WebSocket.OPEN || !data.size) return;
    if (socket.bufferedAmount > 1024 * 1024) return session.end("The connection is too slow for live dictation.");
    socket.send(data);
  };
  recorder.onerror = () => session.end("Microphone recording failed. Check the selected input device.");
  for (const track of stream.getAudioTracks()) {
    track.onended = () => session.end("The microphone was disconnected. Check your input device.");
  }
  socket.onopen = () => {
    clearTimeout(deadline);
    if (session.signal.aborted) return;
    try {
      socket.send(JSON.stringify({
        model: "stt-rt-v6", audio_format: "auto", language_hints: [session.language.split("-")[0]],
        context: { terms: ["OCI", "AIDP", "Oracle AI Data Platform", "OCI Object Storage", "OCI Functions",
            "OCI Events", "OCI Document Understanding", "Oracle Analytics Cloud", "Autonomous AI Lakehouse"] },
        enable_endpoint_detection: true, max_endpoint_delay_ms: 1000,
      }));
      recorder.start(100);
      session.ready();
    } catch { session.end("Could not start board dictation. Check your microphone."); }
  };
  socket.onerror = () => session.end("Could not connect to Soniox. Check your network and start listening again.");
  socket.onclose = () => session.end("Soniox disconnected. Start listening again to reconnect.");
  socket.onmessage = transcriptionHandler(session);
}

export function useBoardSpeech(onFinal: (text: string) => void, language: string, onCaption?: Session["caption"]) {
  const callback = useRef(onFinal);
  const captionCallback = useRef(onCaption);
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<"idle" | "starting" | "listening">("idle");
  const [error, setError] = useState("");
  useEffect(() => {
    callback.current = onFinal;
    captionCallback.current = onCaption;
  }, [onFinal, onCaption]);
  const stop = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setState("idle");
    captionCallback.current?.();
  }, []);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  const start = useCallback(() => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError("");
    setState("starting");
    const session: Session = {
      signal: controller.signal, language,
      ready: () => { if (!controller.signal.aborted) setState("listening"); },
      final: (text) => { if (!controller.signal.aborted && text) callback.current(text); },
      caption: (caption) => { if (!controller.signal.aborted) captionCallback.current?.(caption); },
      end: (message) => {
        if (controller.signal.aborted) return;
        stop();
        if (message) setError(message);
      },
    };
    async function run() {
      try {
        await sonioxSpeech(session);
      } catch (failure) {
        if (typeof failure === "string") return session.end(failure);
        if (failure instanceof DOMException && failure.name === "NotAllowedError") {
          return session.end("Allow microphone access in the app and Windows privacy settings, then start listening again.");
        }
        session.end(failure instanceof Error ? failure.message : "Could not start dictation. Check your microphone and the project API key in Settings.");
      }
    }
    void run();
  }, [language, stop]);
  return { listening: state === "listening", starting: state === "starting", start, stop, error };
}
