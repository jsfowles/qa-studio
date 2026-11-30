import postgres from "postgres";

let pool: ReturnType<typeof postgres> | undefined;
export const database = () => {
  if (!process.env.DATABASE_URL)
    throw new Error("QA Studio storage unavailable");
  return (pool ??= postgres(process.env.DATABASE_URL, {
    max: 3,
    prepare: false,
  }));
};
