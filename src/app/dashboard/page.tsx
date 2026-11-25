import { redirect } from "next/navigation";
import { hasSession } from "../auth";
import styles from "./Dashboard.module.scss";

const Dashboard = async () => {
  if (!(await hasSession())) redirect("/sign-in");

  return (
    <main className={styles.dashboard}>
      <h1>Hello world</h1>
    </main>
  );
};

export default Dashboard;
