# Caraer React module build

Run `build/compile-release.py <input.tgz> <output-directory>` with pinned Node,
pnpm and the runtime repository's frozen dependencies in the module build job.
The job consumes the existing staged CMS source package. Run it in an isolated
container with resource limits, a scratch volume, and registry-only outbound
access. Credentials for artifact uploads, npm publishing and the portal belong
to the caller outside the job.

The build runs no app or dependency lifecycle scripts. Browser npm dependencies
need a frozen pnpm lockfile and are checked against the public npm registry.
The build emits the existing Astro package with additional React entry exports,
a separate browser bundle for each record preview, and a receipt including content
hashes. The platform publishes the outputs as one catalogue release.

Portable Astro supports props, TypeScript frontmatter, nested Astro components,
expressions, HTML, default slots, scoped styles, and React `client:load` islands.
Use the normal `CaraerImage.astro` import for images. The portal resolves bound
record files through ordinary record access and passes the resulting URL. Use
props or a host capability for request data, platform APIs and secret-backed
work. Inline scripts, Astro server APIs and unsupported hydration directives
produce a source diagnostic. Keep styles local to the module.

For a real-package test, set `CARAER_PREVIEW_STUDIO` to the Preview Card Studio
project directory before running `pnpm test:react-build`.

## Staging configuration

1. Build the image with `docker build -f build/Dockerfile .`, publish it to the
   staging image registry, and deploy its digest to
   `/etc/caraer/cms-react-builder-image`. Install `launch-isolated.sh` as the
   backend's trusted launcher. The optional module build network is outbound
   registry-only and has no access to the staging API or metadata services.
2. Deploy the private R2 bucket `caraer-module-artifacts-staging` and
   `cloudflare/wrangler.toml` on a dedicated staging portal hostname.
   Set `PILOT_ORIGIN`, `PORTAL_ORIGIN`, and `API_ORIGIN`. Put `STAGE_SECRET`
   in the Worker secret store. The Worker proxies the staging portal and checks
   exact artifact access before reading the bucket. Use a staging-only test
   account with membership in just the pilot workspace. Add the staging portal
   origin to the backend's `caraer.auth.sessions.allowed-origins` and configure
   that same origin for the staging sign-in callback.
3. Configure the staging backend's `CARAER_CMS_REACT_BUILD_COMMAND`,
   `CARAER_CMS_REACT_ASSET_STAGE_URL`, `CARAER_CMS_REACT_ASSET_STAGE_SECRET`,
   `CARAER_CMS_REACT_PILOT_ORIGIN`, `CARAER_CMS_REACT_PILOT_COMPANY`, and
   `CARAER_CMS_REACT_SESSION_SECRET`. Enable `CARAER_CMS_REACT_REQUIRED=true`
   only in the isolated staging deployment after the build and storage are
   reachable. Keep public delivery disabled for the private pilot.
4. Publish one Preview Card Studio version, verify Flow and its picker, then
   publish a second version. Select the version through
   `PUT /api/v2/webpages/v2/react-module-version/{appUuid}` with
   `{"version":"…"}` as a pilot workspace module administrator. Repeat with
   the first version and read back the unchanged portal build identity.
   A super administrator can revoke a release by posting to
   `/api/v2/webpages/v2/react-module-version/{appUuid}/{version}/revoke`.

## Production Preview Card Studio pilot

Use `cloudflare/wrangler.production.toml` for the private production R2 bucket
and the custom hostname `modules.caraer-edge.com`. Keep the bucket's public
development URL disabled. The beta server and the local Vite proxy send browser
asset requests to separate CDN paths. Each path fixes the expected browser
origin. The asset session cookie is restricted to `/module-assets`. Beta uses a Secure cookie. The HTTP loopback origin uses a separate host-only cookie. The beta
proxy forwards that cookie alone, and the Worker checks the ticket, membership,
installation, selected version and approved artifact at download time.

Use `CARAER_CMS_REACT_PILOT_ORIGINS=https://beta.caraer.com,http://127.0.0.1:5182`
on the API for this pilot. Set `CARAER_CMS_REACT_PILOT_COMPANY` and
`CARAER_CMS_REACT_PILOT_APP` to the verified workspace and installed app.
The publisher uploads to `CARAER_CMS_REACT_ASSET_STAGE_URL` using the Worker
upload secret. The backend's ticket-signing secret is separate from the upload
credential. Configure the isolated builder and verify its offline build before
enabling `CARAER_CMS_REACT_REQUIRED` for the selected app.

The dependency-free pilot can use `build/launch-pilot-systemd.sh` on a Linux
API host that lacks a container runtime. Install the digest-verified toolchain
and its frozen dependencies under root-owned `/opt/caraer/cms-react` with a pinned Node distribution in `node/` before
using this launcher. The systemd job runs as a dynamic user with no API
credentials, no network and an isolated writable output directory. Keep the
registry-enabled container builder for apps with external dependencies.

For each allowed module release, calculate the SHA-256 of the UTF-8 string
`APP_UUID/VERSION/MODULE/ENTRY_SHA256/STYLESHEET_SHA256` using the approved
artifact bytes. If there is no stylesheet, retain the final slash. Configure
the approved digests as a comma-separated `CARAER_CMS_REACT_PILOT_ARTIFACTS`
list. Include both reviewed versions before testing upgrade and rollback.
Each selected version affects the browser pin on the workspace installation.
The portal's source commit and the website's accepted Astro version are
independent of that selection.

Keep the backend's public artifact delivery setting unset during the private
pilot. A request to the CDN's public path still has to pass marketplace access
validation before R2 serves an object.

Public delivery can use a separate Worker custom domain and the same R2 binding
after rollout approval. Configure `PUBLIC_ORIGIN` on that Worker and
`CARAER_CMS_REACT_PUBLIC_ORIGIN` on the API. The existing public app review
approves a specific release receipt, and public delivery requires that receipt
plus an active marketplace listing. A workspace pin remains separate from the
website's accepted Astro package version.

## Upgrading a catalogue

Ordinary app pushes retain the website's Astro sources and exports. Website-only packages
pass through unchanged. In a mixed release the builder compiles all record previews,
including existing Astro previews without an SDK import. Static SDK layouts use the
host renderer. Other SDK previews use the isolated renderer. An incomplete receipt
blocks publication before catalog replacement. Deploy the matching builder and
backend together before enabling a new pilot. Refresh the isolated Button snapshot
with `node build/export-module-ui.mjs <frontend-checkout>` when the design system changes.
