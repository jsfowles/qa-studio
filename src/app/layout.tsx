import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "QA Studio" };

const RootLayout = ({ children }: { children: ReactNode }) => (
  <html lang="en">
    <body>{children}</body>
  </html>
);

export default RootLayout;
