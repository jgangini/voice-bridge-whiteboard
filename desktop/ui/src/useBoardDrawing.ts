import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, RefObject } from "react";
import { addObject, addStroke, changeObject, connectIcons, emptyDiagram, eraseMarks, removeBoardContent, type Diagram, type Point } from "./boardScene";
import { boardItems, boardLabel, createBoardObject, isGroupOutline, maxBoardText, objectVoiceChanges, spokenIconName, type BoardItem, type BoardLink, type BoardObject, type BoardTool, type ObjectChanges, type SpokenBoardInsertion } from "./boardObjects";
import { catalogVoiceService, boardIconProvider, defaultBoardIcon, iconInfo, spokenVoiceService, type BoardIcon } from "./boardIcons";
import type { BoardAssistResult } from "./bridge";
import { applyAssistantPlan, assistantContext, placeBoardObject, planTurnReferences, unplacedBoardGroups } from "./boardAssistantPlan";
import type { BoardColor } from "./boardColors";
import { appendActivity, recordActivity, type BoardActivity } from "./boardActivity";
import { rememberBoardChange, type BoardMemory } from "./boardMemory";
import { isBoardAuditStorageEvent, loadBoardDraft, openBoardAuditStorage, readBoardAudit, readSessionAudit, recordBoardTurn, saveBoardDraft, persistAuditTurn, type BoardAuditEntry } from "./boardAudit";

type Erase = { gesture: symbol; from: Point; to: Point };
type Stroke = { stroke: Point[]; id: string; color?: BoardColor };
type Narration = { text: string; selectedId?: string };
type Change = (Narration | Stroke | { inserted: BoardObject; autoPlaceAt?: Point } | { id: string; changes: ObjectChanges } |
  { plan: BoardAssistResult; idPrefix: string; at?: Point } | { iconTarget: string; icon: BoardIcon } | { link: BoardLink } | { remove: string | null }) & { utterance?: string };
type DiagramEdit = Change | Erase | "undo";
type Edit = DiagramEdit | { status: string; showWhenHidden?: boolean; utterance?: string };
type BoardAction = Edit | "clearAudit";
type Snapshot = { diagram: Diagram; memory?: BoardMemory; gesture?: symbol };
type BoardState = { history: Snapshot[]; activity: BoardActivity[]; audit: BoardAuditEntry[] };

function narratedEdit(diagram: Diagram, { text, selectedId }: Narration): Diagram {
  const selected = boardItems(diagram).find(item => item.id === selectedId);
  if (!selected) return diagram;
  const changes = objectVoiceChanges(text, selected);
  return changes ? changeObject(diagram, selected.id, changes) : diagram;
}

function voiceIconLabel(icon: BoardIcon, utterance?: string) {
  const service = utterance && spokenVoiceService(spokenIconName(utterance) ?? utterance, boardIconProvider(icon));
  return service && service.icon === icon ? service.name : iconInfo(icon).name;
}

function replaceCube(diagram: Diagram, id: string, icon: BoardIcon, utterance?: string) {
  const item = diagram.objects.find(object => object.id === id);
  if (item?.kind !== "icon" || item.icon !== defaultBoardIcon) return diagram;
  return changeObject(diagram, id, { icon, text: item.text || voiceIconLabel(icon, utterance) });
}

function duplicateSpokenService(diagram: Diagram, inserted: BoardObject, utterance?: string) {
  if (!utterance || inserted.kind !== "icon") return false;
  const service = spokenVoiceService(utterance, boardIconProvider(inserted.icon));
  return service && inserted.icon === service.icon && boardItems(diagram)
    .some(item => catalogVoiceService(boardLabel(item) ?? "")?.id === service.id);
}

function insertOnBoard(diagram: Diagram, { inserted, autoPlaceAt, utterance }: {
  inserted: BoardObject; autoPlaceAt?: Point; utterance?: string;
}) {
  if (duplicateSpokenService(diagram, inserted, utterance)) return diagram;
  if (!autoPlaceAt) return addObject(diagram, inserted);
  const occupied = boardItems(diagram).filter(item => item.kind !== "connection" && !isGroupOutline(item));
  return addObject(diagram, placeBoardObject(inserted, occupied, autoPlaceAt) ?? inserted);
}

