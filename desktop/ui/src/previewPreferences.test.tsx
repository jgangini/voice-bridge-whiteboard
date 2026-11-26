import { afterEach, expect, it, vi } from "vitest";
import { readPreviewPreferences, rememberPreviewPreferences } from "./previewPreferences";

const storageKey = "voice-bridge.preview-preferences.v1";
const languages = { native: "es", outgoing: "fr", incoming: "de" };
const preview = { input: "USB microphone", output: "USB headphones" };
const zoom = { microphone: "USB microphone", headphones: "USB headphones", outgoing: "CABLE Input", incoming: "" };

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.removeItem(storageKey);
});

it("restores preferences from storage and preserves other groups during an update", () => {
  window.localStorage.setItem(storageKey, JSON.stringify({ languages, preview }));

  expect(readPreviewPreferences()).toEqual({ languages, preview });
  rememberPreviewPreferences({ zoom });
  rememberPreviewPreferences({ preview: { ...preview, input: "Headset microphone" } });

  expect(readPreviewPreferences()).toEqual({ languages, preview: { ...preview, input: "Headset microphone" }, zoom });
});

it("stores only allowlisted fields from settings updates", () => {
  rememberPreviewPreferences({ projectKey: "fixture-key", balanceKey: true, outgoingVoice: "fixture-voice" });
  expect(window.localStorage.getItem(storageKey)).toBeNull();

  const update = {
    projectKey: "fixture-key", balanceKey: true, outgoingVoice: "fixture-voice",
    audioStatus: "running", voiceSample: "fixture.wav", diagram: { objects: [] },
    preview: { ...preview, permission: "granted" },
  };
  rememberPreviewPreferences(update);

  expect(window.localStorage.getItem(storageKey)).toBe(JSON.stringify({ preview }));
});

it("ignores invalid groups and unknown fields in stored settings", () => {
  window.localStorage.setItem(storageKey, JSON.stringify({
    projectKey: "fixture-key",
    languages: { ...languages, outgoing: "unsupported" },
    preview: { ...preview, input: { name: "USB microphone" } },
    zoom: { ...zoom, permission: "granted" },
  }));
  expect(readPreviewPreferences()).toEqual({ zoom });

  window.localStorage.setItem(storageKey, "invalid JSON");
  expect(readPreviewPreferences()).toEqual({});
  rememberPreviewPreferences({ languages });
  expect(readPreviewPreferences()).toEqual({ languages });
});

it("works without access to browser storage", () => {
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Storage is blocked", "SecurityError");
  });

  expect(readPreviewPreferences()).toEqual({});
  expect(() => rememberPreviewPreferences({ preview })).not.toThrow();
});

it("keeps the last saved preferences when storage rejects a write", () => {
  rememberPreviewPreferences({ preview });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Storage is full", "QuotaExceededError");
  });

  expect(() => rememberPreviewPreferences({ zoom })).not.toThrow();
  expect(readPreviewPreferences()).toEqual({ preview });
});
