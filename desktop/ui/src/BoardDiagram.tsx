import type { Diagram, Point } from "./boardDocument";
import { changeObject, names } from "./boardScene";
import { arrowHead, arrowStrokeWidth, boardLabelFontSize, defaultIconSize, boardWidth as width, boardHeight as height, serviceMetrics, eraserRadius, toPixels as pixels } from "./boardGeometry";
import { memo, useId, useMemo, useState } from "react";
import { boardItems, handLinkStart, iconLayout, isGroupOutline, isIconItem, isShape, itemSize, type BoardItem, type ConnectionItem, type GroupOutline, type ServiceItem } from "./boardObjects";
import { boardIcons, defaultBoardIcon, iconInfo } from "./boardIcons";
import { instanceBadges, type ServiceBadge } from "./boardServiceInstances";
import { BoardIconGlyph } from "./BoardIconGlyph";
import type { BoardColor } from "./boardColors";

const inkWidth = 2.8;

const Ink = memo(function Ink({ stroke, color }: { stroke: Point[]; color?: BoardColor }) {
  if (!stroke.length) return null;
  const first = pixels(stroke[0]);
  const paint = color ?? "currentColor";
  if (stroke.length === 1) return <circle cx={first.x} cy={first.y} r={inkWidth / 2} fill={paint} data-drawing-color={color} />;
  return <polyline points={stroke.map(p => `${p.x * width},${p.y * height}`).join(" ")}
    stroke={paint} strokeWidth={inkWidth} fill="none" strokeLinecap="round" strokeLinejoin="round" data-drawing-color={color} />;
});

type ObjectItem = Exclude<BoardItem, ConnectionItem>;
type FigureItem = Extract<ObjectItem, { kind: "circle" | "square" | "rectangle" | "triangle" }>;

function FigureMark({ item, hit = false }: { item: FigureItem; hit?: boolean }) {
  const style = hit ? { className: "board-object-hit", "aria-hidden": true as const,
    fill: "none", stroke: "transparent", strokeWidth: 16, pointerEvents: "stroke" }
    : { "data-shape": item.kind, fill: "none", stroke: "currentColor", strokeWidth: inkWidth };
  switch (item.kind) {
    case "circle":
      return <circle {...style} r={item.radius} />;
    case "square":
    case "rectangle":
      return <rect {...style} x={-item.width / 2} y={-item.height / 2} width={item.width} height={item.height} strokeLinejoin="round" />;
    case "triangle":
      return <polygon {...style} points={`0,${-item.height / 2} ${item.width / 2},${item.height / 2} ${-item.width / 2},${item.height / 2}`} strokeLinejoin="round" />;
  }
}

function ObjectMark({ item, badge }: { item: ObjectItem; badge?: ServiceBadge }) {
  if (isShape(item) || item.kind === "triangle") return <FigureMark item={item} />;
  switch (item.kind) {
    case "line":
      return <line data-shape={item.kind} x1={-item.length / 2} x2={item.length / 2}
        stroke="currentColor" strokeWidth={inkWidth} strokeLinecap="round" />;
    case "text":
      return <text className="board-service-name" textAnchor="middle" dominantBaseline="central" fontSize={item.size}
        style={{ fill: item.color }}>{item.text}</text>;
    case "icon": return <IconMark item={item} name={badge?.name} />;
    case "service":
      return <ServiceMark item={item} name={badge?.name} />;
  }
}

function ServiceImage({ src, name, x, y, size, monochrome }: {
  src: string; name?: string; x: number; y: number; size: number; monochrome?: boolean;
}) {
  const [failedSource, setFailedSource] = useState<string>();
  const missing = failedSource === src;
  return <image className={missing || monochrome ? "board-service-icon" : "board-catalog-icon"}
    href={missing ? boardIcons.cloud.src : src} aria-label={name} x={x} y={y} width={size} height={size}
    onError={missing ? undefined : () => setFailedSource(src)} />;
}