function updateDiagram(diagram: Diagram, action: Change): Diagram {
  if ("remove" in action) return removeBoardContent(diagram, action.remove);
  if ("text" in action) return narratedEdit(diagram, action);
  if ("inserted" in action) return insertOnBoard(diagram, action);
  if ("changes" in action) return changeObject(diagram, action.id, action.changes);
  if ("iconTarget" in action) return replaceCube(diagram, action.iconTarget, action.icon, action.utterance);
  if ("link" in action) return connectIcons(diagram, action.link);
  if ("plan" in action) {
    let suffix = 0;
    return applyAssistantPlan(diagram, action.plan, () => `${action.idPrefix}-${++suffix}`, action.at);
  }
  return addStroke(diagram, action.stroke, false, action.id, action.color);
}

function reduceBoard(state: BoardState, { action, now }: { action: BoardAction; now: number }): BoardState {
  if (action === "clearAudit") return { ...state, audit: [] };
  const result = applyBoardEdit(state, action, now);
  const phrase = auditPhrase(action, state, result);
  if (!phrase) return result;
  const lastId = state.activity.at(-1)?.id ?? 0;
  const messages = result.activity.filter(entry => entry.id > lastId).map(entry => entry.text);
  const outcome = messages.join("\n") || (state.history === result.history ? "No diagram changes." : "Updated the diagram.");
  const snapshot = result.history.at(-1)!;
  const detail = movementDetails(action, snapshot.diagram);
  const context = assistantContext(snapshot.diagram, snapshot.memory);
  return { ...result, audit: recordBoardTurn(state.audit, now, phrase, outcome + detail, context) };
}

function movementDetails(action: Edit, diagram: Diagram) {
  if (action === "undo" || !("changes" in action) || !action.changes.center) return "";
  const actual = boardItems(diagram).find(item => item.id === action.id);
  if (!actual) return "";
  const coordinates = ({ x, y }: Point) => `(${Math.round(x)}, ${Math.round(y)})`;
  return `\nTarget ${coordinates(action.changes.center)}.\nApplied ${coordinates(actual.center)}.`;
}

function auditPhrase(action: Edit, before: BoardState, after: BoardState) {
  if (action === "undo") return before.history !== after.history ? "Undo" : undefined;
  if ("text" in action) return action.text;
  if ("utterance" in action) return action.utterance;
}

function applyBoardEdit(state: BoardState, action: Edit, now: number): BoardState {
  if (typeof action === "object" && "status" in action) {
    return { ...state, activity: appendActivity(state.activity, [action.status], now, action.showWhenHidden) };
  }
  const history = edit(state.history, action);
  const planned = typeof action === "object" && "plan" in action;
  const previous = state.history.at(-1)!.diagram, next = history.at(-1)!.diagram;
  const notices = editNotices(action, previous, next);
  if (notices.length && previous === next) return { ...state, history, activity: appendActivity(state.activity, notices, now) };
  if (previous === next) return planned
    ? { ...state, history, activity: appendActivity(state.activity, ["No diagram changes."], now) } : state;
  const activity = action === "undo" || "gesture" in action
    ? state.activity : recordActivity(previous, next, state.activity, now, planned);
  return { ...state, history, activity: appendActivity(activity, notices, now) };
}

function editNotices(action: DiagramEdit, previous: Diagram, next: Diagram) {
  if (action === "undo" || !("utterance" in action)) return [];
  if ("plan" in action) return unplacedBoardGroups(next, action.plan).map(label => `Could not group all requested services in ${label}.`);
  if (!action.utterance) return [];
  const id = "changes" in action ? action.id : "remove" in action ? action.remove : undefined;
  const item = id && boardItems(previous).find(entry => entry.id === id);
  if (!item) return [];
  const label = boardLabel(item) || item.kind;
  if ("remove" in action) return previous !== next ? [`Removed ${label}.`] : [];
  return [previous === next ? `Could not move ${label} to that point.` : `Moved ${label}.`];
}

