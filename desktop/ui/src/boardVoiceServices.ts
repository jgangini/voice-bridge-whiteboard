import { boardIconProvider, catalogVoiceService, normalizeOciSpeech, spokenVoiceService } from "./boardIcons";
import { cloudServiceQualifier, isCloudServiceName, normalizeServiceName, type CloudProvider } from "./boardCloudServices";
import { boardLocationKind, findBoardLocation, findSpokenBoardLocation, locationTitle, sameBoardLocation } from "./boardRegions";
import type { BoardAssistResult } from "./bridge";
import type { BoardMemory } from "./boardMemory";
import { isIconItem, serviceItem, type BoardItem } from "./boardObjects";
import type { Diagram } from "./boardScene";
import { instanceLabel, readServiceInstance } from "./boardServiceInstances";

export const exactVoiceService = catalogVoiceService;

function unanimousProvider(items: readonly BoardItem[]) {
  const providers = new Set(items.flatMap(item => isIconItem(item)
    ? boardIconProvider(item.icon) ?? exactVoiceService(item.text ?? "")?.provider ?? [] : []));
  if (providers.size === 1) return [...providers][0];
}

export function voiceServiceContext(diagram: Diagram, memory?: BoardMemory, selected?: BoardItem) {
  const items = [...diagram.objects, ...diagram.cards.map(serviceItem)];
  const recent = memory?.turns?.at(-1)?.ids;
  return (selected && unanimousProvider([selected])) ??
    (recent && unanimousProvider(items.filter(item => recent.includes(item.id)))) ?? unanimousProvider(items);
}

export function boardServiceMentions(text: string, includeScoped = false) {
  const words = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  const matches: (NonNullable<ReturnType<typeof exactVoiceService>> & { start: number; end: number })[] = [];
  for (let index = 0; index < words.length; index++) {
    const start = words[index].index;
    // Match names across spaces and acronym punctuation, stopping at clause boundaries.
    let last = index;
    while (last + 1 < words.length && last - index < 8) {
      const end = words[last].index + words[last][0].length;
      const gap = text.slice(end, words[last + 1].index);
      if (!/^[\s.\-/()]*$/.test(gap) || /\.\s/.test(gap)) break;
      last++;
    }
    for (; last >= index; last--) {
      const end = words[last].index + words[last][0].length;
      const name = text.slice(start, end);
      const service = exactVoiceService(name, undefined, includeScoped);
      if (!service) continue;
      matches.push({ ...service, start, end: text[end] === ")" && name.includes("(") ? end + 1 : end });
      index = last;
      break;
    }
  }
  return matches;
}

const addPrefix = /^(?:(?:por favor|please)[,\s]+)?(?:agrega(?:r)?|agregue|añade|añadir|añada|inserta(?:r)?|coloca(?:r)?|pon|dibuja(?:r)?|crea(?:r)?|add|insert|place|draw|create)\s+/i;
const listPrefix = /^(?:(?:un|una|el|la|los|las|an?|the)\s+)?(?:(?:[ií]conos?|icons?|servicios?|services?)\s*(?:de\b|of\b|for\b|:)?\s+)/i;
const connectPrefix = /^(?:(?:por favor|please)[,\s]+)?(?:conecta(?:r)?|conecte|une|enlaza|connect|link)\s+/i;
const separator = /\s*(?:,\s*(?:(?:y|e|and)\s+)?|\b(?:y|e|and)\s+)\s*/i;
const forwardFlow = /^(.+?)\s+(?:env[ií]a (?:datos )?a|sends? (?:data )?to)\s+(.+)$/i;
const reverseFlow = /^(.+?)\s+(?:lee (?:datos )?(?:de|desde)|reads? (?:data )?from)\s+(.+)$/i;

function directRequest(text: string) {
  const request = /^¿?(?:puedes|podr[ií]as|can you|could you|would you)\s+([^?¿]+)\??$/iu.exec(text.trim());
  return request ? request[1].trim() : text.trim();
}

