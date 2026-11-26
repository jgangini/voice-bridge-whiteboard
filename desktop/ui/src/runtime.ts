import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Reply, Request, Send, Settings } from "./bridge";
import type { Diagram } from "./boardScene";
import { isPreviewFixture } from "./previewProjectKey";
import { rememberPreviewPreferences } from "./previewPreferences";

const nativeSend: Send = async <R extends Request>(request: R, signal?: AbortSignal): Promise<Reply<R["action"]>> => {
  signal?.throwIfAborted();
  if (request.action === "preview_voice_sample") return invoke("preview_voice_sample");
  if (request.action !== "assist_board" || !signal) return invoke("voice_bridge", { request });
  const cancel = { action: "cancel_board_assist", run_id: request.run_id } satisfies Request;
  const abort = () => { void invoke("voice_bridge", { request: cancel }).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try { return await invoke("voice_bridge", { request }); }
  finally { signal.removeEventListener("abort", abort); }
};

export async function frontend(location: Pick<Location, "search" | "pathname">): Promise<{
  send: Send; demo: boolean; initialDiagram?: Diagram; savedSettingsHref?: string;
  rememberSettings?: (update: Partial<Settings>) => void;
}> {
  if (isTauri()) return { send: nativeSend, demo: false };
  if (import.meta.env.DEV && import.meta.env.MODE === "arko-ui") {
    const { demoSend } = await import("./bridge.demo");
    const query = new URLSearchParams(location.search);
    const scenario = query.get("scenario");
    if (query.get("diagram") === "hybrid") query.delete("diagram");
    const example = query.get("diagram");
    const fixture = isPreviewFixture(scenario);
    const initialDiagram = example ? (await import("./boardExamples")).boardExample(example) : undefined;
    if (initialDiagram) document.title = `Whiteboard · ${example?.toUpperCase()}`;
    query.delete("scenario");
    const savedSettingsHref = fixture ? `${location.pathname}${query.size ? `?${query}` : ""}#settings` : undefined;
    return { send: demoSend(scenario, !fixture), demo: true, initialDiagram, savedSettingsHref,
      rememberSettings: fixture ? undefined : rememberPreviewPreferences };
  }
  throw new Error("Open this UI in the desktop app, or run the Arko UI development mode.");
}
