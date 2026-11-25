import { redirect } from "next/navigation";
import { hasSession } from "../auth";

const Dashboard = async () => {
  if (!(await hasSession())) redirect("/sign-in");

  return (
    <main>
      <h1>Hello world</h1>
    </main>
  );
};

export default Dashboard;
