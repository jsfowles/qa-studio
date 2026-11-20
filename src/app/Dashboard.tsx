import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type ComponentType, type MouseEvent, type ReactNode } from "react";
import { ArrowRight, Check, ChevronRight, Inbox, Monitor, Moon, Search, SlidersHorizontal, Sun } from "lucide-react";
import { linearIssueKey, priorityNames, type Project, type Round } from "../shared/model";
import { changeLayout } from "./LayoutMotion";
import { displayIssueTitle, groupRounds, issueIdentity, reviewQueue, type DeskFilters, type RoundRefs } from "./deskRounds";

const themes = [
  ["system", Monitor, "System"],
  ["light", Sun, "Light"],
  ["dark", Moon, "Dark"],
] as const;
const filters = [
  ["all", "All rounds"],
  ["submitted", "Needs approval"],
  ["approved", "Approved"],
] as const;

const defaultDeskFilters: DeskFilters = { filter: "all", search: "", highOnly: false };

export type DashboardProps = {
  ref?: Ref<DeskFilters>;
  theme: DashboardTheme;
  setTheme(theme: DashboardTheme): void;
  rounds: Round[];
  groupByProject: boolean;
  projectRefs?: RoundRefs;
  loading: boolean;
  createProject?: () => void;
  href(project?: string, round?: string): string;
  follow(event: MouseEvent<HTMLAnchorElement>, next: string): void;
  projectName(project: Project): string;
  roundLabel(id: string): string;
  date(value: string): string;
  Status: ComponentType<{ status: Round["status"] }>;
};

export type DashboardTheme = (typeof themes)[number][0];

const themeKey = "qa-studio:dashboard-theme";

export function readDashboardTheme(fallback: DashboardTheme = "system"): DashboardTheme {
  try {
    const theme = localStorage.getItem(themeKey);
    if (theme === "light" || theme === "dark" || theme === "system") return theme;
  } catch {
    // The desk can still use its in-memory theme when storage is unavailable.
  }
  return fallback;
}

export function saveDashboardTheme(theme: DashboardTheme) {
  try {
    localStorage.setItem(themeKey, theme);
  } catch {
    // The current view still uses the selected theme.
  }
}

