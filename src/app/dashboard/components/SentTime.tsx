"use client";
import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/** When a round was sent, in the viewer's time zone. The server can't know that zone, so its HTML says UTC. */
export const SentTime = ({ at }: { at: string }) => {
  const local = useSyncExternalStore(subscribe, () => true, () => false);
  return (
    <time dateTime={at}>
      {new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        ...(local ? {} : { timeZone: "UTC", timeZoneName: "short" }),
      }).format(new Date(at))}
    </time>
  );
};
