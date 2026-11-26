import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { demoSend } from "./bridge.demo";
import type { Reply, Request, Send } from "./bridge";

afterEach(() => { cleanup(); vi.restoreAllMocks(); history.replaceState(null, "", location.pathname); });

test("Settings loads the cloned voice and exposes stable Browser targets", async () => {
  render(<App send={demoSend()} demo startTab="settings" />);
  const picker = await screen.findByRole("combobox", { name: "Soniox outgoing voice" });
  await within(picker).findByRole("option", { name: "Joe G" });
  expect(picker.getAttribute("data-ui")).toBe("outgoing-voice");
  expect((picker as HTMLSelectElement).value).toBe("sample");
  fireEvent.change(picker, { target: { value: "" } });
  const useVoice = screen.getByRole("button", { name: "Use voice" });
  expect(picker.nextElementSibling).toBe(useVoice);
  expect(useVoice.nextElementSibling).toBe(screen.getByRole("button", { name: "Refresh voices" }));
  fireEvent.click(useVoice);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Use voice" })).toBeNull());
  expect(screen.getByRole("textbox", { name: "New voice name" }).getAttribute("data-ui")).toBe("voice-name");
  expect(screen.queryByText("ready · In use")).toBeNull();
});

test.each(["settings", "whiteboard"] as const)("the %s footer includes the shared credit", async startTab => {
  render(<App send={demoSend()} demo startTab={startTab} />);
  const footer = within(screen.getByRole("contentinfo"));
  expect(footer.getByRole("img", { name: "love" }).textContent).toBe("\u2665");
  expect(footer.getByRole("link", { name: "AI Cloud Tech Next" }).getAttribute("href")).toBe("https://cloudtechnext.net/");
  expect(footer.getByRole("link", { name: "Joel Gangini" }).getAttribute("href")).toBe("https://github.com/jgangini");
  if (startTab === "whiteboard") expect(footer.getByText("Camera stopped").getAttribute("role")).toBe("status");
  else expect(footer.queryByRole("status")).toBeNull();
});

