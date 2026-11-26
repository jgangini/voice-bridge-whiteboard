import { legacyServiceDiagram } from "./boardTestFixtures";
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { BoardDiagram } from "./BoardDiagram";
import { applyAssistantPlan, assistantContext } from "./boardAssistantPlan";
import { boardHeight, boardWidth } from "./boardGeometry";
import { boardItems, createBoardObject, isGroupOutline, itemSize, objectVoiceChanges } from "./boardObjects";
import { addObject, changeObject, emptyDiagram, eraseMarks, removeBoardContent } from "./boardScene";
import { resolveBoardRegionPlacement } from "./boardHandoff";
import { localVoicePlan } from "./boardVoiceServices";
import { boardColors } from "./boardColors";
import type { BoardAssistResult } from "./bridge";

afterEach(cleanup);

const source = "Eventos de aplicación";
const target = "Panel de actividad";
const plan: BoardAssistResult = {
  icon: null,
  nodes: [{ label: source, icon: "database" }, { label: target, icon: null }],
  edges: [{ from: source, to: target }],
};

function ids() {
  let count = 0;
  return () => `assistant-${++count}`;
}

test("a plan adds editable, non-overlapping components and a directed connection without replacing manual work", () => {
  const mark = createBoardObject("square", "manual", { x: .5, y: .5 });
  const original = addObject(emptyDiagram, mark);
  const changed = applyAssistantPlan(original, plan, ids(), { x: .5, y: .5 });
  expect(changed.shapes).toBe(original.shapes);
  expect(changed.objects).toMatchObject([{ kind: "icon", icon: "database", text: source }, { kind: "icon", icon: "lucide:layout-dashboard", text: target }]);
  expect(changed.links).toEqual([{ id: "assistant-3", from: "assistant-1", to: "assistant-2" }]);
  for (const item of changed.objects) {
    const bounds = itemSize(item);
    expect(item.center.x).toBeGreaterThan(bounds.width / 2);
    expect(item.center.x + bounds.width / 2).toBeLessThan(boardWidth);
    expect(item.center.y).toBeGreaterThan(bounds.height / 2);
    expect(item.center.y + bounds.height / 2).toBeLessThan(boardHeight);
    const manual = itemSize(mark);
    const overlaps = Math.abs(item.center.x - mark.center.x) <= (manual.width + bounds.width) / 2 &&
      Math.abs(item.center.y - mark.center.y) <= (manual.height + bounds.height) / 2;
    expect(overlaps).toBe(false);
  }
  const { getByRole, container, rerender } = render(<BoardDiagram diagram={changed} draft={[]} />);
  const surface = getByRole("img", { name: "Whiteboard drawing" });
  expect(within(surface).getByLabelText(source, { selector: "text" })).toBeTruthy();
  expect(within(surface).getByLabelText(target, { selector: "text" })).toBeTruthy();
  const arrow = () => container.querySelector('[data-ui="board-arrow"]');
  expect(arrow()?.getAttribute("aria-label")).toBe(`${source} to ${target}`);
  expect(arrow()?.getAttribute("class")).toBe("board-flow");
  const arrowStart = () => {
    const element = arrow()!;
    return element.getAttribute("points")?.split(" ")[0] ?? `${element.getAttribute("x1")},${element.getAttribute("y1")}`;
  };
  const start = arrowStart();
  const from = changed.objects[0];
  expect(objectVoiceChanges("Cambia el texto a Eventos", from)).toEqual({ text: "Eventos" });
  const moved = changeObject(changed, from.id, { text: "Eventos", center: { x: 410, y: 140 } });
  rerender(<BoardDiagram diagram={moved} draft={[]} />);
  expect(arrowStart()).not.toBe(start);
  expect(arrow()?.getAttribute("aria-label")).toBe(`Eventos to ${target}`);
  const connection = boardItems(moved).find(item => item.kind === "connection")!;
  const reversed = changeObject(moved, connection.id, { reverse: true, animated: false });
  expect(reversed.links?.[0]).toMatchObject({ from: "assistant-2", to: "assistant-1", animated: false });
  const at = { x: moved.objects[0].center.x / boardWidth, y: moved.objects[0].center.y / boardHeight };
  expect(eraseMarks(moved, at, at).links).toEqual([]);
});

