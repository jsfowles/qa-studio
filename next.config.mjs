const denyFraming = { key: "Content-Security-Policy", value: "frame-ancestors 'none'" };

export default {
  headers: async () => [
    { source: "/widget/sign-in", headers: [denyFraming, { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }] },
    { source: "/dashboard/:path*", headers: [denyFraming] },
  ],
};
