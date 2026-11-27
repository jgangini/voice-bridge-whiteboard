import { catalogVoiceService, boardIconProvider, iconInfo } from "./boardIcons";
import type { BoardMemory } from "./boardMemory";
import { serviceItem } from "./boardObjects";
import type { Diagram } from "./boardDocument";
import { boardServiceMentions } from "./boardVoiceServices";
import { boardLocationKind, spokenBoardRegion } from "./boardRegions";
import type { BoardAssistResult } from "./bridge";

const handoff = /^(?:es[ea]|est[ea]|that|this) ([\p{L}]+) (?:(?:le )?(?:pasa|manda|envía|entrega) (?:el archivo|el documento|los datos|el mensaje|la salida) a|(?:sends|passes|forwards) (?:the file|the document|the data|the message|its output) to) (.+)$/iu;
const upload = /^(?:cuando (?:subo|subimos|cargo|cargamos|guardo|guardamos|llegue|llega) (?:un|el) (?:documento|archivo|objeto) (?:al|a la|a)|when (?:i|we) (?:upload|save) (?:a|the) (?:file|document|object) to)\s+(.+?)\s+(?:dispara|activa|invoca|triggers|invokes)\s+(.+)$/iu;
const roles = [
  ["función", "funciones", "function", "functions", "lambda"],
  ["bucket", "object storage", "amazon s3", "cloud storage"],
  ["cola", "queue"], ["servidor", "server"], ["servicio", "service"],
];

function services(diagram: Diagram) {
  return [...diagram.objects, ...diagram.cards.map(serviceItem)]
    .filter(item => item.kind === "icon" || item.kind === "service");
}
type Service = ReturnType<typeof services>[number];

function withoutArticle(name: string) {
  return name.trim().replace(/^(?:el|la|the)\s+/i, "").toLowerCase();
}

function candidates(ref: string, items: Service[]) {
  const name = withoutArticle(ref);
  const named = items.filter(item => item.text?.toLowerCase() === name);
  if (named.length) return named;
  const catalog = catalogVoiceService(name);
  const documented = items.filter(item => {
    const provider = boardIconProvider(item.icon);
    const service = catalog ?? (provider && catalogVoiceService(name, provider));
    return service && (catalogVoiceService(item.text ?? "", provider)?.id === service.id ||
      (!service.icon.startsWith("lucide:") && item.icon === service.icon));
  });
  if (catalog || documented.length) return documented;
  const terms = roles.find(group => group.includes(name));
  if (!terms) return [];
  return items.filter(item => {
    const words = " " + (item.text + " " + iconInfo(item.icon).name).toLowerCase().replace(/[^\p{L}\d]+/gu, " ") + " ";
    return terms.some(term => words.includes(" " + term + " "));
  });
}

function uniqueLabel(matches: Service[], items: Service[]) {
  if (matches.length !== 1) return;
  const label = matches[0].text;
  if (label && items.filter(item => item.text?.toLowerCase() === label.toLowerCase()).length === 1) return label;
}

function handoffSource(sources: Service[], items: Service[], memory?: BoardMemory) {
  const recent = memory?.turns?.slice().reverse().map(turn => sources.filter(item => turn.ids.includes(item.id)))
    .find(matches => matches.length);
  const manual = memory?.manualEdits?.slice().reverse()
    .flatMap(edit => edit.kind === "addedLink" ? [sources.filter(item => item.id === edit.from || item.id === edit.to)] : [])
    .find(matches => matches.length);
  if (manual && recent && manual.some(item => !recent.includes(item))) return;
  return uniqueLabel(manual ?? recent ?? sources, items);
}

function planHandoff(noun: string, destination: string, items: Service[], memory?: BoardMemory): BoardAssistResult | undefined {
  const target = catalogVoiceService(destination);
  if (!target) return;
  const from = handoffSource(candidates(noun, items), items, memory);
  const targets = candidates(destination, items);
  const to = targets.length ? uniqueLabel(targets, items) : target.name;
  if (!from || !to || from === to) return;
  return { icon: null, nodes: targets.length ? [] : [{ label: to, icon: target.icon }], edges: [{ from, to }] };
}

// ASR can omit the comma between the upload destination and the event source.
// Accept a split only if both phrases resolve in full to different existing services.
function planTrigger(left: string, recipient: string, items: Service[]): BoardAssistResult | undefined {
  const to = uniqueLabel(candidates(recipient, items), items);
  if (!to) return;
  const words = left.replace(/,/g, " ").trim().split(/\s+/);
  const paths = [];
  for (let i = 1; i < words.length; i++) {
    const from = uniqueLabel(candidates(words.slice(0, i).join(" "), items), items);
    const via = uniqueLabel(candidates(words.slice(i).join(" "), items), items);
    if (from && via && new Set([from, via, to]).size === 3) paths.push([{ from, to: via }, { from: via, to }]);
  }
  if (paths.length === 1) return { icon: null, nodes: [], edges: paths[0] };
}