test("later phrases can link existing objects without duplicating labels or connections", () => {
  const nextId = ids();
  const existing = legacyServiceDiagram;
  const first = applyAssistantPlan(existing, plan, nextId);
  const second = applyAssistantPlan(first, {
    icon: null,
    nodes: [{ label: source.toUpperCase(), icon: "cloud" }],
    edges: [{ from: "AIDP", to: "Object Storage" }, { from: "AIDP", to: "Eventos de aplicacion" },
      { from: source, to: target }, { from: target, to: target }, { from: "missing", to: target }],
  }, nextId);
  expect(second.objects).toEqual(first.objects);
  expect(second.links?.at(-1)).toMatchObject({ from: "service-aidp", to: "assistant-1" });
  expect(second.links).toHaveLength(2);
  expect(applyAssistantPlan(second, plan, nextId)).toBe(second);
  const { layout, ...context } = JSON.parse(assistantContext(second));
  expect(context).toEqual({
    nodes: [source, target, "AIDP", "Object Storage"],
    edges: [...plan.edges, { from: "AIDP", to: source }, { from: "AIDP", to: "Object Storage" }],
  });
  expect(Object.keys(layout)).toEqual(context.nodes);
});

test("a named cloud service reuses its legacy board card and leaves generic blocks independent", () => {
  const nextId = ids();
  const storage = "OCI Object Storage";
  const generic = applyAssistantPlan(emptyDiagram, { icon: null, nodes: [{ label: "Object Storage", icon: null }], edges: [] }, nextId);
  expect(generic.objects).toMatchObject([{ text: "Object Storage", icon: "lucide:hard-drive" }]);
  const qualified = { icon: null, nodes: [{ label: storage, icon: "oci:object-storage" as const }], edges: [] };
  expect(applyAssistantPlan(legacyServiceDiagram, qualified, nextId)).toBe(legacyServiceDiagram);
  expect(applyAssistantPlan(generic, qualified, nextId).objects).toHaveLength(2);
});

test("a second named Object Storage keeps its own label, official icon and connection", () => {
  const nextId = ids();
  const first = applyAssistantPlan(emptyDiagram, {
    icon: null, nodes: [{ label: "OCI Object Storage", icon: null }], edges: [],
  }, nextId);
  const label = "OCI Object Storage para archivos";
  const second = applyAssistantPlan(first, {
    icon: null, nodes: [{ label, icon: "lucide:hard-drive" }, { label: "OCI Events", icon: null }],
    edges: [{ from: label, to: "OCI Events" }],
  }, nextId);
  expect(second.objects[0]).toBe(first.objects[0]);
  expect(second.objects[1]).toMatchObject({ text: label, icon: "oci:object-storage" });
  expect(second.links).toMatchObject([{ from: second.objects[1].id, to: second.objects[2].id }]);
});

test("tagged copies use distinct palette colors only while the service is repeated", () => {
  const nextId = ids();
  const add = (board: typeof emptyDiagram, text: string) => applyAssistantPlan(board, localVoicePlan(text)!, nextId);
  const primary = add(emptyDiagram, "Agrega OCI Object Storage");
  const files = add(primary, "Agrega otro OCI Object Storage con etiqueta archivos");
  const both = add(files, "Agrega otro OCI Object Storage con etiqueta respaldos diarios");
  expect(both.objects).toHaveLength(3);
  expect(both.objects.map(item => item.kind === "icon" && item.icon)).toEqual(Array(3).fill("oci:object-storage"));
  expect(add(both, "Agrega otro OCI Object Storage con etiqueta Archivos")).toBe(both);
  expect(add(both, "Agrega otro OCI Object Storage con etiqueta Archivos de clientes")).toBe(both);

  const { container, rerender } = render(<BoardDiagram diagram={primary} draft={[]} />);
  const tags = () => [...container.querySelectorAll('[data-ui="board-service-tag"]')];
  expect(tags()).toHaveLength(0);
  rerender(<BoardDiagram diagram={both} draft={[]} />);
  expect(tags().map(tag => tag.textContent)).toEqual(["Instance 1", "archivos", "respaldos diarios"]);
  expect(tags().map(tag => tag.querySelector("rect")?.getAttribute("fill"))).toEqual(boardColors.slice(0, 3).map(([, color]) => color));

  const connected = add(both, "Conecta OCI Object Storage con etiqueta archivos con OCI Events");
  expect(connected.links).toMatchObject([{ from: files.objects[1].id, to: connected.objects[3].id }]);
  const onlyTagged = removeBoardContent(files, primary.objects[0].id);
  expect(add(onlyTagged, "Agrega OCI Object Storage")).toBe(onlyTagged);
  const taggedPair = removeBoardContent(both, primary.objects[0].id);
  expect(add(taggedPair, "Agrega OCI Object Storage")).toBe(taggedPair);
  rerender(<BoardDiagram diagram={onlyTagged} draft={[]} />);
  expect(tags()).toHaveLength(0);
});

