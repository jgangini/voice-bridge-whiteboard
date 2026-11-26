import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Balance, Devices, Languages, Send, Settings as SavedSettings, Voice } from "./bridge";
import { Picker, RefreshButton } from "./controls";
import mic from "../../assets/lucide-mic.svg?no-inline";
import upload from "../../assets/lucide-upload.svg?no-inline";
import { SamplePlayback } from "./SamplePlayback";
import { ZoomAudioSettings } from "./ZoomAudioSettings";
import trashIcon from "../../assets/lucide-trash.svg?no-inline";
import { BoardModelPicker, type BoardModelPreference } from "./BoardModelPicker";

const readingSamples: Record<string, string> = {
  en: "I went for a walk around the neighborhood this morning. I passed the bakery, said hello to a neighbor, and spent a few minutes in the square. The air was cool, but the sun was starting to warm it up.",
  es: "Hoy salí temprano a caminar por el barrio. Pasé por la panadería, saludé a una vecina y me quedé un rato en la plaza. Hacía fresco, pero el sol ya empezaba a calentar.",
  fr: "Ce matin, je suis sorti me promener dans le quartier. Je suis passé devant la boulangerie et je me suis arrêté un moment sur la place. Il faisait frais, mais le soleil commençait à réchauffer l’air.",
  de: "Heute Morgen war ich früh im Viertel spazieren. Ich ging an der Bäckerei vorbei und blieb kurz auf dem Platz stehen. Es war noch kühl, aber die Sonne wurde schon wärmer.",
  it: "Stamattina sono uscito presto a fare una passeggiata nel quartiere. Sono passato davanti al panificio e mi sono fermato un po’ in piazza. Faceva fresco, ma il sole cominciava a scaldare.",
  pt: "Hoje saí cedo para caminhar pelo bairro. Passei pela padaria, cumprimentei uma vizinha e fiquei um tempo na praça. Estava fresco, mas o sol já começava a esquentar.",
};

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const projectKeyTitle = "Soniox Project API";
const organizationKeyTitle = "Soniox Organization API Key";
const openAiKeyTitle = "OpenAI API Key";
const outgoingVoiceTitle = "Soniox outgoing voice";
function message(error: unknown) {
  return error instanceof Error ? error.message : typeof error === "string" ? error : "The operation failed. Try again.";
}

function KeyEditor({ id, label, prefix, close, save, maxLength }: {
  id: string; label: string; prefix: string; close: () => void; save: (value: string) => Promise<void>; maxLength?: number;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!value.trim().startsWith(prefix)) {
      setError(`Enter a key starting with ${prefix}.`);
      input.current?.focus();
      return;
    }
    setSaving(true);
    setError("");
    try { await save(value.trim()); close(); }
    catch (failure) { setError(message(failure)); }
    finally { setSaving(false); }
  }
  return <form data-ui={id} onSubmit={(event) => void submit(event)}>
    <div className="field-action">
      <input ref={input} id={`${id}-input`} data-ui={`${id}-input`} type="password"
        aria-label={label}
        className="masked-key" placeholder={`${prefix}••••••••`}
        autoComplete="off" spellCheck={false} maxLength={maxLength} value={value} disabled={saving}
        onChange={(event) => { setValue(event.target.value); setError(""); }}
        aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined} />
      <div className="actions">
        <button type="submit" className="primary" disabled={saving || !value.trim()}>{saving ? "Saving…" : "Save"}</button>
        <button type="button" disabled={saving} onClick={close}>Cancel</button>
      </div>
    </div>
    {error && <p className="error" role="alert" id={`${id}-error`}>{error}</p>}
  </form>;
}

export type OpenAiCredential = {
  status: "loading" | "configured" | "missing" | "unavailable";
  label?: string;
  save: (value: string) => Promise<void>;
  remove: () => Promise<void>;
};

