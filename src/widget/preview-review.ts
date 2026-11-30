export const reviewPreview = new URL(
  "https://jakef-cms-grow-130-identity-v2--mangomint-www.netlify.app/solutions/identity-v2/",
);
export const reviewSubmitPage = new URL("https://qa-studio-fawn.vercel.app/submit/grow-130");
export const maxSubmissionBytes = 4_000_000;

export const isReviewPreview = (url: Pick<URL, "origin" | "pathname">) =>
  url.origin === reviewPreview.origin &&
  (url.pathname === reviewPreview.pathname || `${url.pathname}/` === reviewPreview.pathname);

export const reviewMessage = {
  ready: "qa-studio:review-ready",
  draft: "qa-studio:review-draft",
  saved: "qa-studio:review-saved",
} as const;