test("Chicago encloses existing services without adding a tenant icon or membership arrows", () => {
  const members = ["OCI AI Data Platform (AIDP)", "OCI Object Storage", "Autonomous AI Lakehouse"];
  const region = "Región de Chicago";
  const nextId = ids();
  const existing = applyAssistantPlan(emptyDiagram, {
    icon: null, nodes: members.map(label => ({ label, icon: null })),
    edges: [{ from: members[0], to: members[1] }],
  }, nextId);
  const request: BoardAssistResult = {
    icon: null, nodes: [{ label: region, icon: "cloud" }],
    edges: [{ from: region, to: members[0] }], groups: [{ label: region, members }],
  };
  const diagram = applyAssistantPlan(existing, request, nextId);
  expect(diagram.objects).toBe(existing.objects);
  expect(diagram.links).toBe(existing.links);
  expect(diagram.groups).toEqual([{ id: "assistant-5", label: region, members: existing.objects.map(item => item.id) }]);
  expect(JSON.parse(assistantContext(diagram)).groups).toEqual([{ label: region,
    members: ["Oracle AI Data Platform", "Oracle Cloud Infrastructure Object Storage", "Autonomous AI Lakehouse"],
  }]);
  expect(applyAssistantPlan(diagram, request, nextId)).toBe(diagram);

  const bounds = boardItems(diagram).find(isGroupOutline)!;
  for (const item of diagram.objects) {
    const size = itemSize(item);
    expect(Math.abs(item.center.x - bounds.center.x) + size.width / 2).toBeLessThan(bounds.width / 2);
    expect(Math.abs(item.center.y - bounds.center.y) + size.height / 2).toBeLessThan(bounds.height / 2);
  }
  const { container, getByLabelText } = render(<BoardDiagram diagram={diagram} draft={[]} />);
  expect(container.querySelector('[data-ui="board-group"] rect')).not.toBeNull();
  expect(getByLabelText(region, { selector: "text" })).toBeTruthy();
  expect(getByLabelText("Autonomous AI Lakehouse", { selector: "image" }).getAttribute("href")).toMatch(/oci-data-lakehouse-.*\.svg$/);
  expect(container.querySelectorAll('[data-ui="board-arrow"]')).toHaveLength(1);

  const moved = changeObject(diagram, existing.objects[2].id, { center: { x: 805, y: 370 } });
  expect(boardItems(moved).find(isGroupOutline)!.width).toBeGreaterThan(bounds.width);
  const removed = removeBoardContent(moved, existing.objects[2].id);
  expect(removed.groups?.[0].members).toEqual(existing.objects.slice(0, 2).map(item => item.id));
  const ungrouped = removeBoardContent(moved, bounds.id);
  expect(ungrouped.groups).toHaveLength(0);
  expect(ungrouped.objects).toBe(moved.objects);
});

test("an unresolved boundary leaves existing diagrams intact", () => {
  const nextId = ids();
  const diagram = applyAssistantPlan(emptyDiagram, plan, nextId);
  expect(applyAssistantPlan(diagram, {
    icon: null, nodes: [], edges: [], groups: [{ label: "Chicago", members: [source, "Unknown member"] }],
  }, nextId)).toBe(diagram);
});

test("dictated Chicago and Ashburn stay separate with canonical OCI icons and intact links", () => {
  const chicago = "Región de Chicago", ashburn = "Región de Ashburn";
  const storage = "Object Storage de Oracle", document = "Document Understanding de OSI";
  const functions = "OSI Function", platform = "OCI AI Data Platform (AIDP)";
  const diagram = applyAssistantPlan(emptyDiagram, {
    icon: null, nodes: [storage, document, platform, functions].map(label => ({ label, icon: "lucide:component" })),
    groups: [{ label: chicago, members: [storage, platform] }, { label: ashburn, members: [document, functions] }],
    edges: [{ from: platform, to: "OCI Object Storage" }, { from: "OCI Document Understanding", to: functions }],
  }, ids());
  expect(diagram.objects).toMatchObject([
    { text: "Oracle Cloud Infrastructure Object Storage", icon: "oci:object-storage" },
    { text: "OCI Document Understanding", icon: "oci:document-understanding" },
    { text: "Oracle AI Data Platform", icon: "oci:ai-data-platform" },
    { text: "OCI Functions", icon: "oci:functions" },
  ]);
  const [first, second] = boardItems(diagram).filter(isGroupOutline);
  expect(first.groupLabel).toBe(chicago);
  expect(second.groupLabel).toBe(ashburn);
  const disjoint = Math.abs(first.center.x - second.center.x) > (first.width + second.width) / 2 ||
    Math.abs(first.center.y - second.center.y) > (first.height + second.height) / 2;
  expect(disjoint).toBe(true);
  expect(diagram.links?.map(({ from, to }) => [from, to])).toEqual([
    [diagram.objects[2].id, diagram.objects[0].id], [diagram.objects[1].id, diagram.objects[3].id],
  ]);
  expect(changeObject(diagram, first.id, { center: second.center })).toBe(diagram);
  const { container, getByLabelText } = render(<BoardDiagram diagram={diagram} draft={[]} />);
  const heading = getByLabelText(ashburn, { selector: "text" });
  const caption = getByLabelText("OCI Functions", { selector: "text" });
  expect(heading.getAttribute("font-size")).toBe(caption.getAttribute("font-size"));
  expect(container.querySelector('[textLength], [lengthAdjust]')).toBeNull();
});

