import { redirect } from "next/navigation";
import { listDemoFeedback } from "../../server/demo-storage";
import { hasSession } from "../auth";
import styles from "./Dashboard.module.scss";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ submission?: string | string[] }> };

const Dashboard = async ({ searchParams }: Props) => {
  if (!(await hasSession())) redirect("/sign-in");

  const { submission } = await searchParams;
  const selectedId = typeof submission === "string" && /^[a-f0-9]{64}$/.test(submission) ? submission : undefined;
  const databaseUrl = process.env.DATABASE_URL;
  const submissions = databaseUrl ? await listDemoFeedback(databaseUrl, selectedId).catch(() => null) : null;

  return (
    <main className={styles.dashboard}>
      <h1>QA submissions</h1>
      {submissions === null ? (
        <p>Submissions are unavailable right now.</p>
      ) : submissions.length === 0 ? (
        <p>No QA submissions yet.</p>
      ) : (
        <ol>
          {submissions.map(({ id, created_at, json }) => {
            const submitted = new Date(created_at);
            const time = (
              <time dateTime={submitted.toISOString()}>
                {submitted.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" })} UTC
              </time>
            );
            return <li key={id}>
              {json === null ? <a href={`?submission=${id}`}>{time}</a> : time}
              {json !== null && <pre><code>{json}</code></pre>}
            </li>;
          })}
        </ol>
      )}
    </main>
  );
};

export default Dashboard;
