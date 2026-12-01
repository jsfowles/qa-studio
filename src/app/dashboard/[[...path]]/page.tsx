import { after } from "next/server";
import Link from "next/link";
import type { Viewport } from "next";
import { notFound, redirect } from "next/navigation";
import { ChevronRight, ArrowUpRight, LogOut } from "lucide-react";
import { endSession, sessionUser } from "@/server/auth";
import {
  listProjects,
  isRepository,
  linkBranch,
  listRounds,
  refreshReview,
  roundComments,
  type Round,
} from "@/server/dashboard";
import { ticketUrl } from "@/server/projects";
import { captureLabel } from "@/widget/capture";
import { targetLabel } from "@/widget/model";
import {
  branchPullsUrl,
  day,
  plural,
  pullRequests,
  resolveDashboardPath,
  roundPath,
  sessionKind,
  sessionLabel,
  sessionTitle,
  splitComment,
} from "@/app/dashboard/format";
import { RemoveItem } from "@/app/dashboard/components/RemoveItem";
import { Handoff } from "@/app/dashboard/components/Handoff";
import { HandoffPreview } from "@/app/dashboard/components/HandoffPreview";
import { SentTime } from "@/app/dashboard/components/SentTime";
import s from "./page.module.scss";

export const dynamic = "force-dynamic";
export const viewport: Viewport = { colorScheme: "dark" };

type Props = {
  params: Promise<{ path?: string[] }>;
  searchParams: Promise<{ round?: string }>;
};

// Rounds arrive newest first, so sessions come out in order of their latest round.
const bySession = (rows: Round[]) => {
  const groups = new Map<string, Round[]>();
  for (const r of rows) groups.set(r.session, [...(groups.get(r.session) ?? []), r]);
  return [...groups.values()];
};

const RoundDots = ({ group }: { group: Round[] }) => {
  const waiting = group.find((r) => !r.handed);
  return (
  <span
    className={s.roundDots}
    role="img"
    aria-label={plural(group.length, "round") + (waiting ? `, round ${waiting.number} to review` : ", all handed off")}
  >
    {[...group].reverse().map((r) => (
      <i key={r.id} data-waiting={!r.handed} />
    ))}
  </span>
  );
};

const Byline = ({ round }: { round: Round }) => (
  <>
    {round.reviewer && round.reviewer.split(/[ @]/)[0] + " · "}
    <SentTime at={new Date(round.created).toISOString()} />
  </>
);

