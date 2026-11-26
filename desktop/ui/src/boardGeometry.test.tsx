import { legacyServiceDiagram } from "./boardTestFixtures";
import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { iconBoundary, serviceMetrics, boardHeight, boardWidth, recognizeShape } from "./boardGeometry";
import { addStroke, emptyDiagram, eraseMarks } from "./boardScene";
import { useBoardDrawing } from "./useBoardDrawing";
import { fitOpenStroke } from "./boardStrokeFit";

const point = (x: number, y: number) => ({ x: x / boardWidth, y: y / boardHeight });
const path = (pairs: number[][]) => pairs.map(([x, y]) => point(x, y));

test("commits a near-horizontal stroke as a clean line and a bowed stroke as erasable curved ink", () => {
  const straight = path([[145, 270], [203, 281], [303, 294], [404, 299], [506, 298], [602, 300], [707, 272], [800, 267], [898, 282]]);
  const bowed = path([[107, 263], [137, 315], [216, 369], [322, 399], [418, 421], [519, 425], [626, 416], [737, 402], [838, 399]]);
  const diagram = addStroke(addStroke(emptyDiagram, straight, true), bowed, true);
  const [line, curve] = diagram.ink;
  expect(line).toEqual([straight[0], straight.at(-1)]);
  expect(curve).toHaveLength(33);
  expect([curve[0], curve.at(-1)]).toEqual([bowed[0], bowed.at(-1)]);
  expect(curve[16].y).toBeGreaterThan(point(0, 397).y);
  expect(eraseMarks(diagram, curve[16], curve[16]).ink).toEqual([line]);
  const angular = path([[200, 200], [230, 240], [255, 275], [270, 298], [285, 276], [312, 240], [340, 205]]);
  expect(fitOpenStroke(angular)).toBe(angular);
});
// Drawn clockwise from the middle of an edge, with uneven spacing and a small closing gap.
const rectangle = path([[151, 105], [177, 104], [228, 102], [251, 105], [255, 115], [251, 141],
  [254, 164], [238, 169], [201, 168], [151, 165], [109, 169], [99, 164], [100, 141],
  [97, 114], [102, 105], [127, 103], [146, 107]]);
const square = path([[330, 147], [331, 115], [333, 104], [348, 101], [380, 103], [413, 105],
  [420, 110], [418, 138], [419, 165], [417, 188], [389, 190], [353, 187],
  [332, 190], [327, 181], [330, 164], [332, 150]]);
const circle = path([[566, 141], [561, 124], [552, 110], [534, 103], [519, 100], [502, 107],
  [488, 121], [482, 139], [484, 157], [493, 174], [509, 183], [526, 187],
  [544, 182], [558, 170], [565, 154], [565, 146]]);

test("recognizes uneven, almost closed hand outlines in either direction in display pixels", () => {
  for (const [stroke, kind] of [[rectangle, "rectangle"], [square, "square"], [circle, "circle"]] as const) {
    expect(recognizeShape(stroke)?.kind).toBe(kind);
    expect(recognizeShape([...stroke].reverse())?.kind).toBe(kind);
    const diagram = addStroke(emptyDiagram, stroke);
    expect(diagram.shapes[0].kind).toBe(kind);
    expect(diagram.ink).toHaveLength(0);
  }
  const tilted = rectangle.map(p => {
    const x = p.x * boardWidth, y = p.y * boardHeight, angle = .45;
    return point(300 + Math.cos(angle) * x - Math.sin(angle) * y, Math.sin(angle) * x + Math.cos(angle) * y);
  });
  const fitted = recognizeShape(tilted);
  expect(fitted?.kind).toBe("rectangle");
  if (fitted?.kind === "rectangle") expect(fitted.angle).toBeCloseTo(27, -1);
});

test("fits the approximate camera outlines with a hooked corner and a short lead-in", () => {
  const hookedBox = path([[110, 59], [150, 100], [211, 130], [229, 136], [295, 113], [303, 148],
    [302, 211], [309, 286], [261, 267], [204, 260], [132, 259], [105, 284], [99, 277],
    [104, 194], [94, 162], [105, 105], [110, 65]]);
  const overshotLoop = path([[620, 120], [633, 157], [645, 180], [668, 147], [682, 144], [699, 150],
    [714, 133], [736, 165], [740, 182], [725, 228], [746, 238], [742, 274], [719, 298], [684, 321],
    [659, 320], [633, 301], [608, 286], [584, 250], [604, 218], [620, 206], [643, 181]]);
  for (const [stroke, kind] of [[hookedBox, "rectangle"], [overshotLoop, "circle"]] as const) {
    expect(recognizeShape(stroke)?.kind).toBe(kind);
    const relocated = stroke.map(p => ({ x: p.x * .78 + .055, y: p.y * .78 + .08 })).reverse();
    expect(recognizeShape(relocated)?.kind).toBe(kind);
  }
  expect(recognizeShape([point(350, 65), ...overshotLoop])).toBeNull();
});

