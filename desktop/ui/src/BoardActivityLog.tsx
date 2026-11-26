import { Fragment, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { BoardActivity } from "./boardActivity";
import type { BoardAuditEntry } from "./boardAudit";
import activityIcon from "../../assets/lucide-activity.svg?no-inline";
import closeIcon from "../../assets/lucide-x.svg?no-inline";
import viewIcon from "../../assets/lucide-eye.svg?no-inline";
import trashIcon from "../../assets/lucide-trash.svg?no-inline";

const designingLabel = "Designing diagram…";

const legacyStepBoundary = /(?<=[.!?]) +(?=Found: |Added[: ]|Connected |Grouped services in |Arranged diagram\.|Could not group all requested services in |Target \(|Applied \()/;

function ActivityItem({ text, delay }: { text: string; delay: number }) {
  return <li className="board-log-entry" style={{ "--entry-delay": `${delay}ms` } as CSSProperties}>
    {text.split(/\s+/).map((word, index) => <Fragment key={index}>
      {index > 0 && " "}<span style={{ "--word-index": index } as CSSProperties}>{word}</span>
    </Fragment>)}
  </li>;
}

function ActivityLine({ entry }: { entry: BoardActivity }) {
  const [expired, setExpired] = useState(() => entry.expiresAt <= Date.now());
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, entry.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [entry.expiresAt]);
  return expired ? null : <ActivityItem text={entry.text} delay={entry.delay} />;
}

export function BoardActivityLog({ diagramVisible, entries, designing }: {
  diagramVisible: boolean; entries: BoardActivity[]; designing: boolean;
}) {
  const showDesigning = diagramVisible && designing;
  const available = diagramVisible ? entries : entries.filter(entry => entry.showWhenHidden);
  const shown = showDesigning ? available.slice(-3) : available;
  return <div hidden={!diagramVisible && shown.length === 0} className="board-voice-log" role="log" aria-label="Board activity">
    <ol>{shown.map(entry => <ActivityLine key={entry.id} entry={entry} />)}
      <li className="board-log-pending" hidden={!showDesigning} aria-hidden={!showDesigning}>
        {showDesigning && designingLabel}
        <span aria-hidden="true" data-label={designingLabel} />
      </li>
    </ol>
  </div>;
}

export function BoardActivityHistory({ entries, clearAudit }: { entries: BoardAuditEntry[]; clearAudit: () => void }) {
  const [view, setView] = useState<"closed" | "actions" | "history">("closed");
  const surface = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const actionsId = useId();
  const panelId = useId();
  const titleId = useId();
  const confirmId = useId();
  const descriptionId = useId();
  const gooFilterId = `activity-goo-${useId()}`;
  const menuOpen = view === "actions";
  const historyOpen = view === "history";

  useEffect(() => {
    if (view === "closed") return;
    function outside(event: PointerEvent) {
      if (!surface.current?.contains(event.target as Node)) setView("closed");
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || confirmation.current?.open) return;
      if (surface.current?.contains(document.activeElement)) trigger.current?.focus();
      setView("closed");
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [view]);

  return <div ref={surface} className="board-activity-control" data-actions-open={menuOpen}
    onPointerDown={event => event.stopPropagation()} onPointerMove={event => event.stopPropagation()}>
    <svg className="board-activity-goo" viewBox="0 0 120 120" aria-hidden="true" focusable="false">
      <defs>
        <filter id={gooFilterId} x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
          <feColorMatrix in="blur" type="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 18 -7" result="goo" />
          <feComposite in="SourceGraphic" in2="goo" operator="atop" />
        </filter>
      </defs>
      <g filter={`url(#${gooFilterId})`}>
        <circle cx="100" cy="100" r="20" />
        <circle className="board-activity-fan-item board-activity-fan-view" cx="100" cy="100" r="20" />
        <circle className="board-activity-fan-item board-activity-fan-clear" cx="100" cy="100" r="20" />
      </g>
    </svg>
    <div className="board-activity-history" data-open={historyOpen}>
      <button ref={trigger} className="board-activity-toggle" type="button" aria-label="Activity history"
        disabled={!entries.length} aria-controls={historyOpen ? panelId : actionsId} aria-expanded={view !== "closed"}
        onClick={() => setView(current => current === "closed" ? "actions" : "closed")}>
        <img src={activityIcon} alt="" />
        <img src={closeIcon} alt="" />
      </button>
      <section className="board-activity-panel" id={panelId} aria-labelledby={titleId} inert={!historyOpen} aria-hidden={!historyOpen}>
        <h2 id={titleId}>Activity history</h2>
        {entries.length === 0 ? <p>No activity yet.</p> : <ol role="list" aria-label="Recorded diagram commands" tabIndex={0}>
          {entries.slice().reverse().map((entry, index) => <li key={`${entry.at}-${index}`}>
            <time dateTime={new Date(entry.at).toISOString()}>{new Date(entry.at).toLocaleTimeString()}</time>
            <div>{entry.phrase}</div>
            <div className="board-activity-outcome">
              {entry.outcome.split(entry.outcome.includes("\n") ? "\n" : legacyStepBoundary)
                .map((step, stepIndex) => <div key={stepIndex}>{step}</div>)}
            </div>
            <details><summary>Diagram context</summary><pre>{entry.context}</pre></details>
          </li>)}
        </ol>}
      </section>
    </div>
    <div className="board-activity-actions" id={actionsId} role="group" aria-label="Activity actions"
      inert={!menuOpen} aria-hidden={!menuOpen}>
      <button type="button" className="board-activity-fan-item board-activity-fan-view" aria-label="View history"
        onClick={() => { trigger.current?.focus(); setView("history"); }}>
        <img src={viewIcon} alt="" />
      </button>
      <button type="button" className="board-activity-fan-item board-activity-fan-clear remove-key" aria-label="Clear history"
        disabled={!entries.length} onClick={() => confirmation.current?.showModal()}>
        <span aria-hidden="true" style={{ maskImage: `url("${trashIcon}")` }} />
      </button>
    </div>
    <dialog ref={confirmation} className="board-clear-dialog" aria-labelledby={confirmId} aria-describedby={descriptionId}>
      <h2 id={confirmId}>Clear activity history?</h2>
      <p id={descriptionId}>This permanently deletes the activity records for this tab. Your diagram stays on the board.</p>
      <div className="actions">
        <button type="button" onClick={() => confirmation.current?.close()}>Cancel</button>
        <button type="button" className="remove-key" onClick={() => {
          confirmation.current?.close();
          trigger.current?.focus();
          clearAudit();
          setView("closed");
        }}>Clear</button>
      </div>
    </dialog>
  </div>;
}
