import cloud from "../../assets/lucide-cloud.svg?no-inline";
import database from "../../assets/lucide-database.svg?no-inline";
import network from "../../assets/lucide-network.svg?no-inline";
import server from "../../assets/lucide-server.svg?no-inline";
import catalog from "./boardIconCatalog.json";
import { findCloudService, findSpokenCloudService, isCloudServiceName, normalizeServiceName as normalize, type CloudProvider } from "./boardCloudServices";

export const boardIcons = {
  aidp: { name: "AIDP", aliases: [], src: `${import.meta.env.BASE_URL}board-icons/oci-ai-data-platform.svg` },
  storage: { name: "Object Storage", aliases: [], src: `${import.meta.env.BASE_URL}board-icons/oci-object-storage.svg` },
  database: { name: "Database", aliases: ["base de datos"], src: database },
  cloud: { name: "Cloud", aliases: ["nube"], src: cloud },
  server: { name: "Server", aliases: ["servidor"], src: server },
  network: { name: "Network", aliases: ["red"], src: network },
};

type Library = "oci" | "aws" | "azure" | "gcp" | "lucide" | "skill-icons" | "commonhaus";
type CatalogId = `${Library}:${string}`;
type LegacyIcon = keyof typeof boardIcons;
type CatalogRow = [CatalogId, Library, string, string, string[], string, string];
export type BoardIcon = LegacyIcon | CatalogId;
export const defaultBoardIcon = "lucide:box" satisfies BoardIcon;
type Icon = { name: string; aliases: string[]; src: string; monochrome: boolean };

const providerNames = { oci: "OCI", aws: "AWS", azure: "Azure", gcp: "Google Cloud", lucide: "Lucide",
  "skill-icons": "Skill Icons", commonhaus: "Commonhaus" };
const ociServiceNames = {
  "oci:object-storage": "OCI Object Storage",
  "oci:functions": "OCI Functions",
  "oci:events": "OCI Events",
  "oci:document-understanding": "OCI Document Understanding",
} as const;
const catalogAliases: Partial<Record<CatalogId, readonly string[]>> = {
  "oci:ai-data-platform": ["Oracle AI Data Platform", "OCI AI Data Platform", "AI Data Platform", "AIDP", "a i d p", "OCI AI Data Platform (AIDP)"],
  "oci:analytics-cloud": ["Oracle Analytics Cloud", "OCI Analytics Cloud", "OAC", "O A C", "Oracle Analytics"],
  "oci:object-storage": [ociServiceNames["oci:object-storage"], "Oracle Cloud Infrastructure Object Storage", "Oracle Object Storage", "OCI almacenamiento de objetos", "Object Storage", "almacenamiento de objetos"],
  "oci:functions": [ociServiceNames["oci:functions"], "Oracle Functions", "OCI Function"],
  "oci:events": [ociServiceNames["oci:events"], "Oracle Cloud Infrastructure Events", "Oracle Events"],
  "oci:document-understanding": [ociServiceNames["oci:document-understanding"], "Document Understanding", "AI Document Understanding"],
  "aws:amazon-simple-queue-service": ["Amazon SQS", "AWS SQS", "SQS", "cola de mensajes de AWS", "cola de mensajes de Amazon"],
  "aws:amazon-dynamodb": ["AWS DynamoDB", "DynamoDB"],
  "azure:stream-analytics-jobs": ["Azure Stream Analytics", "Stream Analytics"],
  "gcp:legacy-pubsub": ["Google Cloud Pub/Sub", "Pub/Sub", "Google PubSub"],
  "gcp:legacy-dataflow": ["Google Cloud Dataflow", "Dataflow"],
  "skill-icons:postgresql": ["PostgreSQL", "Postgres"],
  "skill-icons:kafka": ["Apache Kafka"],
  "lucide:hard-drive": ["Hard drive", "guardar archivos", "guardar copias de archivos", "almacenamiento de archivos", "almacenamiento de objetos", "object storage", "disco duro"],
};

const spokenOci = "(?:o\\s*[cs]\\s*i|oracle(?: cloud infrastructure)?)";
const ociSpeech = [
  ["oci:object-storage", "(?:object storage|almacenamiento de objetos)"],
  ["oci:functions", "(?:functions?|funciones)"],
  ["oci:events", "(?:events?|eventos)"],
  ["oci:document-understanding", "(?:ai )?document (?:understanding|undestanding|undestastanding)"],
] as const;
const ociSpokenNames = ociSpeech.map(([id, service]) => ({
  name: ociServiceNames[id], pattern: new RegExp(`\\b(?:${spokenOci} ${service}|${service} (?:de |of )?${spokenOci})\\b`, "gi"),
}));

export function normalizeOciSpeech(text: string) {
  return ociSpokenNames.reduce((result, { name, pattern }) => result.replace(pattern, name), text);
}

function isLegacy(value: string): value is LegacyIcon {
  return Object.hasOwn(boardIcons, value);
}

