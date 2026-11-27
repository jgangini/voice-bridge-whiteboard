import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BoardActivityHistory, BoardActivityLog } from "./BoardActivityLog";
import { useBoardDrawing } from "./useBoardDrawing";

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.useRealTimers(); });

test("a region decision survives the overlay timeout and reopening without session storage", () => {
  vi.useFakeTimers();
  const { result, unmount } = renderHook(() => useBoardDrawing(true));
  const phrase = "Agrega OCI Events en la región de Chicago";
  act(() => result.current.applyAssistant({
    icon: null, nodes: [{ label: "OCI Events", icon: "oci:events" }], edges: [],
    groups: [{ label: "Región de Chicago", members: ["OCI Events"] }],
  }, undefined, phrase));
  render(<><BoardActivityLog diagramVisible entries={result.current.activity} designing={false} />
    <BoardActivityHistory entries={result.current.audit} clearAudit={result.current.clearAudit} /></>);
  act(() => vi.advanceTimersByTime(6000));
  expect(screen.getByRole("log", { name: "Board activity" }).textContent).toBe("");
  const activity = screen.getByRole("button", { name: "Activity history" });
  expect(activity.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("list", { name: "Recorded diagram commands" })).toBeNull();
  fireEvent.click(activity);
  fireEvent.click(screen.getByRole("button", { name: "View history" }));
  expect(screen.getByRole("list", { name: "Recorded diagram commands" }).textContent).toContain(phrase);
  const context = screen.getByText("Diagram context");
  context.focus();
  fireEvent.keyDown(context, { key: "Escape" });
  expect(activity.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(activity);
  fireEvent.click(activity);
  fireEvent.pointerDown(document.body);
  expect(activity.getAttribute("aria-expanded")).toBe("false");
  unmount();
  sessionStorage.clear();
  const restored = renderHook(() => useBoardDrawing(true));
  const [turn] = restored.result.current.audit;
  expect(turn.phrase).toBe(phrase);
  expect(turn.outcome.split("\n")).toEqual([
    "Found: OCI Events.", "Added: OCI Events.", "Grouped services in Región de Chicago.", "Arranged diagram.",
  ]);
  expect(JSON.parse(turn.context).groups).toEqual([{ label: "Región de Chicago", members: ["OCI Events"] }]);
});

test("activity history restores legacy outcome steps as separate rows", () => {
  sessionStorage.setItem("voice-bridge.whiteboard.history.v1", JSON.stringify([{
    at: 1, phrase: "Agrega otro Object Storage", context: "{}",
    outcome: "Found: OCI Object Storage 2. Added: OCI Object Storage 2. Arranged diagram.",
  }]));
  const { result, unmount } = renderHook(() => useBoardDrawing(true));
  const { container } = render(<BoardActivityHistory entries={result.current.audit} clearAudit={result.current.clearAudit} />);
  fireEvent.click(screen.getByRole("button", { name: "Activity history" }));
  fireEvent.click(screen.getByRole("button", { name: "View history" }));
  expect(Array.from(container.querySelectorAll(".board-activity-outcome > div"), row => row.textContent)).toEqual([
    "Found: OCI Object Storage 2.", "Added: OCI Object Storage 2.", "Arranged diagram.",
  ]);
  unmount();
  sessionStorage.clear();
  expect(renderHook(() => useBoardDrawing(true)).result.current.audit[0]?.phrase).toBe("Agrega otro Object Storage");
});

test("clearing history requires confirmation and preserves the diagram and its memory", () => {
  const { result, unmount } = renderHook(() => useBoardDrawing(true));
  act(() => result.current.applyAssistant({ icon: null, nodes: [{ label: "OCI Events", icon: null }], edges: [] },
    undefined, "Agrega OCI Events"));
  const { diagram, memory, audit, clearAudit } = result.current;
  const { container, rerender } = render(<BoardActivityHistory entries={[]} clearAudit={clearAudit} />);
  const activity = screen.getByRole("button", { name: "Activity history" });
  expect(activity).toHaveProperty("disabled", true);
  fireEvent.click(activity);
  expect(screen.queryByRole("group", { name: "Activity actions" })).toBeNull();
  rerender(<BoardActivityHistory entries={audit} clearAudit={clearAudit} />);
  expect(activity).toHaveProperty("disabled", false);
  const dialog = container.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  fireEvent.click(activity);
  const clear = screen.getByRole("button", { name: "Clear history" });
  fireEvent.click(clear);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(result.current.audit).toBe(audit);
  fireEvent.click(clear);
  fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
  expect(result.current.audit).toEqual([]);
  expect(result.current.diagram).toBe(diagram);
  expect(result.current.memory).toBe(memory);
  rerender(<BoardActivityHistory entries={result.current.audit} clearAudit={clearAudit} />);
  expect(activity).toHaveProperty("disabled", true);
  unmount();
  expect(renderHook(() => useBoardDrawing(true)).result.current.audit).toEqual([]);
});

test("the browser draft restores diagram and memory and accepts new distinct objects", () => {
  const original = renderHook(() => useBoardDrawing(true, undefined, undefined, true));
  const add = (label: string) => ({ icon: null, nodes: [{ label, icon: null }], edges: [] });
  act(() => original.result.current.applyAssistant(add("OCI Events"), undefined, "Agrega OCI Events"));
  const { diagram, memory } = original.result.current;
  original.unmount();
  const reopened = renderHook(() => useBoardDrawing(true, undefined, undefined, true));
  expect(reopened.result.current.diagram).toEqual(diagram);
  expect(reopened.result.current.memory).toEqual(memory);
  act(() => reopened.result.current.applyAssistant(add("OCI Functions")));
  expect(new Set(reopened.result.current.diagram.objects.map(item => item.id)).size).toBe(2);
});

test("two tabs interleaving at the same sequence retain both commands, including identical utterances", () => {
  const first = renderHook(() => useBoardDrawing(true)).result;
  const second = renderHook(() => useBoardDrawing(true)).result;
  const setItem = Storage.prototype.setItem;
  let interleaved = false;
  const interception = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (this === localStorage && !interleaved) {
      interleaved = true;
      second.current.narrate("Same phrase");
    }
    setItem.call(this, key, value);
  });
  try {
    act(() => first.current.narrate("Same phrase"));
  } finally {
    interception.mockRestore();
  }
  expect(interleaved).toBe(true);
  const notifyTabs = () => window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage }));
  act(() => { notifyTabs(); notifyTabs(); });
  expect(first.current.audit.map(turn => turn.phrase)).toEqual(["Same phrase", "Same phrase"]);
  expect(second.current.audit).toEqual(first.current.audit);
});

