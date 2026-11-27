import { expect, test } from "vitest";
import { resolveBoardHandoff } from "./boardHandoff";
import { emptyDiagram } from "./boardDocument";
import { localVoicePlan } from "./boardVoiceServices";
import { applyAssistantPlan } from "./boardAssistantPlan";

test("a polite spoken request adds OCI Functions with its catalog icon and is idempotent", () => {
  const request = localVoicePlan("¿Puedes agregar el servicio de OCI Functions en la región de Ashburn?");
  expect(request?.nodes).toEqual([{ label: "OCI Functions", icon: "oci:functions" }]);
  expect(request?.groups?.[0].members).toEqual(["OCI Functions"]);
  let id = 0;
  const nextId = () => `functions-${++id}`;
  const added = applyAssistantPlan(emptyDiagram, request!, nextId);
  expect(added.objects).toHaveLength(1);
  expect(added.groups?.[0].members).toEqual([added.objects[0].id]);
  expect(applyAssistantPlan(added, request!, nextId)).toBe(added);
  expect(localVoicePlan("¿Puedes explicar cómo funciona OCI Functions?")).toBeUndefined();
});

test("a handoff uses the most recently discussed matching instance, not insertion order", () => {
  const functions = ["Ingest", "Export"].map(text => ({
    kind: "icon" as const, icon: "oci:functions" as const, id: text, text, size: 28, center: { x: 300, y: 150 },
  }));
  const board = { ...emptyDiagram, objects: functions };
  const text = "Esa función le pasa el archivo a Document Understanding.";
  const memory = { lastAdded: ["Export"], lastEdited: [], turns: [{ text: "Events dispara Ingest", ids: ["Ingest"] }] };
  expect(resolveBoardHandoff(text, board, memory)?.edges).toEqual([{ from: "Ingest", to: "OCI Document Understanding" }]);
  const manualEdits = [{ kind: "addedLink" as const, from: "queue", to: "Export", fromLabel: "Queue", toLabel: "Export" }];
  const manual = { lastAdded: [], lastEdited: [], manualEdits };
  expect(resolveBoardHandoff(text, board, manual)?.edges).toEqual([{ from: "Export", to: "OCI Document Understanding" }]);
  expect(resolveBoardHandoff(text, board, { ...memory, manualEdits })).toBeUndefined();
  expect(resolveBoardHandoff(text, board)).toBeUndefined();
  expect(resolveBoardHandoff(text, board, { ...memory, turns: [{ text: "ambas funciones", ids: ["Ingest", "Export"] }] })).toBeUndefined();
});

test("an enumerated regional deployment adds the services without inferring links", () => {
  const text = "Agrega Object Storage, Events y Functions en Chicago.";
  const plan = localVoicePlan(text);
  expect(plan?.nodes).toHaveLength(3);
  expect(plan?.groups).toEqual([{ label: "Región de Chicago", members: plan?.nodes.map(node => node.label) }]);
  expect(plan?.edges).toEqual([]);
  expect(localVoicePlan("Agrega OCI Document Understanding en la región us-ashburn-1")?.groups)
    .toEqual([{ label: "Región de Ashburn (us-ashburn-1)", members: ["OCI Document Understanding"] }]);
  expect(localVoicePlan("Agrega OCI Document Understanding en la región de Anschburg")?.groups)
    .toEqual([{ label: "Región de Ashburn (us-ashburn-1)", members: ["OCI Document Understanding"] }]);
  expect(localVoicePlan("Agrega OCI Document Understanding en la región de Marabunta")?.groups).toBeUndefined();
  expect(localVoicePlan("Add OCI Functions in Chicago", [{ label: "Chicago region" }])?.groups?.[0].label).toBe("Chicago region");
  expect(localVoicePlan("¿Y si más adelante usamos una segunda función?")?.nodes).toEqual([]);
  expect(localVoicePlan("Y si más adelante usamos una segunda función,.")?.nodes).toEqual([]);
  expect(localVoicePlan("¿Y si cambiamos? Agrega OCI Functions.")).toBeUndefined();
});

test("an unpunctuated trigger description links only the three existing named roles", () => {
  const icons = ["oci:object-storage", "oci:events", "oci:functions"] as const;
  const objects = icons.map(icon => ({
    kind: "icon" as const, icon, id: icon, text: icon.split(":")[1], size: 28, center: { x: 0, y: 0 },
  }));
  const speech = "Cuando subo un documento al bucket Events dispara la función,.";
  expect(resolveBoardHandoff(speech, { ...emptyDiagram, objects })).toMatchObject({
    nodes: [], edges: [{ from: "object-storage", to: "events" }, { from: "events", to: "functions" }],
  });
  expect(resolveBoardHandoff(speech, { ...emptyDiagram, objects: [...objects, { ...objects[2], id: "second", text: "Export" }] })).toBeUndefined();
  const fileStorage = { ...objects[0], id: "files", text: "OCI Object Storage para archivos" };
  expect(resolveBoardHandoff("Cuando llegue un archivo al OCI Object Storage para archivos, OCI Events dispara OCI Functions.",
    { ...emptyDiagram, objects: [...objects, fileStorage] })?.edges).toEqual([
    { from: fileStorage.text, to: "events" }, { from: "events", to: "functions" },
  ]);
  expect(resolveBoardHandoff("Faltó agregar OCI Function.", { ...emptyDiagram, objects })).toBeUndefined();
});

test("an unqualified region name uses the provider of a recognized service alias", () => {
  expect(localVoicePlan("Agrega SQS en la región de London.")?.groups).toEqual([
    { label: "Región de London (eu-west-2)", members: ["Amazon SQS"] },
  ]);
});

test("an explicitly named cloud wins over prior context even if its service spelling is imperfect", () => {
  expect(localVoicePlan("Agrega OCI Document Understandding y Functons.", [], "azure")?.nodes).toEqual([
    { label: "OCI Document Understanding", icon: "oci:document-understanding" },
    { label: "OCI Functions", icon: "oci:functions" },
  ]);
});
