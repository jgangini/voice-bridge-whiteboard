import type { AudioStatus, Devices, Languages, Settings } from "./bridge";
import { namedOptions, Picker, RefreshButton } from "./controls";
import { zoomCables, zoomRoutesReady } from "./ZoomAudioSettings";
import zoomMenu from "../../assets/zoom-audio-menu.png?no-inline";

export type AudioTab = "preview" | "zoom";
export { isCable } from "./ZoomAudioSettings";

export function Audio({ tab, settings, devices, session, busy, refresh, change, saveLanguages, toggle, configure }: {
  tab: AudioTab;
  settings: Settings;
  devices: Devices;
  session: AudioStatus;
  busy: boolean;
  refresh: () => void;
  change: (settings: Partial<Settings>) => void;
  saveLanguages: (languages: Languages) => void;
  toggle: () => void;
  configure: () => void;
}) {
  const preview = tab === "preview";
  const ownSession = session.mode === tab;
  const devicesLocked = busy || session.mode !== null;
  const { languages, zoom } = settings;
  const inputs = devices.inputs.map(({ name }) => name);
  const outputs = devices.outputs.map(({ name }) => name);
  const cables = zoomCables(devices);
  const routesReady = preview ? inputs.includes(settings.preview.input) && outputs.includes(settings.preview.output)
    : zoomRoutesReady(settings, devices);

  const changeLanguage = (key: keyof Languages, value: string) => saveLanguages({ ...languages, [key]: value });
  const languageFields = <>
    <Picker id={`${tab}-source-language`} label="I speak" language value={languages.native}
      disabled={busy} onChange={(value) => changeLanguage("native", value)} />
    <Picker id={`${tab}-target-language`} label="Translate my voice to" language value={languages.outgoing}
      disabled={busy} onChange={(value) => changeLanguage("outgoing", value)} />
  </>;

  return (
    <div className={`frame frame--${tab}`} data-ui={`${tab}-screen`}>
      <section className="primary-pane" aria-labelledby="audio-title">
        <header className="panel-header">
          <div>
            <h1 id="audio-title">{preview ? "Voice preview" : "Zoom audio"}</h1>
            <p className="muted">{preview ? "Hear your translated voice in your headphones." : "Set up voice and meeting audio."}</p>
          </div>
        </header>
        <div className={preview ? "fields fields--two" : "fields fields--three"}>
          {languageFields}
          {!preview && <Picker id="zoom-voice-route" label="Send my voice via" options={namedOptions(cables)} value={zoom.outgoing}
            onChange={(outgoing) => change({ zoom: { ...zoom, outgoing, incoming: zoom.incoming === outgoing ? "" : zoom.incoming } })}
            disabled={devicesLocked} />}
        </div>
        <div className="actions session-action">
          {settings.projectKey || ownSession ? (
            <button className="primary" data-ui={`${tab}-start-stop`}
              disabled={busy || (!ownSession && (!routesReady || devicesLocked))} onClick={toggle}>
              {ownSession ? (preview ? "Stop preview" : "Stop Zoom audio") : (preview ? "Start preview" : "Start Zoom")}
            </button>
          ) : <button className="primary" data-ui={`${tab}-open-settings`} disabled={busy}
            onClick={configure}>Set API key in Settings</button>}
        </div>
        {settings.projectKey && !routesReady && !devicesLocked &&
          <p className="muted">{preview ? "Select the connected audio devices to start." : "Check your Zoom audio devices in Settings and select an outgoing cable."}</p>}
      </section>
      {preview ? (
        <aside className="secondary-pane" aria-labelledby="preview-device-title">
          <header className="panel-header">
            <div>
              <h2 id="preview-device-title" className="panel-title">Audio devices</h2>
              <p className="muted">Choose your microphone and playback device.</p>
            </div>
            <RefreshButton id="preview-refresh-devices" label="Refresh devices" disabled={devicesLocked} onClick={refresh} />
          </header>
          <div className="fields">
            <Picker id="preview-microphone" label="Microphone" options={namedOptions(inputs)} value={settings.preview.input}
              disabled={devicesLocked} onChange={(input) => change({ preview: { ...settings.preview, input } })} />
            <Picker id="preview-headphones" label="Headphones" options={namedOptions(outputs)} value={settings.preview.output}
              disabled={devicesLocked} onChange={(output) => change({ preview: { ...settings.preview, output } })} />
          </div>
        </aside>
      ) : (
        <aside className="secondary-pane" aria-labelledby="zoom-guide-title">
          <header className="panel-header">
            <div>
              <h2 id="zoom-guide-title" className="panel-title">Select in Zoom</h2>
              <p className="muted">Open the menu next to Audio.</p>
            </div>
          </header>
          <img className="zoom-guide" data-ui="zoom-guide" src={zoomMenu} width="345" height="224"
            alt="Zoom Audio menu showing the microphone and speaker selectors" />
          {cables.length < 2 && <a href="https://vb-audio.com/Cable/VirtualCables.htm" target="_blank" rel="noreferrer">Get a cable for both directions</a>}
        </aside>
      )}
    </div>
  );
}
