import { getAuthConfig } from "../../auth";
import { challengePattern } from "../../../server/widget-access";
import { isProjectPreview } from "../../../server/projects";
import SignIn from "./SignIn";
import styles from "./SignIn.module.scss";

type Params = Promise<Record<string, string | string[] | undefined>>;

const Page = async ({ searchParams }: { searchParams: Params }) => {
  const params = await searchParams;
  const { project, target, challenge } = params;
  const url = typeof target === "string" ? URL.parse(target) : null;
  const config = getAuthConfig("submission");
  const valid = url && url.protocol === "https:" && !url.username && !url.password && typeof project === "string" &&
    isProjectPreview(project, url.origin) && typeof challenge === "string" && challengePattern.test(challenge);
  return <main className={styles.page}><section>
    <h1>Sign in to QA Studio</h1>
    {valid && config ? <SignIn project={project} target={url.href} challenge={challenge}
      redirect={params.flow === "redirect"} clientId={config.clientId} domain={config.domain} />
      : <p>Open QA Studio from the widget on your preview.</p>}
  </section></main>;
};

export default Page;
