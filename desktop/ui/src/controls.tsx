import { languageOptions } from "./bridge";

export type Option = readonly [value: string, label: string];

export function Picker({ id, label, labelledBy, value, options, onChange, disabled, language = false }: {
  id: string;
  label: string;
  labelledBy?: string;
  value: string;
  options?: readonly Option[];
  onChange: (value: string) => void;
  disabled?: boolean;
  language?: boolean;
}) {
  const choices = language ? languageOptions : options ?? [];
  const missing = !choices.some(([key]) => key === value);
  const select = <select id={id} data-ui={id} value={value} aria-labelledby={labelledBy}
    title={choices.find(([key]) => key === value)?.[1] ?? value}
    disabled={disabled} onChange={event => onChange(event.target.value)}>
    {missing && <option value={value} disabled>{value || "Select a device"}</option>}
    {choices.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
  </select>;
  if (labelledBy) return select;
  return <label className="field" htmlFor={id}>
    <span>{label}</span>
    {select}
  </label>;
}