function baseLabel(label: string, category: string) {
  return label.replace(/^legacy\s+/i, "").replace(`${category} - `, "");
}

function catalogEntry([id, library, label, category, aliases, file, status]: CatalogRow) {
  const provider = providerNames[library];
  const name = catalogAliases[id]?.[0] ?? baseLabel(label, category);
  const qualified = `${provider} ${name}`;
  const terms = [...new Set([name, label, qualified, `${name} ${provider}`, id.split(":")[1], ...aliases, ...(catalogAliases[id] ?? [])].map(normalize))];
  const searchable = new Set(normalize(`${terms.join(" ")} ${category}`).split(" "));
  return { id, library, name, aliases: [...aliases, ...(catalogAliases[id] ?? [])], terms, searchable,
    src: `${import.meta.env.BASE_URL}board-icons/catalog/${file}`, monochrome: library === "lucide", status, provider };
}

const debezium: CatalogRow = ["commonhaus:debezium", "commonhaus", "Debezium", "Change Data Capture",
  ["Debezium (conector)", "Debezium connector"], "commonhaus-debezium.svg", "pinned"];
const assets = [...catalog as CatalogRow[], debezium].map(catalogEntry);
const catalogIcons = new Map(assets.map(item => [item.id, item]));
const catalogTerms = new Map<string, typeof assets>();
for (const item of assets) {
  for (const term of item.terms) {
    const entries = catalogTerms.get(term);
    if (entries) entries.push(item);
    else catalogTerms.set(term, [item]);
  }
}

export function isBoardIcon(value: unknown): value is BoardIcon {
  return typeof value === "string" && (isLegacy(value) || catalogIcons.has(value as CatalogId));
}

export function iconInfo(icon: BoardIcon): Icon {
  if (isLegacy(icon)) return { ...boardIcons[icon], monochrome: !["aidp", "storage"].includes(icon) };
  return catalogIcons.get(icon)!;
}

const cloudProviders = [
  ["oci", /\b(?:oci|oracle)\b/], ["aws", /\b(?:aws|amazon)\b/],
  ["azure", /\b(?:azure|microsoft)\b/], ["gcp", /\b(?:gcp|google cloud)\b/],
] as const;
export function boardIconProvider(icon: BoardIcon): CloudProvider | undefined {
  if (icon === "aidp" || icon === "storage") return "oci";
  return cloudProviders.find(([provider]) => icon.startsWith(`${provider}:`))?.[0];
}
const commonWords = new Set("a al con de del el en la las los para por que un una and for in of the to with".split(" "));

function matchingCatalogIcon(query: string, candidates: typeof assets): CatalogId | undefined {
  const provider = cloudProviders.find(([, pattern]) => pattern.test(query))?.[0];
  const found = provider ? candidates.filter(item => item.library === provider) : candidates;
  const primary = found.filter(item => item.status !== "legacy");
  if (primary.length === 1) return primary[0].id;
  const cloud = primary.filter(item => cloudProviders.some(([provider]) => provider === item.library));
  if (cloud.length === 1) return cloud[0].id;
  const technologies = primary.filter(item => item.library === "skill-icons");
  if (cloud.length === 0 && technologies.length === 1) return technologies[0].id;
  if (found.length === 1) return found[0].id;
}

function exactCatalogIcon(query: string): CatalogId | undefined {
  const exact = matchingCatalogIcon(query, catalogTerms.get(query) ?? []);
  if (exact) return exact;
  const provider = cloudProviders.find(([, pattern]) => pattern.test(query))?.[0];
  return distinctNamedMatch(provider ? assets.filter(item => item.library === provider) : assets, query);
}

function distinctNamedMatch(items: typeof assets, query: string) {
  const service = query.replace(/\b(?:bucket|crudo|curado|raw|curated|original|procesado|local|origen|destino)\b/g, " ").replace(/\s+/g, " ").trim();
  if (!service || service === query) return;
  const candidates = items.filter(item => item.terms.includes(service));
  if (candidates.length === 1) return candidates[0].id;
}

export function findBoardIcon(phrase: string): BoardIcon | undefined {
  const query = normalize(normalizeOciSpeech(phrase));
  if (!query) return;
  const legacy = (Object.keys(boardIcons) as LegacyIcon[]).find(id =>
    id !== "aidp" && id !== "storage" && [boardIcons[id].name, ...boardIcons[id].aliases].some(term => normalize(term) === query));
  if (legacy) return legacy;
  if (["object storage", "almacenamiento de objetos"].includes(query)) return "lucide:hard-drive";
  const service = findCloudService(query);
  if (service) return cloudServiceIcon(service);
  if (isCloudServiceName(query)) return;
  const exact = exactCatalogIcon(query);
  if (exact) return exact;
  const base = /^(.+?)(?:\s+(?:para|for)\s+.+|\s+\d+)$/u.exec(query)?.[1];
  const described = base && findCloudService(base);
  if (described) return cloudServiceIcon(described);
}

