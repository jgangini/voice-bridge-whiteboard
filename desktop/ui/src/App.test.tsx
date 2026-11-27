import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { demoSend } from "./bridge.demo";
import type { Reply, Request, Send } from "./bridge";

afterEach(() => { cleanup(); vi.restoreAllMocks(); history.replaceState(null, "", location.pathname); });

test.each(["settings", "whiteboard"] as const)("the %s footer includes the shared credit", async startTab => {
  render(<App send={demoSend()} startTab={startTab} />);
  const footer = within(screen.getByRole("contentinfo"));
  expect(footer.getByRole("img", { name: "love" }).textContent).toBe("\u2665");
  expect(footer.getByRole("link", { name: "AI Cloud Tech Next" }).getAttribute("href")).toBe("https://cloudtechnext.net/");
  expect(footer.getByRole("link", { name: "Joel Gangini" }).getAttribute("href")).toBe("https://github.com/jgangini");
  if (startTab === "whiteboard") expect(footer.getByText("Camera stopped").getAttribute("role")).toBe("status");
  else expect(footer.queryByRole("status")).toBeNull();
});

test("the OpenAI key can be saved and removed, with only its status displayed", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(<App send={demoSend()} startTab="settings" />);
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
    const first = render(<App send={send} startTab="settings" />);
    const controls = screen.getByRole("region", { name: "Settings controls" });
    expect(controls.tabIndex).toBe(0);
    const section = within(controls).getByRole("region", { name: "Whiteboard AI Assistant" });
    const project = within(controls).getByRole("region", { name: "Soniox Project API" });
    expect(project.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(section).getByLabelText("OpenAI API Key")).toBeTruthy();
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
    render(<App send={send} startTab="settings" />);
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
  render(<App send={send} startTab="settings" />);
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
  render(<App send={demoSend()} startTab="settings" />);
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

test("the standalone navigation opens the board and limits settings to drawing and dictation", async () => {
  render(<App send={demoSend()} />);
  await screen.findByRole("group", { name: "Drawing surface" });
  expect(within(screen.getByRole("navigation")).getAllByRole("link").map(link => link.textContent)).toEqual(["Whiteboard", "Settings"]);
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  expect(screen.getByRole("combobox", { name: "Dictation language" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Zoom Microphone" })).toBeNull();
});
