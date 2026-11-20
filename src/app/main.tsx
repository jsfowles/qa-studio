import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { DashboardLoading, DeskGate, readDashboardTheme, saveDashboardTheme } from "./Dashboard";
import { reviewPilotProject, reviewPilotSlug } from "../shared/model";
import "./app.css";
import "./dashboard.css";

const root = document.getElementById("root");
const url = new URL(location.href);
const params = url.searchParams;
const legacyTheme = params.get("theme");
const initialTheme = readDashboardTheme(legacyTheme === "dark" || legacyTheme === "light" ? legacyTheme : "system");
if (url.pathname.replace(/\/$/, "") === "/review" && params.get("project") === reviewPilotProject) {
  params.set("project", reviewPilotSlug);
}
if (params.has("theme")) {
  if (legacyTheme === "dark" || legacyTheme === "light") saveDashboardTheme(initialTheme);
  params.delete("theme");
}
if (url.href !== location.href) history.replaceState(history.state, "", url);
const localMock =
  import.meta.env.DEV &&
  params.get("sample") === "1" &&
  !params.has("live") &&
  location.pathname.replace(/\/$/, "") !== "/connect";
if (root) {
  const appRoot = createRoot(root);
  const render = (page: React.ReactElement) => appRoot.render(<React.StrictMode>{page}</React.StrictMode>);
  if (localMock) {
    if (location.pathname === "/" && !["project", "round", "batch"].some((key) => params.has(key))) {
      render(<DashboardLoading theme={initialTheme} />);
    }
    void import("../../prototype/mock")
      .then(async ({ loadMock }) => {
        const mock = loadMock();
        if (!mock) {
          render(<App initialTheme={initialTheme} />);
          return;
        }
        const config = await mock.config();
        if (params.has("project") && !config.projects.some((p) => p.id === params.get("project"))) {
          for (const key of ["project", "round", "batch"]) params.delete(key);
          history.replaceState(null, "", params.size ? `/?${params}` : "/");
        } else if (params.has("round")) {
          try {
            await mock.batch(params.get("round")!);
          } catch {
            params.delete("round");
            history.replaceState(null, "", params.size ? `/?${params}` : "/");
          }
        }
        render(<App initialTheme={initialTheme} mock={mock} />);
      })
      .catch(() =>
        render(
          <DeskGate theme={initialTheme} title="Preview could not load">
            <button className="button" onClick={() => location.reload()}>
              Try again
            </button>
          </DeskGate>
        )
      );
  } else {
    render(<App initialTheme={initialTheme} />);
  }
}