function IconMark({ item, name: captionName }: { item: Extract<BoardItem, { kind: "icon" }>; name?: string }) {
  const { name, src, monochrome } = iconInfo(item.icon);
  const { top, baseline, caption } = iconLayout(captionName ? { ...item, text: captionName } : item);
  return <>
    {item.icon === defaultBoardIcon
      ? <svg className="board-tool-cursor" data-ui="board-icon-box" aria-label={name}
        x={-item.size / 2} y={top} width={item.size} height={item.size} viewBox="0 0 24 24"><BoardIconGlyph /></svg>
      : <ServiceImage src={src} name={name} x={-item.size / 2} y={top} size={item.size} monochrome={monochrome} />}
    {caption && <text className="board-service-name board-icon-caption" y={baseline} textAnchor="middle"
      aria-label={item.text} fontSize={caption.fontSize}>
      {caption.lines.length === 1 ? caption.lines[0].text : caption.lines.map((line, index) =>
        <tspan key={index} x={0} y={baseline + index * caption.lineHeight}>{line.text}</tspan>)}
    </text>}
  </>;
}

function ServiceMark({ item, name }: { item: ServiceItem; name?: string }) {
  const label = name ?? item.text;
  const customLabel = label === names[item.service] ? undefined : label;
  const { iconSize, labelBaseline, labelFontSize, lines, lineHeight } = serviceMetrics(item.service, item.size, customLabel);
  return <g data-service={item.service}>
    <ServiceImage src={boardIcons[item.icon].src} x={-iconSize / 2} y={-iconSize / 2} size={iconSize} />
    <text className="board-service-name board-icon-caption" x="0" y={labelBaseline} textAnchor="middle" fontSize={labelFontSize}
      aria-label={item.text}>
      {lines.length === 1 ? lines[0].text : lines.map((line, index) =>
        <tspan key={index} x={0} y={labelBaseline + index * lineHeight}>{line.text}</tspan>)}
    </text>
  </g>;
}

function InstanceBadge({ badge, width, top }: { badge: ServiceBadge; width: number; top: number }) {
  return <g data-ui="board-service-tag" transform={`translate(0 ${top})`} pointerEvents="none">
    <rect x={-width / 2} width={width} height={12} rx={6} fill={badge.color} stroke="#cbd9e8" strokeWidth={.45} />
    <text textAnchor="middle" y={6} dominantBaseline="central" fontSize={8} fontWeight={600} fill={badge.ink}>{badge.text}</text>
  </g>;
}

function DiagramObject({ item, editable, selected, designing, badge }: {
  item: ObjectItem; editable: boolean; selected: boolean; designing: boolean; badge?: ServiceBadge;
}) {
  const size = itemSize(badge && isIconItem(item) ? { ...item, text: badge.name } : item);
  const badgeWidth = badge ? [...badge.text].length * 5.6 + 12 : 0;
  const hitWidth = Math.max(size.width, badgeWidth, 16), hitHeight = Math.max(size.height, 16);
  const top = item.kind === "service" ? -item.size / 2 : -hitHeight / 2;
  const badgeTop = hitHeight / 2 + 2;
  const bottom = badge ? badgeTop + 12 : hitHeight / 2;
  const angle = "angle" in item ? item.angle : 0;
  const handleY = item.kind === "line" ? 0 : size.height / 2;
  const color = "color" in item ? item.color : undefined;
  return <g className="board-object" data-board-object={item.id} data-kind={item.kind} data-selected={selected || undefined}
    data-designing={designing || undefined} color={color} data-drawing-color={color}
    transform={`translate(${item.center.x} ${item.center.y}) rotate(${angle})`}>
    {editable && (isShape(item) || item.kind === "triangle"
      ? <FigureMark item={item} hit />
      : <rect className="board-object-hit" aria-hidden="true" fill="transparent"
          x={-hitWidth / 2} y={top} width={hitWidth} height={bottom - top} pointerEvents="all" />)}
    <ObjectMark item={item} badge={badge} />
    {badge && <InstanceBadge badge={badge} width={badgeWidth} top={badgeTop} />}
    {editable && <rect className="board-object-outline" aria-hidden="true" fill="none" vectorEffect="non-scaling-stroke"
      x={-hitWidth / 2 - 3} y={top - 3} width={hitWidth + 6} height={bottom - top + 6} pointerEvents="none" />}
    {editable && <rect className="board-object-grip" aria-hidden="true" data-board-resize={item.id}
      x={size.width / 2 - 8} y={handleY - 8} width={16} height={16} rx={3} pointerEvents="visible"
      vectorEffect="non-scaling-stroke" />}
  </g>;
}

