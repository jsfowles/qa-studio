import { after } from "next/server";
import Link from "next/link";
import type { Viewport } from "next";
import { notFound, redirect } from "next/navigation";
import { ArrowUpRight, Check, ChevronDown, ChevronRight, GitBranch, GitCommitHorizontal, GitPullRequest, Hash, Image as ImageIcon, LogOut, MapPin, PencilLine, Play } from "lucide-react";
import { endSession, sessionUser } from "@/server/auth";
import {
  listProjects,
  linkBranch,
  listRounds,
  refreshReview,
  roundComments,
  type Round,
} from "@/server/dashboard";
import { isRepository } from "@/server/github";
import { ticketUrl } from "@/server/projects";
import { roundViewDestination } from "@/server/round-view";
import { captureLabel } from "@/widget/capture";
import { priorityNames, targetLabel } from "@/widget/model";
import {
  branchPullsUrl,
  commentAnchor,
  day,
  exactRoundPath,
  overview,
  plural,
  pullRequests,
  resolveDashboardPath,
  roundPath,
  sessionKind,
  shortName,
  sessionLabel,
  sessionTitle,
  splitComment,
} from "@/app/dashboard/format";
import { ProjectSidebar } from "@/app/dashboard/components/ProjectSidebar";
import { CheckOff } from "@/app/dashboard/components/CheckOff";
import { RemoveItem } from "@/app/dashboard/components/RemoveItem";
import { Handoff } from "@/app/dashboard/components/Handoff";
import { HandoffPreview } from "@/app/dashboard/components/HandoffPreview";
import { SentTime } from "@/app/dashboard/components/SentTime";
import s from "./page.module.scss";

export const dynamic = "force-dynamic";
export const viewport: Viewport = { colorScheme: "dark" };

type Props = {
  params: Promise<{ path?: string[] }>;
  searchParams: Promise<Partial<Record<"round" | "status" | "sort", string | string[]>>>;
};

const Byline = ({ round }: { round: Round }) => (
  <>
    {round.reviewer && round.reviewer.split(/[ @]/)[0] + " · "}
    <SentTime at={new Date(round.created).toISOString()} />
  </>
);

const RoundTabs = ({ group, active, open }: { group: Round[]; active: Round; open: number }) => {
  if (group.length < 2) return null;
  const latest = group[0];
  const earlierId = "earlier-rounds";
  const wide = group.filter((round, i) => i < 3 || round.id === active.id);
  const small = (round: Round) => round.id === latest.id || round.id === active.id;
  const earlier = group.filter((round) => !small(round));
  const wideEarlier = group.length - wide.length;
  return (
    <nav className={s.roundTabs} aria-label="Rounds">
      {wide.map((round) => {
        const current = round.id === active.id;
        return (
          <Link key={round.id} className={s.tab} href={roundPath(round, latest)}
            aria-current={current ? "page" : undefined} data-wide-only={!small(round) || undefined}>
            <span className={s.statusDot} data-done={round.handed} aria-hidden="true" />
            <span className={s.srOnly}>{round.handed ? "Done: " : "To review: "}</span>
            Round {round.number}
            <small>{round.count}<span className={s.srOnly}> {round.count === 1 ? "comment" : "comments"}</span>
              {current && round.handed && open > 0 && <> · <span>{open} open</span></>}
            </small>
          </Link>
        );
      })}
      {earlier.length > 0 && (
        <div className={s.earlier} data-phone-only={wideEarlier === 0 || undefined}>
          <button type="button" className={`${s.tab} ${s.earlierToggle}`} popoverTarget={earlierId}>
            Earlier <small className={s.wideCount}>{wideEarlier}</small><small className={s.phoneCount}>{earlier.length}</small>
            <ChevronDown aria-hidden="true" />
          </button>
          <div id={earlierId} popover="auto" className={s.earlierList}>
            {earlier.map((round) => (
              <a key={round.id} href={roundPath(round, latest)} data-phone-only={wide.includes(round) || undefined}>
                <span className={s.statusDot} data-done={round.handed} aria-hidden="true" />
                <span className={s.srOnly}>{round.handed ? "Done: " : "To review: "}</span>
                <span>Round {round.number}</span>
                <small><SentTime at={new Date(round.created).toISOString()} /></small>
                <small>{round.count}<span className={s.srOnly}> {round.count === 1 ? "comment" : "comments"}</span></small>
              </a>
            ))}
          </div>
        </div>
      )}
    </nav>
  );
};

