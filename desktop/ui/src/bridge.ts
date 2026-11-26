export const languageOptions = [
  ["en", "English"], ["fr", "French"], ["de", "German"],
  ["it", "Italian"], ["pt", "Portuguese"], ["es", "Spanish"],
] as const;
export type Languages = { native: string; outgoing: string; incoming: string };
export type Selection = { input: string; output: string };
export type ZoomSetup = { microphone: string; headphones: string; outgoing: string; incoming: string };
export type Device = { name: string; sample_rate?: number; is_default?: boolean };
export type Devices = { inputs: Device[]; outputs: Device[] };
export type Voice = { id: string; name: string; status: string };
export type Balance = { available: number; used: number; invoiced: boolean; exhausted: boolean };
export type AudioStatus = { mode: "preview" | "zoom" | null; message: string };
export type BoardAssistInput = { mode: "icon" | "diagram"; text: string; context: string; icons?: string[]; model?: string; effort?: string };
export type BoardAssistResult = {
  icon: string | null;
  nodes: { label: string; icon: string | null }[];
  edges: { from: string; to: string }[];
  groups?: { label: string; members: string[] }[];
  clarification?: string | null;
};
export type Settings = {
  projectKey: string | null;
  balanceKey: boolean;
  outgoingVoice: string | null;
  languages: Languages;
  preview: Selection;
  zoom: ZoomSetup;
};

type Contract = {
  settings: [object, Settings];
  devices: [object, Devices];
  voices: [object, Voice[]];
  balance: [object, Balance];
  save_project_key: [{ value: string }, string];
  remove_project_key: [object, null];
  save_balance_key: [{ value: string }, Balance];
  openai_key: [object, string | null];
  save_openai_key: [{ value: string }, boolean];
  remove_openai_key: [object, boolean];
  list_board_models: [object, string[]];
  assist_board: [BoardAssistInput & { run_id: string }, BoardAssistResult];
  cancel_board_assist: [{ run_id: string }, null];
  save_voice: [{ id: string | null }, null];
  save_languages: [{ languages: Languages }, null];
  start_preview: [{ selection: Selection }, AudioStatus];
  start_zoom: [{ setup: ZoomSetup }, AudioStatus];
  stop_audio: [object, AudioStatus];
  audio_status: [object, AudioStatus];
  choose_audio: [object, string | null];
  start_recording: [{ input: string | null }, null];
  finish_recording: [object, string];
  preview_voice_sample: [object, ArrayBuffer];
  cancel_recording: [object, null];
  clone_voice: [{ name: string }, Voice];
};

export type Action = keyof Contract;
export type Request<K extends Action = Action> = {
  [Name in K]: { action: Name } & Contract[Name][0];
}[K];
export type Reply<K extends Action = Action> = Contract[K][1];
export type Send = <R extends Request>(request: R, signal?: AbortSignal) => Promise<Reply<R["action"]>>;

export const maskOpenAiKey = (value: string) => value.trim().slice(0, 11) + "••••";

export const defaults: Settings = {
  projectKey: null, balanceKey: false, outgoingVoice: null,
  languages: { native: "es", outgoing: "en", incoming: "es" },
  preview: { input: "", output: "" },
  zoom: { microphone: "", headphones: "", outgoing: "", incoming: "" },
};

