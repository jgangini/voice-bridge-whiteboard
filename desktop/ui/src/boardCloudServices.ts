import catalog from "./boardCloudServices.json";
import { spellingDistance } from "./boardSpelling";

const providers = {
  oci: ["oracle cloud infrastructure", "oracle", "oci"],
  aws: ["amazon web services", "amazon", "aws"],
  azure: ["microsoft azure", "microsoft", "azure"],
  gcp: ["google cloud platform", "google cloud", "gcp"],
} as const;

export type CloudProvider = keyof typeof providers;
type CloudService = {
  id: `${CloudProvider}:${string}`;
  provider: CloudProvider;
  name: string;
  aliases: readonly string[];
  category: string;
  source: string;
  icon?: string;
};

export function normalizeServiceName(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const terms = new Map<string, Set<CloudService>>();
const scoped = new Set(["functions", "events", "compute", "storage", "object storage", "networking", "queues", "buckets", "document", "almacenamiento"]);
const spellings = new Map<string, Set<CloudService>>();

for (const service of catalog as CloudService[]) {
  const qualifiers = providers[service.provider];
  for (const name of [service.name, ...service.aliases]) {
    const term = normalizeServiceName(name);
    const prefix = qualifiers.find(qualifier => term.startsWith(`${qualifier} `));
    const bare = prefix ? term.slice(prefix.length + 1) : term;
    if (bare.length >= 6) {
      if (!spellings.has(bare)) spellings.set(bare, new Set());
      spellings.get(bare)!.add(service);
    }
    for (const key of [term, ...qualifiers.flatMap(qualifier => [
      `${qualifier} ${bare}`, `${bare} ${qualifier}`, `${bare} de ${qualifier}`, `${bare} of ${qualifier}`,
    ])]) {
      if (!terms.has(key)) terms.set(key, new Set());
      terms.get(key)!.add(service);
    }
  }
}

export function findCloudService(query: string, provider?: CloudProvider, allowScoped = false) {
  if (!provider && !allowScoped && scoped.has(query)) return;
  const candidates = terms.get(query);
  if (!candidates) return;
  if (!provider) return candidates.size === 1 ? candidates.values().next().value : undefined;
  const matches = [...candidates].filter(service => service.provider === provider);
  if (matches.length === 1) return matches[0];
}

export function isCloudServiceName(phrase: string) {
  return terms.has(normalizeServiceName(phrase));
}

const qualifiers = (Object.entries(providers) as [CloudProvider, readonly string[]][])
  .flatMap(([provider, names]) => names.map(name => ({ provider, name })))
  .sort((a, b) => b.name.length - a.name.length);

export function cloudServiceQualifier(query: string) {
  return qualifiers.find(({ name }) => query.startsWith(`${name} `) || query.endsWith(` ${name}`));
}

function withoutQualifier(query: string, qualifier: string) {
  if (query.startsWith(`${qualifier} `)) return query.slice(qualifier.length + 1);
  return query.slice(0, -qualifier.length - 1).replace(/ (?:de|of)$/, "");
}

function comparableSpelling(name: string, budget: number) {
  const wordCount = name.split(" ").length;
  const numbers = name.match(/\d+/g)?.join(" ");
  return (candidate: string) => candidate[0] === name[0] && Math.abs(candidate.length - name.length) <= budget + 1 &&
    candidate.split(" ").length === wordCount && candidate.match(/\d+/g)?.join(" ") === numbers;
}

function closestSpellings(name: string, budget: number, provider?: CloudProvider) {
  const scores = new Map<CloudService, number>();
  const comparable = comparableSpelling(name, budget);
  for (const [candidate, services] of spellings) {
    if (!comparable(candidate)) continue;
    const allowed = [...services].filter(service => !provider || service.provider === provider);
    if (!allowed.length) continue;
    const distance = spellingDistance(name, candidate);
    if (distance > budget + 1) continue;
    for (const service of allowed) scores.set(service, Math.min(distance, scores.get(service) ?? Infinity));
  }
  return [...scores].sort((a, b) => a[1] - b[1]);
}

function recoverService(name: string, provider?: CloudProvider) {
  if (name.length < 6 || name.length > 72) return;
  const budget = name.length >= 12 ? 2 : 1;
  const [first, next] = closestSpellings(name, budget, provider);
  if (!first || first[1] > budget) return;
  if (!provider && !name.includes(" ")) return null;
  return (next?.[1] ?? Infinity) - first[1] >= 2 ? first[0] : null;
}

// null means there was catalog evidence, but no safe unique match.
export function findSpokenCloudService(query: string, context?: CloudProvider): CloudService | null | undefined {
  const explicit = cloudServiceQualifier(query);
  const provider = explicit?.provider ?? context;
  const exact = findCloudService(query, explicit?.provider) ?? findCloudService(query, provider);
  if (exact) return exact;
  if (terms.has(query)) return null;
  return recoverService(explicit ? withoutQualifier(query, explicit.name) : query, provider);
}
