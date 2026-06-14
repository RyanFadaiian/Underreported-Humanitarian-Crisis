const fs = require("node:fs");
const path = require("node:path");

const countriesPath = path.join(__dirname, "..", "data", "countries.json");
const inputPath = path.join(__dirname, "..", "data", "crisis-signals.json");
const outputPath = inputPath;
const rawOutputPath = path.join(__dirname, "..", "data", "reliefweb-report-counts.json");

const appName = process.env.RELIEFWEB_APPNAME;
const windowDays = Number(process.env.CRISIS_WINDOW_DAYS || 90);

if (!appName) {
  console.error("Missing RELIEFWEB_APPNAME. ReliefWeb requires an approved appname for API requests.");
  console.error("PowerShell example: $env:RELIEFWEB_APPNAME='your-approved-appname'; node scripts/fetch-reliefweb-reports.js");
  process.exit(1);
}

function isoDate(daysAgo) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  date.setUTCHours(0, 0, 0, 0);
  return date.toISOString().replace(".000Z", "+00:00");
}

function normalizeName(value) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .toLowerCase();
}

function buildCountryLookup(countries) {
  const lookup = new Map();

  for (const country of countries) {
    lookup.set(normalizeName(country.name), country);
    lookup.set(normalizeName(country.officialName), country);
  }

  const aliases = {
    "bolivia plurinational state of": "BOL",
    "brunei darussalam": "BRN",
    "cabo verde": "CPV",
    "congo": "COG",
    "congo the democratic republic of the": "COD",
    "cote d ivoire": "CIV",
    "democratic people s republic of korea": "PRK",
    "democratic republic of the congo": "COD",
    "iran islamic republic of": "IRN",
    "korea democratic people s republic of": "PRK",
    "korea republic of": "KOR",
    "lao people s democratic republic": "LAO",
    "micronesia federated states of": "FSM",
    "moldova republic of": "MDA",
    "palestine state of": "PSE",
    "republic of korea": "KOR",
    "russian federation": "RUS",
    "syrian arab republic": "SYR",
    "tanzania united republic of": "TZA",
    "turkiye": "TUR",
    "venezuela bolivarian republic of": "VEN",
    "viet nam": "VNM"
  };

  for (const [alias, iso3] of Object.entries(aliases)) {
    const country = countries.find((candidate) => candidate.iso3 === iso3);
    if (country) {
      lookup.set(alias, country);
    }
  }

  return lookup;
}

function getFacetBuckets(response) {
  const facet = response.embedded?.facets?.data?.[0] || response.embedded?.facets?.[0];
  return facet?.data || facet?.values || [];
}

async function main() {
  const countryIndex = JSON.parse(fs.readFileSync(countriesPath, "utf8"));
  const currentSignals = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const lookup = buildCountryLookup(countryIndex.countries);
  const from = isoDate(windowDays);
  const to = isoDate(0).replace("T00:00:00+00:00", "T23:59:59+00:00");

  const response = await fetch(`https://api.reliefweb.int/v2/reports?appname=${encodeURIComponent(appName)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": `${appName} (humanitarian project prototype; contact configured by RELIEFWEB_APPNAME)`
    },
    body: JSON.stringify({
      limit: 0,
      facets: [
        {
          field: "country.name",
          limit: 1000,
          sort: "count:desc"
        }
      ],
      filter: {
        field: "date.created",
        value: {
          from,
          to
        }
      }
    })
  });

  const json = await response.json();

  if (!response.ok) {
    console.error(JSON.stringify(json, null, 2));
    process.exit(1);
  }

  const buckets = getFacetBuckets(json);
  const countsByIso3 = new Map();
  const unmatched = [];

  for (const bucket of buckets) {
    const reliefWebName = bucket.value || bucket.name || bucket.key;
    const count = Number(bucket.count || 0);
    const country = lookup.get(normalizeName(reliefWebName));

    if (!country) {
      unmatched.push({ reliefWebName, count });
      continue;
    }

    countsByIso3.set(country.iso3, {
      iso3: country.iso3,
      name: country.name,
      humanitarianReports: count,
      sourceName: reliefWebName
    });
  }

  const existingByIso3 = new Map(currentSignals.countries.map((country) => [country.iso3, country]));
  const countries = countryIndex.countries
    .map((country) => {
      const existing = existingByIso3.get(country.iso3) || {};
      const reliefWeb = countsByIso3.get(country.iso3);

      if (!reliefWeb && Object.keys(existing).length === 0) {
        return null;
      }

      return {
        iso3: country.iso3,
        name: country.name,
        conflictEvents: existing.conflictEvents ?? null,
        civilianImpact: existing.civilianImpact ?? null,
        humanitarianReports: reliefWeb?.humanitarianReports ?? existing.humanitarianReports ?? null,
        mediaMentions: existing.mediaMentions ?? null,
        sources: [
          ...(existing.sources || []).filter((source) => source.name !== "ReliefWeb"),
          ...(reliefWeb
            ? [
                {
                  name: "ReliefWeb",
                  url: "https://api.reliefweb.int/v2/reports",
                  field: "humanitarianReports",
                  dateFrom: from,
                  dateTo: to,
                  reliefWebCountryName: reliefWeb.sourceName
                }
              ]
            : [])
        ]
      };
    })
    .filter(Boolean);

  const output = {
    generatedAt: new Date().toISOString(),
    generatedFrom: "ReliefWeb reports API country facets",
    windowDays,
    countries
  };

  const rawOutput = {
    generatedAt: output.generatedAt,
    request: {
      endpoint: "https://api.reliefweb.int/v2/reports",
      windowDays,
      from,
      to,
      facet: "country.name"
    },
    matchedCountryCount: countsByIso3.size,
    unmatchedCountryCount: unmatched.length,
    unmatched,
    counts: Array.from(countsByIso3.values()).sort((a, b) => b.humanitarianReports - a.humanitarianReports)
  };

  fs.writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`);
  fs.writeFileSync(rawOutputPath, `${JSON.stringify(rawOutput, null, 2)}\n`);

  console.log(`Updated ${countries.length} countries in ${outputPath}`);
  console.log(`Matched ${countsByIso3.size} ReliefWeb countries; ${unmatched.length} unmatched.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
