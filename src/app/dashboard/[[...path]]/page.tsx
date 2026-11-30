import { after } from "next/server";
import Link from "next/link";
import type { Viewport } from "next";
import { notFound, redirect } from "next/navigation";
import { ChevronRight, ArrowUpRight } from "lucide-react";
import { sessionUser } from "../../auth";
import {
  listProjects,
  isRepository,
  linkBranch,
  listRounds,
  refreshReview,
  roundComments,
  type Round,
} from "../../../server/dashboard";
import { ticketUrl } from "../../../server/projects";
import { captureLabel } from "../../../widget/capture";
import { targetLabel } from "../../../widget/model";
import {
  branchPullsUrl,
  day,
  plural,
  projectPath,
  pullRequests,
  resolveDashboardPath,
  roundPath,
  roundByline,
  sessionKind,
  sessionLabel,
  sessionPath,
  sessionTitle,
  splitComment,
} from "../format";
import { RemoveItem } from "../RemoveItem";
import { Install } from "../Install";
import { Handoff } from "../Handoff";
import { OpenComments } from "../OpenComments";
import s from "../Dashboard.module.scss";

export const dynamic = "force-dynamic";
export const viewport: Viewport = { colorScheme: "light dark" };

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

const Dashboard = async ({ params, searchParams }: Props) => {
  const user = await sessionUser();
  if (!user) redirect("/sign-in");
  const { path = [] } = await params;
  const projects = await listProjects();
  const route = resolveDashboardPath(path, projects);
  if (!route) notFound();
  const { project, session } = route;
  const rounds = await listRounds(project);
  const group = rounds.filter((r) => r.session === session);
  if (session && !group.length) {
    // Links from before sessions point at a pull request number.
    const moved = rounds.find((r) => r.ref === session);
    const round = (await searchParams).round;
    if (moved) redirect(sessionPath(moved) + (round ? `?round=${encodeURIComponent(round)}` : ""));
    notFound();
  }
  const selected = (await searchParams).round;
  const legacy = selected && group.find((r) => r.id === selected);
  if (legacy) redirect(roundPath(legacy, group[0]));
  const active = group.find((r) => String(r.number) === selected) ?? group[0];
  const prs = pullRequests(group);
  const branch = group.find((r) => r.branch)?.branch;
  const ticket =
    active && sessionKind(active.session) === "ticket" ? ticketUrl(active.project, active.session) : undefined;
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
  const chevron = (
    <span className={s.chevron}>
      <ChevronRight />
    </span>
  );
  return (
    <div className={s.dashboard}>
      <div className={s.bar}>
        <header>
          <Link href="/dashboard" className={s.brand} aria-label="QA Studio, all projects" />
          <nav className={s.crumbs} aria-label="Breadcrumb">
            {project ? (
              <>
                <Link href="/dashboard">Projects</Link>
                <span className={s.separator}>/</span>
                {active ? (
                  <>
                    <Link href={projectPath(project)}>{shortName(project)}</Link>
                    <span className={s.separator}>/</span>
                    <strong>{sessionLabel(active)}</strong>
                  </>
                ) : (
                  <strong>{shortName(project)}</strong>
                )}
              </>
            ) : (
              <strong>Projects</strong>
            )}
          </nav>
          <span className={s.avatar} title={user.name || user.email || "Signed in"}>
            {initials}
          </span>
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
                destination={projectPath(active.project)}
              />
              {(ticket || prs.length > 0 || (branch && isRepository(active.project))) && (
                <div className={s.tags}>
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
              <div className={s.rounds}>
                {group.map((r) => {
                  const open = r.id === active.id;
                  const head = (
                    <>
                      <span className={r.handed ? s.hollow : s.dot} />
                      <strong>Round {r.number}</strong>
                      <span className={s.muted}>
                        {[r.title, r.ref !== "none" && "#" + r.ref, !open && plural(r.count, "comment")]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      {open && !r.handed && <span className={s.pill}>To review</span>}
                      <span className={s.byline}>{roundByline(r)}</span>
                      {!open && <ChevronRight />}
                    </>
                  );
                  return open ? (
                    <section key={r.id} className={s.opened}>
                      <div className={s.roundHead}>
                        {head}
                        <RemoveItem
                          target={{ kind: "round", project: r.project, session: r.session, id: r.id }}
                          label={`Round ${r.number}`}
                          destination={projectPath(r.project)}
                        />
                      </div>
                      {comments.map((item, i) => {
                        const { title, body } = splitComment(item.comment);
                        const image = "/dashboard/image/" + r.id + "/" + item.id;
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
                                  {item.video && <a href={item.video}>Recording</a>}
                                </p>
                              </div>
                              {item.image && (
                                <a className={s.thumb} href={image}>
                                  <img src={image} alt="Submitted screenshot" />
                                </a>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </section>
                  ) : (
                    <Link className={s.closed} key={r.id} href={roundPath(r, group[0])}>
                      {head}
                    </Link>
                  );
                })}
              </div>
              <Handoff
                key={active.id}
                id={active.id}
                number={active.number}
                handed={active.handed}
                count={active.count}
                priorities={comments.map((c) => c.priority)}
                meta={[
                  shortName(active.project),
                  sessionKind(active.session) !== "branch" && sessionLabel(active),
                  sessionKind(active.session) === "ticket" && active.ref !== "none" && "from #" + active.ref,
                  plural(active.count, "comment"),
                  roundByline(active),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            </div>
          </>
        ) : (
          <>
            {!project && <h1 className={s.heading}>Projects</h1>}
            <div className={s.cards}>
              {projects
                .filter((p) => !project || p.id === project)
                .map((p) => {
                  const rows = rounds.filter((r) => r.project === p.id),
                    waiting = rows.filter((r) => !r.handed),
                    open = rows.flatMap((r) => r.open),
                    sessions = bySession(rows);
                  const metrics = (
                    <div className={s.metrics}>
                      {[
                        [waiting.length, "round", " to review"],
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
                  );
                  return (
                    <section key={p.id} className={project ? undefined : s.card}>
                      {project ? (
                        <div className={s.projectHead}>
                          <div className={s.intro}>
                            <h1>{shortName(project)}</h1>
                            <RemoveItem
                              target={{ kind: "project", project }}
                              label={project}
                              destination="/dashboard"
                            />
                            {rows.length > 0 && metrics}
                          </div>
                          {rows.length > 0 && <OpenComments items={open} />}
                        </div>
                      ) : (
                        <Link className={s.tile} href={projectPath(p.id)}>
                          <span className={s.tileText}>
                            <span className={s.tileTitle}>{shortName(p.id)}</span>
                            {metrics}
                          </span>
                          {rows.length > 0 && <OpenComments items={open} />}
                        </Link>
                      )}
                      {project && !rows.length && <Install project={project} />}
                      <div className={project ? s.projectRows : undefined}>
                        {sessions.map((group) => {
                          const latest = group[0],
                            pending = group.find((r) => !r.handed),
                            r = pending || latest,
                            count = pullRequests(group).length,
                            tag = sessionTag(latest);
                          if (!project && !pending) return null;
                          const title = sessionTitle(group);
                          const meta = {
                            ticket: [tag, count ? plural(count, "pull request") : "Branch only"],
                            pr: [tag, "No ticket"],
                            branch: [tag],
                            none: [],
                          }[sessionKind(latest.session)].filter((label) => label && label !== title);
                          if (!pending) meta.unshift(`Round ${r.number}`);
                          return (
                            <Link
                              key={latest.session}
                              className={project ? s.projectRow : s.row}
                              href={roundPath(r, latest)}
                            >
                              <span className={pending ? s.dot : s.hollow} />
                              {project ? (
                                <>
                                  <span className={s.rowText}>
                                    <strong>{title}</strong>
                                    <span className={s.rowMeta}>
                                      <RoundDots group={group} />
                                      {meta.join(" · ")}
                                    </span>
                                  </span>
                                  {pending && (
                                    <span className={s.pill}>Round {r.number} to review</span>
                                  )}
                                </>
                              ) : (
                                <>
                                  <strong className={s.rowTitle}>{title}</strong>
                                  <span className={s.rowMeta}>
                                    <RoundDots group={group} />
                                    {[tag, `Round ${r.number}`, roundByline(r)].filter(Boolean).join(" · ")}
                                  </span>
                                </>
                              )}
                              {chevron}
                            </Link>
                          );
                        })}
                      </div>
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
