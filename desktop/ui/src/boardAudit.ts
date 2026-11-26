import { assistantContext } from "./boardAssistantPlan";
import type { Diagram } from "./boardScene";
import type { BoardMemory } from "./boardMemory";

export type BoardAuditEntry = { at: number; phrase: string; outcome: string; context: string };

const storageKey = "voice-bridge.whiteboard.history.v1";
const draftKey = "voice-bridge.whiteboard.draft.v1";
const limit = 30;
type BoardDraft = { diagram: Diagram; memory?: BoardMemory };

export function loadBoardDraft(): BoardDraft | undefined {
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey) ?? "null") as BoardDraft | null;
    const diagram = draft?.diagram;
    if (diagram && [diagram.cards, diagram.ink, diagram.shapes, diagram.sketchArrows, diagram.objects].every(Array.isArray)) return draft!;
  } catch {
    // A corrupted or unavailable draft cannot prevent the whiteboard from opening.
  }
}

export function saveBoardDraft({ diagram, memory }: BoardDraft) {
  try {
    sessionStorage.setItem(draftKey, JSON.stringify({ diagram, memory }));
  } catch {
    // Editing still works when the tab cannot write session storage.
  }
}

function isEntry(value: unknown): value is BoardAuditEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<BoardAuditEntry>;
  return typeof entry.at === "number" && typeof entry.phrase === "string" &&
    typeof entry.outcome === "string" && typeof entry.context === "string";
}

export function loadBoardAudit(): BoardAuditEntry[] {
  return readAudit("localStorage") ?? readAudit("sessionStorage") ?? [];
}

function readAudit(storage: "localStorage" | "sessionStorage") {
  try {
    const stored: unknown = JSON.parse(window[storage].getItem(storageKey) ?? "null");
    if (Array.isArray(stored)) return stored.filter(isEntry).slice(-limit);
  } catch {
    // Storage can be disabled or contain an older, invalid entry.
  }
}

export function saveBoardAudit(entries: BoardAuditEntry[]) {
  const stored = JSON.stringify(entries);
  try {
    localStorage.setItem(storageKey, stored);
  } catch {
    // Session storage can still be available when persistent storage is blocked.
  }
  try {
    sessionStorage.setItem(storageKey, stored);
  } catch {
    // The in-memory history is still available when session storage is disabled.
  }
}

export function recordBoardTurn(entries: BoardAuditEntry[], at: number, phrase: string, outcome: string,
  board: { diagram: Diagram; memory?: BoardMemory }) {
  return [...entries.slice(1 - limit), {
    at, phrase: phrase.trim().slice(0, 600), outcome, context: assistantContext(board.diagram, board.memory),
  }];
}
