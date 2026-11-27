import { maskOpenAiKey, type Reply, type Request, type Settings } from "./bridge";
import { previewProjectKey } from "./previewProjectKey";
import type { OpenAiRequest } from "./previewProjectKey";
import { boardAssistModelIds } from "./boardAssistModels";

function isOpenAiRequest(request: Request): request is OpenAiRequest {
  return request.action === "openai_key" || request.action === "save_openai_key" ||
    request.action === "remove_openai_key" || request.action === "list_board_models" || request.action === "assist_board";
}

function demoOpenAi(useSavedProject: boolean) {
  let label: string | null = null;
  return async (request: OpenAiRequest, signal?: AbortSignal): Promise<Reply<OpenAiRequest["action"]>> => {
    if (useSavedProject) return previewProjectKey(request, signal);
    switch (request.action) {
      case "openai_key": return label;
      case "save_openai_key":
        if (!/^sk-[A-Za-z0-9_-]{1,4093}$/.test(request.value)) throw new Error("Enter an OpenAI API key.");
        label = maskOpenAiKey(request.value);
        return true;
      case "remove_openai_key": label = null; return false;
      case "list_board_models": return [...boardAssistModelIds];
      case "assist_board": throw new Error("OpenAI requests are disabled in the preview fixture.");
    }
  };
}

function usesSavedKey(request: Request): request is Request<"settings" | "save_project_key" | "remove_project_key"> {
  return request.action === "settings" || request.action === "save_project_key" || request.action === "remove_project_key";
}

async function applySavedKey(request: Request<"settings" | "save_project_key" | "remove_project_key">, settings: Settings) {
  switch (request.action) {
    case "settings":
      settings.projectKey = await previewProjectKey({ action: "project_key" });
      return structuredClone(settings);
    case "save_project_key": {
      const label = await previewProjectKey(request);
      if (!label) throw new Error("The project key could not be saved.");
      return settings.projectKey = label;
    }
    case "remove_project_key":
      await previewProjectKey(request);
      return settings.projectKey = null;
  }
}

export function demoSend(scenario: string | null = null, useSavedProject = false) {
  const settings: Settings = { projectKey: scenario === "empty" ? null : "snx_proj_demo••••" };
  const openAi = demoOpenAi(useSavedProject);
  return async <R extends Request>(request: R, signal?: AbortSignal): Promise<Reply<R["action"]>> => {
    if (isOpenAiRequest(request)) return await openAi(request, signal) as Reply<R["action"]>;
    if (useSavedProject && usesSavedKey(request)) return await applySavedKey(request, settings) as Reply<R["action"]>;
    switch (request.action) {
      case "settings": return { ...settings } as Reply<R["action"]>;
      case "save_project_key":
        if (!request.value.startsWith("snx_proj_")) throw new Error("Enter a Soniox project API key.");
        settings.projectKey = request.value.slice(0, 11) + "••••";
        return settings.projectKey as Reply<R["action"]>;
      case "remove_project_key": settings.projectKey = null; break;
    }
    return null as Reply<R["action"]>;
  };
}