export function DeskTheme({ theme, setTheme }: Pick<DashboardProps, "theme" | "setTheme">) {
  return (
    <div className="desk-theme" role="group" aria-label="Theme">
      {themes.map(([id, Icon, name]) => (
        <button key={id} type="button" aria-label={name} title={name} aria-pressed={theme === id}
          onClick={() => setTheme(id)}>
          <Icon size={16} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

function count(value: number, noun: string) {
  return `${value} ${noun}${value === 1 ? "" : "s"}`;
}

export function DeskGate({ theme, setTheme, title, description, children }: {
  theme: DashboardTheme;
  setTheme?: DashboardProps["setTheme"];
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <main className="dashboard-desk desk-sign-in" data-theme={theme}>
      <header className="desk-sign-in-header">
        <span className="brand">QA Studio</span>
        {setTheme && <DeskTheme theme={theme} setTheme={setTheme} />}
      </header>
      <section className="desk-sign-in-panel" aria-labelledby="sign-in-title">
        <div className="desk-sign-in-copy">
          <h1 id="sign-in-title">{title}</h1>
          {description}
        </div>
        {children && <div className="desk-sign-in-action">{children}</div>}
      </section>
    </main>
  );
}

export function ReviewLinks({ linearIssue, pullRequest }: RoundRefs) {
  const issue = linearIssueKey(linearIssue);
  if (!issue && !pullRequest) return null;
  return <span className="desk-ref-links">
    {issue && <a href={linearIssue} aria-label={`Linear ${issue}`}>{issue}</a>}
    {pullRequest && (
      <a className="desk-pr" href={pullRequest.url} aria-label={`GitHub PR #${pullRequest.number}`}>
        PR #{pullRequest.number}
      </a>
    )}
  </span>;
}

function RoundHeading({ round, dashboard, grouped = false }: { round: Round; dashboard: DashboardProps; grouped?: boolean }) {
  return <>
    {dashboard.roundLabel(round.id)}
    {!dashboard.projectRefs && <span className={grouped ? "sr-only" : "desk-round-project"}> · {dashboard.projectName(round.project)}</span>}
  </>;
}

function RoundMeta({ round, projectRefs, titleId }: { round: Round; projectRefs?: RoundRefs; titleId?: string }) {
  const id = issueIdentity(round.linearIssue);
  const inHeader = id && id === issueIdentity(projectRefs?.linearIssue);
  const pullRequest = inHeader && round.pullRequest?.url === projectRefs?.pullRequest?.url ? undefined : round.pullRequest;
  return <div className="desk-round-meta">
    <span id={titleId}>{displayIssueTitle(round.title, round.linearIssue)}</span>
    <ReviewLinks linearIssue={inHeader ? undefined : round.linearIssue} pullRequest={pullRequest} />
  </div>;
}

const priorityOrder = ["high", "medium", "low"] as const;

function RoundFeedback({ round }: { round: Round }) {
  const levels = priorityOrder.filter(level => round.priorities[level] > 0);
  const total = count(round.comments, "comment");
  return <span className="desk-priority-summary">
    {levels.length !== 1 && <span>{total}</span>}
    {levels.map(level => <span className={`desk-priority-${level}`} key={level}>
      {levels.length === 1 ? `${total} · ${level} priority` : `${round.priorities[level]} ${level}`}
    </span>)}
  </span>;
}

function ReviewNext({ round, dashboard, loading }: { round?: Round; dashboard: DashboardProps; loading: boolean }) {
  if (loading) return <DeskSpotlightSkeleton />;
  if (!round) return <section className="desk-spotlight desk-spotlight-empty">
    <Check size={20} aria-hidden="true" />
    <h2>No rounds need approval</h2>
  </section>;

  const url = dashboard.href(round.projectId, round.id);
  const priorities = priorityOrder.map((type) => ({ type, count: round.priorities[type] }));
  return <section className="desk-spotlight" aria-labelledby="desk-spotlight-title">
    <div className="desk-spotlight-card">
      <div className="desk-next-label">{!dashboard.projectRefs && <Inbox size={17} aria-hidden="true" />}<h2 id="desk-spotlight-title">Review next</h2></div>
      <h3><RoundHeading round={round} dashboard={dashboard} /></h3>
      <RoundMeta round={round} projectRefs={dashboard.projectRefs} />
      {dashboard.projectRefs && <div className="desk-round-byline">
        <RoundFeedback round={round} />
        <time dateTime={round.createdAt}>{dashboard.date(round.createdAt)}</time>
      </div>}
      <a id={`next-${round.id}`} className="button primary" href={url} onClick={(e) => dashboard.follow(e, url)}>
        <span>Open round<span className="sr-only"> {round.title}</span></span>
        <ArrowRight size={16} aria-hidden="true" />
      </a>
    </div>
    {!dashboard.projectRefs && <div className="desk-tally">
      <div className="desk-tally-header"><strong>{count(round.comments, "comment")}</strong><time dateTime={round.createdAt}>{dashboard.date(round.createdAt)}</time></div>
      <div className="desk-tally-bar" aria-hidden="true">
        {priorities.filter((item) => item.count > 0).map(({ type, count: value }) =>
          <span className={`desk-priority-${type}`} key={type} style={{ flexGrow: value }} />)}
      </div>
      <ul className="desk-tally-legend" role="list" aria-label="Comments by priority">
        {priorities.map(({ type, count: value }) => <li key={type} className={`desk-priority-${type}`}><i aria-hidden="true" />{value} {priorityNames[type].toLowerCase()}</li>)}
      </ul>
    </div>}
  </section>;
}

function DeskSpotlightSkeleton() {
  return <div className="desk-spotlight desk-placeholder" aria-hidden="true">
    <div className="desk-spotlight-card">
      <span className="desk-bar" /><span className="desk-bar" /><span className="desk-bar" /><span className="desk-bar" />
    </div>
    <div className="desk-tally">
      <span className="desk-bar" /><span className="desk-bar" /><span className="desk-bar" />
    </div>
  </div>;
}

function DeskRoundSkeleton() {
  return <div className="desk-skeleton-list" aria-hidden="true">
    <RoundColumns />
    {[0, 1, 2, 3, 4].map((i) => <div className="desk-round desk-skeleton-row" key={i}>
      <div className="desk-round-name"><span className="desk-bar" /><span className="desk-bar" /></div>
      <div className="desk-feedback"><span className="desk-bar" /></div>
      <div className="desk-submitted"><span className="desk-bar" /><span className="desk-bar" /></div>
      <div className="desk-status"><span className="desk-bar desk-status-bar" /></div>
    </div>)}
  </div>;
}

export function DashboardLoading({ theme }: Pick<DashboardProps, "theme">) {
  return <div className="studio dashboard-desk" data-theme={theme}>
    <aside className="studio-nav desk-loading-nav" aria-label="QA Studio">
      <div className="studio-brand"><span className="brand">QA Studio</span></div>
      <div className="desk-loading-projects" aria-hidden="true">
        <div className="nav-row" data-active="true"><Inbox size={16} /><span>All rounds</span><span className="nav-count desk-bar" /></div>
        <div className="nav-label">Projects</div>
        <div className="desk-nav-item"><span className="desk-bar" /></div>
        <div className="desk-nav-item"><span className="desk-bar" /></div>
      </div>
    </aside>
    <main className="studio-main">
      <header className="studio-heading"><div><h1>Review desk</h1></div>
        <div className="studio-actions">
          <span className="desk-bar desk-refresh-skeleton" aria-hidden="true" />
          <span className="desk-bar desk-action-skeleton" aria-hidden="true" />
        </div>
      </header>
      <div className="desk-intro">
        <p role="status">Loading rounds…</p>
        <span className="desk-bar desk-theme-skeleton" aria-hidden="true" />
      </div>
      <DeskSpotlightSkeleton />
      <div className="desk-rounds-heading"><h2 id="desk-rounds-title">Submitted rounds</h2></div>
      <section className="desk-queue desk-loading-queue" aria-labelledby="desk-rounds-title" aria-busy="true">
        <div className="rounds-toolbar desk-toolbar" aria-hidden="true">
          <span className="desk-bar" /><span className="desk-bar" />
        </div>
        <DeskRoundSkeleton />
      </section>
    </main>
  </div>;
}

function RoundColumns() {
  return <div className="desk-row-head" aria-hidden="true">
    <span>Round</span><span>Feedback</span><span>Submitted</span><span>Status</span>
  </div>;
}

function RoundList({ rounds, dashboard }: {
  rounds: Round[];
  dashboard: DashboardProps;
}) {
  const { href, follow, date, Status } = dashboard;
  return (
    <ul className="desk-round-list" role="list">
      {rounds.map((round) => {
        const url = href(round.projectId, round.id);
        const high = round.priorities.high;
        return (
          <li className="desk-round" id={`item-${round.id}`} key={round.id}>
            <div className="desk-round-name">
              <a id={`row-${round.id}`} className="desk-round-title" href={url} onClick={(e) => follow(e, url)}
                aria-describedby={`round-name-${round.id}`}>
                <RoundHeading round={round} dashboard={dashboard} grouped={dashboard.groupByProject} />
              </a>
              <RoundMeta round={round} projectRefs={dashboard.projectRefs} titleId={`round-name-${round.id}`} />
            </div>
            <div className="desk-feedback">
              {dashboard.projectRefs ? <RoundFeedback round={round} /> : <>
                <span>{count(round.comments, "comment")}</span>
                {high > 0 && <span className="desk-high">{high} high priority</span>}
              </>}
            </div>
            <div className="desk-submitted">
              <time dateTime={round.createdAt}>{date(round.createdAt)}</time>
              <span>{round.author.name}</span>
            </div>
            <div className="desk-status"><Status status={round.status} /></div>
            <ChevronRight className="desk-open-icon" size={16} aria-hidden="true" />
          </li>
        );
      })}
    </ul>
  );
}

function ProjectRoundGroups({ rounds, dashboard }: { rounds: Round[]; dashboard: DashboardProps }) {
  const groups = groupRounds(rounds);
  return Array.from(groups, ([projectId, items]) => (
    <details className="desk-round-group" id={`group-${projectId}`} key={projectId} open>
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        <span>{dashboard.projectName(items[0].project)}</span>
        <span className="desk-group-count">{count(items.length, "round")}</span>
      </summary>
      <RoundList rounds={items} dashboard={dashboard} />
    </details>
  ));
}

export function Dashboard(dashboard: DashboardProps) {
  const { theme, setTheme, rounds, loading, createProject, roundLabel } = dashboard;
  const [controls, setControls] = useState<DeskFilters>(() => history.state?.deskFilters ?? defaultDeskFilters);
  const results = useRef<HTMLDivElement>(null);
  function filterRounds(next: DeskFilters) {
    changeLayout(results.current, () => setControls(next), ".desk-round-group, .desk-round");
  }
  const { search, highOnly } = controls;
  useImperativeHandle(dashboard.ref, () => controls, [controls]);
  const returnLink = useRef<string | undefined>(history.state?.deskLink);
  const searchBox = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const id = returnLink.current;
    if (loading || !id) return;
    const target = document.getElementById(id) ?? document.getElementById(id.replace(/^next-/, "row-"));
    const frame = requestAnimationFrame(() => {
      (target ?? searchBox.current)?.focus();
      returnLink.current = undefined;
    });
    return () => cancelAnimationFrame(frame);
  }, [loading]);
  const { pendingCount, highCount, highComments, next, query, status, visible, searching } = reviewQueue(rounds, controls, roundLabel);

  return (
    <>
      <div className="desk-intro">
        <p role="status">
          {loading ? "Loading rounds…" : <>
            {pendingCount > 0 ? <strong>{count(pendingCount, "round")} {pendingCount === 1 ? "needs" : "need"} approval</strong> : count(rounds.length, "submitted round")}
            {highComments > 0 && <> <span aria-hidden="true">·</span> {count(highComments, "high-priority comment")} across {count(highCount, "round")}</>}
          </>}
        </p>
        <DeskTheme theme={theme} setTheme={setTheme} />
      </div>
      <ReviewNext dashboard={dashboard} round={next} loading={loading} />
      <div className="desk-rounds-heading">
        <h2 id="desk-rounds-title">Submitted rounds</h2>
        {!loading && (highCount > 0 || highOnly) && (
          <button type="button" className="button desk-high-filter" aria-pressed={highOnly}
            onClick={() => filterRounds({ ...controls, highOnly: !highOnly })}>
            <SlidersHorizontal size={15} aria-hidden="true" />
            High priority only
          </button>
        )}
      </div>
      <section className="desk-queue" aria-labelledby="desk-rounds-title" aria-busy={loading}>
        <div className="rounds-toolbar desk-toolbar">
          <div className="round-filters" role="group" aria-label="Round status">
            {filters.map(([id, label]) => (
              <button type="button" key={id} aria-pressed={status === id} disabled={loading}
                onClick={() => filterRounds({ ...controls, filter: id, highOnly: false })}>
                {label}
              </button>
            ))}
          </div>
          <label className="round-search">
            <Search size={16} aria-hidden="true" />
            <span className="sr-only">Search rounds</span>
            <input ref={searchBox} type="search" placeholder="Search rounds" value={search} disabled={loading} onChange={(e) => filterRounds({ ...controls, search: e.target.value })} />
          </label>
        </div>
        <div className="desk-results" data-resize ref={results}>
          {loading ? <DeskRoundSkeleton /> : visible.length ? <>
            <p className="sr-only" role="status">{count(visible.length, "round")} shown</p>
            <RoundColumns />
            {dashboard.groupByProject
              ? <ProjectRoundGroups key={JSON.stringify([query, status, highOnly])} rounds={visible} dashboard={dashboard} />
              : <RoundList rounds={visible} dashboard={dashboard} />}
          </> : (
            <div className="studio-empty">
              <div role="status"><h2>{searching ? "No matching rounds" : "No rounds yet"}</h2></div>
              {searching ? (
                <button className="button" type="button" onClick={() => filterRounds(defaultDeskFilters)}>Clear filters</button>
              ) : <>
                <p>Submit a QA round from a connected preview to see it here</p>
                {createProject && <button className="button primary" type="button" onClick={createProject}>Create a project</button>}
              </>}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