test("a stale tab only appends its new command after a clear and refreshes from storage", () => {
  const first = renderHook(() => useBoardDrawing(true)).result;
  const second = renderHook(() => useBoardDrawing(true)).result;
  act(() => first.current.narrate("Earlier"));
  act(() => second.current.narrate("Before clear"));
  expect(second.current.audit.map(turn => turn.phrase)).toEqual(["Earlier", "Before clear"]);
  act(() => first.current.clearAudit());
  act(() => second.current.narrate("After clear"));
  expect(second.current.audit.map(turn => turn.phrase)).toEqual(["After clear"]);
  act(() => { window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage })); });
  expect(first.current.audit).toEqual(second.current.audit);
  act(() => second.current.clearAudit());
  sessionStorage.setItem("voice-bridge.whiteboard.history.v1", JSON.stringify([
    { at: 1, phrase: "Stale session copy", outcome: "", context: "{}" },
  ]));
  expect(renderHook(() => useBoardDrawing(true)).result.current.audit).toEqual([]);
});

test("the most recent 30 shared commands survive reopening", () => {
  const first = renderHook(() => useBoardDrawing(true)).result;
  const second = renderHook(() => useBoardDrawing(true)).result;
  act(() => {
    for (let n = 0; n < 35; n++) (n % 2 ? first : second).current.narrate(String(n));
  });
  expect(renderHook(() => useBoardDrawing(true)).result.current.audit.map(turn => turn.phrase))
    .toEqual(Array.from({ length: 30 }, (_, n) => String(n + 5)));
});

test("session storage preserves turns when local storage access is denied", () => {
  const denied = vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("Denied"); });
  try {
    const first = renderHook(() => useBoardDrawing(true));
    act(() => first.result.current.narrate("Session only"));
    first.unmount();
    expect(renderHook(() => useBoardDrawing(true)).result.current.audit.map(turn => turn.phrase)).toEqual(["Session only"]);
  } finally { denied.mockRestore(); }
});

test("with both storages blocked commands can still be recorded and cleared", () => {
  const denied = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Denied"); });
  try {
    const board = renderHook(() => useBoardDrawing(true)).result;
    act(() => board.current.narrate("Memory only"));
    expect(board.current.audit.map(turn => turn.phrase)).toEqual(["Memory only"]);
    act(() => board.current.clearAudit());
    expect(board.current.audit).toEqual([]);
  } finally { denied.mockRestore(); }
});

test("a full local store can clear durable commands after an append falls back to the session", () => {
  const board = renderHook(() => useBoardDrawing(true));
  act(() => board.result.current.narrate("Durable command"));
  const setItem = Storage.prototype.setItem;
  const quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (this === localStorage && Object.keys(this).some(item => item.includes(".turn."))) {
      throw new DOMException("Quota reached", "QuotaExceededError");
    }
    setItem.call(this, key, value);
  });
  try {
    act(() => board.result.current.narrate("Fallback command"));
    act(() => { window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage })); });
    expect(board.result.current.audit.map(turn => turn.phrase)).toEqual(["Durable command", "Fallback command"]);
    act(() => board.result.current.clearAudit());
    expect(board.result.current.audit).toEqual([]);
    expect(sessionStorage.getItem("voice-bridge.whiteboard.history.v1")).toBeNull();
    board.unmount();
    expect(renderHook(() => useBoardDrawing(true)).result.current.audit).toEqual([]);
  } finally { quota.mockRestore(); }
});
