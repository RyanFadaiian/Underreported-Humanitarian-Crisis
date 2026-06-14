# Underreported Crisis Globe

A humanitarian mapping project that highlights countries where public crisis signals are high while media coverage appears comparatively low.

This first step builds the data foundation. The globe UI can later consume `data/country-scores.json`.

## Data Model

The project now has real all-country coverage from an ISO country-code dataset:

- `data/country-codes.csv`: raw downloaded source data.
- `data/countries.json`: normalized country index with ISO2, ISO3, names, region, subregion, capital, independence status, and Wikidata ID.
- `data/crisis-signals.json`: the real crisis/media input slot.
- `data/reliefweb-report-counts.json`: raw ReliefWeb country-count diagnostics, generated when ReliefWeb is fetched.
- `data/country-scores.json`: generated output for the future globe.

Each country can be scored once it has three sourced public-signal inputs:

- `conflictEvents`: recent violent or conflict-related incidents.
- `humanitarianReports`: recent reports from humanitarian sources.
- `mediaMentions`: recent media attention for the country/crisis topic.

The script normalizes those inputs, calculates a `severityScore`, then compares it against normalized media attention:

```text
underreportedScore = severityScore / mediaAttentionScore
```

Current severity model:

```text
severityScore = conflictEvents * 0.65 + humanitarianReports * 0.35
```

`civilianImpact` is intentionally excluded from the active score until there is a globally consistent source. It may return later as a separate layer rather than a hidden composite.

This is not a claim of objective truth. It is a ranking signal that should always be shown with source notes, dates, and methodology.

Countries without sourced crisis/media inputs stay in the output with `null` scores and `dataStatus: "missing_crisis_signals"`. Countries with only some inputs use `dataStatus: "partial_crisis_signals"`. That keeps the globe complete without inventing data.

## Fetch ReliefWeb

ReliefWeb is the first real source wired into the project. It populates `humanitarianReports` by counting reports tagged to each country over the configured time window.

ReliefWeb requires an approved app name:

```bash
RELIEFWEB_APPNAME=your-approved-appname node scripts/fetch-reliefweb-reports.js
```

PowerShell:

```powershell
$env:RELIEFWEB_APPNAME = "your-approved-appname"
node scripts/fetch-reliefweb-reports.js
```

Optional:

```bash
CRISIS_WINDOW_DAYS=30 RELIEFWEB_APPNAME=your-approved-appname node scripts/fetch-reliefweb-reports.js
```

## Fetch GDELT Media Mentions

GDELT is used as the first media-attention source. The fetcher counts crisis-related article volume for countries over the configured time window and writes `mediaMentions` into `data/crisis-signals.json`.

GDELT rate-limits requests, so the script waits between countries. By default it fetches the first 25 independent countries as a safe smoke test.

```bash
node scripts/fetch-gdelt-media.js
```

PowerShell examples:

```powershell
$env:GDELT_COUNTRY_LIMIT = "50"
$env:CRISIS_WINDOW_DAYS = "30"
node scripts/fetch-gdelt-media.js
```

Fetch a targeted set of countries:

```powershell
$env:GDELT_COUNTRIES = "SDN,COD,HTI,UKR,YEM,MMR"
$env:GDELT_DELAY_MS = "8000"
node scripts/fetch-gdelt-media.js
```

The GDELT fetcher includes country-name aliases for places where generic country labels can produce noisy queries, such as `COD -> Democratic Republic of the Congo`, `IRN -> Iran`, and `PSE -> Palestine`.

## Fetch ACLED Conflict Events

ACLED provides the conflict event signal. The script uses myACLED OAuth credentials from environment variables, requests recent conflict-relevant events, and writes `conflictEvents` into `data/crisis-signals.json`.

The ACLED fetcher first looks back across recent available rows, detects the latest event date returned by ACLED for each country, then counts backward from that date. This avoids anchoring the event window to today's date when ACLED's accessible dataset is lagged.

PowerShell:

```powershell
$env:ACLED_USERNAME = "your-myacled-email"
$env:ACLED_PASSWORD = "your-myacled-password"
node scripts/fetch-acled-conflict.js
node scripts/score-countries.js
node scripts/validate-data.js
```

By default it targets a small crisis-country set. To override:

```powershell
$env:ACLED_COUNTRIES = "SDN,COD,HTI,UKR,YEM,MMR"
$env:ACLED_WINDOW_DAYS = "365"
node scripts/fetch-acled-conflict.js
```

The globe inspector shows a collapsible conflict-events list when ACLED event details are available for the selected country.

For a full-country run, expect it to take a while:

```powershell
$env:GDELT_COUNTRY_LIMIT = "195"
$env:GDELT_DELAY_MS = "5500"
node scripts/fetch-gdelt-media.js
```

## Run

```bash
node scripts/build-data.js
```

Validate generated data:

```bash
node scripts/validate-data.js
```

Or run the two steps separately:

```bash
node scripts/build-country-index.js
node scripts/score-countries.js
```

Output:

```text
data/countries.json
data/country-scores.json
```

## View Globe

```bash
node scripts/serve.js
```

Open:

```text
http://localhost:4173
```

The `Live` mode reads `data/country-scores.json`. The `Sample` mode uses `data/crisis-signals.sample.json` so the interaction and color scale can be designed before live crisis/media sources are fully connected.

The globe is rendered with a local D3 bundle (`vendor/d3.min.js`) using `geoOrthographic`, so spherical clipping and country picking are handled by a tested geospatial library instead of custom projection math.

## Next Step

Connect one conflict source and one media-attention source, then use the completed `data/country-scores.json` in the globe view.