test("the OpenAI key can be saved and removed, with only its status displayed", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(<App send={demoSend()} demo startTab="settings" />);
  await screen.findByDisplayValue("No OpenAI API key saved");
  fireEvent.click(screen.getByRole("button", { name: "Add OpenAI API key" }));
  const password = screen.getByLabelText<HTMLInputElement>("OpenAI API Key", { selector: "input" });
  expect(password.type).toBe("password");
  const value = "sk-test-fixture";
  fireEvent.change(password, { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const mask = await screen.findByDisplayValue<HTMLInputElement>("sk-test-fix••••");
  expect(mask.classList.contains("key-status-positive")).toBe(true);
  expect(screen.queryByDisplayValue(value)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Remove OpenAI API key" }));
  await screen.findByDisplayValue("No OpenAI API key saved");
});

test("Settings remembers the Whiteboard model and compatible effort beneath the OpenAI key", async () => {
  const storageKey = "voice-bridge.whiteboard.model";
  const effortKey = "voice-bridge.whiteboard.effort";
  const send = demoSend();
  try {
    localStorage.setItem(storageKey, "retired-model");
    localStorage.setItem(effortKey, "retired-effort");
    const first = render(<App send={send} demo startTab="settings" />);
    const section = screen.getByRole("region", { name: "OpenAI API Key for Whiteboard AI Assistant" });
    const model = within(section).getByRole<HTMLSelectElement>("combobox", { name: "Whiteboard AI model" });
    const reasoning = within(section).getByRole<HTMLSelectElement>("combobox", { name: "Reasoning effort" });
    expect(model.value).toBe("gpt-5-mini");
    expect(reasoning.value).toBe("low");
    expect(within(reasoning).queryByRole("option", { name: "Maximum" })).toBeNull();
    expect(within(model).getByRole("option", { name: "GPT-6.2 Sol (Recommended)" })).toBeTruthy();
    fireEvent.change(model, { target: { value: "gpt-6.2-sol" } });
    expect(model.value).toBe("gpt-6.2-sol");
    expect(within(reasoning).queryByRole("option", { name: "None" })).toBeNull();
    fireEvent.change(reasoning, { target: { value: "max" } });
    expect(reasoning.value).toBe("max");
    first.unmount();
    render(<App send={send} demo startTab="settings" />);
    const restoredModel = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Whiteboard AI model" });
    const restoredEffort = screen.getByRole<HTMLSelectElement>("combobox", { name: "Reasoning effort" });
    expect(restoredModel.value).toBe("gpt-6.2-sol");
    expect(restoredEffort.value).toBe("max");
    fireEvent.change(restoredModel, { target: { value: "gpt-6-luna" } });
    expect(restoredEffort.value).toBe("max");
    fireEvent.change(restoredModel, { target: { value: "gpt-5-mini" } });
    expect(restoredEffort.value).toBe("low");
    expect(localStorage.getItem(effortKey)).toBe("low");
    await screen.findByDisplayValue("No OpenAI API key saved");
  } finally {
    localStorage.removeItem(storageKey);
    localStorage.removeItem(effortKey);
  }
});

test("Settings lists only compatible models returned for the configured OpenAI project", async () => {
  const project = demoSend();
  await project({ action: "save_openai_key", value: "sk-test-fixture" });
  const list = vi.fn(async () => ["gpt-6.2-sol", "gpt-6.2-astra-2026-10-10", "gpt-image-1"]);
  const send: Send = async <R extends Request>(request: R): Promise<Reply<R["action"]>> =>
    request.action === "list_board_models" ? await list() as Reply<R["action"]> : project(request);
  render(<App send={send} demo startTab="settings" />);
  const picker = await screen.findByRole("combobox", { name: "Whiteboard AI model" });
  await within(picker).findByRole("option", { name: "GPT-6.2 Astra (2026-10-10)" });
  expect(within(picker).getByRole("option", { name: "GPT-6.2 Sol (Recommended)" })).toBeTruthy();
  expect(within(picker).queryByRole("option", { name: "GPT-6.1 Terra" })).toBeNull();
  expect(within(picker).queryByRole("option", { name: "gpt-image-1" })).toBeNull();
  expect(screen.getByText("The saved model is unavailable. Choose a model from your project.")).toBeTruthy();
  expect(list).toHaveBeenCalledOnce();
});

test("the red project-key action cancels or removes only the saved Soniox project key", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<App send={demoSend()} demo startTab="settings" />);
  const row = within(screen.getByRole("region", { name: "Soniox Project API" }));
  const remove = await row.findByRole("button", { name: "Remove project API key" });
  expect(remove.textContent).toBe("");
  expect(remove.classList.contains("remove-key")).toBe(true);
  expect(remove.previousElementSibling?.textContent).toBe("Change API Key");
  fireEvent.click(remove);
  expect(row.getByDisplayValue("snx_proj_demo••••").classList.contains("key-status-positive")).toBe(true);
  fireEvent.click(remove);
  expect((await row.findByDisplayValue("No key saved")).classList.contains("key-status-positive")).toBe(false);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(row.queryByRole("button", { name: "Remove project API key" })).toBeNull();
});

test("the three credential rows share the read-only layout and the fixture links to saved Settings", async () => {
  render(<App send={demoSend("empty")} demo startTab="settings" savedSettingsHref="/?diagram=oci#settings" />);
  for (const [title, regionName] of [
    ["Soniox Project API", "Soniox Project API"],
    ["Soniox Organization API Key", "Soniox Organization API Key"],
    ["OpenAI API Key", "OpenAI API Key for Whiteboard AI Assistant"],
  ]) {
    const row = within(screen.getByRole("region", { name: regionName }));
    expect(row.getByRole<HTMLInputElement>("textbox", { name: title }).readOnly).toBe(true);
    expect(row.getByRole("button", { name: /^Add .*API key$/i }).textContent).toBe("Add API Key");
  }
  expect(screen.getByRole("link", { name: "Open saved settings" }).getAttribute("href")).toBe("/?diagram=oci#settings");
  const organization = screen.getByRole("region", { name: "Soniox Organization API Key" });
  const voiceRegion = screen.getByRole("region", { name: "Soniox outgoing voice" });
  const openAiRegion = screen.getByRole("region", { name: "OpenAI API Key for Whiteboard AI Assistant" });
  expect(organization.nextElementSibling).toBe(voiceRegion);
  expect(voiceRegion.nextElementSibling).toBe(openAiRegion);
  const voice = within(voiceRegion);
  const voiceHeading = voice.getByRole("heading", { name: "Soniox outgoing voice", level: 2 });
  expect(voiceHeading.className).toBe(within(openAiRegion).getByRole("heading", { level: 2 }).className);
  expect(voice.getByRole("combobox", { name: "Soniox outgoing voice" }).getAttribute("aria-labelledby")).toBe(voiceHeading.id);
});

