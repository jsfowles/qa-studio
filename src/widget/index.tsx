"use client";

import { useEffect } from "react";

export type QAStudioProps = {
  enabled?: boolean;
  studio?: {
    url: string;
    project: string;
    protected?: boolean;
    submitUrl?: string;
    authenticatedSubmitUrl?: string;
  };
  brand?: {
    name?: string;
    logo?: string;
    /** Six-digit hex color. Button text contrast is chosen automatically. */
    accent?: string;
  };
  breakpoints?: {
    id: "mobile" | "tablet" | "desktop";
    label: string;
    min: number;
    max: number | null;
  }[];
};

export function QAStudio({
  enabled = true,
  brand,
  breakpoints,
  studio,
}: QAStudioProps) {
  const opts = JSON.stringify({ brand, breakpoints, studio });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let stop: (() => void) | undefined;
    import("./Widget")
      .then(({ mountWidget }) => {
        if (active) stop = mountWidget(JSON.parse(opts));
      })
      .catch(() => console.warn("QA Studio could not load. Refresh to retry."));
    return () => {
      active = false;
      stop?.();
    };
  }, [enabled, opts]);
  return null;
}