function edit(history: Snapshot[], action: DiagramEdit): Snapshot[] {
  if (action === "undo") return history.length > 1 ? history.slice(0, -1) : history;
  const last = history[history.length - 1], current = last.diagram;
  if ("gesture" in action) {
    const diagram = eraseMarks(current, action.from, action.to);
    if (diagram === current) return history;
    const previous = action.gesture === last.gesture ? history.slice(0, -1) : history.slice(-79);
    return [...previous, { diagram, memory: rememberBoardChange(current, diagram, last.memory, undefined, undefined, true), gesture: action.gesture }];
  }
  const diagram = updateDiagram(current, action);
  const utterance = "text" in action ? action.text : action.utterance;
  const references = utterance && "plan" in action ? planTurnReferences(diagram, action.plan)
    : utterance && "changes" in action && current !== diagram ? { ids: [action.id] } : undefined;
  const clearing = "remove" in action && action.remove === null;
  const manual = "remove" in action || "link" in action || ("changes" in action && action.changes.reverse === true);
  const memory = clearing ? last.memory && { lastAdded: [], lastEdited: [] }
    : rememberBoardChange(current, diagram, last.memory, utterance, references, manual);
  if (current !== diagram) return [...history.slice(-79), { diagram, memory }];
  return memory === last.memory ? history : [...history.slice(0, -1), { ...last, memory }];
}

function useStrokeInput(boardVisible: RefObject<boolean>, dispatch: Dispatch<Stroke | Erase>, nextObjectId: () => string, color?: BoardColor) {
  const [draft, setDraft] = useState<Point[]>([]);
  const stroke = useRef<Point[]>([]);
  const strokeColor = useRef<BoardColor>(undefined);
  type Input = "hand" | "pointer";
  const eraser = useRef<{ gesture: symbol; at: Point; input: Input } | null>(null);
  const endErase = useCallback(() => { eraser.current = null; }, []);
  const lift = useCallback(() => {
    if (!stroke.current.length) return;
    dispatch({ stroke: stroke.current, id: nextObjectId(), color: strokeColor.current });
    stroke.current = [];
    setDraft([]);
  }, [dispatch, nextObjectId]);
  const pointerInk = useCallback((at: Point | null) => {
    if (eraser.current?.input === "pointer") return;
    if (!at || !boardVisible.current) return lift();
    eraser.current = null;
    const prev = stroke.current.at(-1);
    if (prev && Math.hypot(prev.x - at.x, prev.y - at.y) < .002) return;
    if (!prev) strokeColor.current = color;
    stroke.current.push(at);
    setDraft([...stroke.current]);
  }, [boardVisible, color, lift]);
  const eraseAt = useCallback((at: Point | null, input: Input = "hand") => {
    if (eraser.current?.input === "pointer" && input === "hand") return;
    if (!at || !boardVisible.current || stroke.current.length) {
      if (eraser.current?.input === input) endErase();
      return;
    }
    const previous = eraser.current?.input === input ? eraser.current : null;
    const gesture = previous?.gesture ?? Symbol();
    dispatch({ gesture, from: previous?.at ?? at, to: at });
    eraser.current = { gesture, at, input };
  }, [boardVisible, dispatch, endErase]);
  return { draft, draftColor: strokeColor.current, pointerInk, eraseAt, endErase, lift };
}

type InsertOptions = { icon?: BoardIcon; text?: string; autoPlace?: boolean; utterance?: string };

function styledPlacement(item: BoardObject, options?: InsertOptions): BoardObject {
  if (item.kind === "icon" && options?.icon) return { ...item, icon: options.icon, text: voiceIconLabel(options.icon, options.utterance) };
  const text = options?.text?.trim();
  if (item.kind === "text" && text) return { ...item, text: [...text].slice(0, maxBoardText).join("") };
  return item;
}

