import { legacyServiceDiagram } from "./boardTestFixtures";
import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { applyObjectChanges, boardItems, type BoardItem, createBoardObject, itemSize, lineEndpoints, objectVoiceChanges } from "./boardObjects";
import { addObject, addStroke, changeObject, connectIcons, emptyDiagram, eraseMarks } from "./boardScene";
import type { Diagram } from "./boardDocument";
import { boardHeight, boardWidth, type Point } from "./boardGeometry";
import { useBoardDrawing } from "./useBoardDrawing";

test("shapes inserted at the edge stay visible and keep the square or circle proportions on edit", () => {
  const square = createBoardObject("square", "square", { x: 0, y: 0 });
  expect(square.center).toEqual({ x: 47, y: 47 });
  expect(itemSize(applyObjectChanges(square, { height: 118 }))).toEqual({ width: 118, height: 118 });
  const circle = createBoardObject("circle", "circle", { x: .5, y: .5 });
  expect(itemSize(applyObjectChanges(circle, { width: 160 }))).toEqual({ width: 160, height: 160 });
  expect(applyObjectChanges(circle, { width: Number.NaN })).toBe(circle);
});

test("an anchored resize holds the opposite edge even when it is partly outside the board", () => {
  const initial = createBoardObject("rectangle", "rectangle", { x: .5, y: .5 });
  const moved = applyObjectChanges(initial, { center: { x: 10, y: 270 } });
  const resized = applyObjectChanges(moved, { width: 110, height: 88, anchorResize: true });
  expect(resized.center.x - itemSize(resized).width / 2).toBe(moved.center.x - itemSize(moved).width / 2);
  expect(resized.center.x + itemSize(resized).width / 2).toBe(45);
});

test("dragging a line end resizes and rotates only that end and the eraser follows the rotated stroke", () => {
  const line = createBoardObject("line", "line", { x: .5, y: .5 });
  if (line.kind !== "line") throw new Error("Expected an inserted line");
  const { start } = lineEndpoints(line);
  const vertical = { x: start.x, y: start.y + 180 };
  const changed = applyObjectChanges(line, { lineEnd: vertical });
  if (changed.kind !== "line") throw new Error("Expected an edited line");
  expect(changed).toMatchObject({ angle: 90, length: 180 });
  expect(lineEndpoints(changed)).toEqual({ start, end: vertical });
  const drawn = addObject(emptyDiagram, changed);
  const onLine = { x: start.x / boardWidth, y: (start.y + 60) / boardHeight };
  const nearby = { ...onLine, x: (start.x + 80) / boardWidth };
  expect(eraseMarks(drawn, onLine, onLine).objects).toHaveLength(0);
  expect(eraseMarks(drawn, nearby, nearby)).toBe(drawn);
});

test("selected objects accept bounded Spanish and English commands", () => {
  const center = { x: .5, y: .5 };
  const rectangle = createBoardObject("rectangle", "rect", center);
  expect(objectVoiceChanges("Ajusta el ancho a 160,5 píxeles.", rectangle)).toEqual({ width: 160.5 });
  expect(objectVoiceChanges("set height to 0", rectangle)).toBeNull();
  const label = createBoardObject("text", "text", center);
  expect(objectVoiceChanges("Cambia el texto a Métricas de AIDP", label)).toEqual({ text: "Métricas de AIDP" });
  expect(objectVoiceChanges("Set font size to 32", label)).toEqual({ size: 32 });
  expect(objectVoiceChanges("Cambia el texto a Hello", rectangle)).toBeNull();
  const icon = createBoardObject("icon", "icon", center);
  expect(objectVoiceChanges("Change the icon to Object Storage.", icon)).toEqual({ icon: "storage" });
  expect(objectVoiceChanges("Cambia el ícono a almacenamiento de objetos", icon)).toEqual({ icon: "storage" });
  expect(objectVoiceChanges("Change the icon to Object Storage and connect AIDP", icon)).toBeNull();
  expect(objectVoiceChanges("No cambies el icono a AIDP", icon)).toBeNull();
});

test("insertion and voice changes share undo history and hidden boards reject targeted edits", () => {
  const { result, rerender } = renderHook(useBoardDrawing, { initialProps: true });
  let labelId: string | undefined;
  act(() => {
    labelId = result.current.insertObject("text", { x: .4, y: .5 });
    result.current.narrate("Cambia el texto a AIDP", labelId);
  });
  const diagram = () => result.current.diagram;
  const label = () => boardItems(diagram())[0];
  expect(label()).toMatchObject({ kind: "text", text: "AIDP", id: labelId });
  expect(diagram().cards).toHaveLength(0);
  act(() => result.current.undo());
  expect(label()).toMatchObject({ kind: "text", text: "Text", id: labelId });
  act(() => result.current.updateObject(labelId!, { size: 40 }));
  expect(label()).toMatchObject({ size: 40 });
  rerender(false);
  const snapshot = diagram();
  act(() => {
    expect(result.current.insertObject("line", { x: .4, y: .5 })).toBeUndefined();
    result.current.updateObject(labelId!, { size: 60 });
    result.current.narrate("Set size to 80", labelId);
  });
  expect(diagram()).toBe(snapshot);
  rerender(true);
  act(() => result.current.narrate("Change the icon to Object Storage", labelId));
  expect(diagram()).toBe(snapshot);
  expect(eraseMarks(diagram(), { x: .4, y: .5 }, { x: .4, y: .5 }).objects).toHaveLength(0);
});

