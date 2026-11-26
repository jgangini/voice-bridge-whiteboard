import { useState } from "react";
import { defaultBoardAssistModel, defaultBoardReasoningEffort, isBoardAssistModel, supportsBoardReasoning } from "./boardAssistModels";

const modelStorageKey = "voice-bridge.whiteboard.model";
const effortStorageKey = "voice-bridge.whiteboard.effort";

function storedSettings() {
  try {
    const saved = localStorage.getItem(modelStorageKey);
    const model = isBoardAssistModel(saved) ? saved : defaultBoardAssistModel;
    const effort = localStorage.getItem(effortStorageKey);
    return { model, effort: supportsBoardReasoning(model, effort) ? effort : defaultBoardReasoningEffort };
  } catch {
    return { model: defaultBoardAssistModel, effort: defaultBoardReasoningEffort };
  }
}

export function useBoardModel() {
  const [settings, setSettings] = useState(storedSettings);
  const [error, setError] = useState("");

  function save(model: string, effort: string) {
    setSettings({ model, effort });
    try {
      localStorage.setItem(modelStorageKey, model);
      localStorage.setItem(effortStorageKey, effort);
      setError("");
    } catch {
      setError("Settings changed for this session. The preferences could not be saved.");
    }
  }

  function select(model: string) {
    if (!isBoardAssistModel(model)) return;
    save(model, supportsBoardReasoning(model, settings.effort) ? settings.effort : defaultBoardReasoningEffort);
  }

  function selectEffort(effort: string) {
    if (supportsBoardReasoning(settings.model, effort)) save(settings.model, effort);
  }

  return { ...settings, select, selectEffort, error };
}
