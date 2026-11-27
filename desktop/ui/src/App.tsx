import { lazy, Suspense, useEffect, useState, type MouseEvent } from "react";
import { defaults, maskOpenAiKey, type Send } from "./bridge";
import { Settings, type OpenAiCredential } from "./Settings";
import type { CameraStatus } from "./useBoardCapture";
import type { Diagram } from "./boardDocument";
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
export type Tab = "whiteboard" | "settings";
const labels = { whiteboard: "Whiteboard", settings: "Settings" };
const tabs = Object.keys(labels) as Tab[];
const cameraMessages = {
  off: "Camera stopped",
  starting: "Starting camera…",
  searching: "Camera on · Show a hand",
  detected: "Camera on · Hand detected",
} satisfies Record<CameraStatus, string>;
export const tabFromHash = (hash: string) => tabs.find((item) => hash === `#${item}`) ?? "whiteboard";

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

export function App({ send, startTab = "whiteboard", initialDiagram, demo, retainDraft = false }: {
  send: Send; startTab?: Tab; initialDiagram?: Diagram; demo?: { savedSettingsHref: string };
  retainDraft?: boolean;
}) {
  const { tab, settingsOpened, boardOpened, open } = useNavigation(startTab);
  const openAi = useOpenAiCredential(send);
  const persistentProfile = demo === undefined;
  const boardModel = useBoardModel(persistentProfile);
  const [settings, setSettings] = useState(defaults);
  const [language, setLanguage] = useState(() => {
    if (!persistentProfile) return "es";
    try { return localStorage.getItem("whiteboard.speech-language") || "es"; }
    catch { return "es"; }
  });
  const [drawingVisible, setDrawingVisible] = useState(true);
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>("off");
  const [boardNotices, setBoardNotices] = useState<HTMLSpanElement | null>(null);
  const [boardColor, setBoardColor] = useState<BoardColor>(defaultBoardColor);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void send({ action: "settings" }).then(saved => {
      if (current) setSettings(saved);
    }, failure => { if (current) setError(asMessage(failure)); });
    return () => { current = false; };
  }, [send]);
  function changeLanguage(value: string) {
    setLanguage(value);
    if (!persistentProfile) return;
    try { localStorage.setItem("whiteboard.speech-language", value); } catch { /* Session-only preference. */ }
  }

  return <>
    <nav className="tab-bar" aria-label="Voice Bridge">
      {tabs.map((item) => <a key={item} href={`#${item}`} data-ui={`tab-${item}`}
        aria-current={tab === item ? "page" : undefined} onClick={(event) => open(item, event)}>{labels[item]}</a>)}
      {tab === "whiteboard" && <BoardPalette color={boardColor} select={setBoardColor} />}
    </nav>
    <main id="app-content">
      {settingsOpened && <div className="settings-view" hidden={tab !== "settings"}>
        <Settings send={send} settings={settings} change={setSettings} visible={tab === "settings"} openAi={openAi}
          savedSettingsHref={demo?.savedSettingsHref} boardModel={boardModel} language={language} changeLanguage={changeLanguage} />
      </div>}
      {boardOpened && <Suspense fallback={tab === "whiteboard" ? <BoardFooterNotice target={boardNotices} text="Opening whiteboard…" /> : null}>
        <Whiteboard active={tab === "whiteboard"} language={language} send={send} initialDiagram={initialDiagram} color={boardColor}
          retainDraft={persistentProfile && retainDraft && !initialDiagram} persistentHistory={persistentProfile}
          openAiConfigured={openAi.status === "configured"} model={boardModel.model} effort={boardModel.effort}
          visible={drawingVisible} onVisibilityChange={setDrawingVisible}
          cameraStatus={cameraStatus} setCameraStatus={setCameraStatus} noticeTarget={boardNotices} />
      </Suspense>}
    </main>
    <footer className="status-bar status-bar--with-credit">
      {error && <span role="alert" className="status-bar--error">{error}</span>}
      {tab === "whiteboard" && <CameraFooterStatus cameraStatus={cameraStatus} drawingVisible={drawingVisible} setBoardNotices={setBoardNotices} />}
      <p className="status-credit">Made with <span className="status-credit-heart" role="img" aria-label="love">♥</span> at{" "}
      <a href="https://cloudtechnext.net/" target="_blank" rel="noreferrer">AI Cloud Tech Next</a>
      {" · "}Developed by <a href="https://github.com/jgangini" target="_blank" rel="noreferrer">Joel Gangini</a></p>
    </footer>
  </>;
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

function asMessage(error: unknown) {
  return error instanceof Error ? error.message : typeof error === "string" ? error : "The operation failed. Try again.";
}
