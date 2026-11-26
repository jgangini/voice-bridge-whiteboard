import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { boardHeight, boardWidth } from "./boardGeometry";
import { BoardIconGlyph } from "./BoardIconGlyph";
import { BoardFooterNotice } from "./BoardFooterNotice";
import { itemSize, maxBoardText, type BoardItem, type BoardTool, type ObjectChanges } from "./boardObjects";
import { boardIcons, boardIconSuggestions, findBoardIcon, iconInfo, iconOptionLabel, isBoardIcon, type BoardIcon } from "./boardIcons";
import { boardServiceInstance, instanceLabel, maxServiceTagLength, serviceTag, serviceTagPattern } from "./boardServiceInstances";
import pencilIcon from "../../assets/lucide-pencil.svg?no-inline";

import undoIcon from "../../assets/lucide-undo-2.svg?no-inline";
import showIcon from "../../assets/lucide-eye.svg?no-inline";
import hideIcon from "../../assets/lucide-eye-off.svg?no-inline";
import trashIcon from "../../assets/lucide-trash.svg?no-inline";

function ClearDiagramButton({ disabled, clear }: { disabled: boolean; clear: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  return <>
    <button type="button" className="icon-button remove-key" aria-label="Clear diagram" title="Clear diagram"
      disabled={disabled} onClick={() => dialog.current?.showModal()}>
      <span aria-hidden="true" style={{ maskImage: `url("${trashIcon}")` }} />
    </button>
    <dialog ref={dialog} className="board-clear-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}>
      <h2 id={titleId}>Clear the whiteboard?</h2>
      <p id={descriptionId}>This removes everything on the board. You can restore it with Undo.</p>
      <div className="actions">
        <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" className="remove-key" onClick={() => { dialog.current?.close(); clear(); }}>Clear</button>
      </div>
    </dialog>
  </>;
}

export function DiagramActions({ visible, canUndo, undo, onToggle, capture, canClear, clear }: {
  visible: boolean; canUndo: boolean; undo: () => void; onToggle: () => void;
  capture: ReactNode; canClear: boolean; clear: () => void;
}) {
  const action = visible ? "Hide diagram" : "Show diagram";
  return <div className="board-toolbox">
    <p className="field" id="board-actions-label">Actions</p>
    <div className="board-tool-grid" role="group" aria-labelledby="board-actions-label">
      {capture}
      <button type="button" className="icon-button" aria-label={action} title={action} onClick={onToggle}>
        <img className="board-tool-glyph" src={visible ? hideIcon : showIcon} alt="" />
      </button>
      <button type="button" className="icon-button" aria-label="Undo" title="Undo" disabled={!visible || !canUndo} onClick={undo}>
        <img className="board-tool-glyph" src={undoIcon} alt="" />
      </button>
      <ClearDiagramButton disabled={!visible || !canClear} clear={clear} />
    </div>
  </div>;
}

export const toolNames = {
  square: "Square", rectangle: "Rectangle", triangle: "Triangle", circle: "Circle",
  line: "Line", text: "Text", icon: "Icon", service: "Service", connection: "Connection",
} satisfies Record<BoardItem["kind"], string>;

const toolGlyphs = {
  square: <rect x="4" y="4" width="16" height="16" rx="1" />,
  rectangle: <rect x="3" y="6" width="18" height="12" rx="1" />,
  triangle: <path d="M12 4 21 20H3Z" />,
  circle: <circle cx="12" cy="12" r="8" />,
  line: <path d="M4 18 20 6" />,
  text: <path d="M5 7V5h14v2M12 5v14m-3 0h6" />,
  icon: <BoardIconGlyph />,
} satisfies Record<BoardTool, ReactNode>;
export type ToolMode = BoardTool | "draw" | "erase";
const tools: ToolMode[] = ["draw", "erase", "line", "square", "rectangle", "triangle", "circle", "text", "icon"];

function ToolGlyph({ tool }: { tool: ToolMode }) {
  if (tool === "draw" || tool === "erase") {
    const src = tool === "draw" ? pencilIcon : iconInfo("lucide:eraser").src;
    return <img className={`board-tool-glyph${tool === "erase" ? " board-tool-glyph--mono" : ""}`} src={src} alt="" />;
  }
  return <svg className="board-tool-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{toolGlyphs[tool]}</svg>;
}

const iconOptions = Object.entries(boardIcons);

type IconSearch = (text: string) => Promise<unknown>;
type TextObject = Extract<BoardItem, { kind: "text" }>;
type PropertyObject = Exclude<BoardItem, TextObject>;
type SizedObject = Exclude<PropertyObject, { kind: "connection" }>;

function IconTypeField({ icon, searching, onChange }: { icon: BoardIcon; searching: boolean; onChange: () => void }) {
  const listId = useId();
  const [query, setQuery] = useState(iconOptionLabel(icon));
  const suggestions = useMemo(() => boardIconSuggestions(query), [query]);
  return <label className="field">
    <span>Icon type</span>
    <input name="icon-name" value={query} required list={listId} maxLength={180} readOnly={searching} onChange={event => {
      event.currentTarget.setCustomValidity("");
      setQuery(event.currentTarget.value);
      onChange();
    }} />
    <datalist id={listId}>
      {suggestions.map(candidate => <option key={candidate} value={iconOptionLabel(candidate)} />)}
    </datalist>
  </label>;
}

async function searchIconMatch(query: string, search: IconSearch) {
  try {
    const icon = await search(query);
    return isBoardIcon(icon) ? { icon, notice: "" } : { notice: "No unique match. Try a service name or a provider and service." };
  } catch (failure) {
    return { notice: failure instanceof Error ? failure.message : "Could not search for an icon with OpenAI." };
  }
}

export function BoardObjectTools({ enabled, tool, arm }: {
  enabled: boolean;
  tool: ToolMode | null;
  arm: (tool: ToolMode | null) => void;
}) {
  return <div className="board-toolbox">
    <p className="field" id="board-drawing-tools-label">Tools</p>
    <div className="board-tool-grid" role="group" aria-labelledby="board-drawing-tools-label">
      {tools.map(kind => {
        const pressed = tool === kind;
        const label = kind === "draw" ? "Draw" : kind === "erase" ? "Eraser" : toolNames[kind];
        return <button key={kind} className="icon-button" type="button" disabled={!enabled} aria-pressed={pressed}
          aria-label={label} title={label} onClick={() => arm(pressed ? null : kind)}>
          <ToolGlyph tool={kind} />
        </button>;
      })}
    </div>
  </div>;
}

type EditorActions = { onApply: (changes: ObjectChanges, focusStage?: boolean) => void; close: () => void };

function InlineTextEditor({ object, onApply, close }: EditorActions & { object: TextObject }) {
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [text, setText] = useState(object.text);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);

  const width = Math.min(boardWidth, Math.max(itemSize({ ...object, text }).width + 12, object.size * 2));
  const left = Math.min(boardWidth - width, Math.max(0, object.center.x - width / 2));
  const style = { left: `${left / boardWidth * 100}%`, width: `${width / boardWidth * 100}%`,
    top: `clamp(.75em, ${object.center.y / boardHeight * 100}%, calc(100% - .75em))`,
    fontSize: `${object.size / boardWidth * 100}cqw`, color: object.color };

  function save(focusStage: boolean) {
    if (finished.current) return;
    finished.current = true;
    onApply({ text }, focusStage);
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      finished.current = true;
      close();
    }
    if (event.key === "Enter") {
      event.preventDefault();
      save(true);
    }
  }

  return <input ref={input} className="board-inline-text" aria-label="Text content" data-drawing-color={object.color} style={style} value={text}
    maxLength={maxBoardText} onChange={event => setText(event.target.value)} onKeyDown={keyDown}
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onBlur={() => save(false)} />;
}

