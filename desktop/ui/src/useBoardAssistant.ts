import { useLayoutEffect, useRef, useState } from "react";
import type { BoardAssistInput, BoardAssistResult, Send } from "./bridge";
import type { Diagram, Point } from "./boardDocument";
import { catalogVoiceService, boardIconSuggestions, iconSearchCandidates, isBoardIcon, normalizeOciSpeech, type BoardIcon } from "./boardIcons";
import { assistantContext } from "./boardAssistantPlan";
import { resolveBoardHandoff, resolveBoardRegionPlacement } from "./boardHandoff";
import { boardServiceMentions, isDiagramDirective, localVoicePlan, namesCloudLocation, unfinishedFlow, unfinishedServiceList, voiceServiceContext } from "./boardVoiceServices";
import { useBoardDiagramQueue } from "./useBoardDiagramQueue";
import type { BoardMemory } from "./boardMemory";
import { canPlanBoardLocation, locationNotice } from "./boardRegions";

type Draft = { text: string; utterance?: string; at?: Point; iconTarget?: string; autoPlace?: boolean };
type AssistantRuntime = { send: Send; model?: string; effort?: string; context: () => string; apply: (result: BoardAssistResult, at?: Point, utterance?: string) => void;
  completeIcon: (id: string, icon: BoardIcon, at?: Point, autoPlace?: boolean, utterance?: string) => void };

async function planBoard({ send, model, effort }: AssistantRuntime, input: BoardAssistInput, signal: AbortSignal) {
  const result = await send({ action: "assist_board", run_id: crypto.randomUUID(), ...input, model, effort }, signal);
  signal.throwIfAborted();
  return result;
}

async function searchBoardIcon(runtime: AssistantRuntime, text: string, signal: AbortSignal) {
  const icons = iconSearchCandidates(text);
  if (!icons.length) return;
  const result = await planBoard(runtime, { mode: "icon", text, context: "", icons }, signal);
  const icon = result?.icon;
  return isBoardIcon(icon) && icons.includes(icon) ? icon : undefined;
}

async function requestDesign(runtime: AssistantRuntime, { text, iconTarget }: Draft, signal: AbortSignal) {
  try {
    if (iconTarget) {
      const icon = await searchBoardIcon(runtime, text, signal);
      if (icon) return { icon };
      return { error: "No matching icon found." };
    }
    const icons = [...new Set([...boardServiceMentions(text).map(match => match.icon), ...boardIconSuggestions(text, 24)])].slice(0, 24);
    const context = runtime.context();
    const plan = await planBoard(runtime, { mode: "diagram", text: normalizeOciSpeech(text).slice(0, 600), context, icons }, signal);
    return { plan, context };
  } catch (failure) {
    return { error: failure instanceof Error ? failure.message :
      typeof failure === "string" ? failure : "Could not design the diagram with OpenAI." };
  }
}

function applyDesign(runtime: AssistantRuntime, draft: Draft, result: Awaited<ReturnType<typeof requestDesign>>) {
  if (result.icon && draft.iconTarget) {
    runtime.completeIcon(draft.iconTarget, result.icon, draft.at, draft.autoPlace, draft.utterance);
    return "";
  }
  if (result.plan) {
    runtime.apply(result.plan, draft.at, draft.text);
    return "";
  }
  return result.error ?? "Could not design the diagram with OpenAI.";
}

type NoteActivity = (text: string, showWhenHidden?: boolean, utterance?: string) => void;

function reportPlanError(message: string, phrase: string, setError: (message: string) => void, noteActivity?: NoteActivity) {
  setError(message);
  if (isDiagramDirective(phrase) || namesCloudLocation(phrase)) noteActivity?.(message, true, phrase);
}

function completeDirective(text: string) {
  return isDiagramDirective(text) && !unfinishedServiceList(text) && !unfinishedFlow(text) &&
    !/\b(?:a|de|desde|hacia|con|to|of|with|from|and|y)[.!]?$/iu.test(text);
}

function verifiedGroups(plan: BoardAssistResult, text: string, diagram: Diagram) {
  const groups = plan.groups?.filter(group => {
    const providerEvidence = group.members.flatMap(label => {
      const named = diagram.objects.find(item => item.kind === "icon" && item.text === label);
      return catalogVoiceService(label)?.id ?? (named?.kind === "icon" ? named.icon : []);
    }).join(" ");
    return canPlanBoardLocation(group.label, text, diagram.groups ?? [], providerEvidence);
  });
  const incomplete = groups?.length !== plan.groups?.length || (!groups?.length && plan.nodes.length > 0 && namesCloudLocation(text));
  return { groups, incomplete };
}

function useAssistantPreference(available: boolean, noteActivity?: NoteActivity) {
  const [optedIn, updatePreference] = useState(false);
  function setOptedIn(enabled: boolean) {
    if (!available || optedIn === enabled) return;
    updatePreference(enabled);
    noteActivity?.(enabled ? "AI Assistant enabled." : "AI Assistant disabled.", true);
  }
  return { optedIn, setOptedIn, enabled: available && optedIn };
}