function DiagramGroup({ item, editable, selected }: { item: GroupOutline; editable: boolean; selected: boolean }) {
  const left = -item.width / 2, top = -item.height / 2;
  return <g className="board-group" data-ui="board-group" data-board-object={item.id} data-kind="group"
    data-selected={selected || undefined} transform={`translate(${item.center.x} ${item.center.y})`}>
    <rect x={left} y={top} width={item.width} height={item.height} className="board-group-boundary" />
    {editable && <FigureMark item={item} hit />}
    <text x={left + 10} y={top + 16} className="board-service-name board-icon-caption board-group-label"
      fontSize={boardLabelFontSize} pointerEvents={editable ? "visiblePainted" : "none"}
      aria-label={item.groupLabel}>{item.groupLabel}</text>
  </g>;
}

function routePath(points: Point[]) {
  return `M${points.map(point => `${point.x},${point.y}`).join(" L")}`;
}

function FlowPulse({ trace, end, step }: { trace: string; end: Point; step: number }) {
  const style = { animationDelay: `${(step % 8) * .22}s` };
  return <g aria-hidden="true" pointerEvents="none">
    <path className="board-flow-packet" d={trace} pathLength={100} style={style} />
    <circle className="board-flow-ripple" cx={end.x} cy={end.y} r={5} style={style} />
  </g>;
}

function DiagramConnection({ item, arrowEnd, editable, selected, step }: {
  item: ConnectionItem;
  arrowEnd: string; editable: boolean; selected: boolean; step: number;
}) {
  const { route } = item;
  const start = route[0], end = route.at(-1)!;
  const trace = routePath(route);
  const arrow = { "data-ui": "board-arrow", "aria-label": item.label, className: item.animated ? "board-flow" : undefined,
    markerEnd: arrowEnd };
  return <g className="board-object" data-board-object={item.id} data-kind={item.kind} data-selected={selected || undefined}>
    {editable && <>
      <path className="board-object-outline board-connection-outline" d={trace} aria-hidden="true" pointerEvents="none" />
      <path className="board-connection-hit" d={trace} stroke="transparent" strokeWidth={18} aria-hidden="true" pointerEvents="stroke" />
    </>}
    {route.length > 2 ? <polyline {...arrow} points={route.map(point => `${point.x},${point.y}`).join(" ")} />
      : <line {...arrow} x1={start.x} y1={start.y} x2={end.x} y2={end.y} />}
    {item.animated && <FlowPulse trace={trace} end={end} step={step} />}
  </g>;
}

function ArrowMarker({ id, color = "currentColor" }: { id: string; color?: string }) {
  return <defs><marker id={id} markerWidth="12" markerHeight="12" viewBox="-11 -6 12 12" refX="0" refY="0"
    orient="auto" markerUnits="userSpaceOnUse"><polygon points={arrowHead.map(p => `${p.x},${p.y}`).join(" ")} fill={color} /></marker></defs>;
}

function SketchRoute({ points, arrowEnd, step, color }: { points: Point[]; arrowEnd: string; step: number; color?: BoardColor }) {
  const markerId = useId();
  const end = points.at(-1);
  if (!end) return null;
  return <g data-drawing-color={color}>
    {color && <ArrowMarker id={markerId} color={color} />}
    <polyline data-ui="sketch-arrow" className="board-flow"
      points={points.map(p => `${p.x},${p.y}`).join(" ")} stroke={color} markerEnd={color ? `url(#${markerId})` : arrowEnd} />
    <FlowPulse trace={routePath(points)} end={end} step={step} />
  </g>;
}

function boardWithPreview(diagram: Diagram, preview?: BoardItem) {
  if (preview?.kind === "connection") return changeObject(diagram, preview.id, { center: preview.center });
  if (preview && isGroupOutline(preview)) return changeObject(diagram, preview.id, { center: preview.center });
  if (preview && "size" in preview) return changeObject(diagram, preview.id, { center: preview.center, size: preview.size });
  return diagram;
}

function freeIconCursor(cursor: Point | null | undefined, designs: { at: Point }[] = []) {
  if (!cursor) return;
  const point = pixels(cursor);
  const overlaps = designs.some(({ at }) => {
    const marker = pixels(at);
    return Math.hypot(marker.x - point.x, marker.y - point.y) < defaultIconSize;
  });
  return overlaps ? undefined : point;
}

function IconDesignMarker({ point }: { point: Point }) {
  const { x, y } = pixels(point);
  const half = defaultIconSize / 2;
  const left = Math.max(0, Math.min(width - defaultIconSize, x - half));
  const top = Math.max(0, Math.min(height - defaultIconSize, y - half));
  return <svg className="board-tool-cursor board-icon-loading" data-ui="board-icon-loading" aria-hidden="true"
    x={left} y={top} width={defaultIconSize} height={defaultIconSize} viewBox="0 0 24 24">
    <BoardIconGlyph />
  </svg>;
}

