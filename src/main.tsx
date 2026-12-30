import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { openDownloads } from "./downloadStorage";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);

async function start() {
  try {
    const downloads = await openDownloads();
    root.render(<StrictMode><App initialDownloads={downloads} /></StrictMode>);
  } catch {
    // Never write empty lists over a library we couldn't read.
    root.render(<div className="large-empty">
      <h2>Couldn’t open your local library</h2>
      <p>Check the available disk space, then try again. Your saved files are untouched.</p>
      <button className="quiet-button" onClick={() => void start()}>Retry</button>
    </div>);
  }
}

void start();