type Comment = Awaited<ReturnType<typeof roundComments>>[number];
type NumberedComment = { item: Comment; n: number };
type CommentView = { status: "all" | "open" | "verified"; sort: "original" | "high" | "low" };

const viewGroups = [
  { key: "status", label: "Status", options: [["all", "All"], ["open", "Open"], ["verified", "Verified"]] },
  { key: "sort", label: "Sort by", options: [["original", "Original order"], ["high", "High priority first"], ["low", "Low priority first"]] },
] as const;

const RoundViewMenu = ({ href, view }: { href: string; view: CommentView }) => {
  const [path, query] = href.split("?");
  return (
    <div className={s.view}>
      <button type="button" className={s.viewTrigger} popoverTarget="round-view"
        data-active={view.status !== "all" || view.sort !== "original" || undefined}>
        View <ChevronDown aria-hidden="true" />
      </button>
      <div id="round-view" popover="auto" className={s.viewMenu}>
        {viewGroups.map(({ key, label, options }) => (
          <div key={key} role="group" aria-labelledby={`round-view-${key}`}>
            <p id={`round-view-${key}`}>{label}</p>
            {options.map(([value, name]) => {
              const next = { ...view, [key]: value };
              const params = new URLSearchParams(query);
              if (next.status !== "all") params.set("status", next.status);
              if (next.sort !== "original") params.set("sort", next.sort);
              const current = view[key] === value;
              return (
                <Link key={value} href={params.size ? `${path}?${params}` : path}
                  scroll={false} aria-current={current || undefined}>
                  {name}{current && <Check aria-hidden="true" />}
                </Link>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};

const priorities = Object.keys(priorityNames);
const sortComments = (comments: NumberedComment[], sort: CommentView["sort"]) => {
  if (sort === "original") return comments;
  const direction = sort === "high" ? 1 : -1;
  return [...comments].sort((a, b) => direction * (priorities.indexOf(a.item.priority) - priorities.indexOf(b.item.priority)));
};

const CommentFacts = ({ item }: { item: Comment }) => {
  const { breakpoint, path, selector, url, viewport } = item.capture;
  const element = captureLabel(item);
  const page = path === "/" ? "Home" : path;
  const size = `${viewport.width} × ${viewport.height}`;
  const applies = targetLabel(item);
  const facts = (
    <>
      <dl className={s.facts}>
        <div><dt>Page</dt><dd><a href={url}>{page}</a>{path === "/" && <> <span>{path}</span></>}</dd></div>
        <div><dt>Seen at</dt><dd>{size}{breakpoint.label && <> <span>{breakpoint.label}</span></>}</dd></div>
        <div><dt>Applies to</dt><dd>{applies}</dd></div>
      </dl>
      <dl className={s.elementFact}>
        <dt>Element</dt>
        <dd>{element}{selector && <code tabIndex={0} title={selector}>{selector}</code>}</dd>
      </dl>
    </>
  );
  return (
    <>
      <div className={s.desktopFacts}>{facts}</div>
      <details className={s.phoneFacts}>
        <summary>
          <span>{element} · {page} · Seen {breakpoint.label ? `on ${breakpoint.label}` : `at ${size}`} · {applies}</span>
          <ChevronRight aria-hidden="true" />
        </summary>
        {facts}
      </details>
    </>
  );
};

const CommentRow = ({ item, n, round, total }: { item: Comment; n: number; round: Round; total: number }) => {
  const { title, body } = splitComment(item.comment);
  const image = `/dashboard/image/${round.id}/${item.id}`;
  const marks = item.marks?.length ?? 0;
  const priority = <span className={s.priority}><i aria-hidden="true" />{priorityNames[item.priority]}</span>;
  const number = <span className={s.number}>{n}<span className={s.srOnly}>{item.done ? ", verified" : ", open"}</span></span>;
  const prompt = (
    <HandoffPreview id={round.id} number={round.number} comment={{ id: item.id, n }}
      meta={[round.project.split("/").at(-1), sessionKind(round.session) !== "branch" && sessionLabel(round), `${n} of ${plural(total, "comment")}`]
        .filter(Boolean).join(" · ")} />
  );
  const content = (
    <div className={s.commentContent}>
      {body && <p>{body}</p>}
      <div className={s.copy}>
        <CommentFacts item={item} />
        {(item.image || item.video || marks > 0) && (
          <div className={s.attachments}>
            {item.image && <a href={image}><ImageIcon aria-hidden="true" />{item.imageType === "upload" ? "Uploaded image" : "Screenshot"}</a>}
            {item.video && <a href={item.video}><Play aria-hidden="true" />Recording</a>}
            {marks > 0 && <span><PencilLine aria-hidden="true" />{plural(marks, "drawn mark")}</span>}
          </div>
        )}
      </div>
      {item.image && (
        <a className={s.thumb} href={image} aria-label={`Open the ${item.imageType === "upload" ? "uploaded image" : "screenshot"} for comment ${n}`}>
          <img src={image} alt="" width={168} height={112} loading="lazy" />
        </a>
      )}
    </div>
  );
  return item.done ? (
    <details id={commentAnchor(item.id)} className={s.verified} data-priority={item.priority}>
      <summary>{number}<span className={s.verifiedTitle}>{title}</span>{priority}<ChevronRight className={s.chevron} aria-hidden="true" /></summary>
      <div className={s.verifiedContent}>
        {content}
        <div className={s.commentPrompt}>{prompt}</div>
        <CheckOff project={round.project} round={round.id} comment={item.id} at={item.done} evidence={item.checkOff} />
      </div>
    </details>
  ) : (
    <article id={commentAnchor(item.id)} className={s.comment} data-priority={item.priority}>
      {number}<h3>{title}</h3>{priority}<div className={s.commentPrompt}>{prompt}</div>{content}
    </article>
  );
};

const Dashboard = async ({ params, searchParams }: Props) => {
  const user = await sessionUser();
  if (!user) redirect("/sign-in");
  const { path = [] } = await params;
  const projects = await listProjects();
  const route = resolveDashboardPath(path, projects);
  if (!route) notFound();
  const { project, session } = route;
  if (project && !session) redirect("/dashboard#" + project);
  const rounds = await listRounds(project, session);
  const group = session ? rounds : [];
  if (session && !group.length) notFound();
  const { round: selected, status, sort } = await searchParams;
  const view: CommentView = {
    status: status === "open" || status === "verified" ? status : "all",
    sort: sort === "high" || sort === "low" ? sort : "original",
  };
  const exact = typeof selected === "string" && /^[0-9a-f]{64}$/.test(selected);
  const active = exact
    ? group.find((r) => r.id === selected)
    : group.find((r) => String(r.number) === selected) ?? group[0];
  if (exact && !active) notFound();
  const label = active ? sessionLabel(active) : "";
  const isPullRequest = active && sessionKind(active.session) === "pr";
  const title = isPullRequest ? sessionTitle(group) : label;
  const prs = pullRequests(group);
  const branch = group.find((r) => r.branch)?.branch;
  const ticket =
    active && sessionKind(active.session) === "ticket" ? ticketUrl(active.project, active.session) : undefined;
  const preview = active?.preview && /^https?:\/\//.test(active.preview) ? active.preview : undefined;
  if (active)
    after(() =>
      Promise.all([
        ...prs.map((r) => refreshReview(r.project, r.ref)),
        !prs.length && branch && linkBranch(active.project, active.session, branch),
      ])
    );
  const comments = active && (await roundComments(active.id));
  const numbered = (comments ?? []).map((item, i) => ({ item, n: i + 1 }));
  const openComments = numbered.filter(({ item }) => !item.done);
  const verified = numbered.filter(({ item }) => item.done);
  const visibleOpen = view.status === "verified" ? [] : sortComments(openComments, view.sort);
  const visibleVerified = view.status === "open" ? [] : sortComments(verified, view.sort);
  const openPriorities = openComments.reduce((counts, { item }) => {
    counts[item.priority]++;
    return counts;
  }, { high: 0, medium: 0, low: 0 });
  const { high } = openPriorities;
  const initials = (user.name || user.email?.split("@")[0] || "QA")
    .split(/[.\s_-]+/)
    .map((n) => n[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <div className={s.dashboard}>
      <div className={s.bar}>
        <header>
          <Link href="/dashboard" className={s.brand} aria-label="QA Studio, all projects" />
          <nav className={s.crumbs} aria-label="Breadcrumb">
            {active ? (
              <>
                <Link href="/dashboard">Projects</Link>
                <span className={s.separator}>/</span>
                <Link href={"/dashboard#" + active.project}>{shortName(active.project)}</Link>
                <span className={s.separator}>/</span>
                <strong>{sessionLabel(active)}</strong>
              </>
            ) : (
              <strong>Projects</strong>
            )}
          </nav>
          <form
            className={s.account}
            action={async () => {
              "use server";
              await endSession();
              redirect("/sign-in");
            }}
          >
            {active ? (
              <button className={s.avatar} title={user.name || user.email || undefined} aria-label="Sign out">
                {initials}
                <span className={s.signOut}>
                  <LogOut aria-hidden="true" />
                  Sign out
                </span>
              </button>
            ) : (
              <>
                <button type="button" className={s.avatar} aria-label="Account menu" popoverTarget="account-actions">
                  {initials}
                </button>
                <div id="account-actions" popover="auto" className={s.accountMenu}>
                  <button type="submit" autoFocus><LogOut aria-hidden="true" /> Sign out</button>
                </div>
              </>
            )}
          </form>
        </header>
      </div>
      <main className={active ? s.session : s.home}>
        {active && comments ? (
          <>
            <div className={s.intro}>
              <h1>
                <span>{shortName(active.project)}</span>
                <span className={s.sessionName}>{isPullRequest && title === label ? `Pull request ${label}` : title}</span>
              </h1>
              <RemoveItem
                target={{ kind: "session", project: active.project, session: active.session }}
                label={`the ${sessionLabel(active)} session`}
                destination="/dashboard"
                actionsLabel="Session actions"
              />
              {(preview || ticket || prs.length > 0 || (branch && isRepository(active.project)) || active.commit || active.deploy) && (
                <div className={s.tags}>
                  {preview && (
                    <a className={s.tag} href={preview} title={preview}>
                      <ArrowUpRight aria-hidden="true" />
                      <strong>Preview</strong>
                      <span>{URL.parse(preview)?.host}</span>
                    </a>
                  )}
                  {ticket && (
                    <a className={s.tag} href={ticket}>
                      <Hash aria-hidden="true" />
                      <strong>{active.session}</strong> Linear
                    </a>
                  )}
                  {prs.map((r) => (
                    <a
                      key={r.ref}
                      className={`${s.tag} ${s.prTag}`}
                      href={`https://github.com/${r.project}/pull/${r.ref}`}
                    >
                      <GitPullRequest aria-hidden="true" />
                      <strong>#{r.ref}</strong>
                      {r.merged ? ` Merged ${day(r.merged)}` : r.pr_title ? " Open" : ""}
                      {r.pr_author && <span>Opened by @{r.pr_author}</span>}
                    </a>
                  ))}
                  {!prs.length && branch && isRepository(active.project) && (
                    <a className={s.tag} href={branchPullsUrl(active.project, branch)} title={branch}>
                      <GitBranch aria-hidden="true" />
                      <strong className={s.tagBranch}>{branch}</strong> Find pull request
                    </a>
                  )}
                  {active.commit && (
                    <span className={s.tag} title={active.commit}>
                      <GitCommitHorizontal aria-hidden="true" />Commit <code>{active.commit.slice(0, 7)}</code>
                    </span>
                  )}
                  {active.deploy && (
                    <span className={s.tag} title={active.deploy}>Deploy <code>{active.deploy}</code></span>
                  )}
                </div>
              )}
            </div>
            <div className={s.sessionColumns}>
              <div className={s.roundColumn}>
                <RoundTabs group={group} active={active} open={openComments.length} />
                <section key={active.id} className={s.sessionRound} aria-labelledby="round-title">
                  <div className={s.roundHead}>
                    <div className={s.roundTitle}>
                      <h2 id="round-title">Round {active.number}</h2>
                      <span className={s.byline}><Byline round={active} /></span>
                    </div>
                    <div className={s.counts}>
                      {verified.length > 0 && <span className={s.verifiedCount}>{verified.length} verified</span>}
                      <span>{openComments.length} open</span>
                      {high > 0 && <span className={s.highCount}>{high} high</span>}
                    </div>
                    {roundViewDestination(active.project, active.preview) && (
                      <form className={s.notes} action={`/dashboard/open-with-notes/${active.id}`} method="post" target="_blank" rel="noopener">
                        <button type="submit"><MapPin aria-hidden="true" />Open with notes</button>
                      </form>
                    )}
                    <RoundViewMenu href={exact ? exactRoundPath(active) : roundPath(active, group[0])} view={view} />
                    <div className={s.roundActions}>
                      <RemoveItem
                        target={{ kind: "round", project: active.project, session: active.session, id: active.id }}
                        label={`Round ${active.number}`}
                        destination={group.length > 1 ? roundPath(group[0], group[0]) : "/dashboard"}
                        actionsLabel="Round actions"
                      />
                    </div>
                  </div>
                  {visibleOpen.map(({ item, n }) => <CommentRow key={item.id} item={item} n={n} round={active} total={comments.length} />)}
                  {visibleVerified.length > 0 && (
                    <>
                      <p className={s.verifiedGroup}><Check aria-hidden="true" />{verified.length} verified by an agent</p>
                      {visibleVerified.map(({ item, n }) => <CommentRow key={item.id} item={item} n={n} round={active} total={comments.length} />)}
                    </>
                  )}
                  {!visibleOpen.length && !visibleVerified.length && (
                    <p className={s.emptyComments}>
                      {view.status === "all" ? "No comments in this round." : `No ${view.status} comments.`}
                    </p>
                  )}
                </section>
              </div>
              <Handoff
                key={active.id}
                id={active.id}
                number={active.number}
                handed={active.handed}
                handedAt={active.handedAt}
                verified={verified.length}
                priorities={openPriorities}
                meta={
                  <>
                    {[
                      shortName(active.project),
                      sessionKind(active.session) !== "branch" && sessionLabel(active),
                      sessionKind(active.session) === "ticket" && active.ref !== "none" && "from #" + active.ref,
                      plural(active.count, "comment"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    {" · "}
                    <Byline round={active} />
                  </>
                }
              />
            </div>
          </>
        ) : (
          <ProjectSidebar projects={overview(projects, rounds)} />
        )}
      </main>
    </div>
  );
};
export default Dashboard;
