import { useCallback, useRef } from "react";
import { defaultBoardIcon, findBoardIcon, iconInfo, spokenVoiceService, type BoardIcon } from "./boardIcons";
import { isObjectVoiceCommand, spokenBoardInsertion, spokenIconName, type BoardItem } from "./boardObjects";
import { exactVoiceService } from "./boardVoiceServices";
import type { Point } from "./boardScene";
import type { HandPlacementTool } from "./handGestures";
import type { CloudProvider } from "./boardCloudServices";

export type Placement = { tool: HandPlacementTool; at: Point };
const connectionClause = /\b(?:y|and)\s+(?:(?:luego|then)\s+)?(?:con[eé]ct\w*|connect\w*|une|enlaza|link)\b/i;

function iconNameForVoice(name: string, provider?: CloudProvider): BoardIcon | null | undefined {
  const match = spokenVoiceService(name, provider);
  return match === null ? null : match?.icon ?? findBoardIcon(name);
}

function textForPlacement(phrase: string, active: boolean) {
  const text = phrase.trim();
  const insertion = spokenBoardInsertion(text);
  if (insertion?.tool === "text") return insertion.text;
  const explicit = /^(?:(?:add|insert|place|agrega(?:r)?|añade|añadir|inserta(?:r)?|coloca(?:r)?)\s+)?(?:(?:an?|the|un|el)\s+)?(?:text|texto)\s*[:«"]?\s+(.+)$/i.exec(text);
  return explicit?.[1] ?? (active && !spokenIconName(text) ? text : undefined);
}

type IconRequest = { name: string; icon?: BoardIcon; at?: Point; autoPlace?: boolean; replaceId?: string };

function standaloneIcon(text: string, fallbackAt?: () => Point, provider?: CloudProvider): IconRequest | undefined {
  const name = spokenIconName(text);
  if (!fallbackAt || !name || isObjectVoiceCommand(text) || connectionClause.test(name)) return;
  const icon = iconNameForVoice(name, provider);
  if (icon !== null) return { name, icon, at: fallbackAt(), autoPlace: true };
}

function resolveIconPlacement(text: string, selected: BoardItem | undefined, placement: Placement | undefined, fallbackAt?: () => Point, provider?: CloudProvider): IconRequest | undefined {
  const replaceId = !placement && selected?.kind === "icon" && selected.icon === defaultBoardIcon ? selected.id : undefined;
  if (!placement && !replaceId) return standaloneIcon(text, fallbackAt, provider);
  const name = spokenIconName(text);
  const icon = iconNameForVoice(name ?? text, provider);
  if (icon === null) return;
  return icon || name ? { name: name ?? text, icon, at: placement?.at, replaceId } : undefined;
}

export function useBoardIconPlacement(
  insert: (at: Point, icon: BoardIcon, autoPlace?: boolean, utterance?: string) => void,
  replace: (id: string, icon: BoardIcon, utterance?: string) => void,
  insertText: (at: Point, text: string, utterance?: string) => void,
  noteActivity: (text: string) => void,
) {
  const pending = useRef<Placement | undefined>(undefined);
  const submitted = useRef<Placement | undefined>(undefined);
  const sequence = useRef(0);
  const clear = useCallback(() => {
    pending.current = undefined;
    submitted.current = undefined;
  }, []);

  function reserve(tool: HandPlacementTool, at: Point) {
    const last = submitted.current;
    clear();
    if (last?.tool === tool && Math.hypot(last.at.x - at.x, last.at.y - at.y) < .035) return;
    pending.current = { tool, at };
  }

  function complete(id: string, icon: BoardIcon, at?: Point, autoPlace?: boolean, utterance?: string) {
    if (at) insert(at, icon, autoPlace, utterance);
    else replace(id, icon, utterance);
  }

  function consume(active?: Placement) {
    pending.current = undefined;
    submitted.current = active;
  }

  function acceptPhrase(
    text: string, selected: BoardItem | undefined,
    design: (text: string, id: string, at?: Point, knownIcon?: BoardIcon, autoPlace?: boolean, utterance?: string) => boolean,
    active?: Placement, fallbackAt?: () => Point, provider?: CloudProvider,
  ) {
    const placement = active ?? pending.current;
    if (placement?.tool === "text") {
      const content = textForPlacement(text, Boolean(active));
      if (!content) return false;
      consume(active);
      insertText(placement.at, content, text);
      return true;
    }
    const request = resolveIconPlacement(text, selected, placement, fallbackAt, provider);
    if (!request) return false;
    const { name, icon, at, autoPlace, replaceId } = request;
    if (!design(name, replaceId ?? `gesture-${++sequence.current}`, at, icon, autoPlace, text)) return true;
    noteActivity(`Designing icon: ${exactVoiceService(name)?.name ?? (icon ? iconInfo(icon).name : name)}…`);
    consume(active);
    return true;
  }

  return { reserve, acceptPhrase, complete, clear };
}
