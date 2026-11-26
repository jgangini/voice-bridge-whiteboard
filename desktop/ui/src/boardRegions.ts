import cloudLocations from "./boardCloudLocations.json";
import { spellingDistance } from "./boardSpelling";

type Provider = "oci" | "aws" | "azure" | "gcp";
type LocationKind = "region" | "zone";
type CloudLocation = [Provider, string, string, LocationKind, string?];

const providers: [Provider, RegExp][] = [
  ["oci", /\b(?:oci|oracle(?: cloud(?: infrastructure)?)?)\b/i],
  ["aws", /\b(?:aws|amazon(?: web services)?)\b/i],
  ["azure", /\b(?:azure|microsoft azure)\b/i],
  ["gcp", /\b(?:gcp|google cloud)\b/i],
];

const qualifier = /^(?:(?:regi[oó]n|zona|region|availability (?:zone|domain)|dominio de disponibilidad|zone)(?: (?:de|del|of))? +)| +(?:region|zone)$/i;
function normalize(text: string) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/([a-z])(?=\d)|(\d)(?=[a-z])/g, "$1$2 ").replace(/[^a-z0-9]+/g, " ").trim();
}

function locationNames([, id, name]: CloudLocation) {
  // A city shorthand does not select a government or sovereign partition.
  if (/\b(?:gov(?:ernment|cloud)?|dod|sovereign)\b/i.test(name)) return new Set([id, name].map(normalize));
  const city = /\(([^)]+)\)$/.exec(name)?.[1];
  const shorter = city?.replace(/^[NSEW]\.\s+/i, "");
  const display = name.replace(/\s+\([^()]+\)$/, "");
  const places = city ? city.split(",") : name.split(",").slice(0, 1);
  return new Set([id, name, display, city ?? "", shorter ?? "", ...places].map(normalize).filter(Boolean));
}

const catalog = (cloudLocations as CloudLocation[]).map(location => ({ location, names: locationNames(location) }));

export const locationNotice = "Cloud location unclear. Kept the confirmed parts of the diagram.";

export function spokenBoardRegion(text: string, existing: readonly { label: string }[], evidence = "") {
  const placement = /^(.*?)\s*\b(?:en|a|in|into|within)\s+(?:(?:la|the)\s+)?((?:regi[oó]n|region)\s+.+)$/iu.exec(text);
  if (!placement) return;
  const [, instruction, target] = placement;
  const known = existing.find(group => sameBoardLocation(group.label, target));
  const scope = providerScope(text) ? text : evidence;
  const location = findSpokenBoardLocation(target, scope);
  const label = known?.label ?? (location && locationTitle(location, /\b(?:en|a)\s+(?:la\s+)?regi[oó]n\b/iu.test(text)));
  if (label) return { instruction, label };
}

export function boardLocationKind(label: string): LocationKind | undefined {
  const words = normalize(label);
  if (/^(?:zona|zone|availability zone|availability domain|dominio de disponibilidad)\b|^ad \d+$|\bzone$/.test(words)) return "zone";
  if (/^region\b|\bregion$/.test(words)) return "region";
  const entry = catalog.find(({ location: [, id] }) => normalize(id) === words);
  return entry?.location[3];
}

function providerScope(text: string) {
  const matches = providers.flatMap(([provider, pattern]) => pattern.test(text) ? [provider] : []);
  return matches.length === 1 ? matches[0] : undefined;
}

function bareLocation(label: string) {
  return normalize(label.replace(qualifier, "").replace(/\s+(?:de|of|in|en)\s+(?=(?:oci|oracle|aws|amazon|azure|microsoft|gcp|google)\b)/ig, " ")
    .replace(/\b(?:oci|oracle(?: cloud(?: infrastructure)?)?|aws|amazon(?: web services)?|microsoft azure|azure|gcp|google cloud)\b/gi, ""));
}

function matchingLocations(label: string, spoken: string) {
  const displayedId = /\(([^()]+)\)$/.exec(label)?.[1];
  const name = displayedId && catalog.some(({ location: [, id] }) => id === displayedId)
    ? normalize(displayedId) : bareLocation(label);
  const kind = boardLocationKind(label);
  const provider = providerScope(spoken) ?? providerScope(label);
  return catalog.filter(({ location, names }) => (!provider || location[0] === provider) &&
    (!kind || location[3] === kind) && names.has(name));
}

export function findBoardLocation(label: string, spoken: string) {
  const matches = matchingLocations(label, spoken);
  if (matches.length === 1) return matches[0].location;
}

function recoverRegion(label: string, scope: string) {
  const provider = providerScope(scope);
  const query = bareLocation(label);
  if (!provider || !/^[a-z]{6,}$/.test(query)) return;
  const sound = (name: string) => name.replace(/sch/g, "sh");
  const ranked = catalog.flatMap(({ location, names }) => {
    if (location[0] !== provider || location[3] !== "region" || /\b(?:gov\w*|dod|sovereign)\b/i.test(location[2])) return [];
    const alternatives = [...names].filter(name => /^[a-z]{6,}$/.test(name) && name[0] === query[0]);
    const distance = Math.min(...alternatives.map(name => spellingDistance(sound(query), sound(name))));
    return [{ location, distance }];
  }).sort((a, b) => a.distance - b.distance);
  const [first, next] = ranked;
  if (first?.distance <= 2 && (next?.distance ?? Infinity) - first.distance >= 2) return first.location;
}

export function findSpokenBoardLocation(label: string, scope: string) {
  return findBoardLocation(label, scope) ?? (boardLocationKind(label) === "region" ? recoverRegion(label, scope) : undefined);
}

export function sameBoardLocation(left: string, right: string) {
  if (normalize(left) === normalize(right)) return true;
  const a = findBoardLocation(left, left), b = findBoardLocation(right, right);
  return !!a && !!b && a[0] === b[0] && a[1] === b[1];
}

export function locationTitle([, id, name, kind]: CloudLocation, spanish: boolean) {
  const heading = kind === "zone" ? (spanish ? "Zona" : "Zone") : (spanish ? "Región" : "Region");
  const title = kind === "zone" ? id : /\(([^)]+)\)$/.exec(name)?.[1] ?? name;
  const qualified = matchingLocations(title, "").length > 1;
  const prefix = spanish ? heading + " de " : heading + " ";
  return prefix + (qualified ? `${title} (${id})` : title);
}

function identifiesLocation(spoken: string, scope: string, entry: typeof catalog[number]) {
  const words = ` ${normalize(spoken)} `;
  const provider = providerScope(scope);
  const peers = catalog.filter(({ location }) => location[3] === entry.location[3] &&
    (!provider || location[0] === provider));
  return [...entry.names].some(name =>
    words.includes(` ${name} `) && peers.filter(candidate => candidate.names.has(name)).length === 1);
}

export function canPlanBoardLocation(label: string, spoken: string, existing: readonly { label: string }[], providerEvidence = "") {
  if (existing.some(group => sameBoardLocation(group.label, label))) return true;
  const scope = providerScope(spoken) ? spoken : providerEvidence;
  const matches = matchingLocations(label, scope);
  if (!boardLocationKind(label) && !matches.length) return true;
  const recovered = spokenBoardRegion(spoken, existing, providerEvidence);
  if (recovered && sameBoardLocation(recovered.label, label)) return true;
  return matches.length === 1 && identifiesLocation(spoken, scope, matches[0]);
}
