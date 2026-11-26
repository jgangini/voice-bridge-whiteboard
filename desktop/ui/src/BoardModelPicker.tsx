import { useEffect, useState } from "react";
import { boardAssistModelIds, modelOptions, reasoningOptions } from "./boardAssistModels";
import type { Send } from "./bridge";
import { Picker } from "./controls";
import type { useBoardModel } from "./useBoardModel";

export type BoardModelPreference = ReturnType<typeof useBoardModel>;

function useProjectModels(send: Send, keyLabel: string | undefined, visible: boolean) {
  const [models, setModels] = useState<string[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!visible) return;
    setModels(undefined);
    setFailed(false);
    if (!keyLabel) return;
    let current = true;
    void send({ action: "list_board_models" }).then(ids => {
      if (current) setModels(ids);
    }, () => {
      if (current) setFailed(true);
    });
    return () => { current = false; };
  }, [send, keyLabel, visible]);
  return { models: keyLabel ? models : undefined, failed: Boolean(keyLabel && failed) };
}

export function BoardModelPicker({ model, effort, select, selectEffort, error, send, keyLabel, visible }: BoardModelPreference & {
  send: Send; keyLabel?: string; visible: boolean;
}) {
  const { models, failed } = useProjectModels(send, keyLabel, visible);
  const options = modelOptions(models ?? boardAssistModelIds);
  const modelUnavailable = Boolean(models && !models.includes(model));
  return <div className="whiteboard-model-field">
    <div className="fields whiteboard-ai-options">
      <Picker id="whiteboard-model" label="Whiteboard AI model" value={model}
        options={options} onChange={select} disabled={options.length === 0} />
      <Picker id="whiteboard-reasoning" label="Reasoning effort" value={effort}
        options={reasoningOptions(model)} onChange={selectEffort} disabled={modelUnavailable} />
    </div>
    {failed && <p role="status" className="muted">Could not check project access. Showing compatible models.</p>}
    {models && options.length === 0 && <p role="status" className="muted">This OpenAI project has no compatible Whiteboard models.</p>}
    {modelUnavailable && options.length > 0 &&
      <p role="status" className="muted">The saved model is unavailable. Choose a model from your project.</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </div>;
}
