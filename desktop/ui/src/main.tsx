import { createRoot } from "react-dom/client";
import { App, tabFromHash } from "./App";
import { frontend } from "./runtime";
import "./style.css";

if (import.meta.env.DEV && import.meta.env.MODE === "arko-ui") {
  const url = new URL(window.location.href);
  if (url.searchParams.get("diagram") === "hybrid") {
    url.searchParams.delete("diagram");
    window.history.replaceState(window.history.state, "", url);
  }
}

const root = createRoot(document.getElementById("root")!);
frontend(window.location)
  .then((options) => root.render(<App {...options} startTab={tabFromHash(location.hash)} />))
  .catch((error: Error) => root.render(<main className="primary-pane"><p role="alert">{error.message}</p></main>));
