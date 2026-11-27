import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBoardCapture, type CameraStatus } from "./useBoardCapture";
import { BoardDiagram } from "./BoardDiagram";
import type { Diagram, Point } from "./boardDocument";
import { useBoardDrawing } from "./useBoardDrawing";
import { BoardDrawingSurface } from "./BoardDrawingSurface";
import { routeBoardPhrase } from "./boardVoiceRouting";
import { BoardObjectEditor, BoardObjectTools, DiagramActions, toolNames, type ToolMode } from "./BoardObjectTools";
import { BoardFooterNotice } from "./BoardFooterNotice";
import { boardItems, hasServiceTag, type BoardColor, type BoardItem, type BoardTool } from "./boardObjects";
import type { Send } from "./bridge";
import { useBoardAssistant } from "./useBoardAssistant";
import { useBoardIconPlacement, type Placement } from "./useBoardIconPlacement";
import { useBoardHandObjects } from "./useBoardHandObjects";
import playIcon from "../../assets/lucide-play.svg?no-inline";
import "./whiteboard.css";

const HandCamera = lazy(() => import("./HandCamera").then(module => ({ default: module.HandCamera })));

function CaptureButton({ capturing, toggle }: { capturing: boolean; toggle: () => void }) {
  const action = capturing ? "Stop camera" : "Start camera";
  return <button type="button" className={`icon-button${capturing ? "" : " primary"}`}
    aria-label={action} title={action} onClick={toggle}>
    {capturing ? <span className="stop-icon" aria-hidden="true" /> : <img className="board-tool-glyph" src={playIcon} alt="" />}
  </button>;
}

function BoardPlaceholder({ drawing }: { drawing: boolean }) {
  return <div className="board-empty">
    <strong>{drawing ? "Draw here" : "Choose a drawing tool"}</strong>
    {drawing && <span>Drag to sketch or choose a drawing tool.</span>}
  </div>;
}

function AssistantControls({ optedIn, onToggle }: {
  optedIn: boolean; onToggle: () => void;
}) {
  return <div className="board-toolbox board-assist">
    <p className="field" id="board-assist-title">AI Assistant</p>
    <button type="button" className="nav-switch" role="switch" aria-labelledby="board-assist-title" aria-checked={optedIn}
      aria-description="Allows sending dictated text, diagram labels, and icon searches to OpenAI." onClick={onToggle}><span aria-hidden="true" /></button>
  </div>;
}

function useHandPlacement({ pointAt, usedLink, canPlace, reserve }: {
  pointAt: (point: Point | null) => boolean; usedLink: { current: boolean }; canPlace: boolean;
  reserve: (tool: Placement["tool"], at: Point) => void;
}) {
  const [placement, setPlacement] = useState<Placement | undefined>();
  const live = useRef<Placement | undefined>(undefined);

  function set(next?: Placement) {
    live.current = next;
    setPlacement(next);
  }

  function aim(tool: Placement["tool"], at: Point | null) {
    const linking = tool === "icon" && pointAt(at);
    set(at && !linking ? { tool, at } : undefined);
  }

  function place(tool: Placement["tool"], at: Point) {
    if (!canPlace || (tool === "icon" && usedLink.current)) return;
    reserve(tool, at);
  }

  return { placement, live, aim, place, clear: () => set() };
}