export function unfinishedFlow(text: string) {
  const phrase = text.trim().replace(/[.,;:!]+$/u, "").trimEnd();
  if (/\b(?:llamad[oa]|named|called)\s+\S/iu.test(phrase)) return false;
  return /\b(?:va a haber|habr[aá]|there will be)\s+(?:un|a)\s+(?:servicio|service)$/iu.test(phrase)
    || /\b(?:conectad[oa]\s+a|se (?:desencadene|dispare|active)|triggers?)\b.*\b(?:que|that)$/iu.test(phrase)
    || /\bse (?:desencadene|dispare|active)$/iu.test(phrase);
}

export function isDiagramDirective(text: string) {
  const phrase = directRequest(text);
  return addPrefix.test(phrase) || connectPrefix.test(phrase)
    || /^(?:(?:por favor|please)[,\s]+)?(?:con[eé]cta(?:me)?l[oa]s?|[uú]nel[oa]s?|[eé]nlazal[oa]s?)\b/iu.test(phrase);
}

export function unfinishedServiceList(text: string) {
  if (/[?¿]/.test(text)) return false;
  const phrase = text.trim().replace(/[.!]+$/, "");
  const verb = addPrefix.exec(phrase + " ");
  return !!verb && (verb[0].trim() === phrase || /(?:\b(?:y|e|and)|[,:])$/i.test(phrase));
}

