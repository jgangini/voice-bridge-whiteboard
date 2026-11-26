import { describesBoardGroup } from "./boardAssistantPlan";
import { toPixels } from "./boardGeometry";
import { isObjectVoiceCommand, spokenBoardInsertion, type BoardItem } from "./boardObjects";
import { boardServiceMentions, isDiagramDirective, isServiceMentionOnly, localVoicePlan, unfinishedServiceList, voiceServiceContext } from "./boardVoiceServices";
import type { useBoardDrawing } from "./useBoardDrawing";
import type { useBoardAssistant } from "./useBoardAssistant";
import type { useBoardIconPlacement, Placement } from "./useBoardIconPlacement";

type Drawing = ReturnType<typeof useBoardDrawing>;
type Assistant = ReturnType<typeof useBoardAssistant>;
type IconPlacement = ReturnType<typeof useBoardIconPlacement>;

type VoiceRoute = {
  drawing: Drawing; assistant: Assistant; acceptPhrase: IconPlacement["acceptPhrase"];
  placement?: Placement; selected?: BoardItem; select: (id: string) => void;
  remove: (id: string, utterance: string) => void;
};

const selectedObject = "(?:este|esta|el|la|this|the) (?:componente|icono|servicio|objeto|figura|linea|component|icon|service|object|shape|line)";
const removeSelection = new RegExp(`^(?:eliminal[oa]|borral[oa]|quital[oa]|(?:elimina|eliminar|borra|borrar|quita|remove|delete) (?:${selectedObject}|it))$`);
const moveSelection = new RegExp(`^(?:mueve|mover|muevel[oa]|muevemel[oa]|move)(?: (?:${selectedObject}|it))? (?:para |hacia |a |to )?(?:aqui|aca|here)(?: ${selectedObject})?$`);

function editSelected(text: string, { drawing, placement, selected, remove }: VoiceRoute) {
  const command = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim()
    .replace(/[.!]+$/, "").replace(/^(?:por favor|please)[,\s]+/, "").replace(/,?\s+(?:por favor|please)$/, "");
  if (removeSelection.test(command)) {
    if (selected) remove(selected.id, text);
    else drawing.noteActivity("No object selected to remove.", false, text);
    return true;
  }
  if (!moveSelection.test(command)) return false;
  const at = placement?.at ?? drawing.currentAim();
  if (selected && at) drawing.updateObject(selected.id, { center: toPixels(at) }, text);
  else drawing.noteActivity("Select an object and point to the destination.", false, text);
  return true;
}

function needsDiagramPlan(text: string, local: ReturnType<typeof localVoicePlan>) {
  if (local?.groups?.length || describesBoardGroup(text) || unfinishedServiceList(text)) return true;
  return isDiagramDirective(text) && (local?.nodes.length ?? boardServiceMentions(text).length) > 1;
}

export function routeBoardPhrase(text: string, route: VoiceRoute) {
  if (!editSelected(text, route)) routeDesignPhrase(text, route);
}

function routeDesignPhrase(text: string, { drawing, assistant, acceptPhrase, placement, selected, select }: VoiceRoute) {
  const insertion = spokenBoardInsertion(text);
  const provider = voiceServiceContext(drawing.diagram, drawing.memory, selected);
  const local = localVoicePlan(text, drawing.diagram.groups, provider);
  const at = placement?.at;
  if (assistant.enabled && !insertion && needsDiagramPlan(text, local)) {
    assistant.enqueue(text, at, local);
    return;
  }
  if (!insertion || (insertion.tool === "text" && !insertion.title)) {
    const location = () => ({ x: .5, y: .5 });
    if (acceptPhrase(text, selected, assistant.designIcon, placement, !local && isDiagramDirective(text) ? location : undefined, provider)) return;
  }
  if (insertion) return select(drawing.insertSpoken(insertion, text, at) ?? "");
  if (isObjectVoiceCommand(text)) return drawing.narrate(text, selected?.id);
  if (assistant.enabled) assistant.enqueue(text, at, local, !local && isServiceMentionOnly(text));
  else if (local?.nodes.length) drawing.applyAssistant(local, at, text);
}