test("a second region cannot claim services already in Chicago", () => {
  const nextId = ids();
  const platform = "Oracle AI Data Platform", storage = "OCI Object Storage", document = "OCI Document Understanding";
  const chicago = applyAssistantPlan(emptyDiagram, {
    icon: null, nodes: [platform, storage].map(label => ({ label, icon: null })),
    edges: [{ from: platform, to: storage }],
    groups: [{ label: "Región de Chicago", members: [platform, storage] }],
  }, nextId);
  const after = applyAssistantPlan(chicago, {
    icon: null, nodes: [{ label: document, icon: null }], edges: [],
    groups: [{ label: "Región de Ashburn", members: [platform, storage, document] }],
  }, nextId);
  expect(after.groups).toMatchObject([
    { label: "Región de Chicago", members: chicago.groups?.[0].members },
    { label: "Región de Ashburn", members: [after.objects[2].id] },
  ]);
  expect(after.links).toBe(chicago.links);
});

test("a spoken Chicago placement compacts distant named services without changing Ashburn", () => {
  const nextId = ids();
  const before = {
    ...emptyDiagram,
    objects: [
      { id: "document", kind: "icon" as const, text: "OCI Document Understanding", icon: "oci:document-understanding" as const, center: { x: 900, y: 90 }, size: 28 },
      { id: "events", kind: "icon" as const, text: "OCI Events", icon: "oci:events" as const, center: { x: 75, y: 450 }, size: 28 },
      { id: "functions", kind: "icon" as const, text: "OCI Functions", icon: "oci:functions" as const, center: { x: 460, y: 255 }, size: 28 },
    ],
    groups: [{ id: "ashburn", label: "Región de Ashburn", members: ["functions"] }],
    links: [{ id: "flow", from: "events", to: "functions" }],
  };
  const plan = resolveBoardRegionPlacement("Pon OCI Events, OCI Functions y OCI Document Understanding en la región de Chicago.", before);
  expect(plan?.groups).toEqual([{ label: "Región de Chicago", members: ["OCI Events", "OCI Document Understanding"] }]);
  const after = applyAssistantPlan(before, plan!, nextId);
  expect(after.groups?.[0]).toBe(before.groups[0]);
  expect(after.groups?.[1]).toMatchObject({ label: "Región de Chicago", members: ["events", "document"] });
  expect(after.objects[2]).toBe(before.objects[2]);
  expect(after.links).toEqual(before.links);
  const [ashburn, chicago] = boardItems(after).filter(isGroupOutline);
  expect(Math.abs(chicago.center.x - ashburn.center.x) > (chicago.width + ashburn.width) / 2 ||
    Math.abs(chicago.center.y - ashburn.center.y) > (chicago.height + ashburn.height) / 2).toBe(true);
});

test("a downstream service is laid out beside its source without moving existing components", () => {
  const nextId = ids();
  const before = applyAssistantPlan(emptyDiagram, {
    icon: null, nodes: [{ label: "Intake", icon: null }], edges: [],
  }, nextId, { x: .32, y: .48 });
  const after = applyAssistantPlan(before, {
    icon: null, nodes: [{ label: "Processor", icon: null }], edges: [{ from: "Intake", to: "Processor" }],
  }, nextId);
  expect(after.objects[0]).toBe(before.objects[0]);
  const [intake, processor] = after.objects;
  expect(processor.center.y).toBe(intake.center.y);
  expect(processor.center.x).toBeGreaterThan(intake.center.x);
  expect(processor.center.x - intake.center.x).toBeLessThan(200);
});

