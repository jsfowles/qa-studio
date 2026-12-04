import { createRoot } from "react-dom/client";
import { connectRoundFrame } from "./components/RoundFrame";
import { RoundPins } from "./components/RoundPins";
import { RoundView } from "./components/RoundView";
import { dockWidget } from "./dock-widget";
import { previewChallenge } from "./send-round";
import { noteParam, roundLaunchParam } from "./round-view";
import styles from "./components/Widget.module.scss";
import widgetCss from "./components/Widget.module.scss?inline";
import viewerCss from "./components/RoundView.module.scss?inline";

const script = document.currentScript as HTMLScriptElement;
const round = script.dataset.round!;
const code = script.dataset.roundCode;
delete script.dataset.roundCode;
const studio = new URL(script.src).origin;
const key = "qa-studio:round:" + studio + ":" + round;
const pending = key + ":verifier";
type Grant = { token: string; expires: number };
type Handoff = { verifier: string; returnTo?: string };

const getAccess = async (): Promise<string | null> => {
  if (code) {
    const handoff = JSON.parse(sessionStorage.getItem(pending) ?? "null") as Handoff | null;
    sessionStorage.removeItem(pending);
    if (!handoff) return "";
    const response = await fetch(new URL(`/api/round-view/${round}`, studio), {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, verifier: handoff.verifier }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return "";
    const grant = await response.json() as Grant;
    sessionStorage.setItem(key, JSON.stringify(grant));
    const destination = handoff.returnTo && new URL(handoff.returnTo);
    if (destination && destination.origin === location.origin && destination.href !== location.href) {
      location.replace(destination.href);
      return null;
    }
    return grant.token;
  }

  const grant = JSON.parse(sessionStorage.getItem(key) ?? "null") as Grant | null;
  if (grant && grant.expires * 1000 > Date.now()) return grant.token;
  if (sessionStorage.getItem(pending)) {
    sessionStorage.removeItem(pending);
    return "";
  }
  const page = new URL(location.href);
  const launch = page.searchParams.get(roundLaunchParam);
  if (!launch) return "";
  page.searchParams.delete(roundLaunchParam);
  history.replaceState(history.state, "", page.href);
  // The verifier stays in this preview's tab. Redirects can forward a code but cannot exchange it.
  const { verifier, challenge } = await previewChallenge();
  const returnTo = page.searchParams.has(noteParam) ? page.href : undefined;
  sessionStorage.setItem(pending, JSON.stringify({ verifier, returnTo } satisfies Handoff));
  const authorize = new URL(`/dashboard/open-with-notes/${round}`, studio);
  authorize.searchParams.set("challenge", challenge);
  authorize.searchParams.set(roundLaunchParam, launch);
  const link = document.createElement("a");
  link.href = authorize.href;
  link.referrerPolicy = "origin";
  link.click();
  return null;
};

const host = document.createElement("div");
host.id = "qa-studio-root";
const shadow = host.attachShadow({ mode: "open" });
const style = document.createElement("style");
style.textContent = widgetCss + "\n" + viewerCss;
const mount = document.createElement("div");
mount.className = styles.widget;
shadow.append(style, mount);
const { dock } = dockWidget(host);
window.setInterval(dock, 250);
const root = createRoot(mount);
if (!connectRoundFrame((props) => root.render(<RoundPins {...props} />))) {
  root.render(<RoundView round={round} studio={studio} token={null} />);
  void getAccess().catch(() => "").then((token) => {
    if (token !== null) root.render(<RoundView round={round} studio={studio} token={token} />);
  });
}
