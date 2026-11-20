import type { IncomingMessage, ServerResponse } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "../src/server/app.js";

let listener: ReturnType<typeof getRequestListener> | undefined;
export default function handler(req: IncomingMessage, res: ServerResponse) {
  listener ||= getRequestListener(createApp().fetch);
  return listener(req, res);
}