test("Voice catalog errors can be retried from the same Settings section", async () => {
  render(<App send={demoSend("error")} demo startTab="settings" />);
  expect((await screen.findByRole("alert")).textContent).toContain("Voice list unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Refresh voices" }));
  expect(await screen.findByRole("option", { name: "Joe G" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Recording requires a valid short name and keeps the reading sample visible", async () => {
  render(<App send={demoSend()} demo startTab="settings" />);
  await screen.findByRole("option", { name: "Joe G" });
  const name = screen.getByRole<HTMLInputElement>("textbox", { name: "New voice name" });
  const record = screen.getByRole<HTMLButtonElement>("button", { name: "Record sample" });
  expect(record.disabled).toBe(true);
  fireEvent.change(name, { target: { value: " 123! " } });
  expect(record.disabled).toBe(true);
  fireEvent.change(name, { target: { value: "Joé9 #García Pérez" } });
  expect(name.value).toBe("Joé García");
  expect(record.disabled).toBe(false);
  expect(screen.getByText(/Hoy salí temprano/)).toBeTruthy();
  fireEvent.click(record);
  fireEvent.click(await screen.findByRole("button", { name: "Stop recording" }));
  expect(await screen.findByText("Voice sample recorded")).toBeTruthy();
  expect(screen.getByText(/Hoy salí temprano/)).toBeTruthy();
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const playSample = screen.getByRole<HTMLButtonElement>("button", { name: "Play recorded sample" });
  expect(playSample.disabled).toBe(false);
  fireEvent.click(playSample);
  await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Stop sample playback" }));
  expect(pause).toHaveBeenCalledTimes(1);
});

test("Browser Preview and Zoom share languages and can start and stop sample audio", async () => {
  render(<App send={demoSend()} demo />);
  const start = await screen.findByRole("button", { name: "Start preview" });
  const language = screen.getByRole<HTMLSelectElement>("combobox", { name: "I speak" });
  fireEvent.change(language, { target: { value: "en" } });
  await waitFor(() => {
    expect(language.value).toBe("en");
    expect((start as HTMLButtonElement).disabled).toBe(false);
  });
  fireEvent.click(start);
  await screen.findByRole("button", { name: "Stop preview" });
  fireEvent.click(screen.getByRole("link", { name: "Zoom" }));
  expect(screen.getByRole("button", { name: "Start Zoom" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("link", { name: "Preview" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop preview" }));
  await screen.findByRole("button", { name: "Start preview" });
  fireEvent.click(screen.getByRole("link", { name: "Zoom" }));
  expect((screen.getByRole("combobox", { name: "I speak" }) as HTMLSelectElement).value).toBe("en");
  expect(screen.queryByRole("combobox", { name: "Meeting audio" })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  const mic = screen.getByRole("combobox", { name: "Zoom Microphone" });
  expect(mic.compareDocumentPosition(screen.getByRole("heading", { name: "Soniox Project API" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.change(mic, { target: { value: "USB microphone" } });
  expect(screen.getByRole("combobox", { name: "Meeting audio" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Zoom" }));
  fireEvent.click(screen.getByRole("button", { name: "Start Zoom" }));
  await screen.findByRole("button", { name: "Stop Zoom audio" });
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  expect(mic).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("link", { name: "Zoom" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop Zoom audio" }));
  await screen.findByRole("button", { name: "Start Zoom" });
});

test("navigation leaves drawing visibility and Zoom audio to their own views", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  const navigation = within(screen.getByRole("navigation", { name: "Voice Bridge" }));
  expect(navigation.queryByRole("switch")).toBeNull();
  expect(navigation.getAllByRole("link").map((link) => link.textContent)).toEqual(["Preview", "Zoom", "Whiteboard", "Settings"]);
  fireEvent.click(await screen.findByRole("button", { name: "Square" }));
  fireEvent.keyDown(screen.getByRole("group", { name: "Drawing surface" }), { key: "Enter" });
  fireEvent.click(screen.getByRole("button", { name: "Hide diagram" }));
  fireEvent.click(navigation.getByRole("link", { name: "Zoom" }));
  expect(screen.getByText("Audio stopped")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Start Zoom" }));
  await screen.findByRole("button", { name: "Stop Zoom audio" });
  fireEvent.click(navigation.getByRole("link", { name: "Whiteboard" }));
  expect(screen.queryByRole("img", { name: "Whiteboard drawing" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
  expect(screen.getByRole("img", { name: "Whiteboard drawing" }).querySelector('[data-shape="square"]')).toBeTruthy();
  fireEvent.click(navigation.getByRole("link", { name: "Zoom" }));
  expect(screen.getByRole("button", { name: "Stop Zoom audio" })).toBeTruthy();
});
