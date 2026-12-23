import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { CheckoutPage } from "./pages/CheckoutPage";
import { HostedCheckout } from "./pages/HostedCheckout";
import { HostedFieldsFrame } from "./pages/HostedFieldsFrame";
import { SessionProvider } from "./hooks/useSession";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/components.css";
import "./styles/brand.css";
import "./styles/command-center.css";
import "./styles/parity.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

// The hosted payment page (/pay/<checkout session id>) and isolated hosted fields
// (/embed/hosted-fields/<tks_...>) serve buyers without console sign-in.
const pay = /^\/pay\/([^/]+)\/?$/.exec(window.location.pathname);
const paySessionId = decodeURIComponent(pay?.[1] ?? "");
const embed = /^\/embed\/hosted-fields\/([^/]+)\/?$/.exec(window.location.pathname);
const tokenSessionId = decodeURIComponent(embed?.[1] ?? "");

createRoot(root).render(
  <StrictMode>
    {embed ? <HostedFieldsFrame tokenSessionId={tokenSessionId} /> : pay ? (paySessionId.startsWith("cs_sbx_") ? <HostedCheckout sessionId={paySessionId} /> : <CheckoutPage sessionId={paySessionId} />) : (
      <SessionProvider>
        <App />
      </SessionProvider>
    )}
  </StrictMode>,
);