test("unpointed services use free positions near the center and an explicit aim takes priority", () => {
  const nextId = ids();
  const add = (diagram: typeof emptyDiagram, label: string, at?: { x: number; y: number }) =>
    applyAssistantPlan(diagram, { icon: null, nodes: [{ label, icon: null }], edges: [] }, nextId, at);
  const first = add(emptyDiagram, "Oracle AI Data Platform");
  const second = add(first, "OCI Object Storage");
  expect(first.objects[0].center).toEqual({ x: boardWidth / 2, y: boardHeight / 2 });
  expect(second.objects[0]).toBe(first.objects[0]);
  expect(second.objects[1].center.x).toBe(boardWidth / 2);
  expect(Math.abs(second.objects[1].center.y - boardHeight / 2)).toBeCloseTo(boardHeight * .15);
  const pointed = add(second, "OCI Functions", { x: .8, y: .7 });
  expect(pointed.objects[2].center).toEqual({ x: boardWidth * .8, y: boardHeight * .7 });
});

test("voice diagram components render an icon and captions scale with block size", () => {
  const components = [
    { label: "Usuario", icon: "lucide:user" },
    { label: "Oracle Analytics Cloud", icon: "oci:analytics-cloud" },
    { label: "Pipeline ETL: Agregar hora", icon: "lucide:workflow" },
    { label: "Base de datos", icon: "database" },
    { label: "Paso personalizado", icon: "lucide:component" },
  ] as const;
  const diagram = applyAssistantPlan(emptyDiagram, {
    icon: null,
    nodes: components.map(({ label }) => ({ label, icon: null })),
    edges: [{ from: "Analytics Cloud", to: "Pipeline ETL: Agregar hora" }],
  }, ids());
  expect(diagram.objects).toMatchObject(components.map(({ label, icon }) => ({ kind: "icon", text: label, icon })));
  const resized = changeObject(diagram, diagram.objects[2].id, { size: 56 });
  const { getByLabelText } = render(<BoardDiagram diagram={resized} draft={[]} />);
  for (const { label } of components) {
    const caption = getByLabelText(label, { selector: "text" });
    const expectedScale = label === "Pipeline ETL: Agregar hora" ? 2 : 1;
    expect(Number(caption.getAttribute("font-size"))).toBeCloseTo(9.8 * expectedScale);
    expect(caption.parentElement?.querySelector("image")).not.toBeNull();
  }
  const pipeline = getByLabelText(components[2].label, { selector: "text" });
  expect(pipeline.querySelectorAll("tspan")).toHaveLength(2);
  expect(getByLabelText("Oracle Analytics Cloud to Pipeline ETL: Agregar hora")).toBeTruthy();
});

test("malformed catalog results cannot inject icons or create unresolved links", () => {
  const malformed = {
    icon: null,
    nodes: [false, { label: 42, icon: "cloud" }, { label: "Unsafe", icon: "https://untrusted.invalid/icon.svg" }, { label: "No icon field" }],
    edges: [{ from: "Unsafe", to: "No icon field" }, null],
  } as unknown as BoardAssistResult;
  expect(applyAssistantPlan(emptyDiagram, malformed, ids())).toBe(emptyDiagram);
  expect(applyAssistantPlan(emptyDiagram, { nodes: "bad", edges: [] } as unknown as BoardAssistResult, ids())).toBe(emptyDiagram);
});

test("large responses and transcript context remain bounded", () => {
  const bounded = applyAssistantPlan(emptyDiagram, {
    icon: null,
    nodes: Array.from({ length: 10 }, (_, i) => ({ label: `${i}${"長".repeat(100)}`, icon: "cloud" })),
    edges: [],
  }, ids());
  expect(bounded.objects).toHaveLength(6);
  expect(bounded.objects.every(item => "text" in item && item.text?.length === 60)).toBe(true);
  const context = assistantContext(bounded);
  expect(context.length).toBeLessThanOrEqual(1200);
  expect(JSON.parse(context).nodes).toHaveLength(6);
});

test("the bounded assistant context keeps remembered labels and omits ambiguous references", () => {
  const objects = Array.from({ length: 15 }, (_, index) => ({ kind: "icon" as const, icon: "database" as const,
    id: `service-${index}`, text: `Database ${index}`, size: 32, center: { x: 0, y: 0 } }));
  const [first, second, duplicate] = objects;
  duplicate.text = second.text;
  const context = assistantContext({ ...emptyDiagram, objects }, { lastAdded: [first.id], lastEdited: [second.id] });
  expect(context.length).toBeLessThanOrEqual(1200);
  const { memory, nodes } = JSON.parse(context);
  expect(nodes).toHaveLength(12);
  expect(nodes).toContain(first.text);
  expect(memory).toEqual({ lastAdded: [first.text], lastEdited: [] });
});
