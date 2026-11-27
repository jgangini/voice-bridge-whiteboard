import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BoardDiagram } from "./BoardDiagram";
import { boardExample } from "./boardExamples";
import { changeObject } from "./boardScene";
import { createBoardObject, iconLayout, itemSize } from "./boardObjects";
import { App } from "./App";
import { defaultBoardAssistModel, defaultBoardReasoningEffort } from "./boardAssistModels";
import { frontend } from "./runtime";

afterEach(cleanup);

test("the old hybrid URL opens an empty board without linking back to the sample", async () => {
  vi.stubEnv("MODE", "arko-ui");
  try {
    const url = new URL("http://127.0.0.1:5183/?scenario=empty&diagram=hybrid#whiteboard");
    const config = await frontend(url);
    expect(config.initialDiagram).toBeUndefined();
    expect(config.demo?.savedSettingsHref).toBe("/#settings");
  } finally {
    vi.unstubAllEnvs();
  }
});

test.each(["empty", "error"])("the %s preview keeps its settings and activity disposable", async scenario => {
  vi.stubEnv("MODE", "arko-ui");
  const preferences = {
    "whiteboard.speech-language": "en",
    "voice-bridge.whiteboard.model": "gpt-6.2-sol",
    "voice-bridge.whiteboard.effort": "high",
    "voice-bridge.whiteboard.history.v1": JSON.stringify([{ at: 1, phrase: "private fixture", outcome: "done", context: "{}" }]),
  };
  const draftKey = "voice-bridge.whiteboard.draft.v1";
  const savedDraft = JSON.stringify({ diagram: boardExample("oci") });
  try {
    sessionStorage.setItem(draftKey, savedDraft);
    for (const [key, value] of Object.entries(preferences)) localStorage.setItem(key, value);
    const config = await frontend(new URL(`http://localhost/?scenario=${scenario}`));
    const { unmount } = render(<App {...config} startTab="settings" />);
    const picker = (name: string) => screen.getByRole<HTMLSelectElement>("combobox", { name });
    expect(picker("Dictation language").value).toBe("es");
    expect(picker("Whiteboard AI model").value).toBe(defaultBoardAssistModel);
    expect(picker("Reasoning effort").value).toBe(defaultBoardReasoningEffort);
    fireEvent.change(picker("Dictation language"), { target: { value: "fr" } });
    fireEvent.change(picker("Whiteboard AI model"), { target: { value: "gpt-6.2-astra" } });
    fireEvent.change(picker("Reasoning effort"), { target: { value: "max" } });
    expect(picker("Reasoning effort").value).toBe("max");
    fireEvent.click(screen.getByRole("link", { name: "Whiteboard" }));
    expect(await screen.findByRole("button", { name: "Activity history" })).toHaveProperty("disabled", true);
    expect(screen.queryByLabelText("Oracle AI Data Platform", { selector: "text" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Square" }));
    fireEvent.keyDown(screen.getByRole("group", { name: "Drawing surface" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    const activity = screen.getByRole("button", { name: "Activity history" });
    expect(activity).toHaveProperty("disabled", false);
    fireEvent.click(activity);
    const dialog = document.querySelector("dialog")!;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
    expect(activity).toHaveProperty("disabled", true);
    unmount();
    expect(sessionStorage.getItem(draftKey)).toBe(savedDraft);
    for (const [key, value] of Object.entries(preferences)) expect(localStorage.getItem(key)).toBe(value);
    render(<App {...config} startTab="settings" />);
    expect(picker("Dictation language").value).toBe("es");
    expect(picker("Whiteboard AI model").value).toBe(defaultBoardAssistModel);
    expect(picker("Reasoning effort").value).toBe(defaultBoardReasoningEffort);
    await screen.findByRole("button", { name: "Add OpenAI API key" });
  } finally {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, "", "/");
    vi.unstubAllEnvs();
  }
});

test.each([
  ["oci", "Oracle AI Data Platform", 2],
  ["aws", "Amazon SQS", 3],
  ["azure", "Azure SQL Database", 3],
  ["gcp", "Looker", 3],
  ["hybrid", "Snowflake", 3],
] as const)("%s renders its saved example with animated connections", (name, label, edges) => {
  const diagram = boardExample(name)!;
  const { getByRole } = render(<BoardDiagram diagram={diagram} draft={[]} />);
  const board = getByRole("img", { name: "Whiteboard drawing" });
  expect(within(board).getByLabelText(label, { selector: "text" })).toBeTruthy();
  expect(board.querySelectorAll('[data-ui="board-arrow"].board-flow')).toHaveLength(edges);
  expect(board.querySelectorAll(".board-flow-packet")).toHaveLength(edges);
  expect(board.querySelectorAll(".board-flow-ripple")).toHaveLength(edges);
  expect(board.querySelectorAll("[data-board-resize]").length).toBeGreaterThan(edges);
});

test.each([
  ["OCI Object Storage crudo", ["Oracle Cloud Infrastructure", "Object Storage"]],
  ["Autonomous Database", ["Autonomous", "Database"]],
] as const)("%s uses a compact icon and two centered lines within its selection bounds", (label, expectedLines) => {
  const diagram = boardExample("oci")!;
  const icon = diagram.objects.find(item => item.kind === "icon" && item.text === "OCI Object Storage crudo")!;
  if (icon.kind !== "icon") throw new Error("Expected Object Storage icon");
  const { getByLabelText } = render(<BoardDiagram diagram={changeObject(diagram, icon.id, { text: label })} draft={[]} />);
  const caption = getByLabelText(label, { selector: "text" });
  const lines = Array.from(caption.querySelectorAll("tspan"));
  expect(lines.map(line => line.textContent)).toEqual(expectedLines);
  expect(caption.parentElement?.querySelector("image")?.getAttribute("width")).toBe("28");
  expect(createBoardObject("icon", "manual", { x: .5, y: .5 })).toMatchObject({ size: 28 });
  expect(Number(caption.getAttribute("font-size"))).toBeCloseTo(9.8);
  expect(caption.getAttribute("text-anchor")).toBe("middle");
  expect(lines.map(line => line.getAttribute("x"))).toEqual(["0", "0"]);
  if (label === "OCI Object Storage crudo") {
    expect(caption.parentElement?.querySelector('[data-ui="board-service-tag"]')?.textContent).toBe("crudo");
  }
  const bounds = itemSize({ ...icon, text: label });
  expect(Number(lines[1].getAttribute("y"))).toBeGreaterThan(Number(lines[0].getAttribute("y")));
  expect(Number(lines[1].getAttribute("y"))).toBeLessThan(bounds.height / 2);
  expect(bounds.height).toBeGreaterThan(itemSize({ ...icon, text: "AIDP" }).height);
});

test("an unknown example does not seed the board", () => {
  expect(boardExample("not-an-example")).toBeUndefined();
  expect(boardExample("toString")).toBeUndefined();
});

test("the hybrid flow renders Debezium as an editable icon between PostgreSQL and Kafka", () => {
  const { getByLabelText } = render(<BoardDiagram diagram={boardExample("hybrid")!} draft={[]} />);
  const connector = getByLabelText("Debezium (conector)", { selector: "text" }).closest('[data-kind="icon"]')!;
  expect(connector.querySelector("image")?.getAttribute("href")).toMatch(/commonhaus-debezium\.svg$/);
  expect(connector.querySelector("[data-board-resize]")).toBeTruthy();
  expect(getByLabelText("PostgreSQL local to Debezium (conector)")).toBeTruthy();
  expect(getByLabelText("Debezium (conector) to Apache Kafka")).toBeTruthy();
});

test("hybrid connection endpoints use the visible icon frame instead of the wider caption", () => {
  const { getByLabelText } = render(<BoardDiagram diagram={boardExample("hybrid")!} draft={[]} />);
  const label = getByLabelText("Debezium (conector)", { selector: "text" });
  const node = label.closest('[data-kind="icon"]')!;
  const image = node.querySelector("image")!;
  const [x, y] = node.getAttribute("transform")!.match(/translate\(([^ ]+) ([^)]+)\)/)!.slice(1).map(Number);
  const width = Number(image.getAttribute("width"));
  const middle = y + Number(image.getAttribute("y")) + width / 2;
  const outgoing = getByLabelText("Debezium (conector) to Apache Kafka");
  const incoming = getByLabelText("PostgreSQL local to Debezium (conector)");
  expect(Number(outgoing.getAttribute("x1"))).toBeCloseTo(x + width / 2 + 7);
  expect(Number(incoming.getAttribute("x2"))).toBeCloseTo(x - width / 2 - 7);
  expect(Number(outgoing.getAttribute("y1"))).toBeCloseTo(middle);
  expect(Number(incoming.getAttribute("y2"))).toBeCloseTo(middle);
});

test.each([365, 870])("moving Kafka below Debezium bends the animated arrow around its caption at x=%i", (x) => {
  const initial = boardExample("hybrid")!;
  const source = initial.objects.find(item => item.kind === "icon" && item.icon === "commonhaus:debezium")!;
  const target = initial.objects.find(item => item.kind === "icon" && item.icon === "skill-icons:kafka")!;
  const movedSource = changeObject(initial, source.id, { center: { x, y: 160 } });
  const moved = changeObject(movedSource, target.id, { center: { x, y: 400 } });
  const { getByLabelText } = render(<BoardDiagram diagram={moved} draft={[]} />);
  const arrow = getByLabelText("Debezium (conector) to Apache Kafka");
  expect(arrow.classList.contains("board-flow")).toBe(true);
  const route = arrow.getAttribute("points")!.split(" ")
    .map(point => point.split(",").map(Number));
  const start = route[0], end = route.at(-1)!;
  if (source.kind !== "icon") throw new Error("Expected Debezium icon");
  const { top, baseline, caption } = iconLayout(source);
  expect(Math.abs(start[0] - x)).toBeGreaterThan(source.size / 2);
  expect(Math.abs(start[1] - (160 + top + source.size / 2))).toBeLessThan(source.size / 2);
  expect(end[1]).toBeGreaterThan(start[1]);
  const captionTop = 160 + baseline - caption!.fontSize;
  const captionBottom = 160 + caption!.height / 2;
  for (const [i, b] of route.slice(1).entries()) {
    const a = route[i];
    expect(a[0] === b[0] || a[1] === b[1]).toBe(true);
    const overlapsY = Math.max(a[1], b[1]) >= captionTop && Math.min(a[1], b[1]) <= captionBottom;
    const overlapsX = Math.max(a[0], b[0]) >= x - caption!.width / 2 && Math.min(a[0], b[0]) <= x + caption!.width / 2;
    expect(overlapsX && overlapsY).toBe(false);
  }
});