test("keeps lines, arbitrary closed marks, ovals, open shapes and retraced loops as original ink", () => {
  const strokes = [
    [point(102, 99)], path([[100, 100], [120, 130], [150, 102]]),
    path([[100, 100], [130, 115], [171, 138], [140, 145], [100, 160], [101, 130], [100, 100]]),
    path([[100, 100], [145, 130], [190, 160], [190, 100], [145, 130], [100, 160], [100, 100]]),
    path([[110, 120], [145, 140], [122, 185], [182, 151], [190, 110], [150, 167], [111, 123]]),
    circle.map(p => ({ x: p.x * 1.5, y: p.y })), rectangle.slice(0, -4), [...circle, ...circle],
    square.map(p => ({ x: p.x / 6, y: p.y / 6 })),
  ];
  for (const stroke of strokes) {
    const diagram = addStroke(emptyDiagram, stroke);
    expect(diagram.shapes).toHaveLength(0);
    expect(diagram.ink[0]).toBe(stroke);
  }
});

test("a sweep erases crossed ink and outlines while leaving distant cards and arrows intact", () => {
  const graph = legacyServiceDiagram;
  const marks = [circle, square, path([[680, 110], [680, 175]])].reduce((diagram, stroke) => addStroke(diagram, stroke), graph);
  expect(eraseMarks(marks, point(522, 142), point(522, 149))).toBe(marks);
  expect(eraseMarks(marks, point(370, 146), point(372, 140))).toBe(marks);
  const erased = eraseMarks(marks, point(280, 140), point(725, 140));
  expect(erased.shapes).toHaveLength(0);
  expect(erased.ink).toHaveLength(0);
  expect(erased.cards).toBe(graph.cards);
  expect(erased.arrow).toBe(graph.arrow);
});

test("the eraser hits the service icon and its own centered label", () => {
  const graph = legacyServiceDiagram;
  const tap = (x: number, y: number) => eraseMarks(graph, point(x, y), point(x, y));
  expect(tap(200, 270)).toBe(graph);
  expect(tap(229.2, 270)).toBe(graph);
  expect(tap(309.2, 310)).toBe(graph);
  expect(tap(259.2, 315.1)).toBe(graph);
  for (const erased of [tap(230.3, 270), tap(259.2, 314.9), tap(259.2, 270),
    eraseMarks(graph, point(190, 310), point(300, 310))]) {
    expect(erased.cards.map(card => card.id)).toEqual(["storage"]);
    expect(erased.arrow).toBeNull();
  }
  const storageErased = tap(730, 321);
  expect(storageErased.cards.map(card => card.id)).toEqual(["aidp"]);
  expect(storageErased.arrow).toBeNull();
});

test("connectors clear icon edges and protect the label only when the approach crosses it", () => {
  const at = { x: 100, y: 100 };
  const below = { x: 100, y: 400 };
  expect(iconBoundary(at, { x: 400, y: 100 }, serviceMetrics("aidp"))).toEqual({ x: 121, y: 100 });
  expect(iconBoundary(below, at, serviceMetrics("aidp"))).toEqual({ x: 100, y: 379 });
  expect(iconBoundary(at, below, serviceMetrics("storage")).y).toBeCloseTo(148.76);
  const diagonal = { x: 400, y: 400 };
  expect(iconBoundary(at, diagonal, serviceMetrics("aidp")).x).toBeCloseTo(114 + 7 / Math.sqrt(2));
  expect(iconBoundary(at, diagonal, serviceMetrics("storage")).x).toBeCloseTo(120.58 + 7 / Math.sqrt(2));
});

