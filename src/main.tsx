import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./i18n";
import "./styles/tokens.css";
import "./styles/base.css";
import "./components/components.css";
import "./shell/shell.css";
import "./features/studio/studio.css";
import "./features/references/references.css";
import "./features/loras/loras.css";
import "./features/chat/chat.css";
import App from "./App";
import { ErrorBoundary, installErrorLogging } from "./shell/error-boundary";
import { checkForUpdate } from "./features/about/update";
import { inTauri } from "./shell/window-controls";
import { installNativeGuards } from "./shell/native-guards";
import { hideSplashWhenReady } from "./shell/splash";

installNativeGuards(import.meta.env.DEV);
installErrorLogging();

// Fire and forget: the result only surfaces as a top bar notice, never blocks startup.
if (inTauri) void checkForUpdate({ silent: true });
// Debug builds of the core answer `dev_stress` when ECRU_STRESS is set; release builds never do.
if (inTauri)
  void import("./features/timeline/dev-stress").then((m) => {
    void m.runDevStress();
    void m.runDevSmoke();
  });
if (inTauri) void import("./features/onboarding/dev-smoke").then((m) => m.runOnboardingSmoke());

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
hideSplashWhenReady();
