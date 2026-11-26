import { boardColors } from "./boardColors";
import type { CloudProvider } from "./boardCloudServices";
import { boardIconProvider, catalogVoiceService, iconInfo, spokenVoiceService, type BoardIcon } from "./boardIcons";

export const maxServiceTagLength = 24;
export const serviceTagPattern = String.raw`[\p{L}\p{N}][\p{L}\p{M}\p{N}\-]*(?:\s+[\p{L}\p{N}][\p{L}\p{M}\p{N}\-]*)?`;
const tagPattern = new RegExp(`^${serviceTagPattern}$`, "u");
const explicitTag = /\s+(?:·|con etiqueta|with tag)\s+/iu;
const legacyTag = /^(.+?)\s+(?:(?:para|for)\s+(?:(?:los|las|el|la|the)\s+)?(.+)|(\d+))$/iu;

export function serviceTag(value: string) {
  const tag = value.trim().replace(/\s+/g, " ");
  return tag.length <= maxServiceTagLength && tagPattern.test(tag) ? tag : undefined;
}

export function instanceLabel(name: string, tag: string) {
  return `${name} · ${tag}`;
}

export function serviceTagKey(tag: string) {
  return tag.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
}

export function readServiceInstance(label: string, provider?: CloudProvider, spoken = false) {
  const exact = catalogVoiceService(label, provider);
  if (exact?.provider) return { service: exact, tag: undefined };
  const parts = label.split(explicitTag);
  const legacy = parts.length === 1 ? legacyTag.exec(label) : null;
  const base = legacy?.[1] ?? parts[0];
  const tag = serviceTag(legacy?.[2] ?? (legacy?.[3] ? `Instance ${legacy[3]}` : parts[1] ?? ""));
  if (!tag || parts.length > 2) return;
  const service = (spoken ? spokenVoiceService : catalogVoiceService)(base, provider);
  if (service?.provider) return { service, tag };
}

export function boardServiceInstance(label: string | undefined, icon: BoardIcon) {
  const provider = boardIconProvider(icon);
  const named = readServiceInstance(label ?? "", provider);
  if (named || !provider) return named;
  const service = catalogVoiceService(iconInfo(icon).name, provider);
  if (!service || service.icon !== icon || service.provider !== provider) return;
  const words = label?.trim().split(/\s+/u) ?? [];
  for (const count of [1, 2]) {
    const base = words.slice(0, -count).join(" ");
    if (catalogVoiceService(base, provider)?.id === service.id) {
      return { service, tag: serviceTag(words.slice(-count).join(" ")) };
    }
  }
  if (!words.length || !words[0]) return { service, tag: undefined };
}

export type ServiceBadge = { name: string; text: string; color: string; ink: string };

export function instanceBadges(items: readonly { id: string; text?: string; icon: BoardIcon }[]) {
  const groups = new Map<string, { id: string; name: string; tag?: string }[]>();
  for (const { id, text, icon } of items) {
    const instance = boardServiceInstance(text, icon);
    if (!instance) continue;
    const group = groups.get(instance.service.id) ?? [];
    group.push({ id, name: instance.service.name, tag: instance.tag });
    groups.set(instance.service.id, group);
  }
  const badges = new Map<string, ServiceBadge>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const used = new Set(group.flatMap(({ tag }) => tag ? serviceTagKey(tag) : []));
    let number = 0;
    group.forEach(({ id, name: serviceName, tag }, index) => {
      if (!tag) {
        do { tag = `Instance ${++number}`; } while (used.has(serviceTagKey(tag)));
      }
      const slot = index % boardColors.length;
      const round = Math.floor(index / boardColors.length);
      const [name, base] = boardColors[slot];
      const tint = 76 * round / (round + 1);
      const color = round ? `color-mix(in srgb, ${base}, ${name === "White" ? "#778392" : "white"} ${tint}%)` : base;
      const ink = (name === "Black" && tint < 50) || (name === "Blue" && !round) ? "#fff" : "#080b10";
      badges.set(id, { name: serviceName, text: tag, color, ink });
    });
  }
  return badges;
}
