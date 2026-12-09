# SHK-1872: Browser integration versions and Firecrawl v0/v1 shutdown

Working notes for [SHK-1872](https://linear.app/botpress/issue/SHK-1872). They record what we checked, what we found and what is still open, so someone else can pick up the work.

Last updated: 2026-12-09

## Context

Firecrawl turns off its v0 and v1 APIs on **2026-12-10 at 15:00 UTC**. After that those endpoints return HTTP 410.

Browser 0.8.x already uses Firecrawl v2. Older versions call v0 or v1 with hardcoded URLs, and many bots are still pinned to them. Those bots will stop scraping unless we redeploy those versions in place, under the same version number.

The ticket proposes patching each old version's Firecrawl calls to v2. We considered a different approach: redeploy every old version with the **same 0.8.8 bundle**, so every bot runs the latest code. That is only safe if 0.8.8 makes no breaking change for bots pinned to older versions. Integration versions never followed semver, so the version numbers do not tell us.

## Status

- [x] List the deployed versions and their metadata (Sauron)
- [x] Map each deployed version to a commit
- [x] Review behavior changes between versions (source diff)
- [x] Review input and output schema changes (source only)
- [ ] Compare the JSON schemas the API actually serves (blocked, see [Open questions](#open-questions))
- [x] Decide the approach: **single bundle**. The team accepts the breaking changes listed below. See [Decision and deploy plan](#decision-and-deploy-plan).
- [x] Write the redeploy script (`SHK-1872-redeploy-versions.sh`)
- [ ] Run the script with `--dry-run` against staging and prod
- [ ] Deploy to staging and verify one v0 and one v1 version
- [ ] Deploy to prod, starting with the versions that get the most traffic
- [ ] Confirm the v0/v1 request counts drop to zero on Firecrawl's dashboard for our team

## Deployed versions

Integration ID: `int_01J2A33DQRKVCBZHW6A4JYZKPJ`. Source: Sauron `get_integration_versions`, read on 2026-12-09. Installs is `consumersCount`.

0.0.4 and 0.4.0 were never deployed to prod.

| Version | Integration version ID | Created | Updated | Installs | Firecrawl | Commit used for review |
| --- | --- | --- | --- | --- | --- | --- |
| 0.0.1 | `intver_01J2A33DRJT2RZD8WW1SAAV4YP` | 2024-07-08 | 2024-09-13 | 68,428 | v0 scrape | `5dbcc4dc6` |
| 0.0.2 | `intver_01JA90K0W1M8N5WKGTFRHM4VTV` | 2024-10-15 | same | 1,684 | v0 scrape | `1f193a65a` |
| 0.0.3 | `intver_01JADPN2CZPAGYZXA0P84FCESH` | 2024-10-17 | 2024-10-24 | 13,530 | v0 scrape | `b1f0be1f1` ⚠️ |
| 0.1.0 | `intver_01JBMKEHAG5AHGD55N68ZV3YC2` | 2024-11-01 | same | 10,551 | v0 scrape | `80365eb44` |
| 0.1.1 | `intver_01JCKSQ4MCZHBR88JXSD8QD16V` | 2024-11-13 | same | 24,496 | v0 scrape | `23648a639` |
| 0.2.1 | `intver_01JERTZE1D9PT7T765H3GNEP81` | 2024-12-10 | same | 1,744 | v0 scrape | `1e593e1a6` |
| 0.2.2 | `intver_01JEXQV75GCWPF6JA72GTKWA3R` | 2024-12-12 | 2025-01-27 | 43,613 | v0 scrape | `0af7b9251` ⚠️ |
| 0.3.0 | `intver_01JJYH09SZ600VPBCR3JJEZ1BE` | 2025-01-31 | 2025-03-10 | 30,510 | v0 scrape | `e238c25db` |
| 0.4.1 | `intver_01JPDJMW9TFDEVHH5JFD1K5792` | 2025-03-15 | same | 48,371 | v1 scrape | `3c751770d` |
| 0.4.2 | `intver_01JSCCBZGK79MXK2FSHKHTRKFD` | 2025-04-21 | 2025-05-06 | 72,386 | v1 scrape | `4e0267cd1` ⚠️ |
| 0.5.0 | `intver_01JY1Q4QGGXR2DJHRFN9X02N18` | 2025-06-18 | same | 9,721 | v1 scrape + map | `b7db47180` |
| 0.5.1 | `intver_01JYPDTCCWB71HKC8FQ1W5CQ5G` | 2025-06-26 | same | 6,567 | v1 scrape + map | `55ffae4d7` |
| 0.6.0 | `intver_01JZ6AFNFZEZ6A21DKNZ5ZG1W8` | 2025-07-02 | same | 106 | v1 scrape + map | `af4f41fe7` |
| 0.7.0 | `intver_01JZ6J0NKYBXC0V6K5DBDZKKDK` | 2025-07-02 | 2025-09-04 | 114,562 | v1 scrape + map | `8f5be8c2d` ⚠️ |
| 0.8.0 | `intver_01K6Y3NHQ58YX763EDK8N59XTV` | 2025-10-07 | same | 39,753 | v2 (SDK) | `109153c62` |
| 0.8.1 | `intver_01K9TCHDYJWRC2JZW4QB2YDQ0J` | 2025-11-11 | 2025-11-28 | 30,627 | v2 (SDK) | `36673c1d2` |
| 0.8.2 | `intver_01KBZ749AF211G3QDHJZ58X4BK` | 2025-12-08 | 2025-12-16 | 9,370 | v2 (SDK) | `6be90bf4b` |
| 0.8.3 | `intver_01KCPVZG26185R8HFXCMEWBQZR` | 2025-12-17 | 2025-12-30 | 61,104 | v2 (SDK) | `3e93648d9` |
| 0.8.4 | `intver_01KJG7KJMJHSEMD92SJ67X4Y2G` | 2026-02-27 | same | 17,292 | v2 (SDK) | `c0b6972d2` |
| 0.8.5 | `intver_01KM0N9D9NZD333BSMZQ6SPS5J` | 2026-03-18 | same | 10,626 | v2 (SDK) | `adb859444` |
| 0.8.6 | `intver_01KMZADDBFKFVM2RSWTCMJD5BN` | 2026-03-30 | same | 8,231 | v2 (SDK) | `624c068e7` |
| 0.8.7 | `intver_01KNSDH4GZ3WZVSCF0BWTHG90V` | 2026-04-09 | 2026-04-09 (+2h) | 5,456 | v2 (SDK) | `45c0899e1` |
| 0.8.8 | `intver_01KPBEHKBJD4MZ0ZDWEBMHX74D` | 2026-04-16 | same | 270,093 | v2 (SDK) | `a946a5cce` |

### How we mapped versions to commits

For each version we took the newest commit on `master` where `integrations/browser/integration.definition.ts` still declares that version. Before 0.0.2 the integration lived in `integrations/webbrowser/`. We then checked that commit against the version's `updatedAt`. An `updatedAt` later than `createdAt` means the version record changed. That may have been a code redeploy or only a metadata change.

⚠️ For these versions, the deployed code may not match the commit in the table:

- **0.0.3** was updated on 2024-10-24 at 14:30 UTC. That is before `1756c4c2c` ("allow for actions to set metadata") merged on master at 18:53 UTC the same day. It may have been deployed from that PR's branch.
- **0.2.2** was updated on 2025-01-27. That is two days before `18c5b2015` and `47852ac10` ("bill for browsing") landed on master. If it was deployed from that branch, 0.2.2 already charges for `browsePages`.
- **0.4.2** and **0.7.0** were updated at times when no browser source commit landed. This was probably a rebuild for dependency changes (SDK, axios).

Getting the deployed bundle from the API would settle these four.

To recreate the snapshots locally without touching a worktree:

```sh
git archive <commit> integrations/browser | tar -x -C <dir>/<version> --strip-components=2
# 0.0.1 at 5dbcc4dc6 is already under integrations/browser; earlier commits use integrations/webbrowser
```

To diff two versions:

```sh
git diff <commitA> <commitB> -- integrations/browser/src integrations/browser/integration.definition.ts
```

## Key fact: the backend applies the deployed definition

Integration actions are called through skynet's bridge, in `callIntegrationAction`. Source: `skynet` repo, `origin/master`, `packages/bridge/src/operations/callAction.ts`.

- **Input defaults.** The backend validates action input against the **deployed** input JSON schema with Ajv, using `useDefaults: true` and `removeAdditional: true` (`packages/bridge/src/helpers/json-schema.ts`). Missing fields get the defaults of whichever definition is deployed under that version. The integration SDK does not parse input itself (`packages/sdk/src/integration/server/index.ts`, `onActionTriggered`). So for calls that go through the API, the backend's defaults are the ones that apply.
- **Billing.** An action is charged only if the deployed definition has `billable: true`. If the handler reports a cost through `metadata.setCost` on an action that is not billable, the backend logs a warning and charges nothing.
- **Caching.** If the deployed definition has `cacheable: true`, the output is cached for 12 hours (`ACTION_CACHE_TTL_SECONDS` in `packages/bridge/src/services/action.ts`). The cache key is the bot, the action type, the input and the integration instance. A cache hit returns before the integration is called and before billing.

Consequence: deploying the 0.8.8 **definition** under an old version number changes that version's defaults, billing and caching. Deploying 0.8.8 **code** with the version's own old definition does not.

## Findings: breaking behavior changes

Each item below changes what a bot pinned to an old version gets back if we redeploy that version with the 0.8.8 definition and code.

### 1. `captureScreenshot`: viewport dimensions change

**Affects:** 0.0.1 – 0.5.1.

- **Before:** the parameters were hardcoded to `width=1920&height=1080&full_page=true`.
- **0.8.8:** `width: input.width || 1080`, `height: input.height || 1920`, `full_page: input.fullPage ? 'true' : 'false'`.

An old bot sends only `{ url }`.

- **With the 0.8.8 definition deployed:** the backend fills in `width: 1080`, `height: 1920` and `fullPage: true`. Screenshots stay full-page, but the viewport becomes 1080 wide instead of 1920. Responsive pages may render in a different layout.
- **With 0.8.8 code and the version's own old definition:** the old schema has no defaults for these fields, so the handler gets `undefined`. Screenshots become 1080×1920 and **not** full-page (`full_page=false`).

Either way the screenshot changes. To keep the old output, the handler needs per-version defaults of 1920×1080 and full-page.

### 2. Billing starts for versions that were free

**Affects:**
- `browsePages`: 0.0.1 – 0.2.x (see the 0.2.2 caveat above)
- `captureScreenshot`: 0.0.1 – 0.2.2
- `webSearch`: 0.0.1 – 0.4.1

When each action started charging:
- `browsePages`: `billable: true` and `setCost` since 0.3.0 (`dbcf79301`)
- `captureScreenshot`: since 0.3.0 (`e238c25db`)
- `webSearch`: `billable: true` since 0.4.2 (`4e0267cd1`)

0.8.8 charges $0.0015 per page and per screenshot. Redeploying the 0.8.8 **definition** would start charging bots that were never charged before.

Verified in skynet: whether an action is charged depends only on the deployed definition's `billable` flag (see [Key fact](#key-fact-the-backend-applies-the-deployed-definition)). Deploying 0.8.8 code with each version's own old definition charges nothing. The backend only logs `returned a cost of $… but is not billable` warnings.

### 3. `browsePages` returns only the main content

**Affects:** 0.0.1 – 0.2.1.

These versions called `/v0/scrape` without `pageOptions.onlyMainContent`, which defaults to `false` in v0, so they returned the full page. 0.8.8 sends `onlyMainContent: true`.

0.2.1 meant to turn this on, but put it in axios's `config.data`. `axios.post(url, body, config)` sends `body` and ignores `config.data`, so 0.2.1 still scraped the full page. 0.2.2 (`0af7b9251`) fixed it by moving the option into `pageOptions`. This comes from how axios merges config; we have not checked the requests these versions actually sent.

Effect: bots on these versions would get less text per page, for example in KB indexing.

## Findings: changes we can probably accept

- **Platform caching for 0.0.1 – 0.0.3** (about 84K installs). `cacheable: true` was added to `captureScreenshot`, `browsePages` and `webSearch` in 0.1.0 (`9e7c1710c`). With the 0.8.8 definition, these bots would get the backend's 12-hour action cache. The output shape stays the same, but repeating the same input within 12 hours returns the cached output, and the cache hit is not charged. This only matters for a bot that expects fresh data within 12 hours, such as one polling a page or searching news. Every version from 0.1.0 on already behaves this way. This was finding 4 until 2026-12-09.
- **New `waitFor` wait for 0.0.1 – 0.2.2.** With the 0.8.8 definition, the backend fills in `waitFor: 350` (and `timeout: 30000`), so each scrape waits an extra 350 ms.
- **Firecrawl cache.** Before 0.6.0, every scrape was fresh. From 0.6.0, the code hardcodes `maxAge: 60 * 60 * 24 * 7`, meant as one week. Firecrawl reads `maxAge` in milliseconds, so it is about 10 minutes (SHK-1360). 0.8.8 also ignores `input.maxAge`, even though the schema declares it.
- **Larger output.** 0.8.0 added `raw` (the full raw HTML) to every page result. 0.4.x added `favicon`, `title` and `description`. Older consumers ignore the extra fields, but responses get much bigger. A 30-line sample of 0.8.8 error and warning logs from the last 24 hours (2026-12-09) showed no size-related failures, only Firecrawl's own errors (timeouts, unsupported sites, DNS).
- **Slower screenshots.** Since 0.6.0, every screenshot also sends `extract_html=true`, `lazy_load=true` and `delay=500`, and returns `htmlUrl`.
- **`discoverUrls` on 0.5.0 – 0.7.0.** v1 `/map` becomes v2 `map` with `sitemap: 'include'`. The output shape is the same, but the URLs found may differ.
- **New actions.** Old versions would also get `discoverUrls` (from 0.5.0) and `getWebsiteLogo` (from 0.7.0). This only adds actions.
- **New outbound data.** Since 0.8.2, events that include scraped URLs and domains go to PostHog. Since 0.8.7, target sites receive an `X-Botpress-Crawler: botpress` header.
- **Errors.** Every version drops pages that fail to scrape, via `Promise.allSettled`. The calling bot sees no difference.
- **`webSearch` client access.** 0.0.1 – 0.0.2 read `(client as any).client.config`, 0.0.3 – 0.5.x read `_client.config`, and 0.6.0+ read `client._inner.config`. The 0.8.8 version works. We have not checked whether the old ones still work today.

## Findings: input and output schemas

We reviewed only the TypeScript source, not the JSON schemas deployed for each version.

- **Inputs:** every field added since 0.0.1 is optional or has a default. No field was removed and no validation got stricter. The `webSearch` input has not changed since 0.0.1.
- **Outputs:** fields were only added (`raw`, `favicon`, `title`, `description`, `htmlUrl`). None were removed or retyped.
- **Gap:** 0.8.1 (`ee7ed0385`) removed `__advanced.useLegacyZuiTransformer`. That changes how the zod schemas are turned into the JSON schemas stored on the integration version. Only the served JSON schemas can confirm that schemas match between versions.

## Impact on the ticket's verification step

The ticket says to search logs for `Browsing http` and check that `size` is non-zero. That line exists only in 0.5.1 – 0.7.0. Older versions log `Browsing <url> took <ms>ms` with no `size`, and 0.8.0+ logs `Firecrawl API call took <ms>ms for url: <url>` at **debug** level plus `Browsing <n> urls took <ms>ms`. Any version that runs 0.8.x code needs a different log search.

## Open questions

1. **Deployed JSON schemas.** Sauron does not return integration definitions. The public endpoint (`GET /v1/admin/hub/integrations/browser/<version>`) needs authentication: it returns 401 without a token.
2. ~~**Input defaults.**~~ Answered: the backend fills them in from the deployed schema. See [Key fact](#key-fact-the-backend-applies-the-deployed-definition).
3. ~~**Billing.**~~ Answered: the deployed definition's `billable` flag decides. See [Key fact](#key-fact-the-backend-applies-the-deployed-definition).
4. **Deployed code.** Do the deployed bundles of 0.0.3, 0.2.2, 0.4.2 and 0.7.0 match the commits in the table?
5. **v0 content format.** v0 `/scrape` returned `data.content`; v1 and v2 return `markdown`. We have not verified that v0 `content` was already markdown.
6. **Overwriting a version.** The CLI allows overwriting a public version only from the Botpress workspace (`packages/cli/src/command-implementations/deploy-command.ts`). Does the API accept a changed definition, such as new actions or different `billable` flags, under an existing version number?

## Decision and deploy plan

**Decision (2026-12-09):** redeploy every old version with the current master definition and code. Only the version number changes. The team accepts the breaking changes listed in this document.

**Script:** `integrations/browser/SHK-1872-redeploy-versions.sh`. Usage, required variables and options are documented at the top of the script. For each version it:

1. Sets `INTEGRATION_VERSION` in `integration.definition.ts`. The file is restored when the script exits.
2. Builds and runs `bp deploy --dryRun`.
3. Aborts if the dry run would **create** the version instead of updating it. This guards against creating versions that never existed (0.0.4, 0.4.0) or are missing on staging.
4. Unless `--dry-run` is passed, deploys the same bundle with `--noBuild`.

By default, versions are deployed in the ticket's traffic order: the v0/v1 versions first, then 0.8.0 – 0.8.7. 0.8.8 is not touched.

Things the script handles, and why:

- **`--visibility public`.** `bp deploy` defaults to `private`. CI's `.github/scripts/deploy-integrations.sh` passes `public` too.
- **All four secrets passed explicitly.** Old versions lack `POSTHOG_KEY` (≤ 0.8.1) and `LOGO_API_KEY` (≤ 0.6.0). With `-y`, the CLI fails on any required secret that the version does not already store (`promptSecrets` in `packages/cli/src/command-implementations/project-command.ts`). Passing a value also replaces what each old version stores, for example its Firecrawl key.
- **Botpress workspace.** Only the Botpress workspace can overwrite a public version. Use the cloud-ops workspace profile.
- **Breaking-change detection.** The API may reject an update with `BreakingChanges`. Set `BYPASS_BREAKING=1` to pass the CLI's hidden `--bypassBreakingChangeDetection` flag. Run the dry run first to see whether it is needed.

**Cannot be undone.** An update replaces the version's bundle and definition. Rolling back means rebuilding the old commit for that version, which needs the old toolchain. Run a full real deploy on staging before prod.

**Prerequisite:** build the workspace packages the integration depends on with `pnpm install && pnpm -F '@botpresshub/browser^...' build`. `bp` runs from `packages/cli/dist`, and `@botpress/sdk` and `@botpress/client` are used from their `dist/` output. You don't need to build the integration itself: during the dry run, `bp deploy` builds it once per version, and the deploy step reuses that build.

Suggested order:

1. Staging, dry run: `BP_PROFILE=staging_bpteam … --dry-run`
2. Staging, real run. Then call `browsePages`, `discoverUrls` and `captureScreenshot` from a bot pinned to 0.2.2 and from one pinned to 0.7.0.
3. Prod, dry run, then the real run.
4. Check the logs of each version for `Browsing <n> urls took` lines and for no new `There was an error while calling Firecrawl API` errors. Then check that Firecrawl's v0/v1 request counts drop to zero.

## Alternative considered: patch the deployed bundles in place

Instead of rebuilding, download each old version's deployed bundle, edit only its Firecrawl calls, and upload it back without touching the definition.

**What is verified:**

- **Code can be updated alone.** `updateIntegration` takes an optional `code` field (`packages/client/src/gen/public/operations/updateIntegration.ts`). In skynet (`origin/master`), `packages/cdm-backend/src/cloud-manager/operations/integrations/update-integration.ts` updates the version's sandbox only when `code` is present.
- **Bundles are minified.** The CLI has minified bundles by default since `d8d6bb4b5` (2024-08-23). Minification keeps string literals and object property names, so URLs and request keys can still be found.
- **The public API does not return code.** A version's code lives in its sandbox (AWS Lambda), or in the S3 code bucket when that storage toggle is on (`packages/cdm-backend/src/sandbox/`).

**What it would take:**

1. **Get each bundle.** This needs AWS access to prod, for example `aws lambda get-function` on the version's sandbox function. We have not checked whether the Lambda zip contains the bundle exactly as it was uploaded or wrapped in the sandbox runtime.
2. **Patch the bundle.**
   - v1 scrape (0.4.1 – 0.7.0): replace the URL string.
   - v1 map (0.5.0 – 0.7.0): replace the URL, swap `ignoreSitemap`/`sitemapOnly` for `sitemap:"include"`, and map `links` to their `url`.
   - v0 scrape (0.0.1 – 0.3.0): restructure the request body and read `markdown` instead of `content`. The minified code differs per version, so these edits are done by hand.
3. **Upload the code alone** with `@botpress/client`, from the Botpress workspace. The CLI always sends the definition with the code, so it can't do this.
4. **Test the prod bundles on staging.** Staging versions were built separately, so their bundles may differ: upload each patched prod bundle to the same version number on staging and test it there.

**Pros:**

- Only the Firecrawl calls change. Findings 1 to 3 don't apply, nor do the caching and secret changes.
- It patches exactly what is deployed, so the commit-mapping doubts above don't matter.
- Rollback is easy: re-upload the original bundle.

**Cons:**

- It depends on prod AWS access.
- It takes 14 hand edits, 8 of which restructure the v0 calls.
- Deployed code no longer matches any commit, so the original bundles and the diffs need to be kept.
- Old versions keep their old code. This does not meet the goal of putting every bot on the latest code.

## Previous recommendation (superseded by the decision above)

Do not redeploy the 0.8.8 definition and bundle under the old version numbers as they are. Findings 1 to 3 change results and billing for bots pinned to those versions.

Given the 2026-12-10 deadline, the safer path is the ticket's plan:

1. For each old version, take its own `src/` and `integration.definition.ts`.
2. Change only the Firecrawl calls to v2. The changes are listed in the ticket.
3. Build with the current toolchain.

Moving every version to one codebase can be a separate follow-up. It would use one source with a few per-version settings:

- Deploy each version's own definition, which keeps its `billable` and `cacheable` flags and its action list.
- For 0.0.1 – 0.5.1, take full-page 1920×1080 screenshots when the fields are omitted.
- For 0.0.1 – 0.2.1, send `onlyMainContent: false`.
- Set the version string per build. `INTEGRATION_VERSION` feeds PostHog tracking.

## Log

- **2026-12-09:** Listed deployed versions through Sauron. Mapped versions to commits. Reviewed source diffs for every pair of consecutive deployed versions, 0.0.1 → 0.8.8. Recorded the findings above. A read-only API call for the deployed definitions, using a personal CLI token, was blocked by the agent's permission settings and has not been retried.
- **2026-12-09:** Read skynet's `callIntegrationAction` (`origin/master`). The backend applies input defaults from the deployed schema, bills based on the definition's `billable` flag, and caches `cacheable` actions for 12 hours. Changes: former finding 4 (platform caching) moved to "probably acceptable", finding 1 now covers only viewport dimensions, and open questions 2 and 3 are answered.
- **2026-12-09:** Decided on the single-bundle approach; the team accepts the breaking changes. Wrote `SHK-1872-redeploy-versions.sh`, based on the CLI deploy command and CI's `deploy-integrations.sh` on `origin/master`. The script has only been syntax-checked (`bash -n`) and its version substitution tested; it has not been run against any environment yet.
- **2026-12-09:** Evaluated patching the deployed minified bundles in place. A code-only update is supported by the API. Getting the bundles needs prod AWS access, which has not been tried. See [Alternative considered](#alternative-considered-patch-the-deployed-bundles-in-place).