type IconSearchProps = { searchIcon?: IconSearch; noticeTarget: HTMLSpanElement | null };

type InstanceActions = { duplicateService?: (label: string, icon: BoardIcon) => void; tagInUse?: (label: string, includeSelf: boolean) => boolean };

export function BoardObjectEditor({ object, ...actions }: EditorActions & IconSearchProps & InstanceActions & { object: BoardItem }) {
  return object.kind === "text" ? <InlineTextEditor object={object} {...actions} />
    : <ObjectPropertiesEditor object={object} {...actions} />;
}

function ObjectPropertiesEditor({ object, onApply, close, ...search }: EditorActions & IconSearchProps & InstanceActions & {
  object: PropertyObject;
}) {
  const editor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    editor.current?.querySelector<HTMLElement>("input, select, button")?.focus({ preventScroll: true });
  }, []);
  return <div ref={editor} className="board-object-editor" data-side={object.center.x < boardWidth / 2 ? "right" : "left"}
    onPointerDown={event => event.stopPropagation()} onKeyDown={event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    }}>
    <ObjectProperties object={object} onApply={onApply} {...search} />
    <button type="button" onClick={close}>Cancel</button>
  </div>;
}

function ObjectProperties({ object, onApply, ...search }: IconSearchProps & InstanceActions & {
  object: PropertyObject; onApply: (changes: ObjectChanges) => void;
}) {
  if (object.kind === "connection") return <div className="board-properties" role="group" aria-label="Connection properties">
    <label className="field"><span>Line style</span>
      <select value={object.animated ? "animated" : "solid"} onChange={event => onApply({ animated: event.target.value === "animated" })}>
        <option value="animated">Animated dashes</option>
        <option value="solid">Solid</option>
      </select>
    </label>
    <button type="button" onClick={() => onApply({ reverse: true })}>Reverse direction</button>
  </div>;
  return <SizedObjectProperties key={object.id} object={object} onApply={onApply} {...search} />;
}