function HandLinkPreview({ items, preview, arrowEnd }: {
  items: BoardItem[]; preview?: { from: string; at: Point }; arrowEnd: string;
}) {
  if (!preview) return null;
  const source = items.find(item => item.id === preview.from);
  if (!source) return null;
  const end = pixels(preview.at);
  const start = handLinkStart(source, end);
  if ((end.x - start.x) * (end.x - source.center.x) + (end.y - start.y) * (end.y - source.center.y) <= 0) return null;
  return <line data-ui="board-hand-link-preview" className="board-flow" aria-hidden="true"
    x1={start.x} y1={start.y} x2={end.x} y2={end.y} markerEnd={arrowEnd} />;
}

export function BoardDiagram({ diagram, draft, draftColor, eraser, iconCursor, textCursor,
  visible = true, editable = true, selectedId, previewObject, designingIcons, designPoints, linkPreview }: {
  diagram: Diagram; draft: Point[]; draftColor?: BoardColor; eraser?: Point | null;
  iconCursor?: Point | null; textCursor?: Point;
  visible?: boolean; editable?: boolean; selectedId?: string; previewObject?: BoardItem;
  designingIcons?: string[]; designPoints?: { id: string; at: Point }[];
  linkPreview?: { from: string; at: Point };
}) {
  const items = useMemo(() => boardItems(boardWithPreview(diagram, previewObject)), [diagram, previewObject]);
  const badges = useMemo(() => instanceBadges(items.filter(isIconItem)), [items]);
  const connections = items.filter(item => item.kind === "connection");
  const cards = items.filter(item => item.kind === "service");
  const groups = items.filter(isGroupOutline);
  const selected = (item: BoardItem) => editable && item.id === selectedId;
  const renderItem = (item: ObjectItem) => <DiagramObject key={item.id}
    item={previewObject?.kind === item.kind && previewObject.id === item.id && !("size" in previewObject) ? previewObject : item}
    editable={editable} selected={selected(item)} designing={designingIcons?.includes(item.id) ?? false} badge={badges.get(item.id)} />;
  const markerId = useId();
  const arrowEnd = `url(#${markerId})`;
  const cursor = eraser && pixels(eraser);
  const icon = freeIconCursor(iconCursor, designPoints);
  const text = textCursor && pixels(textCursor);
  return <svg className="board-diagram" data-visible={visible} aria-hidden={!visible}
    viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Whiteboard drawing">
    <ArrowMarker id={markerId} />
    {groups.map(item => <DiagramGroup key={item.id} item={item} editable={editable} selected={selected(item)} />)}
    {diagram.ink.map((stroke, i) => <Ink key={i} stroke={stroke} color={diagram.inkColors?.[i]} />)}
    <Ink stroke={draft} color={draftColor} />
    <g fill="none" stroke="currentColor" strokeWidth={arrowStrokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <HandLinkPreview items={items} preview={linkPreview} arrowEnd={arrowEnd} />
      {diagram.sketchArrows.map((points, i) => <SketchRoute key={i} points={points} arrowEnd={arrowEnd} step={i} color={diagram.sketchArrowColors?.[i]} />)}
      {connections.map((item, i) => <DiagramConnection key={item.id} item={item} arrowEnd={arrowEnd}
        editable={editable} selected={selected(item)} step={i} />)}
    </g>
    {items.filter((item): item is ObjectItem => item.kind !== "service" && item.kind !== "connection" && !isGroupOutline(item)).map(renderItem)}
    {cards.map(renderItem)}
    {designPoints?.map(({ id, at }) => <IconDesignMarker key={id} point={at} />)}
    {cursor && <circle data-ui="board-eraser" aria-hidden="true" cx={cursor.x} cy={cursor.y} r={eraserRadius} className="board-tool-cursor" />}
    {icon && <svg data-ui="board-icon-cursor" className="board-tool-cursor" aria-hidden="true"
      x={icon.x - 19} y={icon.y - 19} width={38} height={38} viewBox="0 0 24 24">
      <BoardIconGlyph />
    </svg>}
    {text && <text data-ui="board-text-cursor" aria-hidden="true" className="board-service-name"
      x={text.x} y={text.y} textAnchor="middle" dominantBaseline="central" fontSize={33} fontWeight={700}>T</text>}
  </svg>;
}

