# bb — Home Assistant ingress fork

This branch (`ha`, the fork's default branch) holds only the material for a patched
build of [bb](https://github.com/get-bb/bb) that runs inside a Home Assistant add-on's
ingress panel (`/api/hassio_ingress/<token>/`). It is a private build for the
`claudecode` add-on in [s1mptom/hass-addons](https://github.com/s1mptom/hass-addons).

## Layout

- `patches/` — `git format-patch` series applied with `git am -3` on top of an upstream
  stable tag (`desktop-vX.Y.Z`). `patches/PATCH_REVISION` is the `N` in release names.
- `scripts/make-patches.sh <tag>` — regenerate `patches/` from the local `ha-dev` branch.
- `scripts/build-release.sh <tag> <workdir>` — clean checkout + patches + build + smoke + `npm pack`.
- `smoke/` — ingress emulation (prefix-stripping proxy with HA's headers, a fake HA
  app panel speaking HA's iframe protocol) and a Playwright smoke.
- `.github/workflows/ha-release.yml` — daily: newest upstream stable tag → release
  `vX.Y.Z-ha.N` with `bb-app-X.Y.Z.tgz`. A patch that no longer applies fails the job
  and publishes nothing.

## Working on the patch

1. `git switch ha-dev` (based on the upstream tag, one commit per concern).
2. Change code, run the package tests, rebuild, run the smoke.
3. `git switch ha && scripts/make-patches.sh <tag>`, bump `patches/PATCH_REVISION`, commit.

## Behaviour

Opt-in by `BB_TRUST_INGRESS_PATH=1`. With it, the server reads the `X-Ingress-Path`
header HA's Supervisor sends, injects it as `window.__BB_BASE_PATH__` and prefixes the
page's root-absolute URLs; the client derives every app URL from it and follows HA's
app-panel route (`home-assistant/properties` / `home-assistant/navigate`). Without the
flag or the header the build behaves exactly like upstream.

Untouched upstream `desktop-v0.50.1` on a Mac (Node 26): `pnpm install --frozen-lockfile` ~1m47s, `pnpm build` ~45s.
