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
  const { result } = renderHook(() => useBoardDrawing(true));
  const { container } = render(<BoardActivityHistory entries={result.current.audit} clearAudit={result.current.clearAudit} />);
  fireEvent.click(screen.getByRole("button", { name: "Activity history" }));
  fireEvent.click(screen.getByRole("button", { name: "View history" }));
  expect(Array.from(container.querySelectorAll(".board-activity-outcome > div"), row => row.textContent)).toEqual([
    "Found: OCI Object Storage 2.", "Added: OCI Object Storage 2.", "Arranged diagram.",
  ]);
  expect(localStorage.getItem("voice-bridge.whiteboard.history.v1")).toContain("Agrega otro Object Storage");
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
