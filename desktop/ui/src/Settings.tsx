import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Send, Settings as SavedSettings } from "./bridge";
import { Picker } from "./controls";
import trashIcon from "../../assets/lucide-trash.svg?no-inline";
import { BoardModelPicker, type BoardModelPreference } from "./BoardModelPicker";

const projectKeyTitle = "Soniox Project API";
const openAiKeyTitle = "OpenAI API Key";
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
    if (!window.confirm(`Remove the saved ${label} from Voice Bridge Whiteboard?`)) return;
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

  return <section className="settings-group">
    <h3 className="label-heading">{openAiKeyTitle}</h3>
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

function ProjectKeySettings({ value, editing, setEditing, save, removal }: {
  value: string | null; editing: boolean; setEditing: (editing: boolean) => void;
  save: (value: string) => Promise<void>; removal: ReturnType<typeof useKeyRemoval>;
}) {
  return <section className="settings-group" aria-labelledby="project-key-title" data-ui="project-key">
    <h2 className="label-heading" id="project-key-title">{projectKeyTitle}</h2>
    {editing ? <KeyEditor id="project-key-editor" label={projectKeyTitle} prefix="snx_proj_" close={() => setEditing(false)} save={save} />
      : <KeyStatusRow id="saved-api-key" label={projectKeyTitle} value={value ?? "No key saved"} positive={Boolean(value)}>
        <button data-ui="change-project-key" aria-label={value ? "Change project API key" : "Add project API key"}
          disabled={removal.busy} onClick={() => { removal.clearError(); setEditing(true); }}>{value ? "Change API Key" : "Add API Key"}</button>
        {value && <RemoveKeyButton label="project API key" disabled={removal.busy} onClick={() => void removal.run()} />}
      </KeyStatusRow>}
    {removal.error && <p className="error" role="alert">{removal.error}</p>}
  </section>;
}

export function Settings({ send, settings, change, visible, openAi, savedSettingsHref, boardModel, language, changeLanguage }: {
  send: Send; settings: SavedSettings; change: (settings: SavedSettings) => void;
  visible: boolean; openAi: OpenAiCredential; savedSettingsHref?: string;
  boardModel: BoardModelPreference; language: string; changeLanguage: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const removal = useKeyRemoval("project API key", async () => {
    await send({ action: "remove_project_key" });
    change({ projectKey: null });
  });
  return <div className="frame frame--settings">
    <section className="primary-pane" aria-labelledby="settings-title" data-ui="settings-screen">
      <header className="panel-header">
        <div>
          <h1 id="settings-title">Settings</h1>
          <p className="muted">Choose the language and Soniox project for voice commands.</p>
          {savedSettingsHref && <p className="muted">Demo settings. <a href={savedSettingsHref}>Open saved settings</a></p>}
        </div>
      </header>
      <div className="settings-fields" role="region" aria-label="Settings controls" tabIndex={0}>
        <div className="settings-group">
          <Picker id="dictation-language" label="Dictation language" language value={language} onChange={changeLanguage} />
        </div>
        <ProjectKeySettings value={settings.projectKey} editing={editing} setEditing={setEditing} removal={removal}
          save={async value => change({ projectKey: await send({ action: "save_project_key", value }) })} />
      </div>
    </section>
    <section className="secondary-pane" aria-labelledby="assistant-title">
      <header className="panel-header">
        <div>
          <h2 id="assistant-title" className="panel-title">Whiteboard AI Assistant</h2>
          <p className="muted">Choose the OpenAI model that turns voice commands into diagram edits.</p>
        </div>
      </header>
      <OpenAiSettings credential={openAi} visible={visible} boardModel={boardModel} send={send} />
    </section>
  </div>;
}