function ObjectSizeFields({ object, readOnly }: { object: SizedObject; readOnly: boolean }) {
  const { width, height } = itemSize(object);
  const independentDimensions = object.kind === "rectangle" || object.kind === "triangle";
  const dimension = object.kind === "line" ? "Length" : independentDimensions ? "Width" : "Size";
  const measure = Math.round("size" in object ? object.size : width);
  const roundedHeight = Math.round(height);
  return <div className={independentDimensions ? "fields fields--two" : "fields"}>
    <label className="field"><span>{dimension}</span>
      <input key={measure} name="measure" type="number" min="1" step="any" required defaultValue={measure} readOnly={readOnly} />
    </label>
    {independentDimensions && <label className="field"><span>Height</span>
      <input key={roundedHeight} name="height" type="number" min="1" step="any" required defaultValue={roundedHeight} />
    </label>}
  </div>;
}

function readObjectChanges(form: HTMLFormElement, usesOwnSize: boolean): ObjectChanges {
  const values = new FormData(form);
  const changes: ObjectChanges = { [usesOwnSize ? "size" : "width"]: Number(values.get("measure")) };
  const height = values.get("height");
  if (height !== null) changes.height = Number(height);
  const text = values.get("text");
  if (typeof text === "string") changes.text = text;
  const icon = values.get("icon");
  if (isBoardIcon(icon)) changes.icon = icon;
  return changes;
}

function submitServiceTag(event: FormEvent<HTMLFormElement>, changes: ObjectChanges,
  instance: NonNullable<ReturnType<typeof boardServiceInstance>>, actions: InstanceActions) {
  const field = event.currentTarget.elements.namedItem("service-tag");
  if (!(field instanceof HTMLInputElement)) return;
  const duplicate = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "duplicate";
  if (!field.value && !duplicate) return;
  const tag = serviceTag(field.value);
  const label = tag && instanceLabel(instance.service.name, tag);
  const error = !label ? "Enter a tag of one or two words."
    : actions.tagInUse?.(label, duplicate) ? "This service already uses that tag." : "";
  if (error || !label) {
    field.setCustomValidity(error);
    field.reportValidity();
    return true;
  }
  if (duplicate) {
    actions.duplicateService?.(label, instance.service.icon);
    return true;
  }
  changes.text = label;
}

function SizedObjectProperties({ object, onApply, searchIcon, noticeTarget, duplicateService, tagInUse }: IconSearchProps & InstanceActions & {
  object: SizedObject; onApply: (changes: ObjectChanges) => void;
}) {
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState("");
  const revision = useRef(0);
  const canSearch = Boolean(searchIcon);
  const instance = object.kind === "icon" || object.kind === "service" ? boardServiceInstance(object.text, object.icon) : undefined;
  useLayoutEffect(() => {
    if (!canSearch) {
      setSearching(false);
      setNotice("");
    }
    return () => { revision.current++; };
  }, [canSearch]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (searching) return;
    const form = event.currentTarget;
    const changes = readObjectChanges(form, "size" in object);
    if (instance && submitServiceTag(event, changes, instance, { duplicateService, tagInUse })) return;
    if (object.kind !== "icon") return onApply(changes);

    const field = form.elements.namedItem("icon-name");
    if (!(field instanceof HTMLInputElement)) return;
    const query = field.value.trim();
    const local = query === iconOptionLabel(object.icon) ? object.icon : findBoardIcon(query);
    if (local) return onApply({ ...changes, icon: local });
    if (!searchIcon || !query) {
      setNotice("Choose a matching icon or include its provider.");
      return;
    }
    const current = ++revision.current;
    setSearching(true);
    setNotice("");
    const match = await searchIconMatch(query, searchIcon);
    if (revision.current !== current) return;
    setSearching(false);
    setNotice(match.notice);
    if (match.icon) onApply({ ...changes, icon: match.icon });
  }

  return <form className="board-properties" aria-label="Object properties" onSubmit={event => void submit(event)}>
    {(object.kind === "icon" || object.kind === "service") && <label className="field">
      <span>Text content</span><input key={object.text} name="text" defaultValue={instance?.tag ? instance.service.name : object.text}
        maxLength={maxBoardText} required={object.kind !== "icon"} readOnly={searching} />
    </label>}
    {object.kind === "icon" && <IconTypeField key={object.icon} icon={object.icon} searching={searching} onChange={() => setNotice("")} />}
    {object.kind === "service" && <label className="field">
      <span>Icon type</span><select key={object.icon} name="icon" defaultValue={object.icon}>
        {iconOptions.filter(([value]) => value === "aidp" || value === "storage")
          .map(([value, { name }]) => <option key={value} value={value}>{name}</option>)}
      </select>
    </label>}
    <ObjectSizeFields object={object} readOnly={searching} />
    {instance && <label className="field"><span>Service tag</span>
      <input name="service-tag" defaultValue={instance.tag} placeholder="One or two words" pattern={serviceTagPattern}
        maxLength={maxServiceTagLength} readOnly={searching} onChange={event => event.target.setCustomValidity("")} />
    </label>}
    <button type="submit" disabled={searching}>Apply changes</button>
    {instance && duplicateService && <button type="submit" value="duplicate" disabled={searching}>Duplicate service</button>}
    <BoardFooterNotice target={noticeTarget} text={searching ? "Searching with OpenAI…" : notice} />
  </form>;
}
