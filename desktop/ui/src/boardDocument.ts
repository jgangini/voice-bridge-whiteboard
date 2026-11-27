import type { BoardColor } from "./boardColors";
import type { Point, Shape } from "./boardGeometry";
import type { BoardIcon } from "./boardIcons";
export type { Point } from "./boardGeometry";

export type Service = "aidp" | "storage";
export type Card = { id: Service; at: Point; text?: string; size?: number; icon?: Service };
export type Arrow = { from: Service; to: Service; via?: Point; animated?: boolean };
export type BoardLink = { id: string; from: string; to: string; via?: Point; animated?: boolean };
export type BoardGroup = { id: string; label: string; members: string[] };
export type IdentifiedShape = Shape & { id: string; color?: BoardColor };
export type Positioned = { id: string; center: Point };
export type ExtraObject = Positioned & (
  | { kind: "triangle"; width: number; height: number; color?: BoardColor }
  | { kind: "line"; length: number; angle: number; color?: BoardColor }
  | { kind: "text"; text: string; size: number; color?: BoardColor }
  | { kind: "icon"; icon: BoardIcon; size: number; text?: string }
);
export type BoardObject = IdentifiedShape | ExtraObject;

export type StrokeColors = (BoardColor | undefined)[];
export type Diagram = { cards: Card[]; arrow: Arrow | null; ink: Point[][]; shapes: IdentifiedShape[]; sketchArrows: Point[][];
  objects: ExtraObject[]; links?: BoardLink[]; groups?: BoardGroup[];
  lastFreehand?: Point[]; inkColors?: StrokeColors; sketchArrowColors?: StrokeColors };
export const emptyDiagram: Diagram = { cards: [], arrow: null, ink: [], shapes: [], sketchArrows: [], objects: [] };