test("recognized shapes and inserted objects all get a distinct identity", () => {
  const points = Array.from({ length: 25 }, (_, index) => ({
    x: .33 + Math.cos(index * Math.PI / 12) * 50 / 960,
    y: .42 + Math.sin(index * Math.PI / 12) * 50 / 540,
  }));
  const shape = addStroke(emptyDiagram, points).shapes[0];
  expect(shape).toMatchObject({ kind: "circle", id: expect.any(String) });
  const { result } = renderHook(() => useBoardDrawing(true));
  act(() => {
    result.current.insertObject("line", { x: .5, y: .5 });
    points.forEach(point => result.current.pointerInk(point));
    result.current.pointerInk(null);
  });
  const [circle, line] = boardItems(result.current.diagram);
  expect(circle).toMatchObject({ kind: "circle", id: expect.any(String) });
  expect(line).toMatchObject({ kind: "line", id: expect.any(String) });
  expect(circle.id).not.toEqual(line.id);
});

test("triangle resizes independently and can be erased from its actual edge", () => {
  const { result } = renderHook(() => useBoardDrawing(true));
  let id: string | undefined;
  act(() => {
    id = result.current.insertObject("triangle", { x: .5, y: .5 });
    result.current.updateObject(id!, { width: 180, height: 140 });
  });
  const diagram = result.current.diagram;
  expect(boardItems(diagram)[0]).toMatchObject({ kind: "triangle", id, width: 180, height: 140 });
  const apex = { x: .5, y: .5 - 70 / boardHeight };
  expect(eraseMarks(diagram, apex, apex).objects).toHaveLength(0);
});

test("a service edit preserves identity and repositions the endpoints of a bendable route", () => {
  const initial = legacyServiceDiagram;
  const connection = (diagram: Diagram) => boardItems(diagram).filter(item => item.kind === "connection")[0];
  const original = connection(initial).route;
  const moved = changeObject(initial, "service-aidp", {
    center: { x: 300, y: 350 }, text: "Ventas", icon: "storage", size: 66,
  });
  expect(boardItems(moved)).toContainEqual(expect.objectContaining({
    kind: "service", id: "service-aidp", service: "aidp", center: { x: 300, y: 350 }, text: "Ventas", icon: "storage", size: 66,
  }));
  expect(moved.arrow).toBe(initial.arrow);
  expect(connection(moved).route[0]).not.toEqual(original[0]);

  const bend = { x: 500, y: 140 };
  const curved = changeObject(moved, "connection", { center: bend, reverse: true, animated: false });
  expect(curved.arrow).toEqual({ from: "storage", to: "aidp", via: bend, animated: false });
  const route = connection(curved).route;
  expect(route[1]).toEqual(bend);
  expect(route.at(-1)!.x).toBeLessThan(route[0].x);
  const eraser = { x: bend.x / boardWidth, y: bend.y / boardHeight };
  expect(eraseMarks(curved, eraser, eraser)).toMatchObject({ arrow: null, cards: curved.cards });
});

test("reversing either representation of a connection cannot duplicate its reciprocal link", () => {
  const forward = legacyServiceDiagram;
  const both = connectIcons(forward, { id: "back", from: "service-storage", to: "service-aidp" });
  expect(boardItems(both).filter(item => item.kind === "connection")).toHaveLength(2);
  expect(changeObject(both, "connection", { reverse: true })).toBe(both);
  expect(changeObject(both, "back", { reverse: true })).toBe(both);
});

function expectRouteClears(route: Point[], middle: BoardItem) {
  const size = itemSize(middle);
  for (const [i, b] of route.slice(1).entries()) {
    const a = route[i];
    expect(a.x === b.x || a.y === b.y).toBe(true);
    const overlapsX = Math.max(a.x, b.x) >= middle.center.x - size.width / 2 && Math.min(a.x, b.x) <= middle.center.x + size.width / 2;
    const overlapsY = Math.max(a.y, b.y) >= middle.center.y - size.height / 2 && Math.min(a.y, b.y) <= middle.center.y + size.height / 2;
    expect(overlapsX && overlapsY).toBe(false);
  }
}