function useBoardTools(drawing: ReturnType<typeof useBoardDrawing>, { reserveIcon, clearReservation, resetHand }: {
  reserveIcon: (at: Point) => void; clearReservation: () => void; resetHand: () => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<ToolMode | null>("draw");
  const [selectedId, setSelectedId] = useState("");
  const [editing, setEditing] = useState(false);
  const items = useMemo(() => boardItems(drawing.diagram), [drawing.diagram]);
  const selected = items.find(item => item.id === selectedId);
  const erasing = mode === "erase";
  const drawEnabled = mode === "draw";
  const tool = erasing || drawEnabled ? null : mode;

  function focusStage() { stageRef.current?.focus({ preventScroll: true }); }

  function arm(next: typeof mode) {
    clearReservation();
    setMode(next);
    setSelectedId("");
    setEditing(false);
    focusStage();
  }

  function place(at: Point) {
    if (!tool) return;
    if (tool === "icon") {
      reserveIcon(at);
      setMode(null);
      return;
    }
    const id = drawing.insertObject(tool, at);
    if (!id) return;
    setSelectedId(id);
    setMode(null);
    focusStage();
  }

  function closeEditor(restoreFocus = true) {
    setEditing(false);
    if (restoreFocus) focusStage();
  }

  function removeSelected(id: string, utterance?: string) {
    drawing.removeObject(id, utterance);
    resetHand();
    setSelectedId("");
    setEditing(false);
  }

  return { stageRef, mode, setMode, tool, erasing, canSelect: !tool && !erasing, canHandPlace: !editing && !selected,
    onInk: drawEnabled ? drawing.pointerInk : undefined, setSelectedId, editing, setEditing, items, selected,
    arm, place, closeEditor, removeSelected };
}

export default function Whiteboard({ active, language, visible, onVisibilityChange, cameraStatus, setCameraStatus, noticeTarget, openAiConfigured, send, initialDiagram, color, model, effort, retainDraft, persistentHistory }: {
  active: boolean; language: string; visible: boolean; onVisibilityChange: (visible: boolean) => void;
  cameraStatus: CameraStatus; setCameraStatus: (status: CameraStatus) => void;
  noticeTarget: HTMLSpanElement | null;
  openAiConfigured: boolean; send: Send; initialDiagram?: Diagram; color: BoardColor;
  model: string; effort: string; retainDraft?: boolean; persistentHistory?: boolean;
}) {
  const drawing = useBoardDrawing(visible, initialDiagram, color, retainDraft, persistentHistory);
  const { diagram, undo, canUndo, draft, activity, audit, notePoint, eraseAt, resetAim,
    insertObject, updateObject } = drawing;
  const [eraser, setEraser] = useState<Point | null>(null);
  const eraseWithFinger = useCallback((point: Point | null) => {
    setEraser(point);
    eraseAt(point);
  }, [eraseAt]);
  const { stageRef, mode, setMode, tool, erasing, canSelect, canHandPlace, onInk, setSelectedId, editing, setEditing, items, selected,
    arm, place, closeEditor, removeSelected } = useBoardTools(drawing, {
    reserveIcon: at => reserve("icon", at), clearReservation: () => clear(), resetHand: () => handObjects.reset(),
  });
  const { reserve, acceptPhrase, complete, clear } = useBoardIconPlacement(
    (at, icon, autoPlace, utterance) => setSelectedId(drawing.insertSpokenIcon(at, icon, autoPlace, utterance)), drawing.completeIcon,
    (at, text, utterance) => setSelectedId(insertObject("text", at, { text, utterance }) ?? ""), drawing.noteActivity,
  );
  const assistant = useBoardAssistant({
    active, configured: openAiConfigured, send, diagram, memory: drawing.memory, model, effort,
    apply: drawing.applyAssistant, completeIcon: complete, noteActivity: drawing.noteActivity,
  });
  const capture = useBoardCapture({ active, language, cameraStatus, setCameraStatus, onPhrase, resetAim, assistantEnabled: assistant.enabled,
    onStart: () => { onVisibilityChange(false); assistant.setOptedIn(false); },
    discard: () => { assistant.discard(); clear(); } });
  const handObjects = useBoardHandObjects({
    enabled: active && visible && capture.camera && !editing, items, update: updateObject,
    connect: drawing.linkIcons, select: id => { clear(); setSelectedId(id); },
  });
  const handAim = useHandPlacement({ pointAt: point => handObjects.pointAt(point, !selected), usedLink: handObjects.usedLink,
    canPlace: visible && canHandPlace, reserve: (tool, at) => { reserve(tool, at); setSelectedId(""); setMode(null); } });

  useEffect(() => {
    if (active && visible) return;
    setEditing(false);
    clear();
  }, [active, visible, clear]);

  function onPhrase(text: string) {
    if (!active) return;
    routeBoardPhrase(text, { drawing, assistant, acceptPhrase, placement: visible ? handAim.live.current : undefined,
      selected: visible ? selected : undefined,
      remove: removeSelected,
      select: id => { setEditing(false); setSelectedId(id); } });
  }

  function undoBoard() {
    assistant.discard();
    clear();
    setEditing(false);
    undo();
  }

  function changeDrawingVisibility(next: boolean) {
    onVisibilityChange(next);
  }

  function clearBoard() {
    assistant.discard();
    handObjects.reset();
    handAim.clear();
    arm(null);
    drawing.clearBoard();
  }

  if (!active) return null;
  const empty = diagram.ink.length + items.length + diagram.sketchArrows.length + draft.length === 0;
  const hasArtwork = !empty || assistant.designingDiagram || assistant.designPoints.length > 0;
  const guide = visible ? placementGuide(tool) : "";
  const noticeError = [capture.cameraError, capture.speechError, assistant.error].filter(Boolean).join(" · ");
  const showPlaceholder = visible && !capture.camera && canSelect && empty;
  const editedObject = visible && editing ? selected : undefined;
  const handPlacement = handAim.placement;
  return <section className="whiteboard" aria-label="Whiteboard">
    <BoardFooterNotice target={noticeTarget} text={capture.resolution} tone="muted" />
    <BoardFooterNotice target={noticeTarget} text={capture.listening ? "Listening" : ""} tone="muted" />
    <BoardFooterNotice target={noticeTarget} text={guide} />
    <BoardFooterNotice target={noticeTarget} text={noticeError} tone="error" />
    <div className="board-workspace">
      <div className="board-surround">
        <BoardDrawingSurface stageRef={stageRef} enabled={visible}
          activity={activity} audit={audit} clearAudit={drawing.clearAudit} designing={assistant.designingDiagram} caption={capture.caption?.text}
          tool={tool} erasing={erasing} items={items} selected={selected}
          onAim={notePoint} onInk={onInk} onErase={point => eraseAt(point, "pointer")}
          select={id => { clear(); setSelectedId(id); setEditing(false); }}
          edit={id => { setSelectedId(id); setEditing(true); }}
          remove={removeSelected} place={place} cancelTool={() => arm(null)} update={updateObject}>
          {(preview, markers) => <>
            {capture.camera && <Suspense fallback={null}><HandCamera showOverlay={visible}
              onPoint={notePoint} onPinch={handObjects.pinchAt} onErase={eraseWithFinger}
              onPlacementPoint={handAim.aim} onPlace={handAim.place}
              onVisibility={changeDrawingVisibility}
              onTracking={setCameraStatus} onError={capture.fail} onResolution={capture.onResolution} /></Suspense>}
            <BoardDiagram diagram={diagram} draft={draft} draftColor={drawing.draftColor}
              eraser={markers.eraser ?? (capture.camera ? eraser : null)} visible={visible}
              iconCursor={handPlacement?.tool === "icon" ? handPlacement.at : markers.icon}
              textCursor={handPlacement?.tool === "text" ? handPlacement.at : undefined}
              editable={visible && canSelect}
              designingIcons={assistant.designingIcons} designPoints={assistant.designPoints}
              selectedId={selected?.id} previewObject={preview ?? handObjects.movingIcon} linkPreview={handObjects.linkPreview} />
            {showPlaceholder && <BoardPlaceholder drawing={Boolean(onInk)} />}
            {editedObject && <BoardObjectEditor key={editedObject.id} object={editedObject}
              noticeTarget={noticeTarget}
              searchIcon={assistant.searchIcon}
              tagInUse={(label, includeSelf) => hasServiceTag(items, label, includeSelf ? undefined : editedObject.id)}
              duplicateService={(label, icon) => {
                drawing.applyAssistant({ icon: null, nodes: [{ label, icon }], edges: [] });
                closeEditor();
              }}
              onApply={(changes, focusStage) => { updateObject(editedObject.id, changes); closeEditor(focusStage); }} close={closeEditor} />}
          </>}
        </BoardDrawingSurface>
      </div>
      <aside className="board-tools" aria-label="Whiteboard controls">
        <BoardObjectTools enabled={visible} tool={mode} arm={arm} />
        <DiagramActions visible={visible} canUndo={canUndo} canClear={hasArtwork}
          capture={<CaptureButton capturing={capture.camera} toggle={capture.toggle} />}
          undo={undoBoard} clear={clearBoard}
          onToggle={() => changeDrawingVisibility(!visible)} />
        {openAiConfigured && <AssistantControls optedIn={assistant.optedIn} onToggle={() => assistant.setOptedIn(!assistant.optedIn)} />}
      </aside>
    </div>
  </section>;
}

function placementGuide(tool: BoardTool | null) {
  if (!tool) return "";
  if (tool === "icon") return "Click or press Enter to mark a spot, then name the icon.";
  return `Click the board or press Enter to place ${toolNames[tool].toLowerCase()}.`;
}

