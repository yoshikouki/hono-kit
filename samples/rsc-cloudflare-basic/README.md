# rsc-cloudflare-basic

Minimal consumer of `@yoshikouki/hono-rsc-renderer` using the official
`@cloudflare/vite-plugin` integration.

The Worker is configured in `cloudflare.config.ts`. The `rsc` environment is the
Worker and owns `ssr` as a child environment. The plugin writes the SSR output
inside the Worker bundle under `.cloudflare/output`, so that directory is a
self-contained deploy bundle. The renderer continues to discover its SSR entry
through `import.meta.viteRsc.import()`.

The same Worker route selects Flight when the request sends `RSC: 1` and
otherwise selects HTML. `Accept` must allow the selected media type. A request
with `Accept: text/x-component` and no `RSC: 1` receives `406 Not Acceptable`.

```sh
bun run dev
bun run build
bun run preview
bun run deploy:dry-run
```

`bun run test` verifies HTML and Flight responses in both dev and preview,
rebuilds the sample, and runs `cf deploy --dry-run` against the output generated
by the Cloudflare Vite plugin. No custom workerd runner or build lock is
required.