function KeyStatusRow({ id, label, value, positive, children }: {
  id: string; label: string; value: string; positive?: boolean; children: ReactNode;
}) {
  return <div className="field-action settings-control-row">
    <input id={id} data-ui={id} aria-label={label} className={`masked-key${positive ? " key-status-positive" : ""}`}
      value={value} readOnly />
    <div className="actions">{children}</div>
  </div>;
}

function useKeyRemoval(label: string, remove: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    if (!window.confirm(`Remove the saved ${label} from Voice Bridge?`)) return;
    setBusy(true);
    setError("");
    try { await remove(); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return { busy, error, run, clearError: () => setError("") };
}

function RemoveKeyButton({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) {
  const name = `Remove ${label}`;
  return <button className="icon-button remove-key" type="button" aria-label={name} title={name} disabled={disabled}
    onClick={onClick}>
    <span aria-hidden="true" style={{ maskImage: `url("${trashIcon}")` }} />
  </button>;
}

function OpenAiSettings({ credential, visible, boardModel, send }: {
  credential: OpenAiCredential; visible: boolean; boardModel: BoardModelPreference; send: Send;
}) {
  const [editing, setEditing] = useState(false);
  const { status, label, save, remove } = credential;
  const removal = useKeyRemoval("OpenAI API key", remove);
  const configured = status === "configured";
  const loading = status === "loading";
  const keyStatus = { loading: "Checking for an OpenAI API key…", configured: label ?? "",
    missing: "No OpenAI API key saved", unavailable: "Could not check the saved OpenAI API key" }[status];
  useEffect(() => { if (!visible) setEditing(false); }, [visible]);

  return <section className="settings-group" aria-labelledby="openai-settings-title">
    <h2 id="openai-settings-title" className="label-heading">{openAiKeyTitle} for Whiteboard AI Assistant</h2>
    {editing ? <KeyEditor id="openai-key-editor" label={openAiKeyTitle} prefix="sk-" maxLength={4096}
      close={() => setEditing(false)} save={save} /> :
      <KeyStatusRow id="saved-openai-key" label={openAiKeyTitle} value={keyStatus} positive={configured}>
        <button type="button" aria-label={configured ? "Change OpenAI API key" : "Add OpenAI API key"}
          disabled={loading || removal.busy} onClick={() => { removal.clearError(); setEditing(true); }}>{configured ? "Change API Key" : "Add API Key"}</button>
        {configured && <RemoveKeyButton label="OpenAI API key" disabled={removal.busy} onClick={() => void removal.run()} />}
      </KeyStatusRow>}
    {removal.error && <p role="alert" className="error">{removal.error}</p>}
    <BoardModelPicker {...boardModel} send={send} keyLabel={configured ? label : undefined} visible={visible} />
  </section>;
}

function ProjectKeySettings({ value, editing, setEditing, save, removal, audioInUse }: {
  value: string | null; editing: boolean; setEditing: (editing: boolean) => void;
  save: (value: string) => Promise<void>; removal: ReturnType<typeof useKeyRemoval>; audioInUse: boolean;
}) {
  return <section className="settings-group" aria-labelledby="project-key-title" data-ui="project-key">
    <h2 className="label-heading" id="project-key-title">{projectKeyTitle}</h2>
    {editing ? <KeyEditor id="project-key-editor" label={projectKeyTitle} prefix="snx_proj_" close={() => setEditing(false)} save={save} />
      : <KeyStatusRow id="saved-api-key" label={projectKeyTitle} value={value ?? "No key saved"} positive={Boolean(value)}>
        <button data-ui="change-project-key" aria-label={value ? "Change project API key" : "Add project API key"}
          disabled={removal.busy} onClick={() => { removal.clearError(); setEditing(true); }}>{value ? "Change API Key" : "Add API Key"}</button>
        {value && <RemoveKeyButton label="project API key" disabled={audioInUse || removal.busy} onClick={() => void removal.run()} />}
      </KeyStatusRow>}
    {removal.error && <p className="error" role="alert">{removal.error}</p>}
  </section>;
}

export function Settings({ send, settings, change, visible, audioInUse, onRecording, devices, busy, refresh, saveLanguages, openAi, savedSettingsHref, boardModel }: {
  send: Send; settings: SavedSettings; change: (update: Partial<SavedSettings>) => void;
  visible: boolean; audioInUse: boolean; onRecording: (active: boolean) => void;
  devices: Devices; busy: boolean; refresh: () => void; saveLanguages: (languages: Languages) => void;
  openAi: OpenAiCredential;
  boardModel: BoardModelPreference;
  savedSettingsHref?: string;
}) {
  const [editor, setEditor] = useState<"project" | "organization" | null>(null);
  const [balance, setBalance] = useState<Balance>();
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [balanceError, setBalanceError] = useState("");
  const [voices, setVoices] = useState<Voice[]>([]);
  const [loading, setLoading] = useState(false);
  const [catalogReady, setCatalogReady] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [selected, setSelected] = useState(settings.outgoingVoice ?? "");
  const [savingVoice, setSavingVoice] = useState(false);
  const catalog = useRef(0);
  const projectRemoval = useKeyRemoval("project API key", async () => {
    await send({ action: "remove_project_key" });
    catalog.current += 1;
    setVoices([]);
    setLoading(false);
    setCatalogReady(false);
    setCatalogError("");
    change({ projectKey: null });
  });

  async function refreshVoices() {
    const token = ++catalog.current;
    setLoading(true);
    setCatalogError("");
    try {
      const next = await send({ action: "voices" });
      if (catalog.current === token) {
        setVoices([...next].sort((first, second) => first.name.localeCompare(second.name)));
        setCatalogReady(true);
      }
    } catch (error) {
      if (catalog.current === token) setCatalogError(message(error));
    } finally {
      if (catalog.current === token) setLoading(false);
    }
  }
  async function refreshBalance() {
    setBalanceLoading(true);
    setBalanceError("");
    try { setBalance(await send({ action: "balance" })); }
    catch (error) { setBalanceError(message(error)); }
    finally { setBalanceLoading(false); }
  }
  useEffect(() => {
    if (settings.projectKey) void refreshVoices();
    return () => { catalog.current += 1; };
  }, [settings.projectKey, send]);
  useEffect(() => { if (settings.balanceKey) void refreshBalance(); }, [settings.balanceKey, send]);
  useEffect(() => { setSelected(settings.outgoingVoice ?? ""); }, [settings.outgoingVoice]);

  async function saveProject(value: string) {
    const label = await send({ action: "save_project_key", value });
    catalog.current += 1;
    setVoices([]);
    setCatalogReady(false);
    if (label === settings.projectKey) void refreshVoices();
    change({ projectKey: label });
  }
  async function saveBalance(value: string) {
    setBalance(await send({ action: "save_balance_key", value }));
    setBalanceError("");
    change({ balanceKey: true });
  }
  async function saveVoice() {
    setSavingVoice(true);
    setCatalogError("");
    try {
      await send({ action: "save_voice", id: selected || null });
      change({ outgoingVoice: selected || null });
    } catch (error) { setCatalogError(message(error)); }
    finally { setSavingVoice(false); }
  }
  const voice = voices.find((item) => item.id === selected);
  const catalogStatus = loading ? "Loading voices…" :
    !settings.projectKey ? "Add a project API key to list voices." :
    catalogReady && voices.length === 0 ? "This Soniox project has no cloned voices yet." :
    catalogReady && selected && !voice ? "The saved clone is unavailable in this project." :
    voice && voice.status !== "ready" ? voice.status : "";
  const options = [
    ["", "Engine default"] as const,
    ...(selected && !voice ? [[selected, "Saved clone"] as const] : []),
    ...voices.map((item) => [item.id, item.name] as const),
  ];

  return (
    <div className="frame frame--settings" data-ui="settings-screen">
      <section className="primary-pane" aria-labelledby="settings-title">
        <header className="panel-header">
          <div>
            <h1 id="settings-title">Settings</h1>
            <p className="muted">Manage Zoom audio, API keys, credit, and your outgoing voice.</p>
            {savedSettingsHref && <p className="muted">Demo settings. <a href={savedSettingsHref}>Open saved settings</a></p>}
          </div>
        </header>
        <div className="settings-fields" role="region" aria-label="Settings controls" tabIndex={0}>
          <ZoomAudioSettings settings={settings} devices={devices} change={change} saveLanguages={saveLanguages}
            busy={busy} audioInUse={audioInUse} refresh={refresh} />
          <ProjectKeySettings value={settings.projectKey} editing={editor === "project"}
            setEditing={editing => setEditor(editing ? "project" : null)} save={saveProject} removal={projectRemoval} audioInUse={audioInUse} />
          <section className="settings-group" aria-labelledby="credit-title" data-ui="organization-credit">
            <h2 className="label-heading" id="credit-title">{organizationKeyTitle}</h2>
            {editor === "organization" ? <KeyEditor id="organization-key-editor" label={organizationKeyTitle}
              prefix="snx_org_" close={() => setEditor(null)} save={saveBalance} /> :
              <KeyStatusRow id="saved-organization-key" label={organizationKeyTitle} positive={Boolean(balance && !balance.exhausted)}
                value={balanceLoading ? "Checking balance…" : balance ? `USD ${usd.format(balance.available)} available`
                  : settings.balanceKey ? "Balance unavailable" : "No key saved"}>
                <button data-ui="change-organization-key"
                  aria-label={settings.balanceKey ? "Change organization API key" : "Add organization API key"}
                  onClick={() => setEditor("organization")}>{settings.balanceKey ? "Change API Key" : "Add API Key"}</button>
                {settings.balanceKey && <RefreshButton id="refresh-balance" label="Refresh balance"
                  disabled={balanceLoading} onClick={() => void refreshBalance()} />}
              </KeyStatusRow>}
            {balance && balance.available + balance.used > 0 && !balance.invoiced &&
              <progress data-ui="credit-progress" aria-label="Available organization credit"
                value={Math.max(0, balance.available)} max={balance.available + balance.used} />}
            {balanceError && <p className="error" role="alert">{balanceError}</p>}
          </section>
          <section className="settings-group voice-catalog" aria-labelledby="outgoing-voice-title" aria-busy={loading}>
            <h2 id="outgoing-voice-title" className="label-heading">{outgoingVoiceTitle}</h2>
            <div className="field-action outgoing-voice-row settings-control-row">
              <Picker id="outgoing-voice" label={outgoingVoiceTitle} labelledBy="outgoing-voice-title" value={selected} options={options}
                disabled={!settings.projectKey || savingVoice} onChange={setSelected} />
              {selected !== (settings.outgoingVoice ?? "") && (voice?.status === "ready" || !selected) &&
                <button data-ui="use-voice" disabled={savingVoice} onClick={() => void saveVoice()}>Use voice</button>}
              <RefreshButton id="refresh-voices" label="Refresh voices" disabled={!settings.projectKey || loading}
                onClick={() => void refreshVoices()} />
            </div>
            {catalogStatus && <p className="muted" role="status">{catalogStatus}</p>}
            {catalogError && <p className="error" role="alert">{catalogError}</p>}
          </section>
          <OpenAiSettings credential={openAi} visible={visible} boardModel={boardModel} send={send} />
        </div>
      </section>
      <CloneVoice send={send} enabled={Boolean(settings.projectKey)} loading={loading} audioInUse={audioInUse} onRecording={onRecording}
        visible={visible} input={settings.preview.input} language={settings.languages.native} onClone={(voice) => {
          setVoices((current) => [voice, ...current.filter((item) => item.id !== voice.id)]);
          setSelected(voice.id);
        }} />
    </div>
  );
}

function CloneVoice({ send, enabled, loading, audioInUse, visible, input, language, onClone, onRecording }: {
  send: Send; enabled: boolean; loading: boolean; audioInUse: boolean; visible: boolean; input: string; language: string;
  onClone: (voice: Voice) => void; onRecording: (active: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [sample, setSample] = useState<{ name: string; recorded: boolean }>();
  const [playbackError, setPlaybackError] = useState("");
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState(false);
  const disabled = !enabled || busy;
  const voiceName = name.trim();
  const sampleStatus = sample?.name || (audioInUse ? "Stop active audio before recording, or choose a sample." : "");
  const updateRecording = (active: boolean) => { setRecording(active); onRecording(active); };
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(false);
    setFeedback("");
    setPlaybackError("");
    try { await task(); }
    catch (failure) { setFeedback(message(failure)); setError(true); }
    finally { setBusy(false); }
  }
  return (
    <aside className="secondary-pane" aria-labelledby="clone-title" data-ui="clone-voice">
      <header className="panel-header">
        <div>
          <h2 id="clone-title" className="panel-title">Clone voice</h2>
          <p className="muted">Record or choose a sample to clone your voice.</p>
        </div>
      </header>
      <label className="field" htmlFor="voice-name">
        New voice name
        <input id="voice-name" data-ui="voice-name" value={name} disabled={disabled || recording}
          onChange={(event) => {
            const allowed = event.target.value.normalize("NFC").replace(/[^\p{L} ]/gu, "");
            setName(Array.from(allowed).slice(0, 10).join(""));
          }} />
      </label>
      <div className="actions clone-actions">
        {recording ? <>
          <button className="icon-button" data-ui="stop-recording" aria-label="Stop recording" title="Stop recording"
            disabled={busy} onClick={() => void run(async () => {
            try { setSample({ name: await send({ action: "finish_recording" }), recorded: true }); }
            finally { updateRecording(false); }
          })}><span className="stop-icon" aria-hidden="true" /></button>
          <button disabled={busy} onClick={() => void run(async () => {
            await send({ action: "cancel_recording" }); updateRecording(false);
          })}>Cancel</button>
        </> : <>
          <button className="primary icon-button" data-ui="record-sample" aria-label="Record sample" title="Record sample"
            disabled={disabled || audioInUse || !voiceName} onClick={() => void run(async () => {
            await send({ action: "start_recording", input: input || null }); updateRecording(true);
          })}><img src={mic} alt="" /></button>
          <button className="icon-button" data-ui="choose-audio" aria-label="Choose an MP3 or other audio file"
            title="Choose an MP3 or other audio file" disabled={disabled} onClick={() => void run(async () => {
            const file = await send({ action: "choose_audio" });
            if (file) setSample({ name: file, recorded: false });
          })}><img src={upload} alt="" /></button>
          <SamplePlayback send={send} disabled={!visible || busy || audioInUse || !sample?.recorded}
            onError={setPlaybackError} />
          <button className="primary" data-ui="submit-clone" disabled={disabled || loading || !sample || !voiceName}
            onClick={() => void run(async () => {
              const voice = await send({ action: "clone_voice", name: voiceName });
              onClone(voice);
              setSample(undefined);
              setName("");
              setFeedback(voice.status === "ready" ? "Voice created. Choose Use voice to apply it." : "Voice created. Refresh voices to check its status.");
            })}>Clone voice</button>
        </>}
      </div>
      {(voiceName || recording) && <section className="reading-sample" aria-labelledby="reading-title">
        <h3 id="reading-title">Read aloud</h3>
        <p lang={readingSamples[language] ? language : "en"}>{readingSamples[language] ?? readingSamples.en}</p>
      </section>}
      {!recording && sampleStatus && <p className="muted" role="status">{sampleStatus}</p>}
      {playbackError && <p className="error" role="alert">{playbackError}</p>}
      {feedback && <p className={error ? "error" : "positive"} role={error ? "alert" : "status"}>{feedback}</p>}
    </aside>
  );
}
