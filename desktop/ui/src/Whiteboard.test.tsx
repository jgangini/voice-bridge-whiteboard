import { legacyServiceDiagram } from "./boardTestFixtures";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App, tabFromHash } from "./App";
import { emptyDiagram } from "./boardScene";
import { BoardDiagram } from "./BoardDiagram";
import { eraserRadius, toPixels } from "./boardGeometry";
import { boardExample } from "./boardExamples";
import { demoSend } from "./bridge.demo";
import { useBoardDrawing } from "./useBoardDrawing";
import { useBoardIconPlacement } from "./useBoardIconPlacement";
import { useBoardAssistant } from "./useBoardAssistant";
import { useBoardHandObjects } from "./useBoardHandObjects";
import { boardItems } from "./boardObjects";
import * as boardSpeech from "./boardSpeech";
import type { BoardAssistInput, BoardAssistResult, Reply, Request } from "./bridge";
import { assistantContext } from "./boardAssistantPlan";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); history.replaceState(null, "", "/"); });

function handObjectFixture() {
  const first = { x: .25, y: .4 }, second = { x: .7, y: .4 };
  const select = vi.fn();
  const initial = { ...emptyDiagram, objects: [
    { id: "first", kind: "icon", center: toPixels(first), text: "AIDP", size: 56, icon: "aidp" },
    { id: "second", kind: "icon", center: toPixels(second), text: "Object Storage", size: 56, icon: "storage" },
  ] } as const;
  const { result } = renderHook(() => {
    const drawing = useBoardDrawing(true, { ...initial, objects: [...initial.objects] });
    const hand = useBoardHandObjects({ enabled: true, items: boardItems(drawing.diagram),
      update: drawing.updateObject, connect: drawing.linkIcons, select });
    return { drawing, hand };
  });
  return { result, first, second, select };
}

test("a pinch near the icon drags it and can be undone without leaving ink", () => {
  const { result, first, select } = handObjectFixture();
  const next = { x: .45, y: .55 };
  act(() => {
    result.current.hand.pinchAt(first);
    result.current.hand.pinchAt(next);
  });
  expect(select).toHaveBeenCalledWith("first");
  expect(result.current.hand.movingIcon?.center).toEqual(toPixels(next));
  expect(result.current.drawing.diagram.objects[0].center).toEqual(toPixels(first));
  act(() => result.current.hand.pinchAt(null));
  expect(result.current.drawing.diagram.objects[0].center).toEqual(toPixels(next));
  expect(result.current.drawing.diagram.ink).toEqual([]);
  act(() => result.current.drawing.undo());
  expect(result.current.drawing.diagram.objects[0].center).toEqual(toPixels(first));
  act(() => {
    result.current.hand.pinchAt({ x: .4, y: .2 });
    result.current.hand.pinchAt({ x: .5, y: .2 });
    result.current.hand.pinchAt(null);
  });
  expect(result.current.drawing.diagram.ink).toHaveLength(0);
});

test("a pinch started on a caption can grab a connected icon after moving past its glyph", () => {
  const { result, first, second, select } = handObjectFixture();
  const contact = { x: second.x + .052, y: second.y + .039 };
  const offset = { x: -.16, y: .17 };
  const confirmed = { x: contact.x + offset.x, y: contact.y + offset.y };
  act(() => result.current.drawing.linkIcons("first", "second"));
  const { diagram: before } = result.current.drawing;
  act(() => result.current.hand.pinchAt(confirmed, contact));
  expect(result.current.hand.movingIcon?.id).toBe("second");
  expect(select).toHaveBeenLastCalledWith("second");
  act(() => result.current.hand.pinchAt(null));
  const { diagram } = result.current.drawing;
  expect(diagram.objects[0].center).toEqual(toPixels(first));
  expect(diagram.objects[1].center.x).toBeCloseTo((second.x + offset.x) * 960);
  expect(diagram.objects[1].center.y).toBeCloseTo((second.y + offset.y) * 540);
  expect(diagram.links).toEqual(before.links);
  act(() => result.current.drawing.undo());
  expect(result.current.drawing.diagram).toEqual(before);
});

test("pointing from one icon to another creates one animated connector", () => {
  const { result, first, second } = handObjectFixture();
  const middle = { x: .48, y: .4 };
  const destinationLabel = { x: second.x + .062, y: second.y + .035 };
  act(() => {
    expect(result.current.hand.pointAt({ x: .13, y: .39 })).toBe(false);
    result.current.hand.pointAt(first);
    result.current.hand.pointAt(middle);
  });
  const { container, rerender } = render(<BoardDiagram diagram={result.current.drawing.diagram} draft={[]}
    linkPreview={result.current.hand.linkPreview} />);
  expect(container.querySelector('[data-ui="board-hand-link-preview"].board-flow')).toBeTruthy();
  act(() => {
    result.current.hand.pointAt(destinationLabel);
    result.current.hand.pointAt(second);
    result.current.hand.pointAt(null);
    result.current.hand.pointAt(first);
    result.current.hand.pointAt(second);
    result.current.hand.pointAt(null);
  });
  expect(result.current.hand.usedLink.current).toBe(true);
  expect(result.current.drawing.diagram.links).toEqual([expect.objectContaining({ from: "first", to: "second" })]);
  const { diagram, memory } = result.current.drawing;
  expect(JSON.parse(assistantContext(diagram, memory)).memory.manualEdits).toEqual([
    { kind: "addedLink", from: "first", to: "second", fromLabel: "AIDP", toLabel: "Object Storage" },
  ]);
  rerender(<BoardDiagram diagram={result.current.drawing.diagram} draft={[]} linkPreview={result.current.hand.linkPreview} />);
  expect(container.querySelector('[data-ui="board-hand-link-preview"]')).toBeNull();
  expect(container.querySelector('[data-ui="board-arrow"].board-flow')).toBeTruthy();
  expect(result.current.drawing.activity.map(entry => entry.text)).toContain("Connected AIDP to Object Storage.");
  const before = container.querySelector('[data-ui="board-arrow"]')?.outerHTML;
  act(() => {
    result.current.hand.pinchAt(first);
    result.current.hand.pinchAt({ x: .32, y: .6 });
    result.current.hand.pinchAt(null);
  });
  rerender(<BoardDiagram diagram={result.current.drawing.diagram} draft={[]} />);
  expect(container.querySelector('[data-ui="board-arrow"]')?.outerHTML).not.toBe(before);
  expect(result.current.drawing.diagram.links).toHaveLength(1);
  act(() => result.current.drawing.undo());
  act(() => result.current.drawing.undo());
  expect(result.current.drawing.diagram.links).toBeUndefined();
  act(() => {
    result.current.hand.pointAt(first);
    result.current.hand.pointAt(middle);
    result.current.hand.pointAt(null);
  });
  expect(result.current.hand.linkPreview).toBeUndefined();
  expect(result.current.drawing.diagram.links).toBeUndefined();
  act(() => expect(result.current.hand.pointAt(middle)).toBe(false));
  expect(result.current.hand.usedLink.current).toBe(false);
});

test("pointing while a target is selected can cross another icon without starting a link", () => {
  const { result, first, second, select } = handObjectFixture();
  act(() => {
    expect(result.current.hand.pointAt(first, false)).toBe(false);
    expect(result.current.hand.pointAt(second, false)).toBe(false);
  });
  expect(select).not.toHaveBeenCalled();
  expect(result.current.hand.linkPreview).toBeUndefined();
  expect(result.current.drawing.diagram.links).toBeUndefined();
});

function stagePointer(target: Element, type: string, clientX: number, clientY: number) {
  return fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY }), {
    pointerId: 1, isPrimary: true,
  }));
}

test("clicking any active tool again restores selection mode", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  const group = await screen.findByRole("group", { name: "Tools" });
  const buttons = within(group).getAllByRole("button");
  const active = () => buttons.filter(button => button.getAttribute("aria-pressed") === "true");
  fireEvent.click(within(group).getByRole("button", { name: "Draw" }));
  expect(active()).toEqual([]);
  for (const button of buttons) {
    fireEvent.click(button);
    expect(active()).toEqual([button]);
    fireEvent.click(button);
    expect(active()).toEqual([]);
  }
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  expect(stage.getAttribute("data-drawing-tool")).toBe("false");
  expect(document.activeElement).toBe(stage);
});

test("clicking with Icon marks a position without adding a cube to the diagram", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("button", { name: "Icon" }));
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  expect(within(stage).queryByText("Place icon")).toBeNull();
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  const marker = () => stage.querySelector('[data-ui="board-icon-cursor"]');
  stagePointer(stage, "pointermove", 240, 180);
  expect(marker()?.classList.contains("board-tool-cursor")).toBe(true);
  expect(marker()?.getAttribute("x")).toBe("221");
  expect(marker()?.getAttribute("y")).toBe("161");
  expect(within(stage).queryByRole("form", { name: "Insert icon" })).toBeNull();
  stagePointer(stage, "pointerdown", 240, 180);
  expect(stage.querySelector('[data-kind="icon"]')).toBeNull();
  expect(stage.querySelector('[data-ui="board-icon-loading"]')).toBeNull();
  expect(within(stage).queryByRole("form")).toBeNull();
  expect(marker()).toBeNull();
  expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty("disabled", true);
});

function assistantFixture(respond: (request: BoardAssistInput) => Promise<BoardAssistResult>, onSignal?: (signal?: AbortSignal) => void) {
  const demo = demoSend();
  return async <R extends Request>(request: R, signal?: AbortSignal): Promise<Reply<R["action"]>> => {
    if (request.action === "openai_key") return "sk-fixture-••••" as Reply<R["action"]>;
    if (request.action === "assist_board") {
      onSignal?.(signal);
      return await respond(request) as Reply<R["action"]>;
    }
    return demo(request);
  };
}

