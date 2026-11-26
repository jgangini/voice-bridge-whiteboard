import { lazy, Suspense, useEffect, useState, type MouseEvent } from "react";
import { Audio, isCable, type AudioTab } from "./Audio";
import { defaults, maskOpenAiKey, type AudioStatus, type Device, type Devices, type Languages, type Send, type Settings as SavedSettings } from "./bridge";
import { Settings, type OpenAiCredential } from "./Settings";
import type { CameraStatus } from "./useBoardCapture";
import type { Diagram } from "./boardScene";
import { boardColors, defaultBoardColor, type BoardColor } from "./boardColors";
import { BoardFooterNotice } from "./BoardFooterNotice";
import { useBoardModel } from "./useBoardModel";

const Whiteboard = lazy(() => import("./Whiteboard"));

function BoardPalette({ color, select }: { color: BoardColor; select: (color: BoardColor) => void }) {
  return <div className="board-palette" role="group" aria-label="Drawing color">
    {boardColors.map(([name, swatch]) => <button key={name} type="button" aria-label={name} title={name}
      aria-pressed={color === swatch} onClick={() => select(swatch)}>
      <span aria-hidden="true" style={{ backgroundColor: swatch }} />
    </button>)}
  </div>;
}
export type Tab = AudioTab | "whiteboard" | "settings";
const labels = { preview: "Preview", zoom: "Zoom", whiteboard: "Whiteboard", settings: "Settings" };
const tabs = Object.keys(labels) as Tab[];
const cameraMessages = {
  off: "Camera stopped",
  starting: "Starting camera…",
  searching: "Camera on · Show a hand",
  detected: "Camera on · Hand detected",
} satisfies Record<CameraStatus, string>;
export const tabFromHash = (hash: string) => tabs.find((item) => hash === `#${item}`) ?? "preview";

function useNavigation(startTab: Tab) {
  const [tab, setTab] = useState(startTab);
  const [settingsOpened, setSettingsOpened] = useState(startTab === "settings");
  const [boardOpened, setBoardOpened] = useState(startTab === "whiteboard");
  useEffect(() => {
    const navigate = () => {
      const next = tabFromHash(location.hash);
      setTab(next);
      if (next === "whiteboard") setBoardOpened(true);
      if (next === "settings") setSettingsOpened(true);
    };
    window.addEventListener("popstate", navigate);
    window.addEventListener("hashchange", navigate);
    return () => {
      window.removeEventListener("popstate", navigate);
      window.removeEventListener("hashchange", navigate);
    };
  }, []);

  function open(next: Tab, event?: MouseEvent<HTMLAnchorElement>) {
    if (event?.metaKey || event?.ctrlKey || event?.shiftKey || event?.altKey) return;
    event?.preventDefault();
    if (next === "whiteboard") setBoardOpened(true);
    if (next === "settings") setSettingsOpened(true);
    if (location.hash !== `#${next}`) history.pushState(null, "", `#${next}`);
    setTab(next);
  }
  return { tab, settingsOpened, boardOpened, open };
}

function useOpenAiCredential(send: Send): OpenAiCredential {
  const [credential, setCredential] = useState<Pick<OpenAiCredential, "status" | "label">>({ status: "loading" });
  useEffect(() => {
    let current = true;
    void send({ action: "openai_key" }).then(label => {
      if (current) setCredential(label ? { status: "configured", label } : { status: "missing" });
    }, () => { if (current) setCredential({ status: "unavailable" }); });
    return () => { current = false; };
  }, [send]);
  return {
    ...credential,
    save: async value => {
      if (!await send({ action: "save_openai_key", value })) throw new Error("The OpenAI API key could not be saved.");
      setCredential({ status: "configured", label: maskOpenAiKey(value) });
    },
    remove: async () => {
      await send({ action: "remove_openai_key" });
      setCredential({ status: "missing" });
    },
  };
}

