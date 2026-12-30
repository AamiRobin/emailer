import { StrictMode, type ReactNode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import App from "./App.tsx"
import { ErrorBoundary } from "@/components/error-boundary"
import { ThemeProvider } from "@/components/theme-provider.tsx"
import { initAccent } from "@/lib/accent"
import { isPrintWindow } from "@/services/desktop/print-window"
import { isComposerPopoutWindow, isPopoutWindow } from "@/services/desktop/popout"

// Restore the persisted accent before mounting so the first paint is already
// tinted (accent switching lives in src/lib/accent.ts).
initAccent()

function mount(element: ReactNode): void {
  const rootElement = document.getElementById("root")
  if (!rootElement) {
    throw new Error("Root container #root not found in document.")
  }
  createRoot(rootElement).render(
    <StrictMode>
      <ThemeProvider>
        <ErrorBoundary label="Emailer">{element}</ErrorBoundary>
      </ThemeProvider>
    </StrictMode>
  )
}

function renderChunkLoadError(error: unknown): void {
  console.error("[main] failed to load window module", error)
  mount(
    <div
      role="alert"
      className="flex h-screen w-screen items-center justify-center p-6 text-center text-sm text-muted-foreground"
    >
      Failed to load window. Please close and reopen this view.
    </div>
  )
}

// Pop-out windows (task 1.9 + batch C2): every window loads this bundle;
// the Tauri label is the route. `popout-print-…` renders the print-only
// surface (parity-round-3 D7); `popout-composer-<draftKey>` renders the
// composer pop-out surface; `popout-<threadId>` the single-thread surface;
// anything else is the mail shell. No hash router needed.
if (isPopoutWindow()) {
  if (isPrintWindow()) {
    void import("./components/print/print-app")
      .then(({ PrintApp }) => mount(<PrintApp />))
      .catch(renderChunkLoadError)
  } else if (isComposerPopoutWindow()) {
    void import("./components/composer/composer-popout")
      .then(({ ComposerPopoutApp }) => mount(<ComposerPopoutApp />))
      .catch(renderChunkLoadError)
  } else {
    void import("./components/popout/popout-app")
      .then(({ PopoutApp }) => mount(<PopoutApp />))
      .catch(renderChunkLoadError)
  }
} else {
  mount(<App />)
}
