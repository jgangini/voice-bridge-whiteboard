export type BoardCaption = { text: string; final: boolean };

type Token = { text: string; is_final: boolean };
type SonioxFrame = { tokens?: Token[]; error_code?: number; finished?: boolean };
type Words = { confirmed: string; provisional: string; lastFinal: string };

function sonioxError(code: number) {
  const help = code === 402 ? "Check your Soniox balance and budget."
    : code === 401 || code === 403 ? "Start a new session with a fresh key and check its permissions."
    : "Try starting a new session.";
  return `Soniox returned ${code}. ${help}`;
}

function readToken(words: Words, token: Token, onFinal: (text: string) => void) {
  const { text, is_final: final } = token;
  if (typeof text !== "string" || typeof final !== "boolean") throw new Error("Invalid Soniox token");
  if (text !== "<end>" && text !== "<fin>") {
    words[final ? "confirmed" : "provisional"] += text;
    return;
  }
  if (!final) return;
  const completed = words.confirmed.trim();
  if (completed) {
    words.lastFinal = completed;
    onFinal(completed);
  }
  words.confirmed = "";
  words.provisional = "";
  return Boolean(completed);
}

export function transcriptionHandler(session: {
  signal: AbortSignal; final: (text: string) => void; caption: (caption?: BoardCaption) => void; end: (error?: string) => void;
}) {
  const words = { confirmed: "", provisional: "", lastFinal: "" };
  let previous: BoardCaption | undefined;
  function showCaption(completed: boolean) {
    const draft = (words.confirmed + words.provisional).trim();
    if (draft) words.lastFinal = "";
    const text = draft || words.lastFinal;
    if ((!text && !previous) || (!completed && previous?.text === text && previous.final === !draft)) return;
    previous = text ? { text, final: !draft } : undefined;
    session.caption(previous);
  }

  return (event: MessageEvent<string>) => {
    if (session.signal.aborted) return;
    try {
      const frame: SonioxFrame = JSON.parse(event.data);
      if (frame.error_code) return session.end(sonioxError(frame.error_code));
      words.provisional = "";
      let completed = false;
      for (const token of frame.tokens ?? []) {
        if (readToken(words, token, session.final)) completed = true;
        if (words.confirmed.length + words.provisional.length > 8192) {
          return session.end("Command too long. Start listening and try a shorter phrase.");
        }
      }
      if (frame.finished) return session.end();
      showCaption(completed);
    } catch { session.end("Soniox returned an unreadable transcription."); }
  };
}