export function App({ send, demo, startTab = "preview", initialDiagram, savedSettingsHref, rememberSettings }: {
  send: Send; demo: boolean; startTab?: Tab; initialDiagram?: Diagram; savedSettingsHref?: string;
  rememberSettings?: (update: Partial<SavedSettings>) => void;
}) {
  const { tab, settingsOpened, boardOpened, open } = useNavigation(startTab);
  const openAi = useOpenAiCredential(send);
  const boardModel = useBoardModel();
  const [settings, setSettings] = useState(defaults);
  const [devices, setDevices] = useState<Devices>({ inputs: [], outputs: [] });
  const [session, setSession] = useState<AudioStatus>({ mode: null, message: "Audio stopped" });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [drawingVisible, setDrawingVisible] = useState(true);
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>("off");
  const [boardNotices, setBoardNotices] = useState<HTMLSpanElement | null>(null);
  const [boardColor, setBoardColor] = useState<BoardColor>(defaultBoardColor);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await task(); }
    catch (failure) { setError(asMessage(failure)); }
    finally { setBusy(false); setStatus(""); }
  }
  const change = (update: Partial<SavedSettings>) => {
    setSettings((current) => ({ ...current, ...update }));
    rememberSettings?.(update);
  };

  useEffect(() => {
    let current = true;
    const restoreSession = !demo && send({ action: "audio_status" }).then((active) => {
        if (current && active.mode) setSession(active);
      }).catch((failure: unknown) => {
        if (current) setError(asMessage(failure));
      });
    const restoreSettings = send({ action: "settings" }).then(async (saved) => {
      if (!current) return;
      setSettings(saved);
      const listed = await send({ action: "devices" });
      if (!current) return;
      setDevices(listed);
      setSettings((state) => applyDevices(state, listed));
    }).catch((failure: unknown) => {
      if (current) setError(asMessage(failure));
    });
    void Promise.all([restoreSession, restoreSettings]).then(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [send, demo]);

  useAudioPolling(session.mode, demo, send, setSession, setError);

  function refresh() {
    setStatus("Looking for audio devices…");
    void run(async () => {
      const listed = await send({ action: "devices" });
      setDevices(listed);
      setSettings((state) => applyDevices(state, listed));
    });
  }
  function saveLanguages(languages: Languages) {
    void run(async () => {
      await send({ action: "save_languages", languages });
      change({ languages });
    });
  }
  function toggle(audioTab: AudioTab) {
    const stopping = session.mode === audioTab;
    setStatus(stopping ? "Stopping audio…" : audioTab === "preview" ? "Starting preview…" : "Starting Zoom audio…");
    void run(async () => {
      if (stopping) setSession(await send({ action: "stop_audio" }));
      else if (audioTab === "preview") setSession(await send({ action: "start_preview", selection: settings.preview }));
      else setSession(await send({ action: "start_zoom", setup: settings.zoom }));
    });
  }

  const audioBusy = loading || busy || recording;

  return <>
    <nav className="tab-bar" aria-label="Voice Bridge">
      {tabs.map((item) => <a key={item} href={`#${item}`} data-ui={`tab-${item}`}
        aria-current={tab === item ? "page" : undefined} onClick={(event) => open(item, event)}>{labels[item]}</a>)}
      {tab === "whiteboard" && <BoardPalette color={boardColor} select={setBoardColor} />}
    </nav>
    <main id="app-content">
      {(tab === "preview" || tab === "zoom") && <Audio tab={tab} settings={settings} devices={devices} session={session}
        busy={audioBusy} refresh={refresh} change={change} saveLanguages={saveLanguages}
        toggle={() => toggle(tab)} configure={() => open("settings")} />}
      {settingsOpened && <div className="settings-view" hidden={tab !== "settings"}>
        <Settings send={send} settings={settings} change={change} visible={tab === "settings"} openAi={openAi} savedSettingsHref={savedSettingsHref}
          boardModel={boardModel}
          devices={devices} busy={audioBusy} refresh={refresh} saveLanguages={saveLanguages}
          audioInUse={session.mode !== null || busy} onRecording={setRecording} />
      </div>}
      {boardOpened && <Suspense fallback={tab === "whiteboard" ? <BoardFooterNotice target={boardNotices} text="Opening whiteboard…" /> : null}>
        <Whiteboard active={tab === "whiteboard"} language={settings.languages.native} send={send} initialDiagram={initialDiagram} color={boardColor}
          retainDraft={Boolean(rememberSettings) && !initialDiagram}
          openAiConfigured={openAi.status === "configured"} model={boardModel.model} effort={boardModel.effort}
          visible={drawingVisible} onVisibilityChange={setDrawingVisible}
          cameraStatus={cameraStatus} setCameraStatus={setCameraStatus} noticeTarget={boardNotices} />
      </Suspense>}
    </main>
    <AppFooter tab={tab} session={session} error={error} recording={recording} loading={loading} status={status}
      cameraStatus={cameraStatus} drawingVisible={drawingVisible} setBoardNotices={setBoardNotices} />
  </>;
}

function useAudioPolling(mode: AudioStatus["mode"], demo: boolean, send: Send,
  setSession: (value: AudioStatus) => void, setError: (message: string) => void) {
  useEffect(() => {
    if (!mode || demo) return;
    let current = true;
    let polling = false;
    const timer = window.setInterval(() => {
      if (!current || polling) return;
      polling = true;
      void send({ action: "audio_status" }).then((next) => {
        if (current) setSession(next);
      }).catch((failure: unknown) => {
        if (current) setError(asMessage(failure));
      }).finally(() => { polling = false; });
    }, 750);
    return () => { current = false; window.clearInterval(timer); };
  }, [mode, send, demo, setSession, setError]);
}

function CameraFooterStatus({ cameraStatus, drawingVisible, setBoardNotices }: {
  cameraStatus: CameraStatus; drawingVisible: boolean; setBoardNotices: (element: HTMLSpanElement | null) => void;
}) {
  const live = cameraStatus === "searching" || cameraStatus === "detected";
  return <span className="status-item">
    <span className={`status-dot${live ? " status-dot--active" : ""}`} aria-hidden="true" />
    <span>
      <span role="status">{cameraMessages[cameraStatus]}{!drawingVisible && " · Drawing hidden"}</span>
      <span ref={setBoardNotices} />
    </span>
  </span>;
}

function AppFooter({ tab, session, error, recording, loading, status, cameraStatus, drawingVisible, setBoardNotices }: {
  tab: Tab; session: AudioStatus; error: string; recording: boolean; loading: boolean; status: string;
  cameraStatus: CameraStatus; drawingVisible: boolean; setBoardNotices: (element: HTMLSpanElement | null) => void;
}) {
  const board = tab === "whiteboard";
  const settings = tab === "settings";
  const credit = board || settings;
  const showAudio = Boolean(error) || (!board && (!settings || recording));
  const message = recording ? "Recording a voice sample" : loading ? "Loading audio settings…" : status || session.message;
  return <footer className={`status-bar${credit ? " status-bar--with-credit" : ""}`}>
    {showAudio && <span className={`status-item${error ? " status-bar--error" : ""}`} data-ui="audio-status" role={error ? "alert" : "status"}>
      <span className={`status-dot${session.mode || recording ? " status-dot--active" : ""}`} aria-hidden="true" />
      {error || message}
    </span>}
    {board && <CameraFooterStatus cameraStatus={cameraStatus} drawingVisible={drawingVisible} setBoardNotices={setBoardNotices} />}
    {credit && <p className="status-credit">Made with <span className="status-credit-heart" role="img" aria-label="love">♥</span> at{" "}
      <a href="https://cloudtechnext.net/" target="_blank" rel="noreferrer">AI Cloud Tech Next</a>
      {" · "}Developed by <a href="https://github.com/jgangini" target="_blank" rel="noreferrer">Joel Gangini</a></p>}
  </footer>;
}

function asMessage(error: unknown) {
  return error instanceof Error ? error.message : typeof error === "string" ? error : "The operation failed. Try again.";
}

function defaultDevice(devices: Device[], value: string, physical = false) {
  if (value) return value;
  const eligible = physical ? devices.filter(({ name }) => !isCable(name)) : devices;
  return eligible.find((device) => device.is_default)?.name ?? eligible[0]?.name ?? "";
}

function applyDevices(settings: SavedSettings, devices: Devices): SavedSettings {
  const { preview, zoom } = settings;
  return {
    ...settings,
    preview: {
      input: defaultDevice(devices.inputs, preview.input),
      output: defaultDevice(devices.outputs, preview.output),
    },
    zoom: {
      ...zoom,
      microphone: defaultDevice(devices.inputs, zoom.microphone, true),
      headphones: defaultDevice(devices.outputs, zoom.headphones, true),
      outgoing: zoom.outgoing || devices.outputs.find(({ name }) => isCable(name) && name.split(" ")[1] === "Input")?.name || "",
    },
  };
}