export function isServiceMentionOnly(text: string) {
  if (exactVoiceService(text)) return true;
  if (text.trim().replace(/[.!]+$/, "").split(separator).every(name => isCloudServiceName(name))) return true;
  const mentions = boardServiceMentions(text, true);
  if (!mentions.length) return false;
  let rest = "", offset = 0;
  for (const { start, end } of mentions) {
    rest += ` ${text.slice(offset, start)}`;
    offset = end;
  }
  rest += text.slice(offset);
  return !rest.replace(/\b(?:y|e|and|o|or)\b/gi, "").replace(/[\s,.!?¿¡;:()'“”"]/g, "");
}

function spokenBoundary(place: string, groups: readonly { label: string }[], spanish: boolean, spoken: string) {
  const existing = groups.filter(({ label }) => sameBoardLocation(label, place));
  if (existing.length === 1) return existing[0].label;
  const location = findSpokenBoardLocation(place, spoken);
  if (location) return locationTitle(location, spanish);
}

function resolveServices(names: string[], context?: CloudProvider, stripListPrefix = false) {
  const candidates = names.map(name => stripListPrefix ? name.replace(listPrefix, "") : name);
  const direct = names.map((name, index) => exactVoiceService(name) ?? exactVoiceService(candidates[index]));
  const providers = new Set(candidates.flatMap((name, index) =>
    cloudServiceQualifier(normalizeServiceName(normalizeOciSpeech(name)))?.provider ?? direct[index]?.provider ?? []));
  const provider = providers.size === 1 ? [...providers][0] : providers.size === 0 ? context : undefined;
  return direct.map((service, index) => service ?? spokenVoiceService(candidates[index], provider));
}

const locationSuffix = /\s+(dentro de|en|a|inside|within|in|to)\s+(?:(?:el|la|the)\s+)?(.+)$/i;

export function namesCloudLocation(text: string) {
  const location = locationSuffix.exec(text);
  return Boolean(location && boardLocationKind(location[2]));
}

function splitServiceList(addition: string, groups: readonly { label: string }[]) {
  const location = locationSuffix.exec(addition);
  const spanish = location && /^(?:en|dentro de|a)$/i.test(location[1]);
  const named = location && spokenBoundary(location[2], groups, Boolean(spanish), addition);
  const explicitLocation = location && boardLocationKind(location[2]);
  if (!named && location && /\b(?:con|with|junto a|along with)\b/i.test(location[2])) return;
  const members = location && (named || explicitLocation) ? addition.slice(0, location.index) : addition;
  return { names: members.split(separator), location, spanish, named, explicitPlace: explicitLocation ? location?.[2] : undefined };
}

function addServiceList(addition: string, groups: readonly { label: string }[], context?: CloudProvider): BoardAssistResult | undefined {
  const parts = splitServiceList(addition, groups);
  if (!parts) return;
  const { names, location, spanish, named, explicitPlace } = parts;
  if (names.length > 6) return;
  const provider = (location && findBoardLocation(location[2], addition)?.[0]) || context;
  const services = resolveServices(names.map(name => name.trim()
    .replace(/^(?:el|la|los|las|un|una|an?|the)\s+/i, "")), provider, true);
  if (services.includes(null)) return { icon: null, nodes: [], edges: [] };
  if (!services.every(service => service != null)) return;
  const group = named || (explicitPlace && spokenBoundary(explicitPlace, groups, Boolean(spanish),
    services.map(service => service.id).join(" ")));
  const nodes = services.map(({ icon, name }) => ({ icon, label: name }));
  return { icon: null, nodes, edges: [],
    ...(group && { groups: [{ label: group, members: nodes.map(node => node.label) }] }) };
}

function connectServicePair(phrase: string, context?: CloudProvider): BoardAssistResult | undefined {
  const forward = forwardFlow.exec(phrase), reverse = reverseFlow.exec(phrase);
  const pair = connectPrefix.test(phrase) ? phrase.replace(connectPrefix, "").split(/\s+(?:con(?!\s+etiqueta\b)|a|hacia|to|with(?!\s+tag\b))\s+/i)
    : forward ? [forward[1], forward[2]] : reverse ? [reverse[2], reverse[1]] : [];
  if (pair.length !== 2) return;
  const instances = pair.map(name => readServiceInstance(name, context));
  const services = resolveServices(pair.map((name, index) => instances[index]?.service.name ?? name), context);
  if (services.includes(null)) return { icon: null, nodes: [], edges: [] };
  if (!services.every(service => service != null)) return;
  const nodes = services.map(({ icon, name }, index) => {
    const tag = instances[index]?.tag;
    return { icon, label: tag ? instanceLabel(name, tag) : name };
  });
  return { icon: null, nodes, edges: [{ from: nodes[0].label, to: nodes[1].label }] };
}

function addTaggedService(addition: string, context?: CloudProvider): BoardAssistResult | undefined {
  if (!/\s+(?:con etiqueta|with tag|·)\s+/iu.test(addition)) return;
  const name = addition.replace(/^(?:otro|otra|another|un|una|an?|the)\s+/iu, "").replace(listPrefix, "");
  const instance = readServiceInstance(name, context, true);
  const nodes = instance?.tag ? [{ icon: instance.service.icon, label: instanceLabel(instance.service.name, instance.tag) }] : [];
  return { icon: null, nodes, edges: [] };
}

export function localVoicePlan(text: string, groups: readonly { label: string }[] = [], context?: CloudProvider): BoardAssistResult | undefined {
  // An isolated hypothetical ends the turn without sending a planning request.
  const statement = text.trim().replace(/[.,;:?!]+$/u, "").trimEnd();
  if (/^¿?(?:y si|what if)\s+[^;:.!?¿]+$/iu.test(statement)
    && !statement.split(/,\s*|\b(?:y|and|then|luego|pero|but)\s+/iu).some(isDiagramDirective)) {
    return { icon: null, nodes: [], edges: [] };
  }
  const request = directRequest(text);
  if (/[?¿]/.test(request)) return;
  const phrase = request.replace(/^[¡]+|[.!]+$/g, "");
  if (addPrefix.test(phrase)) {
    const addition = phrase.replace(addPrefix, "");
    return addTaggedService(addition, context) ?? addServiceList(addition, groups, context);
  }
  return connectServicePair(phrase, context);
}