export function resolveBoardHandoff(text: string, diagram: Diagram, memory?: BoardMemory): BoardAssistResult | undefined {
  if (/[¿?]/u.test(text)) return;
  const statement = text.trim().replace(/[.,;:!]+$/u, "").trimEnd();
  const named = /\b(?:habr[aá]|va a haber|there will be)\s+(?:un|a)\s+(?:servicio|service)\s*[.,;]?\s+(?:llamad[oa]|named|called)\s+([^.,;]+?)(?:[, ]+que)?$/iu.exec(statement);
  const service = named && catalogVoiceService(named[1]);
  if (service) return { icon: null, nodes: [{ label: service.name, icon: service.icon }], edges: [] };
  const transfer = handoff.exec(statement);
  if (transfer) return planHandoff(transfer[1], transfer[2], services(diagram), memory);
  const trigger = upload.exec(statement);
  if (trigger) return planTrigger(trigger[1], trigger[2], services(diagram));
  return completeEventFlow(statement, services(diagram), memory);
}

function completeEventFlow(text: string, items: Service[], memory?: BoardMemory): BoardAssistResult | undefined {
  const recent = memory?.turns?.at(-1);
  const events = catalogVoiceService("OCI Events")!;
  const eventNodes = candidates(events.name, items);
  const event = uniqueLabel(eventNodes, items);
  if (!event) return;
  const additional = /\b(?:otr[oa]|another)\s+([^.!?;]+?)\s+(?:para|for)\s+([\p{L}][\p{L}\s-]*)$/iu.exec(text);
  if (additional) {
    const storage = catalogVoiceService(additional[1], events.provider);
    if (storage?.id !== "oci:object-storage" || !recent?.ids.includes(eventNodes[0].id)) return;
    const label = `OCI Object Storage ${/\bfor\b/i.test(additional[0]) ? "for" : "para"} ${additional[2].replace(/^(?:los|las|the)\s+/i, "")}`;
    return { icon: null, nodes: [{ label, icon: storage.icon }], edges: [{ from: label, to: event }] };
  }
  const omitted = /^(?:falt[oó]\s+(?:agregar|a[ñn]adir)|we forgot to add)\s+(.+)$/iu.exec(text);
  if (!omitted) return;
  const service = catalogVoiceService(omitted[1], events.provider);
  if (service?.id !== "oci:functions" || !recent?.edges?.some(edge => edge.to === eventNodes[0].id)) return;
  const matches = candidates(service.name, items);
  const to = matches.length ? uniqueLabel(matches, items) : service.name;
  if (!to) return;
  return { icon: null, nodes: matches.length ? [] : [{ label: to, icon: service.icon }], edges: [{ from: event, to }] };
}

export function resolveBoardRegionPlacement(text: string, diagram: Diagram, memory?: BoardMemory): BoardAssistResult | undefined {
  if (/[¿?]/u.test(text) || /^(?:y si|what if)\b/iu.test(text.trim())) return;
  const statement = text.trim().replace(/[.!]+$/u, "");
  const mentions = boardServiceMentions(statement, true);
  const items = services(diagram);
  const both = /\b(?:ambos|ambas|both)\b/iu.test(statement) && memory?.lastAdded.length === 2
    ? items.filter(item => memory.lastAdded.includes(item.id)) : [];
  const evidence = [...mentions.map(service => service.id), ...both.map(item => boardIconProvider(item.icon))].join(" ");
  const target = spokenBoardRegion(statement, diagram.groups ?? [], evidence);
  if (!target) return;
  const placing = /\b(?:agr[uú]pa\w*|pon|ponlos|coloca\w*|ubica\w*|deber[ií]an? (?:de )?estar|group|put|place|should be)\b/iu.test(target.instruction);
  const placingBoth = both.length === 2 && /\b(?:est[eé]n|est[aá]n|est[eé]n ubicados|be|are)\b/iu.test(target.instruction);
  if (!placing && !placingBoth) return;
  const protectedIds = new Set(diagram.groups?.filter(group => group.label !== target.label && boardLocationKind(group.label) === "region")
    .flatMap(group => group.members));
  const names = mentions.filter(match => match.end <= target.instruction.length)
    .map(match => statement.slice(match.start, match.end));
  const resolved = names.length ? names.map(name => candidates(name, items)) : both.map(item => [item]);
  if (resolved.some(matches => !matches.length)) return;
  const members = [...new Set(resolved.flatMap(matches => uniqueLabel(matches.filter(item => !protectedIds.has(item.id)), items) ?? []))];
  // An unresolved command may still use diagram context, but an explicitly named
  // protected service must never cause the model to substitute a different block.
  if (!resolved.length) return;
  return { icon: null, nodes: [], edges: [], groups: members.length ? [{ label: target.label, members }] : [] };
}