function useIconJobs(
  latest: { current: AssistantRuntime },
  reportError: (error: string) => void,
  canPlace: boolean,
  canSearch: boolean,
) {
  const [jobs, setJobs] = useState<Draft[]>([]);
  const requests = useRef(new Set<AbortController>());
  useLayoutEffect(() => () => {
    for (const request of requests.current) request.abort();
  }, []);

  async function runIcon(draft: Draft, knownIcon?: BoardIcon) {
    const controller = new AbortController();
    requests.current.add(controller);
    setJobs(jobs => [...jobs, draft]);
    const result = knownIcon
      ? await new Promise<{ icon: BoardIcon }>(resolve => setTimeout(() => resolve({ icon: knownIcon }), 550))
      : await requestDesign(latest.current, draft, controller.signal);
    requests.current.delete(controller);
    if (controller.signal.aborted) return;
    const error = applyDesign(latest.current, draft, result);
    if (error) reportError(error);
    setJobs(jobs => jobs.filter(job => job !== draft));
  }

  function designIcon(phrase: string, iconTarget: string, at?: Point, knownIcon?: BoardIcon, autoPlace?: boolean, utterance?: string) {
    if (!canPlace || (!knownIcon && !canSearch)) return false;
    void runIcon({ text: phrase.trim().slice(0, 600), utterance, iconTarget, at, autoPlace }, knownIcon);
    return true;
  }

  function clear() {
    for (const request of requests.current) request.abort();
    requests.current.clear();
    setJobs([]);
  }

  async function searchIcon(text: string) {
    const controller = new AbortController();
    requests.current.add(controller);
    try { return await searchBoardIcon(latest.current, text, controller.signal); }
    finally { requests.current.delete(controller); }
  }

  return {
    designIcon, searchIcon, clear,
    designingIcons: jobs.flatMap(({ iconTarget }) => iconTarget ?? []),
    designPoints: jobs.flatMap(({ iconTarget, at }) => iconTarget && at ? [{ id: iconTarget, at }] : []),
  };
}

export function useBoardAssistant({ active, configured, send, model, effort, diagram, memory, apply, completeIcon, noteActivity }: {
  active: boolean; configured: boolean; send: Send; model?: string; effort?: string;
  diagram: Diagram; memory?: BoardMemory; apply: AssistantRuntime["apply"];
  completeIcon: AssistantRuntime["completeIcon"];
  noteActivity?: NoteActivity;
}) {
  const latest = useRef({ context: () => assistantContext(diagram, memory), apply, send, model, effort, completeIcon });
  const [error, setError] = useState("");
  const preference = useAssistantPreference(active && configured, noteActivity);
  const { enabled } = preference;
  const iconJobs = useIconJobs(latest, setError, active, enabled);

  useLayoutEffect(() => {
    latest.current = { context: () => assistantContext(diagram, memory), apply, send, model, effort, completeIcon };
  }, [diagram, memory, apply, send, model, effort, completeIcon]);
  const diagrams = useBoardDiagramQueue(enabled, async (phrase, signal) => {
    const plan = resolveBoardRegionPlacement(phrase.text, diagram, memory) ?? resolveBoardHandoff(phrase.text, diagram, memory) ??
      localVoicePlan(phrase.text, diagram.groups, voiceServiceContext(diagram, memory));
    return plan ? { plan, context: latest.current.context() } : requestDesign(latest.current, phrase, signal);
  }, (phrase, result) => {
    if (!result.plan) return reportPlanError(result.error ?? "Could not design the diagram with OpenAI.", phrase.text, setError, noteActivity);
    if (result.context !== undefined && result.context !== latest.current.context()) {
      return reportPlanError("The diagram changed while planning.", phrase.text, setError, noteActivity);
    }
    const plan = result.plan;
    const { groups, incomplete } = verifiedGroups(plan, phrase.text, diagram);
    if (plan.nodes.length || plan.edges.length || groups?.length || isDiagramDirective(phrase.text)) {
      latest.current.apply({ ...plan, groups }, phrase.at, phrase.text);
    }
    if (incomplete) noteActivity?.(locationNotice, true, phrase.text);
  }, setError);
  useLayoutEffect(() => {
    if (enabled) return;
    iconJobs.clear();
    setError("");
  }, [enabled, active]);

  function enqueue(phrase: string, at?: Point, local?: BoardAssistResult, fragment = false) {
    if (!enabled) return;
    const text = phrase.trim().slice(0, 600);
    if (!fragment) setError("");
    // A fully resolved handoff can skip fragment collection. Recheck it at the
    // head of the queue so earlier edits still determine the actual endpoints.
    const resolvedFlow = !local && resolveBoardHandoff(text, diagram, memory);
    diagrams.enqueue({ text, at }, local, fragment, completeDirective(text) || Boolean(resolvedFlow));
  }

  function discard() {
    iconJobs.clear();
    diagrams.discard();
  }

  const searchIcon = enabled ? iconJobs.searchIcon : undefined;
  return { ...preference, enqueue, discard, designIcon: iconJobs.designIcon, searchIcon,
    designingDiagram: diagrams.working, designingIcons: iconJobs.designingIcons, designPoints: iconJobs.designPoints, error };
}