const Dashboard = async ({ params, searchParams }: Props) => {
  const user = await sessionUser();
  if (!user) redirect("/sign-in");
  const { path = [] } = await params;
  const projects = await listProjects();
  const route = resolveDashboardPath(path, projects);
  if (!route) notFound();
  const { project, session } = route;
  if (project && !session) redirect("/dashboard#" + project);
  const rounds = await listRounds(project);
  const group = rounds.filter((r) => r.session === session);
  if (session && !group.length) notFound();
  const selected = (await searchParams).round;
  const active = group.find((r) => String(r.number) === selected) ?? group[0];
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
  const shortName = (id: string) => id.split("/").at(-1);
  const initials = (user.name || user.email?.split("@")[0] || "QA")
    .split(/[.\s_-]+/)
    .map((n) => n[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  const sessionTag = (r: Round) =>
    ({ ticket: r.session, pr: "#" + r.session, branch: "Branch only", none: "" })[
      sessionKind(r.session)
    ];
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
            <button className={s.avatar} title={user.name || user.email || undefined} aria-label="Sign out">
              {initials}
              <span className={s.signOut}>
                <LogOut aria-hidden="true" />
                Sign out
              </span>
            </button>
          </form>
        </header>
      </div>
      <main>
        {active && comments ? (
          <>
            <div className={s.intro}>
              <h1 className={s.reviewTitle}>{sessionTitle(group)}</h1>
              <RemoveItem
                target={{ kind: "session", project: active.project, session: active.session }}
                label={`the ${sessionLabel(active)} session`}
                destination="/dashboard"
              />
              {(preview || ticket || prs.length > 0 || (branch && isRepository(active.project))) && (
                <div className={s.tags}>
                  {preview && (
                    <a className={s.tag} href={preview} title={preview}>
                      <strong>Preview</strong>
                      <ArrowUpRight />
                    </a>
                  )}
                  {ticket && (
                    <a className={s.tag} href={ticket}>
                      <strong>{active.session}</strong> Linear
                      <ArrowUpRight />
                    </a>
                  )}
                  {prs.map((r) => (
                    <a
                      key={r.ref}
                      className={s.tag}
                      href={`https://github.com/${r.project}/pull/${r.ref}`}
                    >
                      <strong>#{r.ref}</strong>
                      {r.merged ? ` Merged ${day(r.merged)}` : r.pr_title ? " Open" : ""}
                      <ArrowUpRight />
                    </a>
                  ))}
                  {!prs.length && branch && isRepository(active.project) && (
                    <a className={s.tag} href={branchPullsUrl(active.project, branch)}>
                      <strong>{branch}</strong> Find pull request
                      <ArrowUpRight />
                    </a>
                  )}
                </div>
              )}
            </div>
            <div className={s.columns}>
              <div className={s.side}>
                <nav className={s.roundNav} aria-label="Rounds">
                  {group.map((r) => (
                    <Link
                      key={r.id}
                      className={s.roundLink}
                      href={roundPath(r, group[0])}
                      aria-current={r.id === active.id ? "page" : undefined}
                    >
                      <span className={r.handed ? s.hollow : s.dot} />
                      <span className={s.roundText}>
                        <strong>Round {r.number}</strong>
                        <small>
                          {plural(r.count, "comment")} · <Byline round={r} />
                        </small>
                      </span>
                    </Link>
                  ))}
                </nav>
                <Handoff
                  key={active.id}
                  id={active.id}
                  number={active.number}
                  handed={active.handed}
                  count={active.count}
                  priorities={comments.map((c) => c.priority)}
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
              <section className={s.opened}>
                <div className={s.roundHead}>
                  <span className={active.handed ? s.hollow : s.dot} />
                  <strong>Round {active.number}</strong>
                  <span className={s.muted}>
                    {[active.title, active.ref !== "none" && "#" + active.ref].filter(Boolean).join(" · ")}
                  </span>
                  {!active.handed && <span className={s.pill}>To review</span>}
                  <span className={s.byline}>
                    <Byline round={active} />
                  </span>
                  <RemoveItem
                    target={{ kind: "round", project: active.project, session: active.session, id: active.id }}
                    label={`Round ${active.number}`}
                    destination={group.length > 1 ? roundPath(group[0], group[0]) : "/dashboard"}
                  />
                </div>
                {comments.map((item, i) => {
                  const { title, body } = splitComment(item.comment);
                  const image = "/dashboard/image/" + active.id + "/" + item.id;
                  return (
                    <article key={item.id} className={s.comment} data-priority={item.priority}>
                      <span className={s.number}>{i + 1}</span>
                      <div className={s.commentBody}>
                        <div className={s.copy}>
                          <h3>{title}</h3>
                          {body && <p>{body}</p>}
                          <p className={s.meta}>
                            <span className={s.priority}>
                              <i />
                              {item.priority[0].toUpperCase() + item.priority.slice(1)}
                            </span>
                            <span>{captureLabel(item)}</span>
                            <span>
                              {targetLabel(item)} {item.capture.viewport.width}
                            </span>
                            <a className={s.pageLink} href={item.capture.url}>
                              {item.capture.path}
                            </a>
                            {item.video && (
                              <a className={s.pageLink} href={item.video}>
                                Recording
                              </a>
                            )}
                          </p>
                        </div>
                        {item.image && (
                          <a className={s.thumb} href={image}>
                            <img src={image} alt="Submitted screenshot" />
                          </a>
                        )}
                      </div>
                      <HandoffPreview
                        id={active.id}
                        number={active.number}
                        comment={{ id: item.id, n: i + 1 }}
                        meta={[
                          shortName(active.project),
                          sessionKind(active.session) !== "branch" && sessionLabel(active),
                          `${i + 1} of ${plural(comments.length, "comment")}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      />
                    </article>
                  );
                })}
              </section>
            </div>
          </>
        ) : (
          <>
            <h1 className={s.heading}>Projects</h1>
            <div className={s.cards}>
              {projects.map((p) => {
                const rows = rounds.filter((r) => r.project === p.id),
                  sessions = bySession(rows),
                  waiting = sessions.filter((group) => group.some((r) => !r.handed)),
                  done = sessions.filter((group) => !waiting.includes(group));
                const sessionRow = (group: Round[]) => {
                  const latest = group[0],
                    pending = group.find((r) => !r.handed),
                    r = pending || latest;
                  return (
                    <Link key={latest.session} className={s.row} href={roundPath(r, latest)}>
                      <span className={pending ? s.dot : s.hollow} />
                      <strong className={s.rowTitle}>{sessionTitle(group)}</strong>
                      <span className={s.rowMeta}>
                        <RoundDots group={group} />
                        <span>
                          {[sessionTag(latest), pending ? `Round ${r.number}` : plural(group.length, "round")]
                            .filter(Boolean)
                            .join(" · ")}
                          {" · "}
                          <Byline round={r} />
                        </span>
                      </span>
                      <span className={s.chevron}>
                        <ChevronRight />
                      </span>
                    </Link>
                  );
                };
                return (
                  <section key={p.id} id={p.id} className={s.card}>
                    <div className={s.tile}>
                      <h2 className={s.tileTitle}>{shortName(p.id)}</h2>
                      <RemoveItem target={{ kind: "project", project: p.id }} label={p.id} destination="/dashboard" />
                      <div className={s.metrics}>
                        {[
                          [rows.filter((r) => !r.handed).length, "round", " to review"],
                          [rows.reduce((total, round) => total + round.count, 0), "comment", ""],
                          [sessions.length, "session", ""],
                        ].map(([n, label, end]) => (
                          <span key={label}>
                            <strong>{n}</strong>
                            <small>
                              {label}
                              {n !== 1 ? "s" : ""}
                              {end}
                            </small>
                          </span>
                        ))}
                      </div>
                    </div>
                    {waiting.map(sessionRow)}
                    {done.length > 0 && (
                      <details className={s.done}>
                        <summary className={s.row}>
                          <ChevronRight />
                          {done.length} handed off
                        </summary>
                        {done.map(sessionRow)}
                      </details>
                    )}
                  </section>
                );
              })}
            </div>
          </>
        )}
      </main>
    </div>
  );
};
export default Dashboard;
