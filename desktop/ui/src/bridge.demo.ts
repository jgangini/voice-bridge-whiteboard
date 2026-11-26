import { defaults, maskOpenAiKey, type AudioStatus, type Balance, type Reply, type Request, type Settings, type Voice } from "./bridge";
import { previewProjectKey } from "./previewProjectKey";
import type { OpenAiRequest } from "./previewProjectKey";
import { readPreviewPreferences } from "./previewPreferences";
import { boardAssistModelIds } from "./boardAssistModels";

const headset = "Razer Barracuda Pro 2.4";
const cable = "CABLE Input (VB-Audio Virtual Cable)";
const meetingCable = "CABLE-A Input (VB-Audio Virtual Cable)";
const balance: Balance = { available: 19.92, used: .08, invoiced: false, exhausted: false };

function sampleTone(): ArrayBuffer {
  const rate = 8000;
  const frames = rate / 2;
  const bytes = new ArrayBuffer(44 + frames * 2);
  const view = new DataView(bytes);
  const header = new Uint8Array(bytes);
  const text = new TextEncoder();
  header.set(text.encode("RIFF"), 0);
  view.setUint32(4, bytes.byteLength - 8, true);
  header.set(text.encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  header.set(text.encode("data"), 36);
  view.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i++) {
    const envelope = Math.min(1, i / 160, (frames - i) / 160);
    view.setInt16(44 + 2 * i, Math.sin(2 * Math.PI * 440 * i / rate) * envelope * 1600, true);
  }
  return bytes;
}

function isOpenAiRequest(request: Request): request is OpenAiRequest {
  return request.action === "openai_key" || request.action === "save_openai_key" ||
    request.action === "remove_openai_key" || request.action === "list_board_models" || request.action === "assist_board";
}

function demoOpenAi(useSavedProject: boolean) {
  let label: string | null = null;
  return async (request: OpenAiRequest, signal?: AbortSignal): Promise<Reply<OpenAiRequest["action"]>> => {
    if (useSavedProject) return previewProjectKey(request, signal);
    switch (request.action) {
      case "openai_key": return label;
      case "save_openai_key":
        if (!/^sk-[A-Za-z0-9_-]{1,4093}$/.test(request.value)) throw new Error("Enter an OpenAI API key.");
        label = maskOpenAiKey(request.value);
        return true;
      case "remove_openai_key": label = null; return false;
      case "list_board_models": return [...boardAssistModelIds];
      case "assist_board": throw new Error("OpenAI requests are disabled in the preview fixture.");
    }
  };
}

function usesSavedKey(request: Request): request is Request<"settings" | "save_project_key" | "remove_project_key"> {
  return request.action === "settings" || request.action === "save_project_key" || request.action === "remove_project_key";
}

async function applySavedKey(request: Request<"settings" | "save_project_key" | "remove_project_key">, settings: Settings) {
  switch (request.action) {
    case "settings":
      settings.projectKey = await previewProjectKey({ action: "project_key" });
      return structuredClone(settings);
    case "save_project_key": {
      const label = await previewProjectKey(request);
      if (!label) throw new Error("The project key could not be saved.");
      return settings.projectKey = label;
    }
    case "remove_project_key":
      await previewProjectKey(request);
      return settings.projectKey = null;
  }
}

export function demoSend(scenario: string | null = null, useSavedProject = false) {
  const empty = scenario === "empty";
  const settings = {
    ...defaults,
    projectKey: empty ? null : "snx_proj_demo••••",
    balanceKey: !empty,
    outgoingVoice: empty ? null : "sample",
    preview: { input: headset, output: headset },
    zoom: { microphone: headset, headphones: headset, outgoing: cable, incoming: "" },
    ...(useSavedProject ? readPreviewPreferences() : {}),
  };
  let voices: Voice[] = empty ? [] : [{ id: "sample", name: "Joe G", status: "ready" }];
  let status: AudioStatus = { mode: null, message: "Audio stopped" };
  let failNextCatalog = scenario === "error";
  let audio: string | null = null;
  const openAi = demoOpenAi(useSavedProject);

  function apply(request: Exclude<Request, OpenAiRequest>): Reply {
    switch (request.action) {
      case "cancel_board_assist": return null;
      case "settings": return structuredClone(settings);
      case "devices": return {
        inputs: [headset, "USB microphone", "CABLE Output", "CABLE-A Output"].map((name) => ({ name })),
        outputs: [headset, "USB headphones", cable, meetingCable].map((name) => ({ name })),
      };
      case "voices":
        if (failNextCatalog) {
          failNextCatalog = false;
          throw new Error("Voice list unavailable. Refresh voices to try again.");
        }
        return [...voices];
      case "balance": return balance;
      case "save_project_key":
        if (!request.value.startsWith("snx_proj_")) throw new Error("Enter a Soniox project API key.");
        return settings.projectKey = "snx_proj_demo••••";
      case "remove_project_key": return settings.projectKey = null;
      case "save_balance_key":
        if (!request.value.startsWith("snx_org_")) throw new Error("Enter an organization API key with Balance permission.");
        settings.balanceKey = true;
        return balance;
      case "save_voice": settings.outgoingVoice = request.id; return null;
      case "save_languages": settings.languages = request.languages; return null;
      case "start_preview":
        settings.preview = request.selection;
        return status = { mode: "preview", message: "Preview running" };
      case "start_zoom":
        settings.zoom = request.setup;
        return status = { mode: "zoom", message: "Zoom audio running" };
      case "stop_audio": return status = { mode: null, message: "Audio stopped" };
      case "audio_status": return status;
      case "choose_audio": return audio = "studio-sample.wav";
      case "start_recording": return null;
      case "finish_recording": return audio = "Voice sample recorded";
      case "preview_voice_sample":
        if (audio !== "Voice sample recorded") throw new Error("Record a voice sample before playing it.");
        return sampleTone();
      case "cancel_recording": return null;
      case "clone_voice": {
        if (!audio) throw new Error("Choose or record a sample first.");
        if (voices.some((voice) => voice.name.toLowerCase() === request.name.toLowerCase())) {
          throw new Error("Choose a unique name for this voice.");
        }
        const voice = { id: crypto.randomUUID(), name: request.name, status: "ready" };
        voices = [...voices, voice];
        audio = null;
        return voice;
      }
    }
  }

  return async <R extends Request>(request: R, signal?: AbortSignal): Promise<Reply<R["action"]>> => {
    if (isOpenAiRequest(request)) return await openAi(request, signal) as Reply<R["action"]>;
    if (useSavedProject && usesSavedKey(request)) return await applySavedKey(request, settings) as Reply<R["action"]>;
    return apply(request) as Reply<R["action"]>;
  };
}