test("dictating an icon inside a region uses the diagram assistant and undo restores the previous board", async () => {
  let onFinal!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    onFinal = callback;
    return { listening: false, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const lakehouse = "Autonomous AI Lakehouse";
  const phrase = `Agrega un icono de ${lakehouse} dentro de la región de Chicago con AIDP y Object Storage.`;
  const plan = { icon: null, nodes: [{ label: lakehouse, icon: null }], edges: [],
    groups: [{ label: "Región de Chicago", members: ["AIDP", "Object Storage", lakehouse] }] };
  const respond = vi.fn(async (_request: BoardAssistInput) => plan);
  const existing = { ...legacyServiceDiagram, arrow: null };
  render(<App send={assistantFixture(respond)} demo startTab="settings" initialDiagram={existing} />);
  fireEvent.change(await screen.findByRole("combobox", { name: "Whiteboard AI model" }), { target: { value: "gpt-6.1-terra" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Reasoning effort" }), { target: { value: "medium" } });
  localStorage.removeItem("voice-bridge.whiteboard.model");
  localStorage.removeItem("voice-bridge.whiteboard.effort");
  fireEvent.click(screen.getByRole("link", { name: "Whiteboard" }));
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  fireEvent.click(screen.getByRole("button", { name: "Hide diagram" }));
  act(() => onFinal(phrase));
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  await waitFor(() => expect(stage.querySelector('text[aria-label="Región de Chicago"]')).toBeTruthy(), { timeout: 1600 });
  expect(within(stage).queryByRole("img", { name: "Whiteboard drawing" })).toBeNull();
  expect(screen.getByRole("switch", { name: "AI Assistant" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
  const drawing = within(stage).getByRole("img", { name: "Whiteboard drawing" });
  expect(respond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    mode: "diagram", text: phrase, model: "gpt-6.1-terra", effort: "medium", icons: expect.arrayContaining(["oci:data-lakehouse"]),
  }));
  expect(drawing.querySelectorAll('[data-ui="board-arrow"]')).toHaveLength(0);
  expect(within(drawing).getByLabelText(lakehouse, { selector: "image" }).getAttribute("href")).toContain("oci-data-lakehouse-");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(within(drawing).queryByLabelText("Región de Chicago")).toBeNull();
  expect(drawing.querySelectorAll("[data-service]")).toHaveLength(2);
});

test("an uncertain cloud location omits only the region and still draws the confirmed flow", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async (_request: BoardAssistInput) => ({
    icon: null,
    nodes: [{ label: "Intake", icon: null }, { label: "Processor", icon: null }],
    edges: [{ from: "Intake", to: "Processor" }],
    groups: [{ label: "Región de Ashburn", members: ["Intake", "Processor"] }],
  }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  act(() => final("Intake envía pedidos a Processor dentro de la región de Anschburg."));
  const drawing = screen.getByRole("img", { name: "Whiteboard drawing" });
  await waitFor(() => expect(drawing.querySelector('[data-ui="board-arrow"]')?.getAttribute("aria-label")).toBe("Intake to Processor"));
  expect(drawing.querySelector('[data-ui="board-group"]')).toBeNull();
  expect(respond).toHaveBeenCalledOnce();
});

test("dictation starts at the center after incidental pointer movement near the bottom", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  render(<App send={assistantFixture(async () => ({ icon: null, nodes: [], edges: [] }))} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  stagePointer(stage, "pointermove", 299, 507);
  act(() => final("Agrega un servicio de Oracle AI Data Platform."));
  const caption = await within(stage).findByLabelText("Oracle AI Data Platform", { selector: "text" });
  expect(caption.closest("[data-board-object]")?.getAttribute("transform")).toBe("translate(480 270) rotate(0)");
});

test("the local service list logs an unconfirmed region while retaining recognized nodes", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  act(() => final("Agrega OCI Functions en la región de Marabunta."));
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  expect(stage.querySelector('[data-kind="icon"] text')?.getAttribute("aria-label")).toBe("OCI Functions");
  expect(stage.querySelector('[data-kind="group"]')).toBeNull();
  expect(screen.getByRole("log", { name: "Board activity" }).textContent).toContain("Cloud location unclear.");
  expect(respond).not.toHaveBeenCalled();
});

test("recorded dictation groups both OCI services and resolves the file event flow without a placeholder", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  vi.useFakeTimers();
  try {
    const drawing = screen.getByRole("img", { name: "Whiteboard drawing" });
    const say = async (text: string) => { await act(async () => final(text)); };
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await say("Agrega AIDP y OCI Object Storage.");
    await say("Que ambos servicios estén en la región de Anschburg.");
    await advance(750);
    expect(within(drawing).getByLabelText("Región de Ashburn (us-ashburn-1)", { selector: "text" })).toBeTruthy();

    await say("Este Document Understanding va a estar conectado a un Object Storage que.");
    await advance(4000);
    await say("Cuando llegue un archivo al Object Storage, va a haber un servicio.");
    await advance(3000);
    expect(drawing.querySelectorAll('[data-kind="icon"]')).toHaveLength(2);
    await say("Llamado OCI Events, que.");
    await say("Llegue al Object Storage un archivo, se desencadene.");
    await say("Pero es otro Object Storage. El Object Storage anterior era para AIDP; este es otro Object Storage para los archivos.");
    await say("Faltó agregar OCI Function.");
    expect([...drawing.querySelectorAll('[data-ui="board-arrow"]')].map(arrow => arrow.getAttribute("aria-label"))).toEqual([
      "OCI Object Storage para archivos to OCI Events", "OCI Events to OCI Functions",
    ]);
    expect(drawing.querySelectorAll('[data-kind="icon"]')).toHaveLength(5);
    await say("Cuando llegue un archivo al Object Storage, va a haber un servicio.");
    await advance(4600);
    expect(respond).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("a repeated bare service name cannot place a duplicate icon", () => {
  const { result } = renderHook(() => useBoardDrawing(true));
  act(() => result.current.applyAssistant({ icon: null, nodes: [{ label: "OCI Document Understanding", icon: null }], edges: [] }));
  act(() => result.current.insertSpokenIcon({ x: .75, y: .65 }, "oci:document-understanding", false, "OCI Document Understanding."));
  expect(result.current.diagram.objects).toHaveLength(1);
});

test("voice spelling recovery uses the active cloud, preserves icon identity and reuses existing nodes", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  const drawing = screen.getByRole("img", { name: "Whiteboard drawing" });
  const say = async (text: string) => { await act(async () => final(text)); };
  await say("Agrega OCI Object Storage y Azure Event Hubs.");
  await say("Agrega Functons.");
  expect(drawing.querySelectorAll('[data-kind="icon"]')).toHaveLength(2);
  await say("Conecta OCI Object Storage con Functons.");
  await say("Agrega OCI Document Understandding.");
  await say("Agrega Document Understanding.");
  await say("Conecta OCI Object Storage con Document Understandding.");
  expect(drawing.querySelectorAll('[data-kind="icon"]')).toHaveLength(4);
  expect(within(drawing).getByLabelText("OCI Document Understanding", { selector: "image" }).getAttribute("href"))
    .toContain("oci-document-understanding-");
  expect(within(drawing).getByLabelText("OCI Functions", { selector: "image" }).getAttribute("href"))
    .toContain("oci-functions-");
  expect([...drawing.querySelectorAll('[data-ui="board-arrow"]')].map(arrow => arrow.getAttribute("aria-label"))).toEqual([
    "Oracle Cloud Infrastructure Object Storage to OCI Functions",
    "Oracle Cloud Infrastructure Object Storage to OCI Document Understanding",
  ]);
  expect(respond).not.toHaveBeenCalled();
});

test("spoken move and delete edit the selected service, preserve undo, and update assistant memory", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async (_request: BoardAssistInput) => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" initialDiagram={legacyServiceDiagram} />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  fireEvent.keyDown(stage, { key: "ArrowRight" });
  const selected = stage.querySelector('[data-kind="service"][data-selected]')!;
  const original = selected.getAttribute("transform");
  const label = selected.querySelector("text")!.textContent!;
  stagePointer(stage, "pointermove", 500, 260);
  act(() => final("Mover aquí este componente."));
  expect(selected.getAttribute("transform")).not.toBe(original);
  expect(stage.querySelectorAll('[data-kind="connection"]')).toHaveLength(1);
  act(() => final("Elimínalo."));
  expect(stage.querySelectorAll('[data-kind="service"]')).toHaveLength(1);
  expect(stage.querySelector('[data-kind="connection"]')).toBeNull();
  expect(respond).not.toHaveBeenCalled();
  act(() => final("Conecta los elementos anteriores."));
  await waitFor(() => expect(respond).toHaveBeenCalledTimes(1));
  expect(JSON.parse(respond.mock.calls[0][0].context).memory.manualEdits)
    .toContainEqual(expect.objectContaining({ kind: "removedNode", label }));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(stage.querySelectorAll('[data-kind="service"]')).toHaveLength(2);
  expect(stage.querySelectorAll('[data-kind="connection"]')).toHaveLength(1);
});

test("dictated catalog lists add every requested service to the named existing region", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const region = "Región de Anschutz";
  const initialDiagram = { ...emptyDiagram, objects: [
    { id: "lake", kind: "icon" as const, icon: "oci:data-lakehouse" as const, text: "Autonomous AI Lakehouse", center: { x: 144, y: 189 }, size: 28 },
    { id: "store", kind: "icon" as const, icon: "oci:object-storage" as const, text: "Oracle Cloud Infrastructure Object Storage", center: { x: 364.8, y: 189 }, size: 28 },
    { id: "platform", kind: "icon" as const, icon: "oci:ai-data-platform" as const, text: "Oracle AI Data Platform", center: { x: 764.87, y: 201.19 }, size: 28 },
    { id: "document", kind: "icon" as const, icon: "oci:document-understanding" as const,
      text: "OCI Document Understanding", center: { x: 144, y: 351 }, size: 28 },
  ], groups: [{ id: "chicago", label: "Región de Chicago", members: ["lake", "platform", "store"] },
    { id: "region", label: region, members: ["document"] }] };
  const respond = vi.fn(async (_request: BoardAssistInput) => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" initialDiagram={initialDiagram} />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  const drawing = within(screen.getByRole("img", { name: "Whiteboard drawing" }));
  act(() => final("Agrega los servicios de OCI Functions y OCI Events en la región de Anschutz."));
  await waitFor(() => expect(drawing.queryByLabelText("OCI Events", { selector: "text" })).toBeTruthy());
  expect(drawing.getByLabelText("OCI Functions", { selector: "text" })).toBeTruthy();
  expect(respond).not.toHaveBeenCalled();
  expect(screen.getByRole("img", { name: "Whiteboard drawing" }).querySelectorAll('[data-ui="board-arrow"]')).toHaveLength(0);
  act(() => final("Conecta ambos en el orden que los agregué."));
  await waitFor(() => expect(respond).toHaveBeenCalledOnce());
  const context = JSON.parse(respond.mock.calls[0][0].context);
  expect(context.memory.lastAdded).toEqual(["OCI Functions", "OCI Events"]);
  expect(context.groups).toContainEqual({ label: region, members: ["OCI Document Understanding", "OCI Functions", "OCI Events"] });
});

test("a service-only transcript completes a paused add list but cannot start one", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  const drawing = screen.getByRole("img", { name: "Whiteboard drawing" });
  vi.useFakeTimers();
  try {
    act(() => final("Functions y Events."));
    expect(drawing.querySelectorAll('[data-kind="icon"]')).toHaveLength(0);
    act(() => {
      final("Agrega OCI Document Understanding y.");
      vi.advanceTimersByTime(1500);
      final("Functions y Events.");
    });
    expect([...drawing.querySelectorAll('[data-kind="icon"] text')].map(node => node.getAttribute("aria-label")))
      .toEqual(["OCI Document Understanding", "OCI Functions", "OCI Events"]);
    expect(respond).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

test("a cross-cloud voice plan resolves official names and keeps a service without artwork in the flow", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  const drawing = screen.getByRole("img", { name: "Whiteboard drawing" });
  const spark = "Managed Service for Apache Spark";
  act(() => final(`Agrega AIDP, S3, Azure Event Hubs y ${spark}.`));
  const icons = () => [...drawing.querySelectorAll('[data-kind="icon"] text')].map(node => node.getAttribute("aria-label"));
  expect(icons()).toEqual(["Oracle AI Data Platform", "Amazon S3", "Azure Event Hubs", spark]);
  expect(drawing.querySelectorAll('[data-ui="board-arrow"]')).toHaveLength(0);
  act(() => final(`Conecta Amazon S3 con ${spark}.`));
  expect(drawing.querySelector('[data-ui="board-arrow"]')?.getAttribute("aria-label")).toBe(`Amazon S3 to ${spark}`);
  expect(icons()).toHaveLength(4);
  expect(respond).not.toHaveBeenCalled();
});

test("an explicit contextual icon edit uses an allowlisted result from OpenAI", async () => {
  const respond = vi.fn(async () => ({ icon: "lucide:hard-drive", nodes: [], edges: [] }));
  const initialDiagram = { ...emptyDiagram, objects: [{ kind: "icon" as const, id: "legacy-cube",
    center: { x: 480, y: 270 }, icon: "lucide:box" as const, size: 28 }] };
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" initialDiagram={initialDiagram} />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  fireEvent.keyDown(stage, { key: "ArrowRight" });
  expect(respond).not.toHaveBeenCalled();
  expect(within(stage).queryByRole("form")).toBeNull();
  fireEvent.keyDown(stage, { key: "Enter" });
  const editor = within(stage).getByRole("form", { name: "Object properties" });
  const input = within(editor).getByLabelText("Icon type");
  const text = "Un lugar para guardar copias de archivos";
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(editor);
  await waitFor(() => expect(stage.querySelector('[data-kind="icon"] image')?.getAttribute("href")).toContain("lucide-hard-drive-"));
  expect(respond).toHaveBeenCalledOnce();
  expect(respond).toHaveBeenCalledWith({
    action: "assist_board", run_id: expect.any(String), mode: "icon", text, context: "", model: "gpt-5-mini", effort: "low", icons: expect.arrayContaining(["lucide:hard-drive"]),
  });
});

test("the editor respects the assistant switch and keeps local icon edits available", async () => {
  let complete!: (result: BoardAssistResult) => void;
  const respond = vi.fn(() => new Promise<BoardAssistResult>(resolve => { complete = resolve; }));
  const initialDiagram = { ...emptyDiagram, objects: [{ kind: "icon" as const, id: "legacy",
    center: { x: 480, y: 270 }, icon: "lucide:box" as const, size: 28 }] };
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" initialDiagram={initialDiagram} />);
  const toggle = await screen.findByRole("switch", { name: "AI Assistant" });
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  fireEvent.keyDown(stage, { key: "ArrowRight" });
  fireEvent.keyDown(stage, { key: "Enter" });
  const editor = within(stage).getByRole("form", { name: "Object properties" });
  const input = within(editor).getByLabelText("Icon type");
  fireEvent.change(input, { target: { value: "Un lugar para guardar copias de archivos" } });
  fireEvent.submit(editor);
  expect(respond).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  fireEvent.submit(editor);
  expect(respond).toHaveBeenCalledOnce();
  fireEvent.click(toggle);
  await act(async () => complete({ icon: "lucide:hard-drive", nodes: [], edges: [] }));
  expect(within(editor).getByRole("button", { name: "Apply changes" })).toHaveProperty("disabled", false);
  expect(stage.querySelector('[data-ui="board-icon-box"]')).toBeTruthy();
  fireEvent.change(input, { target: { value: "Object Storage" } });
  fireEvent.change(within(editor).getByLabelText("Text content"), { target: { value: "Copias" } });
  fireEvent.submit(editor);
  const drawing = within(stage).getByRole("img", { name: "Whiteboard drawing" });
  expect(within(drawing).getByText("Copias")).toBeTruthy();
  fireEvent.keyDown(stage, { key: "Enter" });
  const reopened = within(stage).getByRole("form", { name: "Object properties" });
  fireEvent.change(within(reopened).getByLabelText("Text content"), { target: { value: "" } });
  fireEvent.submit(reopened);
  expect(within(drawing).queryByText("Copias")).toBeNull();
  expect(respond).toHaveBeenCalledOnce();
});

test("a new assistant session can finish while a previous request is still pending", async () => {
  const replies: ((plan: BoardAssistResult) => void)[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const respond = vi.fn(() => new Promise<BoardAssistResult>(resolve => { replies.push(resolve); }));
  const apply = vi.fn();
  vi.useFakeTimers();
  try {
    const { result } = renderHook(() => useBoardAssistant({ active: true, configured: true,
      send: assistantFixture(respond, signal => signals.push(signal)), diagram: emptyDiagram, apply, completeIcon: vi.fn() }));
    act(() => result.current.setOptedIn(true));
    act(() => {
      result.current.enqueue("Old request");
      vi.advanceTimersByTime(700);
    });
    act(() => result.current.setOptedIn(false));
    expect(signals[0]?.aborted).toBe(true);
    act(() => result.current.setOptedIn(true));
    act(() => {
      result.current.enqueue("New request");
      vi.advanceTimersByTime(700);
    });
    expect(respond).toHaveBeenCalledTimes(2);
    expect(signals[1]?.aborted).toBe(false);
    const oldPlan = { icon: null, nodes: [], edges: [] };
    const newPlan = { ...oldPlan, nodes: [{ label: "New request", icon: null }] };
    await act(async () => replies[0](oldPlan));
    expect(apply).not.toHaveBeenCalled();
    expect(result.current.designingDiagram).toBe(true);
    await act(async () => replies[1](newPlan));
    expect(apply).toHaveBeenCalledExactlyOnceWith(newPlan, undefined, "New request");
    expect(result.current.designingDiagram).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("a dependent command waits for the previous live diagram commit and connects the existing object", async () => {
  const replies: ((plan: BoardAssistResult) => void)[] = [];
  const respond = vi.fn((_request: BoardAssistInput) => new Promise<BoardAssistResult>(resolve => { replies.push(resolve); }));
  const send = assistantFixture(respond);
  vi.useFakeTimers();
  try {
    const { result } = renderHook(() => {
      const drawing = useBoardDrawing(true);
      const assistant = useBoardAssistant({ active: true, configured: true, send,
        diagram: drawing.diagram, apply: drawing.applyAssistant, completeIcon: vi.fn() });
      return { drawing, assistant };
    });
    act(() => result.current.assistant.setOptedIn(true));
    act(() => {
      result.current.assistant.enqueue("Create an intake service");
      result.current.assistant.enqueue("Connect the service I just added to the billing database");
    });
    expect(respond).toHaveBeenCalledOnce();
    const first = { icon: null, nodes: [{ label: "Intake", icon: null }], edges: [] };
    const second = { icon: null, nodes: [{ label: "Billing", icon: null }], edges: [{ from: "Intake", to: "Billing" }] };
    await act(async () => replies[0](first));
    expect(respond).toHaveBeenCalledTimes(2);
    expect(JSON.parse(respond.mock.calls[1][0].context).nodes).toEqual(["Intake"]);
    await act(async () => replies[1](second));
    const [intake, billing] = result.current.drawing.diagram.objects;
    expect(result.current.drawing.diagram.links).toEqual([{ id: expect.any(String), from: intake.id, to: billing.id }]);
    expect(result.current.assistant.designingDiagram).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("a diagram reply cannot recreate a component removed while it was planning", async () => {
  let finish!: (plan: BoardAssistResult) => void;
  const respond = vi.fn(() => new Promise<BoardAssistResult>(resolve => { finish = resolve; }));
  const send = assistantFixture(respond);
  const { result } = renderHook(() => {
    const drawing = useBoardDrawing(true);
    const assistant = useBoardAssistant({ active: true, configured: true, send,
      diagram: drawing.diagram, apply: drawing.applyAssistant, completeIcon: vi.fn() });
    return { drawing, assistant };
  });
  const intake = { label: "Intake", icon: null };
  act(() => {
    result.current.drawing.applyAssistant({ icon: null, nodes: [intake], edges: [] });
    result.current.assistant.setOptedIn(true);
  });
  act(() => result.current.assistant.enqueue("Connect Intake to Billing"));
  act(() => result.current.drawing.removeObject(result.current.drawing.diagram.objects[0].id));
  await act(async () => finish({ icon: null, nodes: [intake, { label: "Billing", icon: null }], edges: [{ from: "Intake", to: "Billing" }] }));
  expect(result.current.drawing.diagram.objects).toEqual([]);
  expect(result.current.assistant.error).toContain("diagram changed");
});

test("a single service from the catalog is available to an immediate voice follow-up", async () => {
  let final!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async (_request: BoardAssistInput) => ({ icon: null,
    nodes: [{ label: "AWS Lambda", icon: null }], edges: [{ from: "Amazon SQS", to: "AWS Lambda" }] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  await act(async () => {
    final("Agrega Amazon SQS.");
    final("Conéctala con AWS Lambda para que la función lea de esa cola.");
  });
  expect(respond).toHaveBeenCalledOnce();
  expect(JSON.parse(respond.mock.calls[0][0].context).nodes).toEqual(["Amazon SQS"]);
  const drawing = screen.getByRole("img", { name: "Whiteboard drawing" });
  expect(drawing.querySelector('[data-ui="board-arrow"]')?.getAttribute("aria-label")).toBe("Amazon SQS to AWS Lambda");
});

test("the next dictation session can group the two objects created before Stop", async () => {
  let final!: (text: string) => void;
  const start = vi.fn(), stop = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => new Promise(() => {}) } });
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: false, starting: false, start, stop, error: "" };
  });
  const respond = vi.fn(async ({ context }: BoardAssistInput) => ({ icon: null, nodes: [], edges: [],
    groups: [{ label: "Región de Virginia", members: JSON.parse(context).memory.lastAdded }],
  }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  const toggle = await screen.findByRole("switch", { name: "AI Assistant" });
  const play = () => fireEvent.click(screen.getByRole("button", { name: "Start camera" }));
  play();
  fireEvent.click(toggle);
  act(() => final("Agrega Amazon SQS y AWS Lambda."));
  fireEvent.click(screen.getByRole("button", { name: "Stop camera" }));
  play();
  fireEvent.click(toggle);
  act(() => final("Pon ambos dentro de la región de Virginia."));
  fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
  await waitFor(() => expect(screen.getByLabelText("Región de Virginia")).toBeTruthy(), { timeout: 1600 });
  expect(start).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledOnce();
  expect(respond).toHaveBeenCalledOnce();
  const memory = JSON.parse(respond.mock.calls[0][0].context).memory;
  expect(memory.lastAdded).toEqual(["Amazon SQS", "AWS Lambda"]);
  expect(memory.turns).toEqual([{ text: "Agrega Amazon SQS y AWS Lambda.", labels: ["Amazon SQS", "AWS Lambda"] }]);
});

test("the next camera session grounds dictation in a manually reversed link and a removed node", async () => {
  let final!: (text: string) => void;
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => new Promise(() => {}) } });
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    final = callback;
    return { listening: false, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async (_request: BoardAssistInput) => ({ icon: null, nodes: [], edges: [] }));
  const initialDiagram = { ...legacyServiceDiagram, objects: [{
    id: "retired", kind: "icon", center: toPixels({ x: .5, y: .8 }), size: 48, icon: "database", text: "Legacy DB",
  }] } satisfies typeof emptyDiagram;
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" initialDiagram={initialDiagram} />);
  const toggle = await screen.findByRole("switch", { name: "AI Assistant" });
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  fireEvent.click(screen.getByRole("button", { name: "Start camera" }));
  fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
  fireEvent.keyDown(stage, { key: "ArrowLeft" });
  fireEvent.keyDown(stage, { key: "Enter" });
  fireEvent.click(screen.getByRole("button", { name: "Reverse direction" }));
  fireEvent.keyDown(stage, { key: "ArrowRight" });
  expect(stage.querySelector('[data-board-object="retired"][data-selected]')).toBeTruthy();
  fireEvent.keyDown(stage, { key: "Delete" });
  fireEvent.click(screen.getByRole("button", { name: "Stop camera" }));
  fireEvent.click(screen.getByRole("button", { name: "Start camera" }));
  fireEvent.click(toggle);
  act(() => final("Extiende el flujo visible hacia otro servicio."));

  await waitFor(() => expect(respond).toHaveBeenCalledOnce(), { timeout: 1600 });
  const context = JSON.parse(respond.mock.calls[0][0].context);
  expect(context.nodes.sort()).toEqual(["AIDP", "Object Storage"]);
  expect(context.edges).toEqual([{ from: "Object Storage", to: "AIDP" }]);
  const [x, y, width, height] = context.layout.AIDP;
  expect(Math.abs(x + width / 2 - legacyServiceDiagram.cards[0].at.x)).toBeLessThan(.001);
  expect(Math.abs(y + height / 2 - legacyServiceDiagram.cards[0].at.y)).toBeLessThan(.001);
  expect(context.memory.manualEdits).toEqual([
    { kind: "removedLink", from: "service-aidp", to: "service-storage", fromLabel: "AIDP", toLabel: "Object Storage" },
    { kind: "addedLink", from: "service-storage", to: "service-aidp", fromLabel: "Object Storage", toLabel: "AIDP" },
    { kind: "removedNode", id: "retired", label: "Legacy DB" },
  ]);
});

test("accepted design turns resolve the source and destination by object ID across edits", () => {
  const board = renderHook(() => useBoardDrawing(true)).result;
  const separate = renderHook(() => useBoardDrawing(true)).result;
  const context = () => JSON.parse(assistantContext(board.current.diagram, board.current.memory));
  const edge = { from: "Emitter", to: "Inbox" };
  const nodes = [edge.from, edge.to].map(label => ({ label, icon: null }));
  const plan = { icon: null, nodes, edges: [edge] };
  const phrase = "The emitter sends its records to the inbox.";
  act(() => board.current.applyAssistant(plan, undefined, phrase));
  expect(context().memory.turns).toEqual([{ text: phrase, labels: [edge.from, edge.to], edges: [edge] }]);
  expect(separate.current.memory).toBeUndefined();
  const { id } = board.current.diagram.objects[1];
  act(() => board.current.updateObject(id, { text: "Queue" }));
  expect(context().memory.turns[0]).toEqual({ text: phrase, labels: ["Emitter", "Queue"], edges: [{ from: "Emitter", to: "Queue" }] });
  const link = board.current.diagram.links![0];
  act(() => board.current.removeObject(link.id));
  expect(context().edges).toEqual([]);
  expect(context().memory.turns).toBeUndefined();
  expect(context().memory.manualEdits).toEqual([
    { kind: "removedLink", from: link.from, to: link.to, fromLabel: "Emitter", toLabel: "Queue" },
  ]);
  act(() => board.current.undo());
  expect(context().memory.manualEdits).toBeUndefined();
  act(() => board.current.removeObject(id));
  expect(context().memory.turns).toBeUndefined();
  act(() => board.current.undo());
  expect(context().memory.turns[0].labels).toEqual(["Emitter", "Queue"]);
  act(() => board.current.clearBoard());
  expect(context().memory.turns).toBeUndefined();
  act(() => board.current.undo());
  expect(context().memory.turns[0].labels).toEqual(["Emitter", "Queue"]);
});

test("grounded repeats update conversation without adding undo steps or retaining unrelated speech", () => {
  const board = renderHook(() => useBoardDrawing(true, legacyServiceDiagram)).result;
  const node = { icon: null, nodes: [{ label: "AIDP", icon: null }], edges: [] };
  const empty = { icon: null, nodes: [], edges: [] };
  act(() => {
    for (let i = 0; i < 4; i++) board.current.applyAssistant(node, undefined, `Turn ${i} ${"😀".repeat(180)}`);
    board.current.applyAssistant(empty, undefined, "Private conversation");
    board.current.applyAssistant({ ...empty, edges: [{ from: "AIDP", to: "Missing" }] }, undefined, "Unresolved command");
  });
  const context = assistantContext(board.current.diagram, board.current.memory);
  expect(context.length).toBeLessThanOrEqual(1200);
  expect(context).not.toContain("Private conversation");
  expect(context).not.toContain("Unresolved command");
  expect(board.current.canUndo).toBe(false);
  const turns = board.current.memory?.turns ?? [];
  expect(turns.map(turn => turn.text.slice(0, 6))).toEqual(["Turn 1", "Turn 2", "Turn 3"]);
  expect(turns.every(turn => [...turn.text].length === 160)).toBe(true);
  expect(JSON.parse(context).memory.turns.at(-1)).toMatchObject({ text: turns[2].text, labels: ["AIDP"] });
});

test("board memory follows renames, deletes, clear and undo in the drawing history", () => {
  const { result } = renderHook(() => useBoardDrawing(true));
  const recall = () => JSON.parse(assistantContext(result.current.diagram, result.current.memory)).memory;
  act(() => result.current.applyAssistant({ icon: null, edges: [], nodes: [
    { label: "Receiver", icon: null }, { label: "Archive", icon: null },
  ] }));
  const [receiver] = result.current.diagram.objects;
  expect(recall()).toEqual({ lastAdded: ["Receiver", "Archive"], lastEdited: [] });
  act(() => result.current.updateObject(receiver.id, { text: "Orders" }));
  expect(recall()).toEqual({ lastAdded: ["Orders", "Archive"], lastEdited: ["Orders"] });
  act(() => result.current.removeObject(receiver.id));
  const afterDelete = { lastAdded: ["Archive"], lastEdited: [],
    manualEdits: [{ kind: "removedNode", id: receiver.id, label: "Orders" }] };
  expect(recall()).toEqual(afterDelete);
  act(() => result.current.clearBoard());
  expect(recall()).toEqual({ lastAdded: [], lastEdited: [] });
  act(() => result.current.undo());
  expect(recall()).toEqual(afterDelete);
  act(() => result.current.undo());
  expect(recall()).toEqual({ lastAdded: ["Orders", "Archive"], lastEdited: ["Orders"] });
  act(() => result.current.undo());
  expect(recall()).toEqual({ lastAdded: ["Receiver", "Archive"], lastEdited: [] });
  act(() => result.current.clearBoard());
  expect(recall()).toEqual({ lastAdded: [], lastEdited: [] });
  act(() => result.current.undo());
  expect(recall()).toEqual({ lastAdded: ["Receiver", "Archive"], lastEdited: [] });
});

test.each([true, false])("finalized voice commands add services while the eye keeps the drawing hidden (assistant on: %s)", async enabled => {
  let onFinal!: (text: string) => void;
  let onCaption: Parameters<typeof boardSpeech.useBoardSpeech>[2];
  const text = "Agregar AIDP y Amazon SQS.";
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => new Promise(() => {}) } });
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation((callback, _language, showCaption) => {
    onFinal = callback;
    onCaption = showCaption;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  const toggle = await screen.findByRole("switch", { name: "AI Assistant" });
  fireEvent.click(screen.getByRole("button", { name: "Start camera" }));
  if (enabled) fireEvent.click(toggle);
  const stage = within(screen.getByRole("group", { name: "Drawing surface" }));
  const drawing = () => stage.getByRole("img", { name: "Whiteboard drawing" });
  expect(screen.getByRole("button", { name: "Show diagram" })).toHaveProperty("disabled", false);
  act(() => onFinal("AIDP."));
  act(() => onCaption?.({ text, final: false }));
  expect(stage.queryByRole("region", { name: "Live captions" })?.textContent).toBe(
    enabled ? "Agregar Oracle AI Data Platform y Amazon SQS." : undefined);
  expect(stage.queryByRole("img", { name: "Whiteboard drawing" })).toBeNull();
  act(() => onFinal(text));
  expect(stage.queryByRole("img", { name: "Whiteboard drawing" })).toBeNull();
  expect(toggle.getAttribute("aria-checked")).toBe(String(enabled));
  fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
  expect(toggle.getAttribute("aria-checked")).toBe(String(enabled));
  expect(drawing().querySelectorAll('[data-kind="icon"]')).toHaveLength(2);
  expect(drawing().querySelector('[data-ui="board-arrow"]')).toBeNull();
  const activity = stage.getByRole("log").textContent;
  expect(activity).toContain("Found: Oracle AI Data Platform, Amazon SQS.");
  expect(activity).toContain("Added: Oracle AI Data Platform, Amazon SQS.");
  expect(activity).toContain("Arranged diagram.");
  expect(respond).not.toHaveBeenCalled();
});

test("captions expire after silence and the assistant switch clears and resumes them", async () => {
  let caption: Parameters<typeof boardSpeech.useBoardSpeech>[2];
  const start = vi.fn(), stop = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => new Promise(() => {}) } });
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation((_final, _language, showCaption) => {
    caption = showCaption;
    return { listening: true, starting: false, start, stop, error: "" };
  });
  render(<App send={assistantFixture(vi.fn())} demo startTab="whiteboard" />);
  const toggle = await screen.findByRole("switch", { name: "AI Assistant" });
  fireEvent.click(screen.getByRole("button", { name: "Start camera" }));
  expect(caption).toBeUndefined();
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  expect(start).toHaveBeenCalledOnce();
  const region = () => screen.queryByRole("region", { name: "Live captions" });
  vi.useFakeTimers();
  try {
    act(() => caption!({ text: "Primera frase", final: false }));
    act(() => vi.advanceTimersByTime(4000));
    expect(region()?.textContent).toBe("Primera frase");
    act(() => caption!({ text: "Segunda frase", final: true }));
    act(() => vi.advanceTimersByTime(4999));
    expect(region()?.textContent).toBe("Segunda frase");
    act(() => vi.advanceTimersByTime(1));
    expect(region()).toBeNull();
    expect(screen.getByText("Listening")).toBeTruthy();
    act(() => caption!({ text: "Segunda frase", final: true }));
    expect(region()?.textContent).toBe("Segunda frase");
    fireEvent.click(toggle);
    expect(region()).toBeNull();
    expect(caption).toBeUndefined();
    expect(stop).toHaveBeenCalledOnce();
    expect(screen.queryByText("Listening")).toBeNull();
    expect(screen.getByRole("button", { name: "Stop camera" })).toBeTruthy();
    fireEvent.click(toggle);
    expect(start).toHaveBeenCalledTimes(2);
    expect(region()).toBeNull();
    act(() => caption!({ text: "Una frase nueva", final: true }));
    expect(region()?.textContent).toBe("Una frase nueva");
  } finally {
    vi.useRealTimers();
  }
});

test("a valid empty plan reports that the diagram did not change", async () => {
  let onFinal!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    onFinal = callback;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  act(() => onFinal("Dibuja el componente para analizar facturas."));
  const log = screen.getByRole("log", { name: "Board activity" });
  await waitFor(() => expect(log.textContent).toContain("No diagram changes."), { timeout: 1600 });
  expect(respond).toHaveBeenCalledOnce();
});

test.each([true, false])("meeting speech recognizes services without inserting them without intent (assistant on: %s)", async enabled => {
  let final!: (text: string) => void;
  let caption: Parameters<typeof boardSpeech.useBoardSpeech>[2];
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => new Promise(() => {}) } });
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation((callback, _language, showCaption) => {
    final = callback;
    caption = showCaption;
    return { listening: true, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  const toggle = await screen.findByRole("switch", { name: "AI Assistant" });
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  const drawing = within(stage).getByRole("img", { name: "Whiteboard drawing" });
  fireEvent.click(screen.getByRole("button", { name: "Start camera" }));
  if (enabled) fireEvent.click(toggle);
  const icons = () => drawing.querySelectorAll('[data-kind="icon"]');
  vi.useFakeTimers();
  try {
    act(() => {
      final("AIDP.");
      final("SQS y AWS Lambda.");
      vi.advanceTimersByTime(800);
    });
    expect(respond).not.toHaveBeenCalled();
    expect(icons()).toHaveLength(0);

    const conversation = "Mañana revisamos AIDP y Amazon SQS.";
    await act(async () => {
      caption?.({ text: conversation, final: true });
      final(conversation);
      vi.advanceTimersByTime(800);
    });
    expect(within(stage).queryByRole("region", { name: "Live captions" })?.textContent)
      .toBe(enabled ? "Mañana revisamos Oracle AI Data Platform y Amazon SQS." : undefined);
    expect(icons()).toHaveLength(0);
    expect(respond).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(within(stage).queryByRole("log")?.textContent).toBe(enabled ? "AI Assistant enabled." : undefined);

    act(() => final("Agrega AIDP y Amazon SQS."));
    expect(icons()).toHaveLength(2);
    expect(drawing.querySelector('[data-ui="board-arrow"]')).toBeNull();
    act(() => final("AWS Lambda lee datos de SQS."));
    expect(icons()).toHaveLength(3);
    expect(drawing.querySelector('[data-ui="board-arrow"]')?.getAttribute("aria-label")).toBe("Amazon SQS to AWS Lambda");
    expect(respond).toHaveBeenCalledTimes(enabled ? 1 : 0);
  } finally {
    vi.useRealTimers();
  }
});

test("the assistant starts off, sits under its title and ignores results after switch-off", async () => {
  let onFinal!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    onFinal = callback;
    return { listening: false, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  let complete!: (result: BoardAssistResult) => void;
  const respond = vi.fn((_request: BoardAssistInput) => new Promise<BoardAssistResult>(resolve => { complete = resolve; }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  const toggle = await screen.findByRole("switch", { name: "AI Assistant" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.previousElementSibling?.textContent).toBe("AI Assistant");
  act(() => onFinal("Buenos días."));
  expect(respond).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  act(() => {
    onFinal("Un servidor recibe las solicitudes.");
    onFinal("Luego las envía a la base de datos.");
  });
  await waitFor(() => expect(respond).toHaveBeenCalledOnce(), { timeout: 1600 });
  const surface = screen.getByRole("group", { name: "Drawing surface" });
  const log = within(surface).getByRole("log", { name: "Board activity" });
  expect(within(log).getAllByRole("listitem").some(row => row.textContent === "Designing diagram…")).toBe(true);
  expect(within(screen.getByRole("complementary", { name: "Whiteboard controls" })).queryByRole("status")).toBeNull();
  expect(respond.mock.calls[0][0].text).toBe("Un servidor recibe las solicitudes. Luego las envía a la base de datos.");
  await act(async () => complete({
    icon: null, nodes: [{ label: "Servidor", icon: "server" }, { label: "Base de datos", icon: "database" }],
    edges: [{ from: "Servidor", to: "Base de datos" }],
  }));
  const drawing = screen.getByRole("img", { name: "Whiteboard drawing" });
  expect(within(drawing).getByText("Servidor")).toBeTruthy();
  expect(within(drawing).getByLabelText("Base de datos", { selector: "text" })).toBeTruthy();
  expect(within(log).queryAllByRole("listitem").some(row => row.textContent === "Designing diagram…")).toBe(false);
  act(() => onFinal("La base de datos envía un respaldo a la nube."));
  await waitFor(() => expect(respond).toHaveBeenCalledTimes(2), { timeout: 1600 });
  expect(respond.mock.calls[1][0].context).toContain("Base de datos");
  fireEvent.click(toggle);
  await act(async () => complete({ icon: null, nodes: [{ label: "Copia", icon: "cloud" }], edges: [] }));
  expect(within(drawing).queryByText("Copia")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(within(drawing).queryByText("Servidor")).toBeNull();
  expect(within(drawing).queryByLabelText("Base de datos", { selector: "text" })).toBeNull();
});

test.each([true, false])("voice inserts editable drawing tools without an AI request (assistant on: %s)", async enabled => {
  let onFinal!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    onFinal = callback;
    return { listening: false, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  const toggle = await screen.findByRole("switch", { name: "AI Assistant" });
  if (enabled) fireEvent.click(toggle);
  const surface = screen.getByRole("group", { name: "Drawing surface" });
  vi.useFakeTimers();
  try {
    act(() => {
      for (const command of [
        "Agregue un cuadrado.", "Agrega un rectángulo.", "Dibuja un triángulo.", "Añade un círculo.",
        "Add a line.", "Agrega un texto que diga Datos de ventas.", "El título es Migración a AIDP.",
      ]) onFinal(command);
      vi.advanceTimersByTime(750);
    });
    expect(respond).not.toHaveBeenCalled();
    expect([...surface.querySelectorAll("[data-board-object]")].map(item => item.getAttribute("data-kind")).sort())
      .toEqual(["circle", "line", "rectangle", "square", "text", "text", "triangle"]);
    const objects = [...surface.querySelectorAll("[data-board-object]")];
    expect(new Set(objects.map(item => item.getAttribute("transform"))).size).toBe(objects.length);
    expect(within(surface).getByText("Datos de ventas.")).toBeTruthy();
    expect(within(surface).getByText("Migración a AIDP")).toBeTruthy();
    const entries = within(within(surface).getByRole("log")).getAllByRole("listitem").map(row => row.textContent);
    expect(entries).toContain("Added a line.");
    expect(entries).toContain("Added text.");
  } finally {
    vi.useRealTimers();
  }
});

test("the canvas log confirms assistant changes even with the drawing hidden", async () => {
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  const toggle = await screen.findByRole("switch", { name: "AI Assistant" });
  const stage = within(screen.getByRole("group", { name: "Drawing surface" }));
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Square" }));
    fireEvent.keyDown(screen.getByRole("group", { name: "Drawing surface" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Hide diagram" }));
    fireEvent.click(toggle);
    expect(toggle).toHaveProperty("ariaChecked", "true");
    fireEvent.click(toggle);
    const log = within(stage.getByRole("log", { name: "Board activity" }));
    expect(log.getAllByRole("listitem").map(row => row.textContent)).toEqual([
      "AI Assistant enabled.", "AI Assistant disabled.",
    ]);
    expect(stage.queryByRole("img", { name: "Whiteboard drawing" })).toBeNull();
    expect(respond).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(5300));
    expect(log.queryAllByRole("listitem")).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

test("the canvas log reports diagram changes and expires after five seconds", async () => {
  let onFinal!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    onFinal = callback;
    return { listening: false, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  const stage = await screen.findByRole("group", { name: "Drawing surface" });
  const log = within(stage).getByRole("log", { name: "Board activity" });
  expect(within(screen.getByRole("contentinfo")).queryByRole("log")).toBeNull();
  expect(within(log).queryAllByRole("listitem")).toHaveLength(0);
  const place = (tool: string) => {
    fireEvent.click(screen.getByRole("button", { name: tool }));
    fireEvent.keyDown(stage, { key: "Enter" });
  };
  vi.useFakeTimers();
  try {
    place("Circle");
    place("Rectangle");
    place("Square");
    expect(within(log).getAllByRole("listitem").map(row => row.textContent)).toContain("Added a rectangle.");
    expect(within(log).getAllByRole("listitem").find(row => row.textContent === "Added a square.")?.querySelectorAll("span")).toHaveLength(3);
    act(() => onFinal("Conecta AIDP con Object Storage."));
    const rows = within(log).getAllByRole("listitem");
    expect(rows.map(row => row.textContent)).toEqual(expect.arrayContaining([
      "Connected Oracle AI Data Platform to Oracle Cloud Infrastructure Object Storage.", "Arranged diagram.",
    ]));
    expect(rows).toHaveLength(4);
    expect(within(log).queryByText("Conecta")).toBeNull();
    expect(within(screen.getByRole("complementary", { name: "Whiteboard controls" })).queryByRole("log")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide diagram" }));
    expect(within(stage).queryByRole("log")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
    expect(within(stage).getByRole("log")).toBe(log);
    act(() => vi.advanceTimersByTime(5200));
    expect(within(log).queryAllByRole("listitem")).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

test("two pointed icon requests run in parallel and keep their original positions", async () => {
  const completions: ((result: BoardAssistResult) => void)[] = [];
  const respond = vi.fn(() => new Promise<BoardAssistResult>(resolve => completions.push(resolve)));
  const send = assistantFixture(respond);
  const { result } = renderHook(() => {
    const drawing = useBoardDrawing(true);
    const placement = useBoardIconPlacement((at, icon) => drawing.insertObject("icon", at, { icon }),
      drawing.completeIcon, (at, text) => drawing.insertObject("text", at, { text }), drawing.noteActivity);
    const assistant = useBoardAssistant({ active: true, configured: true, send,
      diagram: drawing.diagram, apply: drawing.applyAssistant, completeIcon: placement.complete });
    return { drawing, placement, assistant };
  });
  act(() => result.current.assistant.setOptedIn(true));
  const first = { x: .35, y: .6 }, second = { x: .7, y: .4 };
  const dictate = (at: typeof first, phrase: string) => {
    const { placement, assistant } = result.current;
    act(() => placement.acceptPhrase(phrase, undefined, assistant.designIcon, { tool: "icon", at }));
  };
  dictate(first, "Agregar un ícono de un lugar para guardar copias de archivos.");
  dictate(second, "Agregar un ícono de un disco duro para guardar archivos.");
  expect(respond).toHaveBeenCalledTimes(2);
  expect(result.current.assistant.designPoints.map(point => point.at)).toEqual([first, second]);
  const preview = (iconCursor?: typeof first) => <BoardDiagram diagram={result.current.drawing.diagram} draft={[]}
    designPoints={result.current.assistant.designPoints} iconCursor={iconCursor} />;
  const { container, rerender } = render(preview(first));
  const markers = [...container.querySelectorAll('[data-ui="board-icon-loading"]')];
  const markerCenter = (marker: Element) => ({
    x: Number(marker.getAttribute("x")) + Number(marker.getAttribute("width")) / 2,
    y: Number(marker.getAttribute("y")) + Number(marker.getAttribute("height")) / 2,
  });
  expect(markers.map(markerCenter)).toEqual([toPixels(first), toPixels(second)]);
  expect(markers.every(marker => marker.querySelectorAll("path").length === 2)).toBe(true);
  expect(container.querySelector('[data-ui="board-icon-cursor"]')).toBeNull();
  rerender(preview({ x: .8, y: .6 }));
  expect([...container.querySelectorAll('[data-ui="board-icon-loading"]')].map(markerCenter))
    .toEqual([toPixels(first), toPixels(second)]);
  expect(container.querySelector('[data-ui="board-icon-cursor"]')).toBeTruthy();
  expect(result.current.drawing.diagram.objects).toEqual([]);
  expect(result.current.drawing.activity.map(entry => entry.text)).toEqual([
    "Designing icon: un lugar para guardar copias de archivos…", "Designing icon: un disco duro para guardar archivos…",
  ]);
  const icon = { icon: "lucide:hard-drive", nodes: [], edges: [] };
  await act(async () => completions[1](icon));
  expect(result.current.drawing.diagram.objects.map(item => item.center)).toEqual([toPixels(second)]);
  expect(result.current.assistant.designPoints.map(point => point.at)).toEqual([first]);
  await act(async () => completions[0](icon));
  expect(result.current.drawing.diagram.objects.map(item => item.center)).toEqual([toPixels(second), toPixels(first)]);
  expect(result.current.assistant.designPoints).toEqual([]);
  act(() => {
    result.current.placement.acceptPhrase("Agregar texto: Data pipeline", undefined, () => false, { tool: "text", at: first });
  });
  expect(result.current.drawing.diagram.objects.at(-1)).toMatchObject({ kind: "text", text: "Data pipeline", center: toPixels(first) });
  dictate(first, "Agregar icono de AIDP");
  expect(respond).toHaveBeenCalledTimes(2);
  expect(result.current.assistant.designPoints.map(point => point.at)).toEqual([first]);
  expect(result.current.drawing.diagram.objects).toHaveLength(3);
  dictate(second, "Agregar un \u00edcono de un lugar para guardar copias de archivos.");
  expect(result.current.assistant.designPoints.map(point => point.at)).toEqual([first, second]);
  await waitFor(() => expect(result.current.drawing.diagram.objects.at(-1)).toMatchObject({
    icon: "oci:ai-data-platform", center: toPixels(first),
  }));
  expect(result.current.assistant.designPoints.map(point => point.at)).toEqual([second]);
  rerender(preview());
  expect([...container.querySelectorAll('[data-ui="board-icon-loading"]')].map(markerCenter)).toEqual([toPixels(second)]);
  act(() => result.current.assistant.discard());
  await act(async () => completions[2](icon));
  expect(result.current.assistant.designPoints).toEqual([]);
  expect(result.current.drawing.diagram.objects).toHaveLength(4);
});

test("speaking starts icon loading at the reserved position and inserts only the resolved icon", async () => {
  let onFinal!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    onFinal = callback;
    return { listening: false, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  let finish!: (result: BoardAssistResult) => void;
  const respond = vi.fn((_request: BoardAssistInput) => new Promise<BoardAssistResult>(resolve => { finish = resolve; }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  const loading = () => stage.querySelector('[data-ui="board-icon-loading"]');
  const icons = () => stage.querySelectorAll('[data-kind="icon"]');
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  fireEvent.click(screen.getByRole("button", { name: "Icon" }));
  stagePointer(stage, "pointerdown", 240, 180);
  expect(icons()).toHaveLength(0);
  expect(loading()).toBeNull();
  act(() => onFinal("Agregar un ícono de un lugar para guardar copias de archivos."));
  const log = within(stage).getByRole("log", { name: "Board activity" });
  expect(within(log).getAllByRole("listitem").some(row => row.textContent?.startsWith("Designing icon: "))).toBe(true);
  const marker = loading()!;
  expect(Number(marker.getAttribute("x")) + Number(marker.getAttribute("width")) / 2).toBe(240);
  expect(Number(marker.getAttribute("y")) + Number(marker.getAttribute("height")) / 2).toBe(180);
  expect(icons()).toHaveLength(0);
  expect(respond.mock.calls[0][0].mode).toBe("icon");
  await act(async () => finish({ icon: "lucide:hard-drive", nodes: [], edges: [] }));
  expect(icons()[0].querySelector("image")?.getAttribute("href")).toContain("lucide-hard-drive");
  expect(icons()[0].getAttribute("transform")).toBe("translate(240 180) rotate(0)");
  expect(loading()).toBeNull();
});

test("objects can be selected on the canvas with the keyboard without a dropdown", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  const square = await screen.findByRole("button", { name: "Square" });
  fireEvent.click(square);
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  fireEvent.keyDown(stage, { key: "Enter" });
  expect(screen.queryByRole("form", { name: "Object properties" })).toBeNull();
  fireEvent.keyDown(stage, { key: "Enter" });
  const editor = within(stage).getByRole("form", { name: "Object properties" });
  expect(document.activeElement).toBe(within(editor).getByLabelText("Size"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(stage);
  fireEvent.keyDown(stage, { key: "Escape" });
  expect(screen.queryByRole("form", { name: "Object properties" })).toBeNull();
  fireEvent.keyDown(stage, { key: "ArrowRight" });
  expect(stage.querySelector('[data-kind="square"][data-selected]')).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Selected object" })).toBeNull();
  fireEvent.keyDown(stage, { key: "Delete" });
  expect(stage.querySelector('[data-kind="square"]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(stage.querySelector('[data-kind="square"]')).toBeTruthy();
});

test("a rectangle grip follows the pointer independently per axis and keeps its opposite corner", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("button", { name: "Rectangle" }));
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  Object.assign(stage, { setPointerCapture: vi.fn() });
  fireEvent.keyDown(stage, { key: "Enter" });
  const rectangle = () => stage.querySelector('[data-kind="rectangle"]')!;
  const outline = () => rectangle().querySelector('[data-shape="rectangle"]')!;
  stagePointer(rectangle().querySelector("[data-board-resize]")!, "pointerdown", 555, 314);
  stagePointer(stage, "pointermove", 615, 294);
  const [centerX, centerY] = rectangle().getAttribute("transform")!.match(/[\d.]+/g)!.map(Number);
  expect(centerX).toBeCloseTo(510);
  expect(centerY).toBeCloseTo(260);
  expect(Number(outline().getAttribute("width"))).toBeCloseTo(210);
  expect(Number(outline().getAttribute("height"))).toBeCloseTo(68);
  stagePointer(stage, "pointerup", 615, 294);
  expect(Number(outline().getAttribute("width"))).toBeCloseTo(210);
  expect(Number(outline().getAttribute("height"))).toBeCloseTo(68);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(rectangle().getAttribute("transform")).toBe("translate(480 270) rotate(0)");
});

test("dragging a region moves its services and connection together with one undo", async () => {
  const initialDiagram = {
    ...emptyDiagram,
    objects: [
      { id: "storage", kind: "icon", center: { x: 240, y: 180 }, size: 28, icon: "oci:object-storage", text: "OCI Object Storage" },
      { id: "functions", kind: "icon", center: { x: 390, y: 180 }, size: 28, icon: "oci:functions", text: "OCI Functions" },
    ],
    links: [{ id: "flow", from: "storage", to: "functions" }],
    groups: [{ id: "chicago", label: "Región de Chicago", members: ["storage", "functions"] }],
  } satisfies typeof emptyDiagram;
  render(<App send={demoSend()} demo startTab="whiteboard" initialDiagram={initialDiagram} />);
  const stage = await screen.findByRole("group", { name: "Drawing surface" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  Object.assign(stage, { setPointerCapture: vi.fn() });
  const region = stage.querySelector('[data-ui="board-group"]')!;
  const original = region.getAttribute("transform");
  const memberTransforms = () => [...stage.querySelectorAll('[data-kind="icon"]')].map(item => item.getAttribute("transform"));
  const linkStart = () => stage.querySelector('[data-ui="board-arrow"]')?.getAttribute("x1");
  const start = linkStart();
  stagePointer(region.querySelector("text")!, "pointerdown", 210, 136);
  stagePointer(stage, "pointermove", 256, 198);
  expect(memberTransforms()).toEqual(["translate(286 242) rotate(0)", "translate(436 242) rotate(0)"]);
  expect(Number(linkStart())).toBeCloseTo(Number(start) + 46);
  stagePointer(stage, "pointerup", 256, 198);
  expect(memberTransforms()).toEqual(["translate(286 242) rotate(0)", "translate(436 242) rotate(0)"]);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(region.getAttribute("transform")).toBe(original);
  expect(memberTransforms()).toEqual(["translate(240 180) rotate(0)", "translate(390 180) rotate(0)"]);
  expect(linkStart()).toBe(start);
  expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty("disabled", true);
});

test.each([["Square", 94], ["Circle", 96]])("%s resizes smoothly when horizontal and vertical drag nearly cancel", async (tool, size) => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("button", { name: tool }));
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  Object.assign(stage, { setPointerCapture: vi.fn() });
  fireEvent.keyDown(stage, { key: "Enter" });
  const x = 480 + size / 2, y = 270 + size / 2;
  const outline = () => stage.querySelector(`[data-shape="${tool.toLowerCase()}"]`)!;
  const width = () => tool === "Circle" ? Number(outline().getAttribute("r")) * 2 : Number(outline().getAttribute("width"));
  stagePointer(stage.querySelector("[data-board-resize]")!, "pointerdown", x, y);
  stagePointer(stage, "pointermove", x + 40, y - 39);
  expect(width()).toBeCloseTo(size + .5);
  stagePointer(stage, "pointermove", x + 40, y - 41);
  expect(width()).toBeCloseTo(size - .5);
  stagePointer(stage, "pointerup", x + 40, y - 41);
  expect(width()).toBeCloseTo(size - .5);
});

test("Icon and shape instructions use the yellow footer after the camera status", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  const tools = await screen.findByRole("complementary", { name: "Whiteboard controls" });
  const footer = screen.getByRole("contentinfo");
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  const iconHint = "Click or press Enter to mark a spot, then name the icon.";
  fireEvent.click(within(tools).getByRole("button", { name: "Icon" }));
  expect(footer.textContent).toContain(`Camera stopped · ${iconHint}`);
  expect(within(footer).getByText(iconHint).classList.contains("board-footer-hint")).toBe(true);
  expect(within(tools).queryByText(iconHint)).toBeNull();
  fireEvent.click(within(tools).getByRole("button", { name: "Square" }));
  expect(footer.textContent).toContain("Camera stopped · Click the board or press Enter to place square.");
  expect(footer.textContent).not.toContain(iconHint);
  fireEvent.keyDown(stage, { key: "Escape" });
  expect(footer.textContent).not.toContain(" · Click the board");
});

test("adding OAC by voice without a reservation uses the local icon and leaves existing links alone", async () => {
  let onFinal!: (text: string) => void;
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    onFinal = callback;
    return { listening: false, starting: false, start: vi.fn(), stop: vi.fn(), error: "" };
  });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  const initialDiagram = legacyServiceDiagram;
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" initialDiagram={initialDiagram} />);
  await screen.findByRole("switch", { name: "AI Assistant" });
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  act(() => onFinal("Agregue un ícono de OAC."));
  await waitFor(() => expect(stage.querySelector('[data-kind="icon"] image')?.getAttribute("href")).toContain("oci-analytics-cloud-"));
  expect(respond).not.toHaveBeenCalled();
  expect(stage.querySelectorAll('[data-kind="connection"]')).toHaveLength(1);
  expect(stage.querySelector('[data-kind="connection"] [aria-label="AIDP to Object Storage"]')).toBeTruthy();
});

test("Delete removes a selected connection alone and a selected node with its incident connection", async () => {
  const initialDiagram = legacyServiceDiagram;
  render(<App send={demoSend()} demo startTab="whiteboard" initialDiagram={initialDiagram} />);
  const stage = await screen.findByRole("group", { name: "Drawing surface" });
  fireEvent.keyDown(stage, { key: "ArrowLeft" });
  expect(stage.querySelector('[data-kind="connection"][data-selected]')).toBeTruthy();
  fireEvent.keyDown(stage, { key: "Delete" });
  expect(stage.querySelector('[data-kind="connection"]')).toBeNull();
  expect(stage.querySelectorAll('[data-kind="service"]')).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));

  fireEvent.keyDown(stage, { key: "ArrowRight" });
  fireEvent.keyDown(stage, { key: "Delete" });
  expect(stage.querySelector('[data-kind="connection"]')).toBeNull();
  expect(stage.querySelectorAll('[data-kind="service"]')).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(stage.querySelector('[data-kind="connection"]')).toBeTruthy();
  expect(stage.querySelectorAll('[data-kind="service"]')).toHaveLength(2);
});

test("the mouse eraser previews on hover and one undo restores a full sweep", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" initialDiagram={boardExample("hybrid")} />);
  const group = await screen.findByRole("group", { name: "Tools" });
  const eraser = within(group).getByRole("button", { name: "Eraser" });
  expect(within(group).getAllByRole("button")).toHaveLength(9);
  expect(within(group).getByRole("button", { name: "Draw" }).nextElementSibling).toBe(eraser);
  expect(group.lastElementChild).toBe(within(group).getByRole("button", { name: "Icon" }));
  fireEvent.click(eraser);
  expect(eraser.getAttribute("aria-pressed")).toBe("true");
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  Object.assign(stage, { setPointerCapture: vi.fn() });
  const cursor = () => stage.querySelector('[data-ui="board-eraser"]');
  const icons = () => stage.querySelectorAll('[data-kind="icon"]');
  stagePointer(stage, "pointermove", 144, 180);
  expect(cursor()?.getAttribute("r")).toBe(String(eraserRadius));
  expect(icons()).toHaveLength(4);
  stagePointer(stage, "pointerdown", 144, 180);
  stagePointer(stage, "pointermove", 365, 180);
  stagePointer(stage, "pointerup", 365, 180);
  expect(icons()).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(icons()).toHaveLength(4);
  fireEvent.click(within(group).getByRole("button", { name: "Draw" }));
  expect(cursor()).toBeNull();
});

test("clicking Draw twice releases the tool and still lets a pointer drag move an object", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" initialDiagram={legacyServiceDiagram} />);
  const draw = await screen.findByRole("button", { name: "Draw" });
  const stage = screen.getByRole("group", { name: "Drawing surface" });
  const undo = screen.getByRole("button", { name: "Undo" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  Object.assign(stage, { setPointerCapture: vi.fn() });
  const dragOnBlank = () => {
    stagePointer(stage, "pointerdown", 60, 50);
    stagePointer(stage, "pointermove", 125, 85);
    stagePointer(stage, "pointerup", 125, 85);
  };

  fireEvent.click(draw);
  expect(draw.getAttribute("aria-pressed")).toBe("false");
  dragOnBlank();
  expect(undo).toHaveProperty("disabled", true);

  const object = stage.querySelector('[data-board-object="service-aidp"]')!;
  const before = object.getAttribute("transform");
  stagePointer(object.querySelector(".board-object-hit")!, "pointerdown", 259, 270);
  stagePointer(stage, "pointermove", 290, 320);
  stagePointer(stage, "pointerup", 290, 320);
  expect(object.getAttribute("transform")).not.toBe(before);
  expect(object.hasAttribute("data-selected")).toBe(true);
  fireEvent.click(undo);

  fireEvent.click(draw);
  expect(draw.getAttribute("aria-pressed")).toBe("true");
  dragOnBlank();
  expect(undo).toHaveProperty("disabled", false);
  fireEvent.click(draw);
  expect(draw.getAttribute("aria-pressed")).toBe("false");
});

test("successive drags select and move each icon, with editing opened separately on the board", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" initialDiagram={boardExample("hybrid")} />);
  const stage = await screen.findByRole("group", { name: "Drawing surface" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  Object.assign(stage, { setPointerCapture: vi.fn() });
  for (const [label, x] of [["PostgreSQL local", 144], ["Debezium (conector)", 364.8]] as const) {
    const object = within(stage).getByLabelText(label, { selector: "text" }).closest('[data-kind="icon"]')!;
    const hit = object.querySelector(".board-object-hit")!;
    const before = object.getAttribute("transform");
    expect(stagePointer(hit, "pointerdown", x, 189)).toBe(false);
    stagePointer(stage, "pointermove", x + 30, 240);
    stagePointer(stage, "pointerup", x + 30, 240);
    expect(object.getAttribute("transform")).not.toBe(before);
    expect(stage.querySelector('[data-kind="icon"][data-selected]')).toBe(object);
  }
  expect(screen.queryByRole("form", { name: "Object properties" })).toBeNull();
  const selected = stage.querySelector('[data-kind="icon"][data-selected] .board-object-hit')!;
  fireEvent.doubleClick(selected);
  const editor = within(stage).getByRole("form", { name: "Object properties" });
  fireEvent.change(within(editor).getByLabelText("Text content"), { target: { value: "Debezium CDC" } });
  fireEvent.submit(editor);
  expect(within(stage).getByLabelText("Debezium CDC", { selector: "text" })).toBeTruthy();
  expect(screen.queryByRole("form", { name: "Object properties" })).toBeNull();
});

test("the Whiteboard palette colors new figures and is hidden on other tabs", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  const palette = within(screen.getByRole("group", { name: "Drawing color" }));
  expect(palette.getByRole("button", { name: "Cyan" }).getAttribute("aria-pressed")).toBe("true");
  const stage = await screen.findByRole("group", { name: "Drawing surface" });
  fireEvent.click(screen.getByRole("button", { name: "Square" }));
  fireEvent.keyDown(stage, { key: "Enter" });
  fireEvent.click(palette.getByRole("button", { name: "White" }));
  fireEvent.click(screen.getByRole("button", { name: "Circle" }));
  fireEvent.keyDown(stage, { key: "Enter" });
  expect(stage.querySelector('[data-kind="square"]')?.getAttribute("color")).toBe("#22d9ff");
  expect(stage.querySelector('[data-kind="circle"]')?.getAttribute("color")).toBe("#ffffff");
  fireEvent.click(screen.getByRole("link", { name: "Zoom" }));
  expect(screen.queryByRole("group", { name: "Drawing color" })).toBeNull();
});

test("the service editor duplicates an icon with a tag and supports undo", async () => {
  const example = boardExample("oci")!;
  const original = example.objects.find(item => item.kind === "icon" && item.icon === "oci:object-storage")!;
  render(<App send={demoSend()} demo startTab="whiteboard" initialDiagram={example} />);
  const stage = await screen.findByRole("group", { name: "Drawing surface" });
  const icon = stage.querySelector(`[data-board-object="${original.id}"] .board-object-hit`)!;
  fireEvent.doubleClick(icon);
  const editor = within(stage).getByRole("form", { name: "Object properties" });
  fireEvent.change(within(editor).getByRole("textbox", { name: "Service tag" }), { target: { value: "Archivos fuente" } });
  fireEvent.click(within(editor).getByRole("button", { name: "Duplicate service" }));
  const tags = () => [...stage.querySelectorAll('[data-ui="board-service-tag"]')].map(tag => tag.textContent);
  expect(tags()).toEqual(["crudo", "curado", "Archivos fuente"]);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(tags()).toEqual(["crudo", "curado"]);
});

test("text opens an editor on the drawing surface and supports save, cancel and undo", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  const stage = await screen.findByRole("group", { name: "Drawing surface" });
  fireEvent.click(screen.getByRole("button", { name: "Text" }));
  fireEvent.keyDown(stage, { key: "Enter" });
  const hit = stage.querySelector('[data-kind="text"] .board-object-hit')!;
  fireEvent.doubleClick(hit);
  const editor = () => within(stage).getByRole("textbox", { name: "Text content" });
  expect(document.activeElement).toBe(editor());
  expect(screen.queryByRole("form", { name: "Object properties" })).toBeNull();

  fireEvent.change(editor(), { target: { value: "First draft" } });
  fireEvent.keyDown(editor(), { key: "Escape" });
  expect(within(stage).getByText("Text")).toBeTruthy();
  expect(document.activeElement).toBe(stage);

  fireEvent.keyDown(stage, { key: "Enter" });
  fireEvent.change(editor(), { target: { value: "Production pipeline" } });
  fireEvent.keyDown(editor(), { key: "Enter" });
  expect(within(stage).getByText("Production pipeline")).toBeTruthy();
  expect(within(stage).queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(within(stage).getByText("Text")).toBeTruthy();
});

test("diagram visibility controls the backdrop even without artwork", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  const stage = await screen.findByRole("group", { name: "Drawing surface" });
  const clear = screen.getByRole("button", { name: "Clear diagram" });
  expect(clear).toHaveProperty("disabled", true);
  expect(stage.hasAttribute("data-diagram-active")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Hide diagram" }));
  expect(stage.hasAttribute("data-diagram-active")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
  expect(stage.hasAttribute("data-diagram-active")).toBe(true);
  expect(clear).toHaveProperty("disabled", true);
});

test("services show just the icon and its centered caption below", () => {
  const diagram = legacyServiceDiagram;
  const { container } = render(<BoardDiagram diagram={diagram} draft={[]} />);
  const nodes = container.querySelectorAll("[data-service]");
  expect(nodes).toHaveLength(2);
  for (const node of nodes) {
    expect([...node.children].map(child => child.tagName)).toEqual(["image", "text"]);
    const [icon, text] = node.children;
    const center = Number(icon.getAttribute("x")) + Number(icon.getAttribute("width")) / 2;
    expect(Number(text.getAttribute("x"))).toBe(center);
    expect(text.getAttribute("text-anchor")).toBe("middle");
    expect(Number(text.getAttribute("y")) - Number(text.getAttribute("font-size")))
      .toBeGreaterThan(Number(icon.getAttribute("y")) + Number(icon.getAttribute("height")));
  }
});

test("a missing service image falls back to a local glyph without losing its caption", () => {
  const { container } = render(<BoardDiagram diagram={legacyServiceDiagram} draft={[]} />);
  const service = container.querySelector('[data-service="aidp"]')!;
  const image = service.querySelector("image")!;
  expect(image.getAttribute("href")).toContain("oci-ai-data-platform.svg");
  fireEvent.error(image);
  expect(image.getAttribute("href")).toContain("lucide-cloud.svg");
  expect(service.querySelector("text")?.textContent).toBe("AIDP");
});

test("the active eraser cursor shares its hit radius and stays above diagram components", () => {
  const diagram = legacyServiceDiagram;
  const { container, rerender } = render(<BoardDiagram diagram={diagram} draft={[]} eraser={{ x: .25, y: .5 }} />);
  const cursor = container.querySelector('[data-ui="board-eraser"]')!;
  expect(["cx", "cy", "r"].map(k => Number(cursor.getAttribute(k)))).toEqual([240, 270, eraserRadius]);
  expect(cursor.parentElement?.lastElementChild).toBe(cursor);
  rerender(<BoardDiagram diagram={diagram} draft={[]} eraser={null} />);
  expect(container.querySelector('[data-ui="board-eraser"]')).toBeNull();
});

test("Whiteboard places the capture control first in Actions", async () => {
  render(<App send={demoSend()} demo startTab="whiteboard" />);
  const actions = await screen.findByRole("group", { name: "Actions" });
  expect(within(actions).getAllByRole("button").map(button => button.getAttribute("aria-label")))
    .toEqual(["Start camera", "Hide diagram", "Undo", "Clear diagram"]);
  expect(screen.queryByRole("heading", { name: "Whiteboard" })).toBeNull();
});

test("clearing a diagram with ink restores all its contents with one undo", () => {
  const diagram = legacyServiceDiagram;
  const initial = { ...diagram, ink: [[{ x: .1, y: .1 }, { x: .3, y: .2 }]] };
  const { result } = renderHook(() => useBoardDrawing(true, initial));

  act(() => result.current.clearBoard());
  expect(result.current.diagram).toEqual(emptyDiagram);
  expect(result.current.canUndo).toBe(true);

  act(() => result.current.undo());
  expect(result.current.diagram).toEqual(initial);
  expect(result.current.canUndo).toBe(false);
});

test("the Whiteboard deep link supports narration, hide/restore and tab changes", async () => {
  let onFinal!: (text: string) => void;
  const start = vi.fn(), stop = vi.fn();
  vi.spyOn(boardSpeech, "useBoardSpeech").mockImplementation(callback => {
    onFinal = callback;
    return { listening: false, starting: false, start, stop, error: "" };
  });
  render(<App send={demoSend()} demo startTab={tabFromHash("#whiteboard")} />);
  const actions = await screen.findByRole("group", { name: "Actions" });
  expect(within(actions).getByRole("button", { name: "Undo" })).toHaveProperty("disabled", true);
  expect(screen.queryByRole("group", { name: "Service diagram" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Try a voice command" })).toBeNull();
  expect(screen.queryByText(/Swipe your open right hand|Pinch thumb and index/)).toBeNull();
  expect(screen.getByText("Camera stopped")).toBeTruthy();
  expect(screen.queryByText("Audio stopped")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Zoom" }));
  const startZoom = screen.getByRole("button", { name: "Start Zoom" });
  await waitFor(() => expect(startZoom).toHaveProperty("disabled", false));
  fireEvent.click(startZoom);
  await screen.findByRole("button", { name: "Stop Zoom audio" });
  fireEvent.click(screen.getByRole("link", { name: "Whiteboard" }));
  act(() => onFinal("conecta AIDP con Object Storage"));
  const drawing = () => screen.getByRole("img", { name: "Whiteboard drawing" });
  expect(within(drawing()).getByLabelText("Oracle AI Data Platform", { selector: "text" })).toBeTruthy();
  expect(drawing().querySelector('[data-ui="board-arrow"]')?.getAttribute("aria-label"))
    .toBe("Oracle AI Data Platform to Oracle Cloud Infrastructure Object Storage");
  const svg = drawing();
  fireEvent.click(screen.getByRole("button", { name: "Hide diagram" }));
  expect(screen.queryByRole("img", { name: "Whiteboard drawing" })).toBeNull();
  expect(svg.isConnected).toBe(true);
  expect(svg.getAttribute("data-visible")).toBe("false");
  expect(screen.getByText("Camera stopped · Drawing hidden")).toBeTruthy();
  expect(screen.queryByText("Zoom audio running")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
  expect(screen.queryByRole("button", { name: "Present" })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Zoom" }));
  expect(screen.getByText("Zoom audio running")).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Whiteboard" }));
  expect(within(drawing()).getByLabelText("Oracle Cloud Infrastructure Object Storage", { selector: "text" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(drawing().querySelector('[data-kind="icon"]')).toBeNull();
});

test("a camera failure appears in the footer and releases the microphone before offering Play again", async () => {
  let failCamera!: (error: Error) => void;
  const camera = new Promise<MediaStream>((_resolve, reject) => { failCamera = reject; });
  let grantMic!: (stream: MediaStream) => void;
  const mic = new Promise<MediaStream>(resolve => { grantMic = resolve; });
  const getUserMedia = vi.fn((options: MediaStreamConstraints) => options.video ? camera : mic);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
  render(<App send={assistantFixture(vi.fn())} demo startTab="whiteboard" />);
  fireEvent.click(await screen.findByRole("button", { name: "Start camera" }));
  fireEvent.click(await screen.findByRole("switch", { name: "AI Assistant" }));
  await waitFor(() => expect(getUserMedia).toHaveBeenCalledWith({ video: false, audio: true }));
  await act(async () => failCamera(new DOMException("Device in use", "NotReadableError")));

  const footer = screen.getByRole("contentinfo");
  const error = await within(footer).findByText("Camera could not start. Device in use");
  expect(error.getAttribute("role")).toBe("alert");
  expect(footer.textContent).toContain("Camera stopped · Drawing hidden");
  expect(screen.getByRole("button", { name: "Start camera" })).toBeTruthy();
  expect(within(screen.getByRole("complementary", { name: "Whiteboard controls" })).queryByRole("alert")).toBeNull();
  expect(getUserMedia).toHaveBeenCalledWith({ video: false, audio: true });
  const stop = vi.fn();
  await act(async () => grantMic({ getTracks: () => [{ stop }] } as unknown as MediaStream));
  expect(stop).toHaveBeenCalledOnce();
});

test.each(["Stop camera", "Zoom"])("the assistant starts dictation only with the camera running, and %s releases late grants", async (action) => {
  let grantCamera!: (stream: MediaStream) => void;
  let grantMic!: (stream: MediaStream) => void;
  const camera = new Promise<MediaStream>(resolve => { grantCamera = resolve; });
  const mic = new Promise<MediaStream>(resolve => { grantMic = resolve; });
  const getUserMedia = vi.fn((options: MediaStreamConstraints) => options.video ? camera : mic);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
  const respond = vi.fn(async () => ({ icon: null, nodes: [], edges: [] }));
  render(<App send={assistantFixture(respond)} demo startTab="whiteboard" />);

  const drawing = await screen.findByRole("img", { name: "Whiteboard drawing" });
  const assistant = await screen.findByRole("switch", { name: "AI Assistant" });
  fireEvent.click(assistant);
  fireEvent.click(screen.getByRole("button", { name: "Start camera" }));
  expect(drawing.getAttribute("aria-hidden")).toBe("true");
  const eye = screen.getByRole("button", { name: "Show diagram" });
  expect(eye).toHaveProperty("disabled", false);
  expect(eye.previousElementSibling?.getAttribute("aria-label")).toBe("Stop camera");
  expect(screen.getByRole("group", { name: "Drawing surface" }).hasAttribute("data-diagram-active")).toBe(false);
  expect(assistant.getAttribute("aria-checked")).toBe("false");
  expect(getUserMedia).not.toHaveBeenCalledWith({ video: false, audio: true });
  fireEvent.click(assistant);
  await waitFor(() => {
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ video: expect.any(Object), audio: false }));
    expect(getUserMedia).toHaveBeenCalledWith({ video: false, audio: true });
  });
  fireEvent.click(assistant);
  fireEvent.click(screen.getByRole(action === "Zoom" ? "link" : "button", { name: action }));
  const stopCamera = vi.fn();
  const stopMic = vi.fn();
  await act(async () => {
    grantCamera({ getTracks: () => [{ stop: stopCamera }] } as unknown as MediaStream);
    grantMic({ getTracks: () => [{ stop: stopMic }] } as unknown as MediaStream);
  });
  expect(stopCamera).toHaveBeenCalledOnce();
  expect(stopMic).toHaveBeenCalledOnce();

  if (action === "Zoom") fireEvent.click(screen.getByRole("link", { name: "Whiteboard" }));
  expect(screen.getByRole("button", { name: "Start camera" })).toBeTruthy();
  expect(screen.getByRole("switch", { name: "AI Assistant" }).getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
  expect(screen.getByRole("img", { name: "Whiteboard drawing" })).toBeTruthy();
  expect(screen.getByRole("group", { name: "Drawing surface" }).hasAttribute("data-diagram-active")).toBe(true);
  const restoredAssistant = screen.getByRole("switch", { name: "AI Assistant" });
  expect(restoredAssistant.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("img", { name: "Whiteboard drawing" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide diagram" }));
  expect(restoredAssistant.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
  expect(restoredAssistant.getAttribute("aria-checked")).toBe("false");
  expect(getUserMedia.mock.calls.filter(([options]) => options.audio === true)).toHaveLength(1);
  expect(screen.getByText("Camera stopped")).toBeTruthy();
});

