const fs = require("node:fs");
const path = require("node:path");

const countriesPath = path.join(__dirname, "..", "data", "countries.json");
const inputPath = path.join(__dirname, "..", "data", "crisis-signals.json");
const rawOutputPath = path.join(__dirname, "..", "data", "gdelt-media-counts.json");

const windowDays = Number(process.env.CRISIS_WINDOW_DAYS || 30);
const countryLimit = Number(process.env.GDELT_COUNTRY_LIMIT || 25);
const delayMs = Number(process.env.GDELT_DELAY_MS || 5500);
const retryCount = Number(process.env.GDELT_RETRY_COUNT || 2);
const retryDelayMs = Number(process.env.GDELT_RETRY_DELAY_MS || 15000);
const selectedIso3 = new Set(
  (process.env.GDELT_COUNTRIES || "")
    .split(",")
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean)
);

const crisisTerms = [
  "conflict",
  "war",
  "crisis",
  "violence",
  "humanitarian",
  "displacement",
  "famine",
  "refugees"
];

const gdeltCountryAliases = {
  AFG: "Afghanistan",
  BOL: "Bolivia",
  BRN: "Brunei",
  COD: "Democratic Republic of the Congo",
  COG: "Republic of the Congo",
  CIV: "Cote d'Ivoire",
  CZE: "Czechia",
  IRN: "Iran",
  KOR: "South Korea",
  LAO: "Laos",
  MDA: "Moldova",
  MMR: "Myanmar",
  PRK: "North Korea",
  PSE: "Palestine",
  RUS: "Russia",
  SDN: "Sudan",
  SWZ: "Eswatini",
  SYR: "Syria",
  TZA: "Tanzania",
  TUR: "Turkey",
  UKR: "Ukraine",
  VEN: "Venezuela",
  VNM: "Vietnam",
  YEM: "Yemen"
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function compactIsoDate(date) {
  return date.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
}

function dateDaysAgo(daysAgo, endOfDay = false) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  date.setUTCHours(endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, 0);
  return date;
}

function countryQueryName(country) {
  if (gdeltCountryAliases[country.iso3]) {
    return gdeltCountryAliases[country.iso3];
  }

  return country.name.includes(",") ? country.officialName || country.name : country.name;
}

