import type { Devices, Languages, Settings } from "./bridge";
import { namedOptions, Picker, RefreshButton } from "./controls";

export const isCable = (name: string) => /^CABLE(?:-[A-D])? (?:Input|Output|In|Out)\b/i.test(name);
const circuit = (name: string) => name.split(" ")[0].toUpperCase();

export function zoomCables(devices: Devices) {
  return devices.outputs.map(({ name }) => name).filter((name) =>
    isCable(name) && name.split(" ")[1] === "Input" &&
    devices.inputs.filter((input) => isCable(input.name) && circuit(input.name) === circuit(name)).length === 1,
  );
}

const physicalDevices = (devices: Devices["inputs"]) => devices.map(({ name }) => name).filter((name) => !isCable(name));

export function zoomRoutesReady({ zoom }: Settings, devices: Devices) {
  const cables = zoomCables(devices);
  return physicalDevices(devices.inputs).includes(zoom.microphone) && physicalDevices(devices.outputs).includes(zoom.headphones) &&
    cables.includes(zoom.outgoing) && (!zoom.incoming || (cables.includes(zoom.incoming) && circuit(zoom.incoming) !== circuit(zoom.outgoing)));
}

export function ZoomAudioSettings({ settings, devices, change, saveLanguages, busy, audioInUse, refresh }: {
  settings: Settings; devices: Devices; change: (update: Partial<Settings>) => void;
  saveLanguages: (languages: Languages) => void; busy: boolean; audioInUse: boolean; refresh: () => void;
}) {
  const { zoom, languages } = settings;
  const locked = busy || audioInUse;
  const incomingCables = zoomCables(devices).filter((name) => circuit(name) !== circuit(zoom.outgoing));
  return <section className="settings-group" aria-label="Zoom audio">
    <div className="fields fields--two">
      <Picker id="zoom-microphone" label="Zoom Microphone" options={namedOptions(physicalDevices(devices.inputs))} value={zoom.microphone}
        disabled={locked} onChange={(microphone) => change({ zoom: { ...zoom, microphone } })} />
      <div className="field-action">
        <Picker id="zoom-headphones" label="Zoom Headphones" options={namedOptions(physicalDevices(devices.outputs))} value={zoom.headphones}
          disabled={locked} onChange={(headphones) => change({ zoom: { ...zoom, headphones } })} />
        <RefreshButton id="zoom-refresh-devices" label="Refresh devices" disabled={locked} onClick={refresh} />
      </div>
      <Picker id="zoom-meeting-audio" label="Meeting audio" value={zoom.incoming}
        options={[["", "Original audio"], ...incomingCables.map((name) => [name, `Translate via ${name}`] as const)]}
        disabled={locked} onChange={(incoming) => change({ zoom: { ...zoom, incoming } })} />
      <Picker id="zoom-listening-language" label="Hear others in" language value={languages.incoming}
        disabled={busy} onChange={(incoming) => saveLanguages({ ...languages, incoming })} />
    </div>
  </section>;
}
