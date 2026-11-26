import catalog from "../boardAssistModels.json";

export const defaultBoardAssistModel = catalog.default;
export const defaultBoardReasoningEffort = catalog.defaultEffort;
export const boardAssistModelIds = Object.keys(catalog.models);
export const reasoningLimits = catalog.effortLimits;
type Effort = keyof typeof reasoningLimits;
const models: Readonly<Record<string, { label: string; efforts: string[] }>> = catalog.models;
const effortLabels: Record<Effort, string> = {
  none: "None", minimal: "Minimal", low: "Low (Recommended)", medium: "Medium",
  high: "High", xhigh: "Extra high", max: "Maximum",
};

function baseModel(value: string) {
  return value.replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

export function isBoardAssistModel(value: unknown): value is string {
  return typeof value === "string" && Object.hasOwn(models, baseModel(value));
}

export function supportsBoardReasoning(model: string, effort: unknown): effort is Effort {
  return isBoardAssistModel(model) && typeof effort === "string" && Object.hasOwn(reasoningLimits, effort)
    && models[baseModel(model)].efforts.includes(effort);
}

export function reasoningOptions(model: string): [Effort, string][] {
  return (Object.keys(effortLabels) as Effort[]).filter(effort => supportsBoardReasoning(model, effort))
    .map(effort => [effort, effortLabels[effort]]);
}

export function modelOptions(ids: string[]) {
  return ids.filter(isBoardAssistModel).sort((first, second) => {
    const order = boardAssistModelIds.indexOf(baseModel(first)) - boardAssistModelIds.indexOf(baseModel(second));
    return order || first.localeCompare(second);
  }).map((id): [string, string] => {
    const base = baseModel(id);
    const { label } = models[base];
    if (id !== base) return [id, `${label} (${id.slice(base.length + 1)})`];
    return [id, id === catalog.recommended ? `${label} (Recommended)` : label];
  });
}
