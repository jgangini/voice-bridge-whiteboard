import { expect, test } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { addStroke, emptyDiagram } from "./boardScene";
import { useBoardDrawing } from "./useBoardDrawing";

// Coordinates sampled from the 1076 × 602 recording of the faulty gesture.
const recorded = (points: Array<[number, number]>) => points.map(([x, y]) => ({ x: x / 1076, y: y / 602 }));

// Approximate the rounder and more stretched outlines in the two-stroke Browser example.
const fromBoard = (points: Array<[number, number]>) => points.map(([x, y]) => ({ x: (x - 13) / 771, y: (y - 290) / 435 }));
const roundArcs = [
  fromBoard([[219, 514], [245, 516], [267, 525], [285, 540], [301, 566], [311, 589], [312, 618], [305, 637], [292, 647]]),
  fromBoard([[282, 649], [254, 652], [220, 651], [191, 647], [163, 638], [144, 625], [132, 607], [130, 589], [138, 570], [146, 548], [166, 529], [191, 520], [210, 515]]),
] as const;
const stretchedArcs = [
  fromBoard([[317, 421], [324, 402], [335, 383], [353, 371], [381, 362], [416, 355], [451, 355], [481, 355], [516, 364], [547, 374]]),
  fromBoard([[550, 375], [556, 383], [551, 395], [536, 409], [509, 420], [486, 437], [453, 454], [425, 464], [387, 466], [357, 463], [325, 453], [313, 438], [316, 423]]),
] as const;

test.each([roundArcs, stretchedArcs])("closes a circle made from two neighboring strokes in either direction", (first, second) => {
  const partial = addStroke(emptyDiagram, first);
  expect(partial.ink).toHaveLength(1);
  expect(partial.shapes).toHaveLength(0);
  for (const closing of [second, [...second].reverse()]) {
    const diagram = addStroke(partial, closing);
    expect(diagram.shapes.map(shape => shape.kind)).toEqual(["circle"]);
    expect(diagram.ink).toHaveLength(0);
    expect(diagram.sketchArrows).toHaveLength(0);
  }
});

test("an open gap or a retraced half stays ink", () => {
  const [first, second] = roundArcs;
  const partial = addStroke(emptyDiagram, first);
  for (const closing of [[...first].reverse(), second.slice(0, -5)]) {
    const diagram = addStroke(partial, closing);
    expect(diagram.shapes).toHaveLength(0);
    expect(diagram.ink).toHaveLength(2);
  }
});

test("joins both corners of a two-stroke rectangle and leaves unrelated ink in place", () => {
  const other = fromBoard([[239, 412], [345, 412]]);
  const topAndLeft = fromBoard([[270, 500], [246, 500], [210, 500], [172, 500], [141, 499], [123, 499],
    [128, 512], [133, 537], [135, 556], [136, 581], [139, 591]]);
  const bottomAndRight = fromBoard([[136, 587], [170, 587], [208, 590], [255, 589], [271, 587],
    [266, 579], [267, 550], [268, 526], [269, 499]]);
  const diagram = addStroke(addStroke(emptyDiagram, other), topAndLeft, true);
  expect(diagram.shapes).toHaveLength(0);
  for (const closing of [bottomAndRight, [...bottomAndRight].reverse()]) {
    const closed = addStroke(diagram, closing, true);
    expect(closed.shapes.map(shape => shape.kind)).toEqual(["rectangle"]);
    expect(closed.ink).toEqual([other]);
    expect(closed.sketchArrows).toHaveLength(0);
  }
});

test("a straight fourth side can close three sides sketched as one stroke", () => {
  const u = fromBoard([[135, 499], [136, 533], [136, 562], [136, 587], [172, 587], [221, 587],
    [269, 587], [269, 555], [270, 528], [269, 500]]);
  const partial = addStroke(emptyDiagram, u, true);
  const closed = addStroke(partial, fromBoard([[269, 500], [135, 499]]), true);
  expect(closed.ink).toHaveLength(0);
  expect(closed.shapes[0].kind).toBe("rectangle");
});