test("an automatic branch clears an intervening label and responds to object moves", () => {
  const middle = { id: "db", kind: "text" as const, center: { x: 476, y: 200 }, text: "Amazon DynamoDB", size: 18 };
  const diagram: Diagram = {
    ...emptyDiagram,
    objects: [
      { id: "lambda", kind: "icon" as const, center: { x: 200, y: 200 }, icon: "server" as const, size: 48 },
      middle,
      { id: "queue", kind: "text" as const, center: { x: 752, y: 200 }, text: "Amazon SQS", size: 18 },
    ],
    links: [{ id: "link", from: "lambda", to: "queue" }],
  };
  const branch = (state = diagram) => {
    const item = boardItems(state).find(candidate => candidate.id === "link");
    if (item?.kind !== "connection") throw new Error("Expected branch connection");
    return item;
  };

  const route = branch().route;
  expect(route.length).toBeGreaterThan(2);
  expectRouteClears(route, middle);
  expect(branch().via).toBeUndefined();
  const erasedAt = { x: route[1].x / boardWidth, y: route[1].y / boardHeight };
  expect(eraseMarks(diagram, erasedAt, erasedAt).links).toEqual([]);
  const reopened = changeObject(diagram, middle.id, { center: { x: middle.center.x, y: 340 } });
  expect(branch(reopened).route).toHaveLength(2);
});

test("the spoken OCI connection clears Object Storage at the reported board positions and after an endpoint move", () => {
  const storage = { id: "storage", kind: "icon", icon: "oci:object-storage", text: "OCI Object Storage",
    size: 28, center: { x: 364.8, y: 189 } } as const;
  const scene: Diagram = {
    ...emptyDiagram,
    objects: [
      { id: "aidp", kind: "icon", icon: "oci:ai-data-platform", text: "Oracle AI Data Platform", size: 28, center: { x: 764.87, y: 201.19 } },
      storage,
      { id: "lake", kind: "icon", icon: "oci:data-lakehouse", text: "Autonomous AI Lakehouse", size: 28, center: { x: 144, y: 189 } },
    ],
    links: [{ id: "flow", from: "aidp", to: "lake" }],
  };
  const route = (diagram: Diagram) => boardItems(diagram).filter(item => item.kind === "connection")[0].route;
  const before = route(scene);
  expect(before.length).toBeGreaterThan(2);
  expectRouteClears(before, storage);
  const moved = changeObject(scene, "aidp", { center: { x: 785.5, y: 245.25 } });
  const after = route(moved);
  expect(after[0]).not.toEqual(before[0]);
  expectRouteClears(after, storage);
});

test("legacy service arrows use and erase the displayed detour", () => {
  const blocker = createBoardObject("rectangle", "blocker", { x: .5, y: .5 });
  const scene = addObject(legacyServiceDiagram, blocker);
  const route = boardItems(scene).filter(item => item.kind === "connection")[0].route;
  expect(route.length).toBeGreaterThan(2);
  expectRouteClears(route, blocker);
  const corner = route[1];
  const tap = { x: corner.x / boardWidth, y: corner.y / boardHeight };
  expect(eraseMarks(scene, tap, tap).arrow).toBeNull();
  expect(eraseMarks(scene, { x: .5, y: .5 }, { x: .5, y: .5 })).toBe(scene);
});

test("manually bending an automatically routed link takes precedence", () => {
  const diagram = {
    ...emptyDiagram,
    objects: ["source", "blocker", "target"].map((id, index) => ({
      id, text: id, kind: "text" as const, size: 18, center: { x: 200 + index * 270, y: 200 },
    })),
    links: [{ id: "link", from: "source", to: "target" }],
  };
  const via = { x: 470, y: 300 };
  const changed = changeObject(diagram, "link", { center: via, reverse: true, animated: false });
  expect(boardItems(changed)).toContainEqual(expect.objectContaining({
    id: "link", from: "target", to: "source", via, animated: false, route: expect.arrayContaining([via]),
  }));
});

test("selection-aware voice edits can rename a service or reconfigure its connection, with undo", () => {
  const { result } = renderHook(() => useBoardDrawing(true, legacyServiceDiagram));
  act(() => {
    result.current.narrate("Cambia la etiqueta a Fuente de datos", "service-aidp");
    result.current.narrate("Invierte la flecha", "connection");
    result.current.narrate("Disable animation", "connection");
  });
  expect(result.current.diagram.cards[0]).toMatchObject({ id: "aidp", text: "Fuente de datos" });
  expect(result.current.diagram.arrow).toEqual({ from: "storage", to: "aidp", animated: false });
  act(() => result.current.undo());
  expect(boardItems(result.current.diagram).at(-1)).toMatchObject({ kind: "connection", from: "storage", to: "aidp", animated: true });
});
