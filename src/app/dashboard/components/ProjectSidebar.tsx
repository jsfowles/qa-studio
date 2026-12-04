"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { CheckCheck, ChevronRight, GitBranch, GitPullRequest, Hash, Import, MessageSquare } from "lucide-react";
import { type overview, plural } from "../format";
import { RemoveItem } from "./RemoveItem";
import { SentTime } from "./SentTime";
import page from "../[[...path]]/page.module.scss";
import s from "./ProjectSidebar.module.scss";

type Project = ReturnType<typeof overview>[number];

const subscribe = (notify: () => void) => {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
};
const projectHash = () => window.location.hash.slice(1);
const defaultHash = () => "";
const shortName = (project: Project) => project.id.split("/").at(-1);
const stats = (project: Project) => plural(project.sessions, "session") + " · " + plural(project.comments, "comment");

const icons = { pr: GitPullRequest, branch: GitBranch, ticket: Hash, none: Import, handed: CheckCheck };

const roundRow = (round: Project["waiting"][number]) => {
  const Icon = icons[round.icon];
  return (
    <Link key={round.href} href={round.href} className={s.round}>
      <span className={s.source} data-green={round.green}><Icon aria-hidden="true" /></span>
      <span className={s.description}>
        <strong>{round.title}</strong>
        <small>
          {round.byline} · <SentTime at={new Date(round.created).toISOString()} />
        </small>
      </span>
      <span className={s.counts}>
        <span><MessageSquare aria-hidden="true" /> {plural(round.count, "comment")}</span>
        {round.count > 0 && (
          <span className={s.priorities}>
            {(["high", "medium", "low"] as const).map((priority) => round.priorities[priority] > 0 && (
              <span key={priority} data-priority={priority}>{round.priorities[priority]} {priority}</span>
            ))}
          </span>
        )}
      </span>
      <ChevronRight aria-hidden="true" className={s.chevron} />
    </Link>
  );
};

export const ProjectSidebar = ({ projects }: { projects: Project[] }) => {
  const hash = useSyncExternalStore(subscribe, projectHash, defaultHash);
  const current = projects.find(({ id }) => encodeURI(id) === hash) ?? projects[0];
  const waiting = projects.flatMap((project) => project.waiting);
  return (
    <>
      <div className={page.summary}>
        <h1 className={page.heading}>{waiting.length ? <><em>{plural(waiting.length, "round")}</em> to review</> : "Nothing to review"}</h1>
        {waiting.length > 0 && (
          <p className={page.muted}>{plural(waiting.reduce((n, round) => n + round.count, 0), "comment")} across{" "}
            {plural(projects.filter((project) => project.waiting.length).length, "project")} awaiting review</p>
        )}
      </div>
      {current && (
        <div className={`${page.columns} ${s.layout}`}>
          <aside className={page.side}>
            <nav className={`${page.roundNav} ${s.projects}`} aria-label="Projects">
              {projects.map((project) => (
                <a key={project.id} className={page.roundLink} href={"#" + encodeURI(project.id)}
                  aria-current={project === current ? "page" : undefined}>
                  <i className={s.indicator} data-status={project.waiting.length ? "waiting" : project.done.length ? "handed" : "empty"} />
                  <span className={page.roundText}><strong>{shortName(project)}</strong><small>{stats(project)}</small></span>
                  {project.waiting.length ? <span className={s.status}>{project.waiting.length} to review</span>
                    : project.done.length > 0 && <span className={s.handed}>Handed off</span>}
                </a>
              ))}
            </nav>
          </aside>
          <section key={current.id} className={`${page.opened} ${s.pane}`} aria-labelledby="project-name">
            <header className={s.head} data-status={current.waiting.length ? "waiting" : current.done.length ? "handed" : "empty"}>
              <div><h2 id="project-name">{shortName(current)}</h2><small>{stats(current)}</small></div>
              {current.waiting.length ? <span className={page.pill}>{current.waiting.length} to review</span>
                : current.done.length > 0 && <span className={s.handed}>Handed off</span>}
              <RemoveItem target={{ kind: "project", project: current.id }} label={current.id} destination="/dashboard" />
            </header>
            {current.waiting.map(roundRow)}
            {current.done.length > 0 && (
              <details className={s.done}>
                <summary><ChevronRight aria-hidden="true" /> {current.done.length} handed off</summary>
                {current.done.map(roundRow)}
              </details>
            )}
            {!current.sessions && <p className={s.empty}>No rounds yet</p>}
          </section>
        </div>
      )}
    </>
  );
};