test("crossing or grazing the arrow shaft or head erases the connection alone, in either direction", () => {
  for (const [from, to, headX] of [["aidp", "storage", 665], ["storage", "aidp", 295]] as const) {
    const graph = { ...legacyServiceDiagram, arrow: { from, to } };
    expect(eraseMarks(graph, point(475, 287), point(490, 287))).toBe(graph);
    for (const erased of [
      eraseMarks(graph, point(480, 150), point(480, 385)),
      eraseMarks(graph, point(475, 286), point(490, 286)),
      eraseMarks(graph, point(headX, 251), point(headX, 251)),
    ]) {
      expect(erased.arrow).toBeNull();
      expect(erased.cards).toBe(graph.cards);
    }
  }
});

test("pointer strokes commit once on lift, and one undo restores everything removed in an eraser gesture", () => {
  const { result } = renderHook(() => useBoardDrawing(true, legacyServiceDiagram));
  act(() => rectangle.forEach(p => result.current.pointerInk(p)));
  expect(result.current.diagram.shapes).toHaveLength(0);
  expect(result.current.draft.length).toBeGreaterThan(1);
  act(() => {
    result.current.pointerInk(null);
    circle.forEach(p => result.current.pointerInk(p));
    result.current.pointerInk(null);
  });
  const drawn = result.current.diagram;
  expect(drawn.shapes.map(shape => shape.kind)).toEqual(["rectangle", "circle"]);
  act(() => {
    result.current.eraseAt(point(99, 140));
    result.current.eraseAt(point(565, 145));
    result.current.eraseAt(point(701, 270));
    result.current.eraseAt(null);
  });
  expect(result.current.diagram.shapes).toHaveLength(0);
  expect(result.current.diagram.cards.map(card => card.id)).toEqual(["aidp"]);
  expect(result.current.diagram.arrow).toBeNull();
  act(() => result.current.undo());
  expect(result.current.diagram).toBe(drawn);
  act(() => {
    result.current.eraseAt(point(99, 140));
    result.current.eraseAt(null);
    result.current.eraseAt(point(565, 145));
    result.current.eraseAt(null);
    result.current.undo();
  });
  expect(result.current.diagram.shapes.map(shape => shape.kind)).toEqual(["circle"]);
});

test("hiding a drawing finishes an active stroke and preserves it until the layer is shown again", () => {
  const { result, rerender } = renderHook(useBoardDrawing, { initialProps: true });
  act(() => rectangle.forEach(p => result.current.pointerInk(p)));
  rerender(false);
  const hidden = result.current.diagram;
  expect(hidden.shapes.map(shape => shape.kind)).toEqual(["rectangle"]);
  expect(result.current.draft).toHaveLength(0);
  act(() => {
    expect(result.current.insertObject("square", rectangle[0])).toBeUndefined();
    result.current.eraseAt(rectangle[0]);
    circle.forEach(p => result.current.pointerInk(p));
    result.current.pointerInk(null);
  });
  rerender(true);
  expect(result.current.diagram).toBe(hidden);
  act(() => result.current.applyAssistant({ icon: null, nodes: [{ label: "OCI Object Storage", icon: null }], edges: [] }));
  expect(result.current.diagram.objects).toEqual([expect.objectContaining({ icon: "oci:object-storage" })]);
});

test("a curved shaft between two shape outlines becomes a directed connector; a free line stays ink", () => {
  const scene = [rectangle, circle].reduce((diagram, stroke) => addStroke(diagram, stroke), emptyDiagram);
  const shaft = path([[252, 142], [285, 111], [330, 97], [386, 92], [433, 108], [482, 142]]);
  const drawn = addStroke(scene, shaft);
  const connector = drawn.sketchArrows[0];
  expect(connector.length).toBeGreaterThan(2);
  expect(connector[0]).toEqual({ x: 252, y: 142 });
  expect(connector.at(-1)).toEqual({ x: 482, y: 142 });
  expect(drawn.ink).toHaveLength(0);
  expect(addStroke(drawn, path([[480, 121], [482, 142], [458, 144]]))).toBe(drawn);
  expect(eraseMarks(drawn, point(329, 90), point(330, 100)).sketchArrows).toHaveLength(0);
  expect(eraseMarks(drawn, point(350, 135), point(350, 140))).toBe(drawn);
  expect(addStroke(emptyDiagram, shaft).ink[0]).toBe(shaft);
});

