import { after } from "next/server";
import Link from "next/link";
import type { Viewport } from "next";
import { notFound, redirect } from "next/navigation";
import { ArrowUpRight, LogOut } from "lucide-react";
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
  overview,
  plural,
  pullRequests,
  resolveDashboardPath,
  roundPath,
  sessionKind,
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
  searchParams: Promise<{ round?: string | string[] }>;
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
  const rounds = await listRounds(project, session);
  const group = session ? rounds : [];
  if (session && !group.length) notFound();
  const selected = (await searchParams).round;
  const exact = typeof selected === "string" && /^[0-9a-f]{64}$/.test(selected);
  const active = exact
    ? group.find((r) => r.id === selected)
    : group.find((r) => String(r.number) === selected) ?? group[0];
  if (exact && !active) notFound();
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
  const done = comments ? comments.filter((item) => item.done).length : 0;
  const shortName = (id: string) => id.split("/").at(-1);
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
                      className={`${s.tag} ${s.prTag}`}
                      href={`https://github.com/${r.project}/pull/${r.ref}`}
                    >
                      <strong>#{r.ref}</strong>
                      {r.merged ? ` Merged ${day(r.merged)}` : r.pr_title ? " Open" : ""}
                      {r.pr_author && <span>Opened by @{r.pr_author}</span>}
                      <ArrowUpRight aria-hidden="true" />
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
                  priorities={(Object.keys(priorityNames) as (keyof typeof priorityNames)[]).filter(
                    (priority) => comments.some((comment) => comment.priority === priority),
                  )}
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
                  {roundViewDestination(active.project, active.preview) && (
                    <form action={`/dashboard/open-with-notes/${active.id}`} method="post" target="_blank" rel="noopener">
                      <button type="submit" className={s.pageLink}>Open with notes</button>
                    </form>
                  )}
                  {!active.handed && <span className={s.pill}>To review</span>}
                  {done > 0 && (
                    <span className={s.muted}>
                      {done} of {comments.length} done
                    </span>
                  )}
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
                    <article id={commentAnchor(item.id)} key={item.id} className={s.comment} data-priority={item.priority}>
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
                        {item.done && item.checkOff && (
                          <CheckOff project={active.project} round={active.id} comment={item.id} at={item.done} evidence={item.checkOff} />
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
          <ProjectSidebar projects={overview(projects, rounds)} />
        )}
      </main>
    </div>
  );
};
export default Dashboard;
