"use client";

import { useState, useSyncExternalStore } from "react";
import { ArrowRight, Check, ChevronRight, GitBranch } from "lucide-react";
import { type overview, plural, shortName } from "../format";
import { RemoveItem } from "./RemoveItem";
import { SentTime } from "./SentTime";
import page from "../[[...path]]/page.module.scss";
import s from "./ProjectSidebar.module.scss";

type Project = ReturnType<typeof overview>[number];
type Round = Project["waiting"][number];

const subscribe = (notify: () => void) => {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
};
const projectHash = () => window.location.hash.slice(1);
const defaultHash = () => "";

const stats = (project: Project) => {
  if (!project.roundCount) return "No rounds yet";
  const rounds = plural(project.roundCount, "round");
  return project.waiting.length ? <><span className={s.openCount}>{project.openCount} open</span> · {rounds}</> : rounds;
};

const ProjectIcon = ({ project, large }: { project: Project; large?: boolean }) => {
  const [failed, setFailed] = useState(false);
  const name = shortName(project.id);
  const label = name.replace(/^mt-/i, "") || name;
  return (
    <span className={large ? `${s.icon} ${s.largeIcon}` : s.icon} aria-hidden="true">
      {project.iconUrl && !failed
        ? <img src={project.iconUrl} alt="" width={64} height={64} onError={() => setFailed(true)}
            ref={(image) => {
              if (image?.complete && image.naturalWidth === 0) setFailed(true);
            }} />
        : label[0]?.toUpperCase()}
    </span>
  );
};

const RoundBranch = ({ name }: { name: string }) => (
  <span className={s.roundBranch}>
    <GitBranch aria-hidden="true" />
    <span className={page.srOnly}>Branch </span>
    <code>{name}</code>
  </span>
);

const RoundCard = ({ round }: { round: Round }) => {
  const { high, medium, low } = round.openPriorities;
  return (
    <article className={s.round}>
      <div className={s.roundHeading}>
        <h4 className={s.roundName}><a href={round.href}>{round.title}</a></h4>
        {round.pr && <span className={s.roundPr}>{round.pr}</span>}
      </div>
      <p className={s.roundMeta}>
        <span>{round.byline}</span>
        <SentTime at={new Date(round.created).toISOString()} />
      </p>
      {round.branch && <RoundBranch name={round.branch} />}
      {round.firstHigh && (
        <>
          <p className={s.quote}><q>{round.firstHigh}</q><span className={page.srOnly}> (high priority)</span></p>
          {high > 1 && <p className={s.more}>{high - 1} more high</p>}
        </>
      )}
      <div className={s.foot}>
        {round.openCount > 0 && (
          <span className={s.segments} aria-hidden="true">
            {(["high", "medium", "low"] as const).map((priority) => round.openPriorities[priority] > 0 && (
              <span key={priority} data-priority={priority} style={{ flexGrow: round.openPriorities[priority] }} />
            ))}
          </span>
        )}
        <p className={s.counts}>
          <span>{round.openCount} open</span> · <strong>{high} high</strong> · {medium} med · {low} low
        </p>
        <a href={round.href} className={s.open} aria-label={`Open round · ${round.title} · ${round.byline}`}>
          Open round <ArrowRight aria-hidden="true" />
        </a>
      </div>
    </article>
  );
};

export const ProjectSidebar = ({ projects }: { projects: Project[] }) => {
  const hash = useSyncExternalStore(subscribe, projectHash, defaultHash);
  const current = projects.find(({ id }) => encodeURI(id) === hash) ?? projects[0];
  const waiting = projects.filter((project) => project.waiting.length);
  const rounds = waiting.reduce((n, project) => n + project.waiting.length, 0);
  const high = waiting.reduce((n, project) => n + project.highCount, 0);
  const location = waiting.length === 1
    ? `${rounds === 2 ? "Both in" : rounds > 2 ? "All in" : "In"} ${shortName(waiting[0].id)}`
    : `Across ${plural(waiting.length, "project")}`;
  return (
    <>
      <div className={s.summary}>
        <h1>{rounds ? `${plural(rounds, "round")} to review` : "Nothing to review"}</h1>
        {rounds > 0 && (
          <p>{location} · <span data-high={high > 0}>{plural(high, "high-priority comment")}</span></p>
        )}
      </div>
      {current && (
        <div className={s.layout}>
          <nav className={s.projects} aria-label="Projects">
            {projects.map((project) => (
              <a key={project.id} className={s.project} href={"#" + encodeURI(project.id)}
                aria-current={project === current ? "page" : undefined}>
                <ProjectIcon project={project} />
                <span className={s.projectText}><strong>{shortName(project.id)}</strong><small>{stats(project)}</small></span>
                {project.highCount > 0 ? <span className={s.high}>{project.highCount} high</span>
                  : project.waiting.length === 0 && project.done.length > 0 && (
                    <span className={s.handed}><Check aria-hidden="true" />Done</span>
                  )}
              </a>
            ))}
          </nav>
          <section key={current.id} className={s.pane} aria-labelledby="project-name">
            <header className={s.head}>
              <ProjectIcon project={current} large />
              <div><h2 id="project-name">{shortName(current.id)}</h2><small>{current.id}</small></div>
              <RemoveItem target={{ kind: "project", project: current.id }} label={current.id} destination="/dashboard"
                actionsLabel="Project actions" />
            </header>
            {current.waiting.length > 0 && (
              <>
                <h3 className={s.sectionTitle}>To review <span>{current.waiting.length}</span></h3>
                {current.waiting.map((round) => <RoundCard key={round.href} round={round} />)}
              </>
            )}
            {current.roundCount === 0 && <p className={s.empty}>No rounds yet</p>}
            {current.done.length > 0 && (
              <>
                <h3 className={`${s.sectionTitle} ${s.done}`}>Done <span>{current.doneCount}</span></h3>
                {current.done.map((round) => (
                  <a key={round.href} href={round.href} className={s.doneRound}>
                    <span className={s.details}>
                      <span className={s.roundHeading}>
                        <strong>{round.title}</strong>
                        {round.pr && <span className={s.roundPr}>{round.pr}</span>}
                      </span>
                      <small>{round.byline}</small>
                      {round.branch && <RoundBranch name={round.branch} />}
                    </span>
                    <SentTime at={new Date(round.created).toISOString()} />
                    <ChevronRight className={s.chevron} aria-hidden="true" />
                  </a>
                ))}
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
};