test("a hand-drawn arrowhead gives the shaft a direction in a single stroke and in separate strokes", () => {
  const body = [[70, 210], [90, 180], [143, 159], [200, 160]];
  const head = [[178, 146], [200, 160], [180, 175]];
  const inline = addStroke(emptyDiagram, path([...body, ...head]));
  const free = addStroke(emptyDiagram, path(body));
  const split = addStroke(free, path(head));
  expect(split.sketchArrows).toEqual(inline.sketchArrows);
  expect(split.sketchArrows).toHaveLength(1);
  expect(split.ink).toHaveLength(0);
  expect(split.sketchArrows[0].at(-1)).toEqual({ x: 200, y: 160 });
  const reversed = addStroke(addStroke(emptyDiagram, path([...body].reverse())), path(head));
  expect(reversed.sketchArrows).toEqual(split.sketchArrows);
  expect(eraseMarks(split, point(201, 157), point(201, 157)).sketchArrows).toHaveLength(0);
  const elsewhere = addStroke(free, path([[238, 146], [260, 160], [240, 175]]));
  expect(elsewhere.ink).toHaveLength(2);
  expect(elsewhere.sketchArrows).toHaveLength(0);
});

test("erasing one stroke preserves the color of strokes that remain", () => {
  const first = path([[80, 80], [130, 80]]);
  const second = path([[350, 350], [410, 350]]);
  const red = addStroke(emptyDiagram, first, false, undefined, "#ef3339");
  const mixed = addStroke(red, second, false, undefined, "#ffffff");
  const erased = eraseMarks(mixed, first[0], first[0]);
  expect(erased.ink).toEqual([second]);
  expect(erased.inkColors).toEqual(["#ffffff"]);
  expect(mixed.inkColors).toEqual(["#ef3339", "#ffffff"]);
});

test("undo restores the original free shaft when a second gesture finishes its head", () => {
  const { result } = renderHook(() => useBoardDrawing(true));
  act(() => {
    path([[100, 100], [160, 100], [240, 100]]).forEach(p => result.current.pointerInk(p));
    result.current.pointerInk(null);
  });
  const before = result.current.diagram;
  act(() => {
    path([[218, 87], [240, 100], [218, 114]]).forEach(p => result.current.pointerInk(p));
    result.current.pointerInk(null);
  });
  expect(result.current.diagram.sketchArrows).toHaveLength(1);
  act(() => result.current.undo());
  expect(result.current.diagram).toBe(before);
});

test("preserves the arch and identifies the asymmetric arrowhead from the board reference", () => {
  const body = [[129, 94], [134, 89], [143, 81], [156, 73], [177, 65], [201, 60], [230, 57],
    [263, 56], [290, 56], [306, 59], [320, 62], [334, 66]];
  const head = [[330, 52], [337, 57], [341, 63], [344, 70], [346, 75], [320, 76]];
  const inline = addStroke(emptyDiagram, path([...body, ...head]));
  const arrow = inline.sketchArrows[0];
  expect(arrow.at(-1)).toEqual({ x: 346, y: 75 });
  expect(Math.min(...arrow.map(p => p.y))).toBeLessThan(60);
  const split = addStroke(addStroke(emptyDiagram, path(body)), path(head));
  expect(split.sketchArrows[0].at(-1)).toEqual(arrow.at(-1));
  expect(split.ink).toHaveLength(0);
});

test.each([[368, 156], [362, 159]])("a retraced arrowhead at a rectangle turns the curved stroke into a clean connector (%s, %s)", (x, y) => {
  const scene = {
    ...emptyDiagram,
    shapes: [
      { id: "circle", kind: "circle" as const, center: { x: 167.79, y: 182.17 }, radius: 49.65 },
      { id: "rectangle", kind: "rectangle" as const, center: { x: 452.22, y: 187.08 },
        width: 158.99, height: 87.32, angle: 0 },
    ],
  };
  const stroke = path([[219, 181], [229, 171], [263, 156], [313, 155], [341, 162], [362, 168],
    [373.5123, 171.1907], [x, y], [361.0693, 151.6372], [372, 160], [377.0674, 167.6355],
    [377.0674, 169.4131], [375.2899, 170.3019], [372.6235, 170.3019], [358, 176], [343.2936, 179.1899]]);
  const drawn = addStroke(scene, stroke);
  expect(drawn.ink).toHaveLength(0);
  expect(drawn.sketchArrows).toHaveLength(1);
  const shaft = drawn.sketchArrows[0];
  expect(shaft[0]).toEqual({ x: 219, y: 181 });
  expect(shaft.at(-1)!.x).toBeGreaterThan(370);
  expect(shaft.slice(1).every((p, i) => p.x > shaft[i].x)).toBe(true);
  const hook = stroke.slice(0, -3);
  expect(addStroke(emptyDiagram, hook)).toMatchObject({ ink: [hook], sketchArrows: [] });
});
