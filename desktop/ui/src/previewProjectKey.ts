import type { Reply, Request } from "./bridge";

export type KeyRequest = { action: "project_key" | "board_speech_key" | "remove_project_key" } | { action: "save_project_key"; value: string };
export type OpenAiRequest = Request<"openai_key" | "save_openai_key" | "remove_openai_key" | "list_board_models" | "assist_board">;
export type PreviewProjectRequest = KeyRequest | OpenAiRequest;
export const previewKeyPath = "/__voice_bridge/project";

export function isPreviewFixture(scenario: string | null) {
  return scenario === "empty" || scenario === "error";
}

export function previewProjectKey(request: KeyRequest): Promise<string | null>;
export function previewProjectKey<R extends OpenAiRequest>(request: R, signal?: AbortSignal): Promise<Reply<R["action"]>>;
export async function previewProjectKey(request: PreviewProjectRequest, signal?: AbortSignal) {
  const response = await fetch(previewKeyPath, {
    method: "POST", mode: "same-origin", credentials: "omit", cache: "no-store", redirect: "error", signal,
    headers: { "Content-Type": "application/json", "X-Voice-Bridge": "preview" },
    body: JSON.stringify(request),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Could not access the local project key.");
  return result.value;
}
