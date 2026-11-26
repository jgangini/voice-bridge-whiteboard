import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import { toPixels, type Point } from "./boardGeometry";
import { applyObjectChanges, isGroupOutline, itemSize, lineEndpoints, type BoardItem, type BoardTool, type ObjectChanges } from "./boardObjects";
import { BoardActivityHistory, BoardActivityLog } from "./BoardActivityLog";
import type { BoardAuditEntry } from "./boardAudit";
import { BoardCaptions } from "./BoardCaptions";
import type { BoardActivity } from "./boardActivity";

type ObjectDrag = { item: BoardItem; from: Point; resizing: boolean };

function resizeChanges(item: BoardItem, delta: Point): ObjectChanges {
  if (item.kind === "line") {
    const { end } = lineEndpoints(item);
    return { lineEnd: { x: end.x + delta.x, y: end.y + delta.y } };
  }
  const angle = "angle" in item ? item.angle * Math.PI / 180 : 0;
  const dx = delta.x * Math.cos(angle) + delta.y * Math.sin(angle);
  const dy = delta.y * Math.cos(angle) - delta.x * Math.sin(angle);
  const { width, height } = itemSize(item);
  if (item.kind === "rectangle" || item.kind === "triangle") {
    return { width: Math.max(1, width + dx), height: Math.max(1, height + dy), anchorResize: true };
  }
  const scale = 1 + (dx * width + dy * height) / (width ** 2 + height ** 2);
  return "size" in item
    ? { size: Math.max(1, item.size * scale), anchorResize: true }
    : { width: Math.max(1, width * scale), anchorResize: true };
}

function dragChanges({ item, from, resizing }: ObjectDrag, to: Point): ObjectChanges | undefined {
  const delta = toPixels({ x: to.x - from.x, y: to.y - from.y });
  if (Math.hypot(delta.x, delta.y) < 2) return;
  return resizing
    ? resizeChanges(item, delta)
    : { center: { x: item.center.x + delta.x, y: item.center.y + delta.y } };
}

function pointOnBoard(event: PointerEvent<HTMLDivElement>) {
  const box = event.currentTarget.getBoundingClientRect();
  const clamp = (coordinate: number) => Math.max(0, Math.min(1, coordinate));
  return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
}

function objectAtTarget(target: EventTarget | null, items: BoardItem[]) {
  if (!(target instanceof Element)) return;
  const id = target.closest("[data-board-object]")?.getAttribute("data-board-object");
  return items.find(candidate => candidate.id === id);
}

function hitObject(target: EventTarget, items: BoardItem[], from: Point): ObjectDrag | undefined {
  const item = objectAtTarget(target, items);
  if (item && target instanceof Element) return { item, from, resizing: Boolean(target.closest("[data-board-resize]")) };
}

type Mark = (point: Point | null) => void;
type PointerGesture = { id: number } & ({ drag: ObjectDrag } | { mark: Mark });

function usePointerDrawing(update: (id: string, changes: ObjectChanges) => void) {
  const gesture = useRef<PointerGesture | null>(null);
  const [preview, setPreview] = useState<BoardItem>();
  function begin(event: PointerEvent<HTMLDivElement>, at: Point, action?: ObjectDrag | Mark) {
    if (!action) return;
    gesture.current = { id: event.pointerId, ...(typeof action === "function" ? { mark: action } : { drag: action }) };
    event.currentTarget.setPointerCapture(event.pointerId);
    if (typeof action === "function") action(at);
  }
  function move(id: number, at: Point) {
    const current = gesture.current;
    if (current?.id !== id) return;
    if ("mark" in current) return current.mark(at);
    const changes = dragChanges(current.drag, at);
    setPreview(changes && applyObjectChanges(current.drag.item, changes));
  }
  function end(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const current = gesture.current;
    if (current?.id !== event.pointerId) return;
    gesture.current = null;
    if ("mark" in current) return current.mark(null);
    setPreview(undefined);
    if (!commit) return;
    const changes = dragChanges(current.drag, pointOnBoard(event));
    if (changes) update(current.drag.item.id, changes);
  }
  return { begin, move, end, preview };
}

const selectionDirections = new Map([["ArrowLeft", -1], ["ArrowRight", 1]]);

function selectNext(items: BoardItem[], selected: BoardItem | undefined, direction: number) {
  const current = selected ? items.findIndex(item => item.id === selected.id) : (direction < 0 ? 0 : -1);
  return items[(current + direction + items.length) % items.length].id;
}

type PointerMarkers = { eraser?: Point; icon?: Point };