function useBoardEdits(initialDiagram: Diagram, retainDraft: boolean, persistentHistory: boolean) {
  const [board, setBoard] = useState<BoardState>(() => ({
    history: [(retainDraft && loadBoardDraft()) || { diagram: initialDiagram }], activity: [], audit: [],
  }));
  const currentBoard = useRef(board);
  const storage = useRef<Storage | undefined>(undefined);
  useLayoutEffect(() => {
    const active = persistentHistory ? openBoardAuditStorage() : undefined;
    storage.current = active;
    function refresh() {
      let audit: BoardAuditEntry[];
      try {
        audit = active ? readBoardAudit(active) : persistentHistory ? readSessionAudit() : [];
      } catch { return; }
      currentBoard.current = { ...currentBoard.current, audit };
      setBoard(currentBoard.current);
    }
    refresh();
    function onStorage(event: StorageEvent) {
      if (active && storage.current === active && isBoardAuditStorageEvent(event, active)) refresh();
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [persistentHistory]);
  const dispatch = useCallback((action: BoardAction) => {
    const previous = currentBoard.current;
    let next = reduceBoard(previous, { action, now: Date.now() });
    if (next.audit !== previous.audit && persistentHistory) {
      const entry = action === "clearAudit" ? null : next.audit.at(-1)!;
      const saved = persistAuditTurn(storage.current, entry, next.audit);
      storage.current = saved.storage;
      next = { ...next, audit: saved.audit };
    }
    currentBoard.current = next;
    setBoard(next);
  }, [persistentHistory]);
  return { board, dispatch };
}

export function useBoardDrawing(visible: boolean, initialDiagram = emptyDiagram, color?: BoardColor, retainDraft = false, persistentHistory = true) {
  const { board, dispatch } = useBoardEdits(initialDiagram, retainDraft, persistentHistory);
  const { history, activity, audit } = board;
  const snapshot = history[history.length - 1];
  useLayoutEffect(() => { if (retainDraft) saveBoardDraft(snapshot); }, [retainDraft, snapshot]);
  const boardVisible = useRef(visible);
  const objectId = useRef(0);
  const nextObjectId = useCallback(() => retainDraft ? crypto.randomUUID() : `object-${++objectId.current}`, [retainDraft]);
  const aim = useRef<{ at: Point; time: number } | null>(null);
  const { draft, draftColor, pointerInk, eraseAt, endErase, lift } = useStrokeInput(boardVisible, dispatch, nextObjectId, color);
  const notePoint = useCallback((at: Point) => { aim.current = { at, time: performance.now() }; }, []);
  const resetAim = useCallback(() => { lift(); aim.current = null; endErase(); }, [endErase, lift]);
  useLayoutEffect(() => {
    boardVisible.current = visible;
    resetAim();
  }, [visible, resetAim]);
  function currentAim() {
    const target = aim.current;
    return target && performance.now() - target.time < 6000 ? target.at : undefined;
  }
  function narrate(text: string, selectedId?: string) {
    if (!boardVisible.current || !text.trim()) return;
    dispatch({ text, selectedId });
  }
  function completeIcon(iconTarget: string, icon: BoardIcon, utterance?: string) {
    dispatch({ iconTarget, icon, utterance });
  }
  function applyAssistant(result: BoardAssistResult, at?: Point, utterance?: string) {
    endErase();
    dispatch({ plan: result, idPrefix: nextObjectId(), at, utterance });
  }
  function undo() {
    if (!boardVisible.current) return;
    endErase();
    dispatch("undo");
  }
  function clearBoard() {
    if (!boardVisible.current) return;
    resetAim();
    dispatch({ remove: null });
  }
  function insert(tool: BoardTool, at: Point, options?: InsertOptions) {
    const id = nextObjectId();
    const inserted = styledPlacement(createBoardObject(tool, id, at), options);
    dispatch({ inserted: inserted.kind === "icon" ? inserted : { ...inserted, color }, autoPlaceAt: options?.autoPlace ? at : undefined, utterance: options?.utterance });
    return id;
  }
  function insertObject(tool: BoardTool, at: Point, options?: InsertOptions) {
    if (boardVisible.current) return insert(tool, at, options);
  }
  function updateObject(id: string, changes: ObjectChanges, utterance?: string) {
    if (boardVisible.current) dispatch({ id, changes, utterance });
  }
  function removeObject(id: string, utterance?: string) {
    if (!boardVisible.current) return;
    endErase();
    dispatch({ remove: id, utterance });
  }
  function insertSpoken(command: SpokenBoardInsertion, utterance?: string, placement?: Point) {
    const at = command.tool === "text" && command.title ? { x: .5, y: .13 } : placement ?? { x: .5, y: .5 };
    return insert(command.tool, at, { text: command.tool === "text" ? command.text : undefined, autoPlace: true, utterance });
  }
  function linkIcons(from: string, to: string) {
    if (boardVisible.current) dispatch({ link: { id: nextObjectId(), from, to } });
  }
  const { diagram, memory } = snapshot;
  return { diagram, memory, undo, clearBoard, canUndo: history.length > 1,
    draft, draftColor, activity, audit, clearAudit: () => dispatch("clearAudit"),
    noteActivity: (status: string, showWhenHidden?: boolean, utterance?: string) => dispatch({ status, showWhenHidden, utterance }),
    notePoint, narrate, pointerInk,
    insertSpokenIcon: (at: Point, icon: BoardIcon, autoPlace?: boolean, utterance?: string) => insert("icon", at, { icon, autoPlace, utterance }),
    eraseAt, resetAim, insertObject, insertSpoken, updateObject, removeObject, linkIcons, applyAssistant, completeIcon, currentAim };
}