function cloudServiceIcon(service: NonNullable<ReturnType<typeof findCloudService>>): BoardIcon {
  if (isBoardIcon(service.icon)) return service.icon;
  const query = normalize(`${service.name} ${service.category}`);
  return conceptIcons.find(([pattern]) => pattern.test(query))?.[1] ?? "lucide:component";
}

export function catalogVoiceService(phrase: string, provider?: CloudProvider, allowScoped = false) {
  const query = normalize(normalizeOciSpeech(phrase));
  if (query.length < 2) return;
  const expanded = /^(?:[a-z] ){1,5}[a-z]$/.test(query) ? query.replaceAll(" ", "") : query;
  const service = findCloudService(query) ?? findCloudService(expanded) ??
    (provider || allowScoped ? findCloudService(expanded, provider, allowScoped) : undefined);
  if (service) return { id: service.id, provider: service.provider, icon: cloudServiceIcon(service), name: service.name };
  const entries = catalogTerms.get(query) ?? catalogTerms.get(expanded) ?? [];
  const icon = matchingCatalogIcon(query, entries.filter(item => item.library === "skill-icons" || item.library === "commonhaus"));
  if (icon) return { id: icon, provider: undefined, icon, name: iconInfo(icon).name };
}

export function spokenVoiceService(phrase: string, provider?: CloudProvider) {
  const exact = catalogVoiceService(phrase, provider);
  if (exact) return exact;
  const service = findSpokenCloudService(normalize(normalizeOciSpeech(phrase)), provider);
  return service ? { id: service.id, provider: service.provider, icon: cloudServiceIcon(service), name: service.name } : service;
}

function candidateScore(item: (typeof assets)[number], query: string, words: string[]) {
  const phrase = ` ${query} `;
  const strongest = item.terms.reduce((score, term) => {
    if (!term || term.length < 3) return score;
    if (term === query) return Math.max(score, 80);
    if (phrase.includes(` ${term} `)) return Math.max(score, 26 + Math.min(term.length, 28));
    return term.startsWith(query) ? Math.max(score, 14) : score;
  }, 0);
  const coverage = words.filter(word => item.searchable.has(word)).length;
  return strongest + coverage * 4 + (item.status === "current" ? 1 : 0);
}

export function boardIconSuggestions(phrase: string, limit = 8): BoardIcon[] {
  const query = normalize(normalizeOciSpeech(phrase));
  if (query.length < 2) return [];
  const words = [...new Set(query.split(" ").filter(word => word.length >= 2 && !commonWords.has(word)))];
  return assets.map(item => ({ id: item.id, score: candidateScore(item, query, words) }))
    .filter(result => result.score >= 13).sort((a, b) => b.score - a.score).slice(0, limit).map(result => result.id);
}

export function iconSearchCandidates(phrase: string): BoardIcon[] {
  const query = normalize(normalizeOciSpeech(phrase));
  if (isCloudServiceName(query) && !findCloudService(query)) return [];
  const provider = cloudProviders.find(([, pattern]) => pattern.test(query))?.[0];
  const options = boardIconSuggestions(phrase, 24);
  return provider ? options.filter(icon => icon.startsWith(`${provider}:`)) : options;
}

export function iconOptionLabel(icon: BoardIcon) {
  if (isLegacy(icon)) return boardIcons[icon].name;
  const item = catalogIcons.get(icon)!;
  return `${item.name} (${item.provider})`;
}

const conceptIcons = [
  [/\b(?:usuario|usuarios|user|users)\b/, "lucide:user"],
  [/\b(?:etl|elt|pipeline|workflow|flujo de trabajo)\b/, "lucide:workflow"],
  [/\b(?:dashboard|panel)\b/, "lucide:layout-dashboard"],
  [/\b(?:storage|almacenamiento)\b/, "lucide:hard-drive"],
] as const;

function isGenericIcon(icon: BoardIcon) {
  return icon.startsWith("lucide:") || ["database", "cloud", "server", "network"].includes(icon);
}

export function resolveDiagramIcon(label: string, proposed: BoardIcon | null): BoardIcon {
  const service = label.replace(/\s*\((?:local|conector(?: de ingesta)?|connector|ingestion connector)\)\s*$/i, "");
  const resolved = findBoardIcon(label) ?? findBoardIcon(service);
  if (resolved) return resolved;
  const query = normalize(label);
  const concept = conceptIcons.find(([pattern]) => pattern.test(query));
  if (concept) return concept[1];
  if (proposed && isGenericIcon(proposed)) return proposed;
  return "lucide:component";
}

export function diagramNodeLabel(label: string, icon: BoardIcon) {
  if (!Object.hasOwn(ociServiceNames, icon)) return label;
  const official = ociServiceNames[icon as keyof typeof ociServiceNames];
  const spoken = normalize(normalizeOciSpeech(label));
  return spoken === normalize(official) || (icon === "oci:document-understanding" && spoken === "document understanding")
    ? official : normalizeOciSpeech(label);
}