test("closes the upper contour from the report despite hooks near the two joins", () => {
  const trace = (points: [number, number][]) => points.map(([x, y]) => ({ x: (x + 220) / 960, y: (y + 80) / 540 }));
  const outline = trace([[41, 130], [46, 143], [52, 141], [47, 158], [54, 160], [55, 146],
    [55, 128], [58, 106], [62, 86], [61, 66], [67, 58], [85, 63], [106, 66], [128, 64],
    [156, 58], [179, 54], [199, 50], [204, 57], [200, 89], [206, 112], [215, 134], [225, 145],
    [237, 134], [230, 122]]);
  const closing = trace([[51, 147], [68, 146], [87, 147], [109, 150], [132, 150], [154, 149],
    [177, 148], [199, 149], [218, 145], [229, 140]]);
  const partial = addStroke(emptyDiagram, outline, true);
  for (const edge of [closing, [...closing].reverse()]) {
    const closed = addStroke(partial, edge, true);
    expect(closed.shapes.map(shape => shape.kind)).toEqual(["rectangle"]);
    expect(closed.ink).toHaveLength(0);
  }
  const open = addStroke(partial, closing.slice(0, 5), true);
  expect(open.shapes).toHaveLength(0);
});

test("pointer ink joins using raw arcs, and Undo restores only the first visible stroke", () => {
  const { result } = renderHook(() => useBoardDrawing(true));
  const draw = (points: ReturnType<typeof fromBoard>) => act(() => {
    points.forEach(point => result.current.pointerInk(point));
    result.current.pointerInk(null);
  });
  draw(roundArcs[0]);
  const partial = result.current.diagram;
  draw(roundArcs[1]);
  expect(result.current.diagram.shapes[0].kind).toBe("circle");
  act(() => result.current.undo());
  expect(result.current.diagram).toBe(partial);
});

test("an open corner with a small hook at its start stays ink", () => {
  const stroke = recorded([
    [389, 396], [380, 401], [387, 407], [392, 413], [417, 419], [443, 424], [490, 422],
    [509, 416], [548, 418], [581, 414], [613, 414], [619, 410], [650, 404], [673, 400],
    [677, 396], [711, 394], [740, 383], [770, 381], [778, 375], [781, 347], [783, 335],
    [790, 322], [789, 293], [782, 268], [784, 232], [784, 216], [781, 203], [756, 204], [735, 208],
  ]);
  const diagram = addStroke(emptyDiagram, stroke, true);
  expect(diagram.sketchArrows).toHaveLength(0);
  expect(diagram.shapes).toHaveLength(0);
  expect(diagram.ink).toHaveLength(1);
});

test("a hand-drawn rectangle closes across a short lead-in but an unfinished outline stays ink", () => {
  const stroke = recorded([
    [395, 235], [393, 219], [395, 199], [394, 190], [395, 215], [393, 232], [397, 265],
    [391, 297], [382, 326], [377, 361], [375, 392], [384, 404], [410, 411], [460, 422],
    [489, 428], [562, 430], [594, 434], [614, 439], [656, 435], [680, 438], [728, 433],
    [764, 420], [807, 413], [843, 411], [861, 405], [894, 402], [896, 394], [885, 345],
    [889, 296], [886, 274], [879, 246], [887, 216], [890, 164], [885, 140], [872, 146],
    [850, 147], [782, 152], [733, 158], [661, 164], [636, 162], [585, 167], [546, 170],
    [493, 165], [455, 168], [405, 176],
  ]);
  const closed = addStroke(emptyDiagram, stroke, true);
  expect(closed.shapes.map(shape => shape.kind)).toEqual(["rectangle"]);
  expect(closed.ink).toHaveLength(0);
  const open = addStroke(emptyDiagram, stroke.slice(0, -7), true);
  expect(open.shapes).toHaveLength(0);
  expect(open.sketchArrows).toHaveLength(0);
  expect(open.ink).toHaveLength(1);
});
