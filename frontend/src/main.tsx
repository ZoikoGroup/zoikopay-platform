import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { CheckoutPage } from "./pages/CheckoutPage";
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

// The hosted payment page (/pay/<checkout session id>) is for buyers: no console sign-in.
const pay = /^\/pay\/([^/]+)\/?$/.exec(window.location.pathname);

createRoot(root).render(
  <StrictMode>
    {pay ? <CheckoutPage sessionId={decodeURIComponent(pay[1] ?? "")} /> : (
      <SessionProvider>
        <App />
      </SessionProvider>
    )}
  </StrictMode>,
);
