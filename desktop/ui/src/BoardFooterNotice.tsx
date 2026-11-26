import { createPortal } from "react-dom";

export function BoardFooterNotice({ target, text, tone = "hint" }: {
  target: HTMLSpanElement | null; text: string; tone?: "hint" | "error" | "muted";
}) {
  if (!target) return null;
  return createPortal(<>
    {text && <span aria-hidden="true"> · </span>}
    <span className={tone === "hint" ? "board-footer-hint" : tone} role={tone === "error" ? "alert" : "status"}>{text}</span>
  </>, target);
}
