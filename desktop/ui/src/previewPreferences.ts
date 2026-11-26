import { languageOptions, type Settings } from "./bridge";

type PreviewPreferences = Partial<Pick<Settings, "languages" | "preview" | "zoom">>;

const storageKey = "voice-bridge.preview-preferences.v1";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function isLanguage(value: unknown): value is string {
  return languageOptions.some(([code]) => code === value);
}

function selectPreferences(value: unknown): PreviewPreferences {
  const { languages, preview, zoom } = record(value);
  const { native, outgoing, incoming } = record(languages);
  const { input, output } = record(preview);
  const { microphone, headphones, outgoing: outgoingCable, incoming: incomingCable } = record(zoom);
  const preferences: PreviewPreferences = {};
  if (isLanguage(native) && isLanguage(outgoing) && isLanguage(incoming)) {
    preferences.languages = { native, outgoing, incoming };
  }
  if (typeof input === "string" && typeof output === "string") {
    preferences.preview = { input, output };
  }
  if (typeof microphone === "string" && typeof headphones === "string" &&
    typeof outgoingCable === "string" && typeof incomingCable === "string") {
    preferences.zoom = { microphone, headphones, outgoing: outgoingCable, incoming: incomingCable };
  }
  return preferences;
}

export function readPreviewPreferences(): PreviewPreferences {
  try {
    return selectPreferences(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
  } catch {
    return {};
  }
}

export function rememberPreviewPreferences(update: Partial<Settings>): void {
  const preferences = selectPreferences(update);
  if (!Object.keys(preferences).length) return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify({ ...readPreviewPreferences(), ...preferences }));
  } catch {
    // Browser storage can be unavailable while the controls remain usable.
  }
}
