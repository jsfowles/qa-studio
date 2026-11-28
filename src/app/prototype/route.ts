import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { deployedDemoEnabled } from "../../server/demo-feedback";

export const GET = async () => {
  if (!deployedDemoEnabled()) return new Response(null, { status: 404 });
  const page = await readFile(join(process.cwd(), "prototype", "index.html"), "utf8");
  const html = page.replace(
    '<script type="module" src="/src/widget/standalone.ts"></script>',
    '<script defer src="/qa-studio.js"></script>',
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
};
