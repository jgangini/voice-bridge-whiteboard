import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useBoardSpeech } from "./boardSpeech";
import { useBoardCapture } from "./useBoardCapture";
afterEach(() => { vi.unstubAllGlobals(); });

it("reports a project-key error and releases the microphone when issuing a session fails", async () => {
  const stop = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } });
  vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "Save a valid project API key in Settings." }) }));
  const { result } = renderHook(() => useBoardSpeech(vi.fn(), "en"));
  await act(async () => result.current.start());
  expect(result.current.error).toMatch(/project API key in Settings/);
  expect(stop).toHaveBeenCalledOnce();
  expect(result.current.listening).toBe(false);
});
it("replaces live captions, sends only finalized phrases, and clears captions when stopped", async () => {
  const stopTrack = vi.fn();
  const track = { stop: stopTrack };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const mic = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: mic } });
  class Recorder {
    static isTypeSupported = () => true;
    state = "inactive";
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; }
  }
  vi.stubGlobal("MediaRecorder", Recorder);
  let socket!: Socket;
  class Socket {
    send = vi.fn();
    close = vi.fn();
    onmessage = (_event: {data: string}) => {};
    onopen = () => {};
    constructor(readonly url: string, readonly protocols: string[]) { socket = this; }
  }
  vi.stubGlobal("WebSocket", Socket);
  const fetchKey = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ value: "snx_temp_example" }) });
  vi.stubGlobal("fetch", fetchKey);
  const onFinal = vi.fn();
  const onCaption = vi.fn();
  const { result, unmount } = renderHook(() => useBoardSpeech(onFinal, "es-PE", onCaption));
  await act(async () => result.current.start());
  expect(mic).toHaveBeenCalledWith({ audio: true, video: false });
  expect(socket.protocols).toEqual(["soniox-api-key", "snx_temp_example"]);
  act(() => socket.onopen());
  const config = JSON.parse(socket.send.mock.calls[0][0]);
  expect(config).toMatchObject({ enable_endpoint_detection: true, language_hints: ["es"] });
  expect(config).not.toHaveProperty("api_key");
  const frame = (...tokens: {text: string; is_final: boolean}[]) =>
    socket.onmessage({ data: JSON.stringify({ tokens }) });
  act(() => frame({ text: "draft", is_final: false }));
  act(() => frame());
  expect(onCaption).toHaveBeenLastCalledWith(undefined);
  expect(onFinal).not.toHaveBeenCalled();
  act(() => frame({ text: "dibuja", is_final: true }, { text: " uno", is_final: false }));
  expect(onCaption).toHaveBeenLastCalledWith({ text: "dibuja uno", final: false });
  act(() => frame({ text: " un círculo", is_final: false }, { text: "<end>", is_final: false }));
  expect(onCaption).toHaveBeenLastCalledWith({ text: "dibuja un círculo", final: false });
  expect(onFinal).not.toHaveBeenCalled();
  act(() => frame({ text: " un círculo", is_final: true }, { text: "<end>", is_final: true }));
  expect(onFinal.mock.calls).toEqual([["dibuja un círculo"]]);
  expect(onCaption).toHaveBeenLastCalledWith({ text: "dibuja un círculo", final: true });
  act(() => frame({ text: "y un cuadrado", is_final: true }, { text: "<fin>", is_final: true }));
  expect(onFinal).toHaveBeenLastCalledWith("y un cuadrado");
  expect(onCaption).toHaveBeenLastCalledWith({ text: "y un cuadrado", final: true });
  onCaption.mockClear();
  act(() => frame());
  expect(onCaption).not.toHaveBeenCalled();
  act(() => frame({ text: "y un cuadrado", is_final: true }, { text: "<end>", is_final: true }));
  expect(onCaption).toHaveBeenCalledExactlyOnceWith({ text: "y un cuadrado", final: true });
  act(() => result.current.stop());
  expect(onCaption.mock.lastCall).toEqual([]);
  act(() => frame({ text: "stale", is_final: true }, { text: "<end>", is_final: true }));
  expect(onCaption.mock.lastCall).toEqual([]);
  expect(onFinal).toHaveBeenCalledTimes(3);
  unmount();
  expect(socket.close).toHaveBeenCalledOnce();
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(fetchKey).toHaveBeenCalledWith("/__voice_bridge/project", expect.objectContaining({ method: "POST", body: JSON.stringify({ action: "board_speech_key" }) }));
});

it("releases the actual dictation transport on assistant switch-off and opens a new session when re-enabled", async () => {
  const stopTrack = vi.fn();
  const track = { stop: stopTrack };
  const mic = vi.fn().mockResolvedValue({ getTracks: () => [track], getAudioTracks: () => [track] });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: mic } });
  const fetchKey = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ value: "snx_temp_example" }) });
  vi.stubGlobal("fetch", fetchKey);
  class Recorder {
    static isTypeSupported = () => true;
    state = "inactive";
    start = () => { this.state = "recording"; };
    stop = () => { this.state = "inactive"; };
  }
  const sessions: Socket[] = [];
  class Socket {
    send = vi.fn();
    close = vi.fn();
    onopen = () => {};
    onmessage = (_event: { data: string }) => {};
    constructor() { sessions.push(this); }
  }
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("WebSocket", Socket);
  const onPhrase = vi.fn(), resetAim = vi.fn(), setCameraStatus = vi.fn();
  const { result, rerender, unmount } = renderHook(({ enabled }) => useBoardCapture({
    active: true, language: "es", cameraStatus: "detected", assistantEnabled: enabled,
    onPhrase, resetAim, setCameraStatus, onStart: vi.fn(), discard: vi.fn(),
  }), { initialProps: { enabled: false } });
  expect(mic).not.toHaveBeenCalled();
  await act(async () => rerender({ enabled: true }));
  expect(mic).toHaveBeenCalledOnce();
  act(() => sessions[0].onopen());
  expect(result.current.listening).toBe(true);
  act(() => rerender({ enabled: false }));
  expect(result.current.camera).toBe(true);
  expect(result.current.listening).toBe(false);
  expect(sessions[0].close).toHaveBeenCalledOnce();
  expect(stopTrack).toHaveBeenCalledOnce();
  act(() => sessions[0].onmessage({ data: JSON.stringify({ tokens: [
    { text: "agrega un servidor", is_final: true }, { text: "<end>", is_final: true },
  ] }) }));
  expect(onPhrase).not.toHaveBeenCalled();
  expect(result.current.caption).toBeUndefined();
  await act(async () => rerender({ enabled: true }));
  expect(sessions).toHaveLength(2);
  expect(fetchKey).toHaveBeenCalledTimes(2);
  unmount();
});
