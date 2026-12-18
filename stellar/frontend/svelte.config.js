import adapter from "@sveltejs/adapter-static";
export default {
  kit: {
    adapter: adapter({
      pages: "../web-enterprise",
      assets: "../web-enterprise",
      strict: true,
    }),
    paths: { base: "/enterprise" },
    prerender: { crawl: false, entries: ["/"] },
    csp: {
      mode: "hash",
      directives: {
        "default-src": ["self"],
        "script-src": ["self"],
        "style-src": ["self"],
        // Exact SvelteKit 2.70.4 screen-reader announcer style, not arbitrary inline CSS.
        "style-src-attr": [
          "unsafe-hashes",
          "sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo=",
        ],
        "object-src": ["none"],
        "base-uri": ["none"],
        "connect-src": ["self"],
      },
    },
  },
};
