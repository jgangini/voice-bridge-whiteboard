import { useLayoutEffect, useRef, useState } from "react";
import type { BoardAssistResult } from "./bridge";
import type { Point } from "./boardGeometry";
import { localVoicePlan, unfinishedFlow, unfinishedServiceList } from "./boardVoiceServices";

type Phrase = { text: string; at?: Point };
type Result = { plan?: BoardAssistResult; context?: string; error?: string };
type Job = { phrase: Phrase; local?: BoardAssistResult; controller?: AbortController };
type Delivery = { local?: BoardAssistResult; fragment: boolean; immediate: boolean };
type Session = { pending?: Phrase; timer?: ReturnType<typeof setTimeout>; jobs: Job[] };
const maxJobs = 8;
const fragmentWindowMs = 700;
const unfinishedFlowWindowMs = 4500;

function takePending(session: Session) {
  clearTimeout(session.timer);
  if (session.pending && !unfinishedFlow(session.pending.text)) session.jobs.push({ phrase: session.pending });
  session.timer = undefined;
  session.pending = undefined;
}

function mergePending(session: Session, phrase: Phrase) {
  const pending = session.pending;
  if (!pending) return false;
  const prefix = unfinishedServiceList(pending.text) || unfinishedFlow(pending.text) ? pending.text.replace(/[.!]+$/, "") : pending.text;
  const text = `${prefix} ${phrase.text}`;
  if (text.length > 600) return false;
  session.pending = { text, at: pending.at ?? phrase.at };
  return true;
}

function cancel(session: Session) {
  clearTimeout(session.timer);
  session.timer = undefined;
  session.pending = undefined;
  const active = session.jobs[0]?.controller;
  session.jobs = [];
  active?.abort();
}

function stagePhrase(current: Session, phrase: Phrase, { local, fragment, immediate }: Delivery, publish: () => void) {
  const ready = Boolean(local) || immediate;
  const waitingForFlow = current.pending && unfinishedFlow(current.pending.text);
  if (!ready && mergePending(current, phrase)) {
    const pending = current.pending!;
    if (waitingForFlow) {
      clearTimeout(current.timer);
      if (unfinishedFlow(pending.text)) {
        current.timer = setTimeout(() => { takePending(current); publish(); }, unfinishedFlowWindowMs);
      } else {
        takePending(current);
        publish();
      }
      return;
    }
    const joined = fragment && localVoicePlan(pending.text);
    if (joined) {
      clearTimeout(current.timer);
      current.pending = undefined;
      current.jobs.push({ phrase: pending, local: joined });
      publish();
    }
    return;
  }
  if (fragment) return;
  if (current.jobs.length + Number(Boolean(current.pending)) >= maxJobs) {
    return "The diagram assistant is busy. Repeat the instruction in a moment.";
  }
  takePending(current);
  if (ready) {
    current.jobs.push({ phrase, local });
  } else {
    current.pending = phrase;
    current.timer = setTimeout(() => {
      takePending(current);
      publish();
    }, unfinishedFlow(phrase.text) ? unfinishedFlowWindowMs : unfinishedServiceList(phrase.text) ? 3000 : fragmentWindowMs);
  }
  publish();
}

export function useBoardDiagramQueue(enabled: boolean, request: (phrase: Phrase, signal: AbortSignal) => Promise<Result>,
  commit: (phrase: Phrase, result: Result) => void, reportError: (error: string) => void) {
  const session = useRef<Session | undefined>(undefined);
  const [progress, setProgress] = useState({ count: 0 });

  useLayoutEffect(() => {
    if (!enabled) { setProgress({ count: 0 }); return; }
    const current: Session = { jobs: [] };
    session.current = current;
    return () => {
      session.current = undefined;
      cancel(current);
    };
  }, [enabled]);

  useLayoutEffect(() => {
    const current = session.current;
    const job = current?.jobs[0];
    if (!current || !job || job.controller) return;
    const finish = (result: Result) => {
      if (session.current !== current || current.jobs[0] !== job) return;
      current.jobs.shift();
      commit(job.phrase, result);
      // Start the next job in a layout effect, after React commits this plan.
      setProgress({ count: current.jobs.length });
    };
    if (job.local) { finish({ plan: job.local }); return; }
    job.controller = new AbortController();
    void request(job.phrase, job.controller.signal).then(finish, () => finish({ error: "Could not design the diagram with OpenAI." }));
  }, [progress, request, commit]);

  function enqueue(phrase: Phrase, local?: BoardAssistResult, fragment = false, immediate = false) {
    const current = session.current;
    if (!current || !phrase.text) return;
    const error = stagePhrase(current, phrase, { local, fragment, immediate }, () => setProgress({ count: current.jobs.length }));
    if (error) reportError(error);
  }

  function discard() {
    const current = session.current;
    if (!current) return;
    cancel(current);
    setProgress({ count: 0 });
  }

  return { enqueue, discard, working: progress.count > 0 };
}
