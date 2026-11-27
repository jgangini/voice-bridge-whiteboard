import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { BoardDiagram } from "./BoardDiagram";
import { loadBoardDraft } from "./boardAudit";
import { emptyDiagram, type Diagram } from "./boardDocument";

const draftKey = "voice-bridge.whiteboard.draft.v1";
const diagram: Diagram = { ...emptyDiagram, objects: [
  { id: "note", kind: "text", text: "Saved note", size: 16, center: { x: 120, y: 80 } },
] };
const memory = { lastAdded: ["note"], lastEdited: [] };

afterEach(() => { cleanup(); sessionStorage.removeItem(draftKey); });

test("reopening a draft renders its objects and valid groups alongside damaged group records", () => {
  const region = { id: "region", label: "Chicago", members: ["note"] };
  sessionStorage.setItem(draftKey, JSON.stringify({ diagram: { ...diagram, groups: [
    { id: "broken", label: "Missing members" }, region, { ...region, members: [] }, null, { ...region, id: 1 },
    { ...region, label: null }, { ...region, members: "note" }, { ...region, members: [42] },
  ] }, memory }));

  const draft = loadBoardDraft()!;
  const { getByText, getByLabelText } = render(<BoardDiagram diagram={draft.diagram} draft={[]} />);
  expect(getByText("Saved note")).toBeTruthy();
  expect(getByLabelText("Chicago", { selector: "text" })).toBeTruthy();
  expect(draft).toEqual({ diagram: { ...diagram, groups: [region] }, memory });
});

test("a draft without groups restores its original diagram and memory", () => {
  sessionStorage.setItem(draftKey, JSON.stringify({ diagram, memory }));
  expect(loadBoardDraft()).toEqual({ diagram, memory });
});

test("an unreadable groups collection preserves the rest of the draft", () => {
  sessionStorage.setItem(draftKey, JSON.stringify({ diagram: { ...diagram, groups: {} }, memory }));
  expect(loadBoardDraft()).toEqual({ diagram: { ...diagram, groups: [] }, memory });
});
