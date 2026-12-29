# bb for Home Assistant

A build of [bb](https://github.com/get-bb/bb), the agent IDE, that runs **inside a Home
Assistant sidebar panel**. It exists for one consumer: the **Claude Code** add-on in
[s1mptom/hass-addons](https://github.com/s1mptom/hass-addons), whose `ui_mode: bb` opens
bb right in HA instead of a plain terminal.

Upstream bb only works at the root of a domain. Home Assistant serves add-on panels
through ingress under `/api/hassio_ingress/<token>/`, so stock bb loads a blank page there.
This fork carries a small patch series that fixes that. It is not an upstream
contribution and is not affiliated with the bb authors.

## Using it

You do not install anything from here by hand:

1. In Home Assistant add the add-on repository `https://github.com/s1mptom/hass-addons`.
2. Install **Claude Code (Fork)**, set `ui_mode: bb`, start it.
3. Open **Claude Code** in the sidebar — that is bb, running in the add-on with access to
   `/homeassistant`.

The add-on image installs the latest release of this repository at build time.

## What the patches change

Everything except the scrolling fix is opt-in by `BB_TRUST_INGRESS_PATH=1`, and the
updates page by a variable of its own. Without the flags, or without the header, the rest
of the build behaves exactly like upstream.

- **Server:** reads the `X-Ingress-Path` header the HA Supervisor sends (validated:
  plain path segments, no `.`/`..`, at most 1024 characters), injects it as
  `window.__BB_BASE_PATH__` and prefixes the page's root-absolute URLs. Behind ingress
  the origin check accepts the host HA forwards, whatever scheme the proxy reports, and
  still rejects foreign origins.
- **App:** builds every URL from the injected base — API, WebSockets, router, lazy
  chunks, plugin bundles, icons, logos, downloads, and assets of bundled plugins
  (monaco, tasks, docs, inline-vis).
- **HA panel bridge:** speaks HA's app-panel protocol (`home-assistant/properties`,
  `home-assistant/navigate`), so HA's address bar follows bb, a reload returns to the
  same thread, and copied thread links open inside HA.
- **Timeline scrolling** (always on): transparent layers over the thread no longer keep
  Chromium from picking what to scroll. Fixes upstream issue 3979.

- **Updates** (opt-in by `BB_UPDATES_PAGE=<pluginId>/<panelPath>`): bb stops comparing
  itself with `bb-app` on npm, which lacks these patches, and Settings → Updates links to
  that plugin page in place of bb's own row. While the page is there, the Claude Code of
  the server's machine leaves bb's own update lists. The add-on points the variable at its
  Updates page.

## Releases

`.github/workflows/ha-release.yml` runs daily and on demand. It takes the newest stable
upstream tag (`desktop-vX.Y.Z`), applies `patches/`, builds `bb-app`, runs the ingress
smoke test and publishes `vX.Y.Z-ha.N` with `bb-app-X.Y.Z.tgz`. If the patches no longer
apply or the smoke fails, nothing is published.

## Layout

- `patches/` — `git format-patch` series applied with `git am -3`. `BASE` is the upstream
  tag the series was cut from (fetched so the three-way fallback works on newer tags);
  `PATCH_REVISION` is the `N` in release names.
- `scripts/make-patches.sh <tag>` — regenerate `patches/` from the `ha-dev` branch.
- `scripts/build-release.sh <tag> <workdir>` — clean checkout of the tag, patches, build,
  smoke, `npm pack`.
- `smoke/` — ingress emulation (a prefix-stripping proxy that sends the Supervisor's
  headers and records any request escaping the prefix, plus a fake HA panel speaking HA's
  iframe protocol) and a Playwright smoke test.

## Working on the patches

1. Change `ha-dev` (based on the upstream tag, one commit per concern), run the package
   tests, rebuild, run the smoke: `node smoke/ingress-smoke.mjs <bb>/packages/bb-app/dist`.
2. On `ha`: `scripts/make-patches.sh <tag>`; bump `patches/PATCH_REVISION` if the upstream
   version is unchanged (otherwise the release name already exists and nothing ships);
   commit and push.

## License

MIT, like upstream bb.