function buildQuery(country) {
  const countryName = countryQueryName(country).replace(/"/g, "");
  return `"${countryName}" (${crisisTerms.join(" OR ")})`;
}

function getTimelineRows(json) {
  return json.timeline?.[0]?.data || json.timeline || [];
}

function rowCount(row) {
  return Number(row.value || row.count || row.norm || 0);
}

function mergeMediaCounts(currentSignals, countryIndex, countsByIso3) {
  const existingByIso3 = new Map(currentSignals.countries.map((country) => [country.iso3, country]));
  const countries = countryIndex.countries
    .map((country) => {
      const existing = existingByIso3.get(country.iso3) || {};
      const gdelt = countsByIso3.get(country.iso3);

      if (!gdelt && Object.keys(existing).length === 0) {
        return null;
      }

      return {
        iso3: country.iso3,
        name: country.name,
        conflictEvents: existing.conflictEvents ?? null,
        humanitarianReports: existing.humanitarianReports ?? null,
        mediaMentions: gdelt?.mediaMentions ?? existing.mediaMentions ?? null,
        sources: [
          ...(existing.sources || []).filter((source) => !gdelt || source.name !== "GDELT"),
          ...(gdelt
            ? [
                {
                  name: "GDELT",
                  url: "https://api.gdeltproject.org/api/v2/doc/doc",
                  field: "mediaMentions",
                  dateFrom: gdelt.dateFrom,
                  dateTo: gdelt.dateTo,
                  query: gdelt.query
                }
              ]
            : [])
        ]
      };
    })
    .filter(Boolean);

  return {
    generatedAt: new Date().toISOString(),
    generatedFrom: "GDELT DOC 2.0 TimelineVolRaw crisis-related country queries",
    windowDays,
    countries
  };
}

function writeOutputs(countryIndex, currentSignals, counts, errors) {
  const countsByIso3 = new Map(counts.map((country) => [country.iso3, country]));
  const output = mergeMediaCounts(currentSignals, countryIndex, countsByIso3);
  const diagnostics = {
    generatedAt: output.generatedAt,
    source: "GDELT DOC 2.0",
    windowDays,
    countryLimit,
    delayMs,
    retryCount,
    retryDelayMs,
    selectedCountries: Array.from(selectedIso3),
    matchedCountryCount: counts.length,
    errorCount: errors.length,
    errors,
    counts: [...counts].sort((a, b) => b.mediaMentions - a.mediaMentions)
  };

  fs.writeFileSync(inputPath, `${JSON.stringify(output, null, 2)}\n`);
  fs.writeFileSync(rawOutputPath, `${JSON.stringify(diagnostics, null, 2)}\n`);

  return output;
}

async function fetchCountryCount(country, from, to) {
  const query = buildQuery(country);
  const url = new URL("https://api.gdeltproject.org/api/v2/doc/doc");
  url.searchParams.set("query", query);
  url.searchParams.set("mode", "TimelineVolRaw");
  url.searchParams.set("format", "json");
  url.searchParams.set("STARTDATETIME", compactIsoDate(from));
  url.searchParams.set("ENDDATETIME", compactIsoDate(to));

  let response;
  let text;

  for (let attempt = 0; attempt <= retryCount; attempt += 1) {
    response = await fetch(url);
    text = await response.text();

    const wasRateLimited = response.status === 429 || text.includes("Please limit requests");
    if (!wasRateLimited || attempt === retryCount) {
      break;
    }

    await sleep(retryDelayMs * (attempt + 1));
  }

  if (!response.ok) {
    throw new Error(`GDELT ${response.status} for ${country.iso3}: ${text.slice(0, 240)}`);
  }

  if (!text.trim().startsWith("{")) {
    throw new Error(`GDELT non-JSON response for ${country.iso3}: ${text.slice(0, 240)}`);
  }

  const json = JSON.parse(text);
  const mediaMentions = getTimelineRows(json).reduce((sum, row) => sum + rowCount(row), 0);

  return {
    iso3: country.iso3,
    name: country.name,
    mediaMentions: Math.round(mediaMentions),
    query,
    dateFrom: from.toISOString(),
    dateTo: to.toISOString()
  };
}

async function main() {
  const countryIndex = JSON.parse(fs.readFileSync(countriesPath, "utf8"));
  const currentSignals = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const from = dateDaysAgo(windowDays);
  const to = dateDaysAgo(0, true);
  const targetCountries = countryIndex.countries
    .filter((country) => (selectedIso3.size > 0 ? selectedIso3.has(country.iso3) : country.isIndependent))
    .slice(0, countryLimit);

  const counts = [];
  const errors = [];

  console.log(`Fetching GDELT media counts for ${targetCountries.length} countries.`);
  console.log(`GDELT rate limit is respected with ${delayMs}ms between requests.`);
  console.log(`Retries: ${retryCount} with ${retryDelayMs}ms base backoff.`);

  for (const [index, country] of targetCountries.entries()) {
    try {
      const count = await fetchCountryCount(country, from, to);
      counts.push(count);
      console.log(`${index + 1}/${targetCountries.length} ${country.iso3} ${count.mediaMentions}`);
    } catch (error) {
      errors.push({ iso3: country.iso3, name: country.name, message: error.message });
      console.error(`${index + 1}/${targetCountries.length} ${country.iso3} failed: ${error.message}`);
    }

    writeOutputs(countryIndex, currentSignals, counts, errors);

    if (index < targetCountries.length - 1) {
      await sleep(delayMs);
    }
  }

  const output = writeOutputs(countryIndex, currentSignals, counts, errors);

  console.log(`Updated ${output.countries.length} countries in ${inputPath}`);
  console.log(`Wrote diagnostics to ${rawOutputPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
