import { execFile } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { isOpenAiRequest, runOpenAiAction } from "./previewOpenAi";
import type { BoardAssistResult } from "./src/bridge";
import { previewKeyPath, type KeyRequest, type PreviewProjectRequest } from "./src/previewProjectKey";

const host = "127.0.0.1:5183";
const script = fileURLToPath(new URL("../../scripts/preview-credential.ps1", import.meta.url));
const requiredHeaders = { host, origin: "http://" + host, "sec-fetch-site": "same-origin",
  "x-voice-bridge": "preview", "content-type": "application/json" };
const keyErrors: Record<number, string> = {
  2: "Save a valid project API key in Settings.",
  3: "Check the project key’s Temporary API keys and Real-time transcription permissions.",
  4: "Could not reach Soniox. Check the connection and try again.",
};

function runKeyAction(request: KeyRequest): Promise<string | null> {
  const { action } = request;
  const vaultAction = { project_key: "label", save_project_key: "save", remove_project_key: "remove", board_speech_key: "temporary" }[action];
  const executable = join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  return new Promise((resolve, reject) => {
    const child = execFile(executable, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, vaultAction, "soniox"],
      { windowsHide: true, timeout: 20_000, maxBuffer: 8192 }, (error, stdout) => {
        if (error) return reject(new Error(keyErrors[Number(error.code)]
          ?? "Could not access the project key. Check your Windows account permissions."));
        const value = stdout.trim();
        if (action === "board_speech_key" && !/^snx_temp_[A-Za-z0-9._~-]{1,2039}$/.test(value)) {
          return reject(new Error("Soniox did not issue a temporary session key."));
        }
        if (action !== "board_speech_key" && value && !/^[!-~]{0,12}••••$/u.test(value)) {
          return reject(new Error("Could not read the masked project key."));
        }
        resolve(value || null);
      });
    child.stdin?.on("error", () => { /* execFile reports the child failure. */ });
    child.stdin?.end(request.action === "save_project_key" ? request.value : undefined);
  });
}

type PreviewProjectValue = string | null | boolean | BoardAssistResult | string[];

function reply(res: ServerResponse, status: number, result: {value: PreviewProjectValue} | {error: string}) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(result));
}

function isKeyRequest(data: unknown): data is KeyRequest {
  if (!data || typeof data !== "object" || !("action" in data) || typeof data.action !== "string") return false;
  const fields = Object.keys(data).length;
  if (data.action !== "save_project_key") return fields === 1 && ["project_key", "board_speech_key", "remove_project_key"].includes(data.action);
  return fields === 2 && "value" in data && typeof data.value === "string" && data.value !== "snx_proj_demo" &&
    /^snx_proj_[A-Za-z0-9._~-]{1,4087}$/.test(data.value);
}

function isPreviewRequest(data: unknown): data is PreviewProjectRequest {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  return isKeyRequest(data) || isOpenAiRequest(data as Record<string, unknown>);
}

function runProjectAction(request: PreviewProjectRequest, signal?: AbortSignal): Promise<PreviewProjectValue> {
  switch (request.action) {
    case "openai_key":
    case "save_openai_key":
    case "remove_openai_key":
    case "list_board_models":
    case "assist_board":
      return runOpenAiAction(request, signal);
    default:
      return runKeyAction(request);
  }
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 15_000) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function respond(res: ServerResponse, run: () => Promise<PreviewProjectValue>, signal?: AbortSignal) {
  try {
    const value = await run();
    if (!signal?.aborted) reply(res, 200, { value });
  } catch (error) {
    if (!signal?.aborted) {
      reply(res, 502, { error: error instanceof Error ? error.message : "Could not access the local project." });
    }
  }
}

async function respondToAssist(res: ServerResponse, run: (signal: AbortSignal) => Promise<PreviewProjectValue>) {
  if (res.destroyed) return;
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  res.once("close", disconnect);
  try { await respond(res, () => run(controller.signal), controller.signal); }
  finally { res.off("close", disconnect); }
}

export async function handlePreviewProject(req: IncomingMessage, res: ServerResponse, run = runProjectAction) {
  if (req.method !== "POST" || req.socket.remoteAddress !== "127.0.0.1" ||
      !Object.entries(requiredHeaders).every(([name, value]) => req.headers[name] === value)) {
    return reply(res, 403, { error: "Use the local Voice Bridge preview." });
  }
  let request: unknown;
  try {
    const body = await readBody(req);
    if (body === null) return reply(res, 413, { error: "Request is too large." });
    request = JSON.parse(body);
  } catch { return reply(res, 400, { error: "Invalid Voice Bridge request." }); }
  if (!isPreviewRequest(request)) {
    return reply(res, 400, { error: "Invalid Voice Bridge request." });
  }
  if (request.action === "assist_board") return respondToAssist(res, signal => run(request, signal));
  return respond(res, () => run(request));
}

export function previewProjectServer(): Plugin {
  return {
    name: "voice-bridge-local-project",
    apply: (_config, env) => env.command === "serve" && env.mode === "arko-ui",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== previewKeyPath) return next();
        void handlePreviewProject(req, res);
      });
    },
  };
}