type SurfaceProps = {
  stageRef: Ref<HTMLDivElement>;
  enabled: boolean;
  activity: BoardActivity[];
  audit: BoardAuditEntry[];
  clearAudit: () => void;
  designing: boolean;
  caption?: string;
  tool: BoardTool | null;
  erasing: boolean;
  items: BoardItem[];
  selected?: BoardItem;
  onAim: (point: Point) => void;
  onInk?: Mark;
  onErase: Mark;
  select: (id: string) => void;
  edit: (id: string) => void;
  remove: (id: string) => void;
  place: (point: Point) => void;
  cancelTool: () => void;
  update: (id: string, changes: ObjectChanges) => void;
  children: (preview: BoardItem | undefined, markers: PointerMarkers) => ReactNode;
};

function useSurfacePointer({ enabled, tool, erasing, items, onAim, onInk, onErase, select, place, update }:
  Pick<SurfaceProps, "enabled" | "tool" | "erasing" | "items" | "onAim" | "onInk" | "onErase" | "select" | "place" | "update">) {
  const drawing = usePointerDrawing(update);
  const [cursor, setCursor] = useState<Point>();
  const cursorType = erasing ? "eraser" : tool === "icon" ? "icon" : undefined;
  const markers: PointerMarkers = enabled && cursorType ? { [cursorType]: cursor } : {};
  function start(event: PointerEvent<HTMLDivElement>) {
    if (!enabled || event.button !== 0 || !event.isPrimary) return;
    if (event.target instanceof Element && event.target.closest("form")) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const at = pointOnBoard(event);
    onAim(at);
    if (erasing) {
      setCursor(at);
      return drawing.begin(event, at, onErase);
    }
    if (tool) return place(at);
    const drag = hitObject(event.target, items, at);
    select(drag?.item.id ?? "");
    drawing.begin(event, at, drag ?? onInk);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!enabled || !event.isPrimary) return;
    const at = pointOnBoard(event);
    onAim(at);
    if (cursorType) setCursor(at);
    drawing.move(event.pointerId, at);
  }

  function leave() { setCursor(undefined); }
  function release(event: PointerEvent<HTMLDivElement>) { drawing.end(event, enabled); }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    leave();
    drawing.end(event, false);
  }
  function lostCapture(event: PointerEvent<HTMLDivElement>) { drawing.end(event, false); }
  return { start, move, leave, release, cancel, lostCapture, markers, preview: drawing.preview };
}

export function BoardDrawingSurface(props: SurfaceProps) {
  const { stageRef, enabled, tool, erasing, items, selected, select, edit, place, cancelTool, children } = props;
  const pointer = useSurfacePointer(props);
  function pressEnter() {
    if (tool) return place({ x: .5, y: .5 });
    if (selected && !isGroupOutline(selected)) edit(selected.id);
  }

  function editSelection(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Delete" && selected) {
      event.preventDefault();
      props.remove(selected.id);
      return;
    }
    const direction = selectionDirections.get(event.key);
    if (!direction || !items.length) return;
    event.preventDefault();
    select(selectNext(items, selected, direction));
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!enabled || event.target !== event.currentTarget) return;
    if (event.key === "Escape") return cancelTool();
    if (erasing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      return pressEnter();
    }
    if (!tool) editSelection(event);
  }

  return <div ref={stageRef} className="board-stage" data-ui="board-stage"
    data-diagram-active={enabled ? "" : undefined}
    data-drawing-tool={Boolean(props.onInk ?? tool)}
    data-tool-cursor={pointer.markers.eraser || pointer.markers.icon ? "" : undefined}
    role="group" aria-label="Drawing surface"
    aria-description="Use the left and right arrows to select an object, Enter to edit it, Delete to remove it, and Escape to clear selection."
    tabIndex={enabled ? 0 : undefined} onKeyDown={keyDown}
    onDoubleClick={event => {
      if (!enabled || tool || erasing) return;
      const target = event.target === event.currentTarget
        ? event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY)
        : event.target;
      const item = objectAtTarget(target, items);
      if (item && !isGroupOutline(item)) edit(item.id);
    }}
    onPointerDown={pointer.start} onPointerMove={pointer.move} onPointerLeave={pointer.leave} onPointerUp={pointer.release}
    onPointerCancel={pointer.cancel} onLostPointerCapture={pointer.lostCapture}>
    {children(pointer.preview, pointer.markers)}
    <BoardActivityLog diagramVisible={enabled} entries={props.activity} designing={props.designing} />
    <BoardActivityHistory entries={props.audit} clearAudit={props.clearAudit} />
    <BoardCaptions text={props.caption} />
  </div>;
}
