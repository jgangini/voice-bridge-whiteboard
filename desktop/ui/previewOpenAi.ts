import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "./boardAssistRequest.json";
import catalog from "./src/boardIconCatalog.json";
import { defaultBoardAssistModel, defaultBoardReasoningEffort, isBoardAssistModel, reasoningLimits, supportsBoardReasoning } from "./src/boardAssistModels";
import type { BoardAssistInput, BoardAssistResult } from "./src/bridge";
import type { OpenAiRequest } from "./src/previewProjectKey";

const script = fileURLToPath(new URL("../../scripts/preview-credential.ps1", import.meta.url));
const endpoint = "https://api.openai.com/v1/responses";
const maxResponseBytes = 96 * 1024;
const keyPattern = /^sk-[A-Za-z0-9_-]{12,4093}$/;
const { legacy_icons: legacyIcons, ...options } = config;
type CatalogEntry = [id: string, provider: string, name: string, category: string, aliases: string[], file: string, status: string];
type IconOption = { provider: string; name: string; category?: string; aliases?: string[] };
const catalogIcons = new Map<string, IconOption>(Object.entries(legacyIcons));
for (const [id, provider, name, category, aliases] of catalog as CatalogEntry[]) {
  catalogIcons.set(id, { provider, name, category, aliases });
}
const genericIconIds = Object.entries(legacyIcons).filter(([, icon]) => icon.provider === "generic").map(([id]) => id);

function isCatalogId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128
    && /^[a-z][a-z0-9-]*(?::[a-z0-9][a-z0-9-]*)?$/.test(value) && catalogIcons.has(value);
}

function validShortlist(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 24 && value.every(isCatalogId);
}

function shortName(value: string) {
  return [...value].slice(0, 100).join("");
}

function iconCandidates(shortlist: string[]) {
  return [...new Set([...shortlist, ...genericIconIds])].map(id => {
    const { provider, name, category, aliases } = catalogIcons.get(id)!;
    return { id, provider, name: shortName(name), category: shortName(category ?? ""),
      aliases: (aliases ?? []).slice(0, 2).map(shortName) };
  });
}

function assistantPayload(input: BoardAssistInput, icons: ReturnType<typeof iconCandidates>, model: string, effort: keyof typeof reasoningLimits) {
  const { mode, text, context } = input;
  const { format } = options.text;
  const { schema } = format;
  const icon = { ...schema.$defs.icon, enum: [...icons.map(candidate => candidate.id), null] };
  return JSON.stringify({
    ...options, model, reasoning: { effort }, max_output_tokens: reasoningLimits[effort].maxOutputTokens,
    text: { format: { ...format, schema: { ...schema, $defs: { icon } } } },
    input: JSON.stringify({ mode, text, context, icons }),
  });
}

function validText(value: unknown, max: number): value is string {
  return typeof value === "string" && [...value].length <= max;
}

function validAssistInput(value: Record<string, unknown>) {
  const { model = defaultBoardAssistModel, effort = defaultBoardReasoningEffort } = value;
  return Object.keys(value).every(key => ["action", "run_id", "mode", "text", "context", "icons", "model", "effort"].includes(key))
    && typeof value.run_id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.run_id)
    && (value.mode === "icon" || value.mode === "diagram")
    && validText(value.text, 600) && Boolean(value.text.trim()) && validText(value.context, 1800)
    && (value.icons === undefined || validShortlist(value.icons))
    && isBoardAssistModel(model) && supportsBoardReasoning(model, effort);
}

export function isOpenAiRequest(value: Record<string, unknown>): value is OpenAiRequest {
  const fields = Object.keys(value).length;
  switch (value.action) {
    case "openai_key":
    case "remove_openai_key":
    case "list_board_models":
      return fields === 1;
    case "save_openai_key":
      return fields === 2 && typeof value.value === "string"
        && value.value.length <= 4096 && keyPattern.test(value.value.trim());
    case "assist_board":
      return validAssistInput(value);
    default:
      return false;
  }
}

