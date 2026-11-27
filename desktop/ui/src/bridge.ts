export const languageOptions = [
  ["en", "English"], ["fr", "French"], ["de", "German"],
  ["it", "Italian"], ["pt", "Portuguese"], ["es", "Spanish"],
] as const;
export type BoardAssistInput = { mode: "icon" | "diagram"; text: string; context: string; icons?: string[]; model?: string; effort?: string };
export type BoardAssistResult = {
  icon: string | null;
  nodes: { label: string; icon: string | null }[];
  edges: { from: string; to: string }[];
  groups?: { label: string; members: string[] }[];
  clarification?: string | null;
};
export type Settings = { projectKey: string | null };

type Contract = {
  settings: [object, Settings];
  save_project_key: [{ value: string }, string];
  remove_project_key: [object, null];
  openai_key: [object, string | null];
  save_openai_key: [{ value: string }, boolean];
  remove_openai_key: [object, boolean];
  list_board_models: [object, string[]];
  assist_board: [BoardAssistInput & { run_id: string }, BoardAssistResult];
  cancel_board_assist: [{ run_id: string }, null];
};

export type Action = keyof Contract;
export type Request<K extends Action = Action> = {
  [Name in K]: { action: Name } & Contract[Name][0];
}[K];
export type Reply<K extends Action = Action> = Contract[K][1];
export type Send = <R extends Request>(request: R, signal?: AbortSignal) => Promise<Reply<R["action"]>>;

export const maskOpenAiKey = (value: string) => value.trim().slice(0, 11) + "••••";

export const defaults: Settings = { projectKey: null };
