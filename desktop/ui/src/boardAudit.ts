import type { BoardGroup, Diagram } from "./boardDocument";
import type { BoardMemory } from "./boardMemory";

export type BoardAuditEntry = { at: number; phrase: string; outcome: string; context: string };

const storageKey = "voice-bridge.whiteboard.history.v1";
const draftKey = "voice-bridge.whiteboard.draft.v1";
const limit = 30;
type BoardDraft = { diagram: Diagram; memory?: BoardMemory };

function isDraftGroup(value: unknown): value is BoardGroup {
  if (!value || typeof value !== "object") return false;
  const group = value as Partial<BoardGroup>;
  return typeof group.id === "string" && typeof group.label === "string" && Array.isArray(group.members) &&
    group.members.length > 0 && group.members.every(member => typeof member === "string");
}

export function loadBoardDraft(): BoardDraft | undefined {
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey) ?? "null") as BoardDraft | null;
    if (!draft?.diagram) return;
    const { diagram } = draft;
    if (![diagram.cards, diagram.ink, diagram.shapes, diagram.sketchArrows, diagram.objects].every(Array.isArray)) return;
    if (diagram.groups !== undefined) {
      diagram.groups = Array.isArray(diagram.groups) ? diagram.groups.filter(isDraftGroup) : [];
    }
    return draft;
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

const turnPrefix = storageKey + ".turn.";
const generationKey = storageKey + ".generation";

function generationPrefix(storage: Storage) {
  return turnPrefix + (storage.getItem(generationKey) ?? "initial") + "/";
}

function parseStored(value: string | null): unknown {
  try { return JSON.parse(value ?? "null"); } catch { return null; }
}

function legacySessionAudit() {
  try { return sessionStorage.getItem(storageKey); } catch { return null; }
}

export function readSessionAudit(): BoardAuditEntry[] {
  const legacy = parseStored(legacySessionAudit());
  return Array.isArray(legacy) ? legacy.filter(isEntry).slice(-limit) : [];
}

function saveSessionAudit(entries: BoardAuditEntry[] | null) {
  try {
    if (entries?.length) sessionStorage.setItem(storageKey, JSON.stringify(entries));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The current board retains its in-memory history.
  }
}

function migrateAudit(storage: Storage) {
  const prefix = generationPrefix(storage);
  if (prefix !== turnPrefix + "initial/") return;
  const raw = storage.getItem(storageKey) ?? legacySessionAudit();
  if (raw === "[]") return;
  const legacy = parseStored(raw);
  if (Array.isArray(legacy)) legacy.filter(isEntry).slice(-limit).forEach((entry, index) => {
    storage.setItem(prefix + sequenceKey(index + 1) + "-legacy", JSON.stringify(entry));
  });
  // An empty legacy slot prevents an older tab's session copy from being imported again.
  storage.setItem(storageKey, "[]");
}

function sequenceKey(sequence: number) {
  return String(sequence).padStart(12, "0");
}

function turnKeys(storage: Storage, prefix: string) {
  return Object.keys(storage).filter(key => key.startsWith(prefix)).sort();
}

export function openBoardAuditStorage(): Storage | undefined {
  try {
    const storage = window.localStorage;
    migrateAudit(storage);
    saveSessionAudit(null);
    return storage;
  } catch {
    // A denied persistent store can still leave session storage available.
  }
}

export function isBoardAuditStorageEvent(event: StorageEvent, storage: Storage) {
  return event.storageArea === storage && (event.key === null || event.key === generationKey ||
    event.key === storageKey || event.key.startsWith(turnPrefix));
}

export function readBoardAudit(storage: Storage): BoardAuditEntry[] {
  return turnKeys(storage, generationPrefix(storage)).slice(-limit)
    .map(key => parseStored(storage.getItem(key))).filter(isEntry);
}

function writeBoardAudit(storage: Storage, entry: BoardAuditEntry | null) {
  if (entry) {
    const prefix = generationPrefix(storage);
    const lastKey = turnKeys(storage, prefix).at(-1);
    const sequence = lastKey ? Number.parseInt(lastKey.slice(prefix.length), 10) + 1 : 1;
    // Concurrent writers may choose the same sequence. Their individual keys stay distinct.
    storage.setItem(prefix + sequenceKey(sequence) + "-" + crypto.randomUUID(), JSON.stringify(entry));
  } else {
    // Release the history's space before writing the clear marker, even at the quota limit.
    for (const key of turnKeys(storage, generationPrefix(storage))) storage.removeItem(key);
    storage.setItem(generationKey, crypto.randomUUID());
    storage.removeItem(storageKey);
    saveSessionAudit(null);
  }
  const keys = turnKeys(storage, turnPrefix);
  const current = generationPrefix(storage);
  const visible = keys.filter(key => key.startsWith(current));
  for (const key of [...keys.filter(key => !key.startsWith(current)), ...visible.slice(0, -limit)]) {
    storage.removeItem(key);
  }
  return readBoardAudit(storage);
}

export function persistAuditTurn(storage: Storage | undefined, entry: BoardAuditEntry | null, audit: BoardAuditEntry[]) {
  // A clear also retries local storage after a previous write exceeded its quota.
  const target = storage ?? (entry === null ? openBoardAuditStorage() : undefined);
  if (target) {
    try {
      return { storage: target, audit: writeBoardAudit(target, entry) };
    } catch {
      try {
        const stored = readBoardAudit(target);
        audit = entry ? recordBoardTurn(stored, entry.at, entry.phrase, entry.outcome, entry.context) : stored;
      } catch { /* Keep the current board state when reading is also blocked. */ }
    }
  }
  saveSessionAudit(audit);
  return { storage: undefined, audit };
}

export function recordBoardTurn(entries: BoardAuditEntry[], at: number, phrase: string, outcome: string, context: string) {
  return [...entries.slice(1 - limit), {
    at, phrase: phrase.trim().slice(0, 600), outcome, context,
  }];
}