function openAiVault(action: "label" | "save" | "remove" | "read", key?: string, signal?: AbortSignal): Promise<string> {
  const exe = join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  return new Promise((resolve, reject) => {
    const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, action];
    const child = execFile(exe, args, { windowsHide: true, timeout: 8_000, maxBuffer: 8192, signal },
      (error, stdout) => {
        if (!error) return resolve(stdout.trim());
        const message = error.code === 2 ? "Enter a valid OpenAI API key."
          : error.code === 3 ? "Save an OpenAI API key in Settings first."
          : "Could not access the Windows-protected OpenAI key.";
        reject(new Error(message));
      });
    child.stdin?.on("error", () => { /* execFile reports the child failure. */ });
    child.stdin?.end(key);
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIcon(value: unknown, allowed: Set<string>): value is string | null {
  return value === null || (typeof value === "string" && allowed.has(value));
}

function isLabel(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && [...value].length <= 60
    && value.length > 0 && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

function isNode(value: unknown, allowed: Set<string>): value is BoardAssistResult["nodes"][number] {
  return isObject(value) && Object.keys(value).length === 2 && isLabel(value.label) && isIcon(value.icon, allowed);
}

function isEdge(value: unknown): value is BoardAssistResult["edges"][number] {
  return isObject(value) && Object.keys(value).length === 2 && isLabel(value.from) && isLabel(value.to);
}

function isGroup(value: unknown): value is NonNullable<BoardAssistResult["groups"]>[number] {
  return isObject(value) && Object.keys(value).length === 2 && isLabel(value.label) &&
    Array.isArray(value.members) && value.members.length > 0 && value.members.length <= 8 && value.members.every(isLabel);
}

function responsePlanText(response: unknown): string {
  if (!isObject(response) || response.status !== "completed" || !Array.isArray(response.output)) {
    throw new Error("OpenAI did not complete the board request. Try again.");
  }
  const message: unknown = response.output.find(value => isObject(value) && value.type === "message" && value.role === "assistant");
  const content = isObject(message) && Array.isArray(message.content) ? message.content : [];
  const output: unknown = content.find(value => isObject(value) && value.type === "output_text");
  if (!isObject(output) || typeof output.text !== "string") throw new Error("OpenAI did not return a diagram suggestion.");
  return output.text;
}

function validClarification(value: unknown, empty: boolean) {
  return value == null || (empty && isLabel(value));
}

function isPlan(value: unknown, allowed: Set<string>): value is BoardAssistResult {
  if (!isObject(value) || !isIcon(value.icon, allowed)) return false;
  const { nodes, edges, groups } = value;
  if (Object.keys(value).some(key => !["icon", "nodes", "edges", "groups", "clarification"].includes(key))) return false;
  return Array.isArray(nodes) && nodes.length <= 6 && nodes.every(node => isNode(node, allowed))
    && Array.isArray(edges) && edges.length <= 8 && edges.every(isEdge)
    && (groups === undefined || (Array.isArray(groups) && groups.length <= 4 && groups.every(isGroup)))
    && validClarification(value.clarification, nodes.length + edges.length + (groups?.length ?? 0) === 0);
}

function decodePlan(response: unknown, mode: BoardAssistInput["mode"], allowed: Set<string>): BoardAssistResult {
  const plan: unknown = JSON.parse(responsePlanText(response));
  if (!isPlan(plan, allowed)) throw new Error("OpenAI returned an invalid board suggestion.");
  const validMode = mode === "icon" ? !plan.clarification && plan.nodes.length + plan.edges.length + (plan.groups?.length ?? 0) === 0 : plan.icon === null;
  if (!validMode) throw new Error("OpenAI returned an invalid board suggestion.");
  return plan;
}

async function readResponse(response: Response, byteLimit = maxResponseBytes): Promise<unknown> {
  if (!response.body) throw new Error("OpenAI returned an empty response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > byteLimit) {
        await reader.cancel();
        throw new Error("OpenAI returned an oversized response.");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("OpenAI returned an invalid response."); }
}

function httpError(status: number) {
  if (status === 401 || status === 403) return "Check the OpenAI API key and its project permissions.";
  if (status === 404) return "The selected Whiteboard model is not available to this OpenAI project.";
  if (status === 429) return "Check your OpenAI project quota or try again in a moment.";
  return "OpenAI could not process the board request.";
}

export async function requestBoardAssist(key: string, input: BoardAssistInput, fetchResponse = fetch, signal?: AbortSignal): Promise<BoardAssistResult> {
  signal?.throwIfAborted();
  const { mode, icons: shortlist = [], model = defaultBoardAssistModel, effort = defaultBoardReasoningEffort } = input;
  if (!isBoardAssistModel(model)) throw new Error("Select a supported Whiteboard model.");
  if (!supportsBoardReasoning(model, effort)) throw new Error("Select a reasoning effort supported by the Whiteboard model.");
  if (!keyPattern.test(key)) throw new Error("Save a valid OpenAI API key in Settings first.");
  if (!validShortlist(shortlist)) throw new Error("Invalid board icon suggestions.");
  const icons = iconCandidates(shortlist);
  const allowed = new Set(icons.map(icon => icon.id));
  const body = assistantPayload(input, icons, model, effort);
  const timeout = AbortSignal.timeout(reasoningLimits[effort].timeoutSeconds * 1000);
  let response: Response;
  try {
    response = await fetchResponse(endpoint, {
      method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body,
    });
  } catch {
    signal?.throwIfAborted();
    throw new Error("Could not reach OpenAI. Try again.");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(httpError(response.status));
  }
  try { return decodePlan(await readResponse(response), mode, allowed); }
  catch {
    signal?.throwIfAborted();
    throw new Error("OpenAI did not return a complete, valid board suggestion. Try again.");
  }
}

export async function requestBoardModelList(key: string, fetchModels = fetch): Promise<string[]> {
  if (!keyPattern.test(key)) throw new Error("Save a valid OpenAI API key in Settings first.");
  const response = await fetchModels("https://api.openai.com/v1/models", {
    redirect: "error", signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${key}` },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(httpError(response.status));
  }
  const payload = await readResponse(response, 512 * 1024);
  if (!isObject(payload) || !Array.isArray(payload.data)) throw new Error("OpenAI returned an invalid model list.");
  return [...new Set(payload.data.map(model => isObject(model) ? model.id : undefined).filter(isBoardAssistModel))].sort();
}

export async function runOpenAiAction(request: OpenAiRequest, signal?: AbortSignal): Promise<string | null | boolean | BoardAssistResult | string[]> {
  switch (request.action) {
    case "openai_key": {
      const label = await openAiVault("label");
      if (label && !/^sk-[A-Za-z0-9_-]{8}••••$/.test(label)) throw new Error("Could not read the masked OpenAI key.");
      return label || null;
    }
    case "save_openai_key":
      return await openAiVault("save", request.value.trim()) === "true";
    case "remove_openai_key":
      await openAiVault("remove");
      return false;
    case "list_board_models":
      return requestBoardModelList(await openAiVault("read"));
    case "assist_board":
      return requestBoardAssist(await openAiVault("read", undefined, signal), request, fetch, signal);
  }
}
