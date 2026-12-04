const iconSize = 64;

const sameOrigin = (href: string) => {
  try {
    const url = new URL(href, location.href);
    return url.origin !== "null" && url.origin === location.origin ? url : null;
  } catch {
    return null;
  }
};

// Icons for one colour scheme would differ between reviewers, so plain icons come first.
// Then SVG, which scales cleanly, then the largest declared size.
const iconRank = ({ link, url }: { link: HTMLLinkElement; url: URL }) =>
  (link.media ? 0 : 1e7) +
  (link.type === "image/svg+xml" || /\.svg$/i.test(url.pathname)
    ? 1e6
    : Math.max(0, ...[...link.sizes].map((size) => (size === "any" ? 1e5 : parseInt(size) || 0))));

const iconPng = async (source: Blob) => {
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const width = image.naturalWidth || iconSize;
    const height = image.naturalHeight || iconSize;
    const scale = iconSize / Math.max(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = iconSize;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, (iconSize - width * scale) / 2, (iconSize - height * scale) / 2, width * scale, height * scale);
    return await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
};

/**
 * The page's own icon as a 64px PNG, with the bytes of the file it came from.
 * Only icons on this page's origin, which the reviewer's browser can fetch past a preview login.
 * Null when none of them loads.
 */
export const siteIcon = async () => {
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel~="icon" i]')]
    .flatMap((link) => {
      const url = sameOrigin(link.getAttribute("href") || "");
      return url ? [{ link, url }] : [];
    })
    .sort((a, b) => iconRank(b) - iconRank(a));
  const urls = new Map(links.map(({ url }) => [url.href, url]));
  const fallback = new URL("/favicon.ico", location.href);
  urls.set(fallback.href, fallback);
  for (const url of urls.values()) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const type = response.headers.get("content-type") || "";
      if (!response.ok || !type.startsWith("image/") || Number(response.headers.get("content-length")) > 1000000) continue;
      const source = await response.blob();
      if (source.size > 1000000) continue;
      const png = await iconPng(source);
      if (png) return { png, source: await source.arrayBuffer() };
    } catch {
      // A missing or undecodable icon falls through to the next one.
    }
  }
  return null;
};
