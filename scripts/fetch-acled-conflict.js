const fs = require("node:fs");
const path = require("node:path");

const countriesPath = path.join(__dirname, "..", "data", "countries.json");
const inputPath = path.join(__dirname, "..", "data", "crisis-signals.json");
const rawOutputPath = path.join(__dirname, "..", "data", "acled-conflict-counts.json");

loadEnvFile(path.join(__dirname, "..", ".env"));

const username = process.env.ACLED_USERNAME;
const password = process.env.ACLED_PASSWORD;
const windowDays = Number(process.env.ACLED_WINDOW_DAYS || process.env.CRISIS_WINDOW_DAYS || 365);
const lookbackDays = Number(process.env.ACLED_LOOKBACK_DAYS || 730);
const countryLimit = Number(process.env.ACLED_COUNTRY_LIMIT || 10);
const requestLimit = Number(process.env.ACLED_REQUEST_LIMIT || 5000);
const maxPages = Number(process.env.ACLED_MAX_PAGES || 10);
const detailLimit = Number(process.env.ACLED_DETAIL_LIMIT || 25);
const selectedIso3 = new Set(
  (process.env.ACLED_COUNTRIES || "SDN,COD,HTI,UKR,YEM,MMR,AFG,PSE,SYR,IRN")
    .split(",")
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean)
);

const configuredEventTypes = (process.env.ACLED_EVENT_TYPES || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const conflictEventTypes = configuredEventTypes.length > 0 ? configuredEventTypes : [
  "Battles",
  "Explosions/Remote violence",
  "Violence against civilians",
  "Riots"
];
const shouldFilterEventTypes = !(
  conflictEventTypes.length === 1 && conflictEventTypes[0].toUpperCase() === "ALL"
);

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    const rawValue = trimmed.slice(separatorIndex + 1).trim();
    const value = rawValue.replace(/^["']|["']$/g, "");

    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

const acledCountryAliases = {
  AFG: "Afghanistan",
  COD: "Democratic Republic of Congo",
  HTI: "Haiti",
  IRN: "Iran",
  MMR: "Myanmar",
  PSE: "Palestine",
  SDN: "Sudan",
  SYR: "Syria",
  UKR: "Ukraine",
  YEM: "Yemen"
};

if (!username || !password) {
  console.error("Missing ACLED_USERNAME or ACLED_PASSWORD.");
  console.error("PowerShell example:");
  console.error("$env:ACLED_USERNAME='your-myacled-email'");
  console.error("$env:ACLED_PASSWORD='your-myacled-password'");
  console.error("node scripts/fetch-acled-conflict.js");
  process.exit(1);
}

function isoDate(daysAgo) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  date.setUTCHours(0, 0, 0, 0);
  return date.toISOString().slice(0, 10);
}

function shiftDate(dateString, days) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function isWithinDateWindow(eventDate, from, to) {
  return eventDate >= from && eventDate <= to;
}

function countryQueryName(country) {
  return acledCountryAliases[country.iso3] || country.officialName || country.name;
}

function acledMultiValueFilter(values) {
  return values.join("|");
}

async function getAccessToken() {
  const body = new URLSearchParams({
    username,
    password,
    grant_type: "password",
    client_id: "acled",
    scope: "authenticated"
  });

  const response = await fetch("https://acleddata.com/oauth/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body
  });

  const text = await response.text();

  if (!response.ok) {
    throw new Error(`ACLED token request failed: ${response.status} ${text.slice(0, 240)}`);
  }

  const json = JSON.parse(text);
  if (!json.access_token) {
    throw new Error(`ACLED token response did not include access_token: ${text.slice(0, 240)}`);
  }

  return json.access_token;
}

function buildEventsUrl(targetCountries, from, to, page) {
  const countryNames = targetCountries.map(countryQueryName);
  const url = new URL("https://acleddata.com/api/acled/read");
  url.searchParams.set("_format", "json");
  url.searchParams.set("country", acledMultiValueFilter(countryNames));
  url.searchParams.set("event_date", `${from}|${to}`);
  url.searchParams.set("event_date_where", "BETWEEN");
  url.searchParams.set("fields", "event_id_cnty|event_date|event_type|sub_event_type|country|iso|admin1|location|actor1|actor2|fatalities|notes");
  url.searchParams.set("limit", String(requestLimit));
  url.searchParams.set("page", String(page));

  return url;
}

async function fetchEventsPage(token, url) {

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    }
  });
  const text = await response.text();

  if (!response.ok) {
    throw new Error(`ACLED data request failed: ${response.status} ${text.slice(0, 240)}`);
  }

  const json = JSON.parse(text);
  if (json.status && Number(json.status) !== 200) {
    throw new Error(`ACLED data response status ${json.status}: ${text.slice(0, 240)}`);
  }

  return {
    events: json.data || [],
    count: Number(json.count || 0),
    totalCount: Number(json.total_count || 0),
    url: url.toString()
  };
}

async function fetchEvents(token, targetCountries, from, to) {
  const events = [];
  let lastUrl = null;
  let totalCount = null;

  for (let page = 1; page <= maxPages; page += 1) {
    const url = buildEventsUrl(targetCountries, from, to, page);
    const result = await fetchEventsPage(token, url);
    lastUrl = result.url;
    totalCount = result.totalCount || totalCount;
    events.push(...result.events);

    if (result.events.length < requestLimit) {
      break;
    }
  }

  return {
    events,
    totalCount,
    url: lastUrl
  };
}

function latestEventDate(events) {
  return events.reduce((latest, event) => {
    if (!event.event_date) {
      return latest;
    }

    return !latest || event.event_date > latest ? event.event_date : latest;
  }, null);
}

function eventDetails(event) {
  return {
    id: event.event_id_cnty,
    date: event.event_date,
    type: event.event_type,
    subType: event.sub_event_type,
    admin1: event.admin1,
    location: event.location,
    actor1: event.actor1,
    actor2: event.actor2,
    fatalities: Number(event.fatalities || 0),
    notes: event.notes || null
  };
}

function countEvents(events, targetCountries, from, to) {
  const countryNameToIso3 = new Map();
  for (const country of targetCountries) {
    countryNameToIso3.set(countryQueryName(country), country.iso3);
    countryNameToIso3.set(country.name, country.iso3);
    countryNameToIso3.set(country.officialName, country.iso3);
  }

  const counts = new Map();

  const unmatchedCountries = new Set();

  for (const event of events) {
    if (!isWithinDateWindow(event.event_date, from, to)) {
      continue;
    }

    if (shouldFilterEventTypes && !conflictEventTypes.includes(event.event_type)) {
      continue;
    }

    const iso3 = countryNameToIso3.get(event.country);
    if (!iso3) {
      unmatchedCountries.add(event.country);
      continue;
    }

    if (!counts.has(iso3)) {
      const country = targetCountries.find((candidate) => candidate.iso3 === iso3);
      counts.set(iso3, {
        iso3,
        name: country?.name || event.country,
        conflictEvents: 0,
        fatalities: 0,
        conflictEventDetails: [],
      eventTypes: Object.fromEntries((shouldFilterEventTypes ? conflictEventTypes : []).map((type) => [type, 0]))
      });
    }

    const count = counts.get(iso3);
    count.conflictEvents += 1;
    count.fatalities += Number(event.fatalities || 0);
    count.conflictEventDetails.push(eventDetails(event));

    if (count.eventTypes[event.event_type] === undefined) {
      count.eventTypes[event.event_type] = 0;
    }

    if (count.eventTypes[event.event_type] !== undefined) {
      count.eventTypes[event.event_type] += 1;
    }
  }

  return {
    counts: Array.from(counts.values()).map((count) => ({
      ...count,
      conflictEventDetails: count.conflictEventDetails
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, detailLimit)
    })),
    unmatchedCountries: Array.from(unmatchedCountries).filter(Boolean)
  };
}

function mergeConflictCounts(currentSignals, countryIndex, countsByIso3, refreshedIso3) {
  const existingByIso3 = new Map(currentSignals.countries.map((country) => [country.iso3, country]));
  const countries = countryIndex.countries
    .map((country) => {
      const existing = existingByIso3.get(country.iso3) || {};
      const acled = countsByIso3.get(country.iso3);
      const wasRefreshed = refreshedIso3.has(country.iso3);
      const existingSources = (existing.sources || []).filter((source) => !wasRefreshed || source.name !== "ACLED");

      if (!acled && Object.keys(existing).length === 0) {
        return null;
      }

      return {
        iso3: country.iso3,
        name: country.name,
        conflictEvents: acled?.conflictEvents ?? (wasRefreshed ? null : existing.conflictEvents ?? null),
        humanitarianReports: existing.humanitarianReports ?? null,
        mediaMentions: existing.mediaMentions ?? null,
        conflictEventDetails: acled?.conflictEventDetails ?? (wasRefreshed ? [] : existing.conflictEventDetails ?? []),
        sources: [
          ...existingSources,
          ...(acled
            ? [
                {
                  name: "ACLED",
                  url: "https://acleddata.com/api/acled/read",
                  field: "conflictEvents",
                  dateFrom: acled.dateFrom,
                  dateTo: acled.dateTo,
                  eventTypes: shouldFilterEventTypes ? conflictEventTypes : "ALL",
                  fatalities: acled.fatalities,
                  latestAvailableEventDate: acled.latestAvailableEventDate
                }
              ]
            : [])
        ]
      };
    })
    .filter(Boolean);

  return {
    generatedAt: new Date().toISOString(),
    generatedFrom: "ACLED API conflict event counts merged with existing crisis signals",
    windowDays,
    countries
  };
}

async function main() {
  const countryIndex = JSON.parse(fs.readFileSync(countriesPath, "utf8"));
  const currentSignals = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const targetCountries = countryIndex.countries
    .filter((country) => selectedIso3.has(country.iso3))
    .slice(0, countryLimit);

  if (targetCountries.length === 0) {
    throw new Error("No target countries matched ACLED_COUNTRIES.");
  }

  const lookbackFrom = isoDate(lookbackDays);
  const lookbackTo = isoDate(0);

  console.log("Requesting ACLED access token.");
  const token = await getAccessToken();
  console.log(`Fetching ACLED events for ${targetCountries.length} countries, ${lookbackFrom} to ${lookbackTo}.`);

  const counts = [];
  const countryDiagnostics = [];
  const unmatchedCountries = new Set();

  for (const country of targetCountries) {
    const { events, totalCount, url } = await fetchEvents(token, [country], lookbackFrom, lookbackTo);
    const latestAvailableEventDate = latestEventDate(events);

    if (!latestAvailableEventDate) {
      countryDiagnostics.push({
        iso3: country.iso3,
        name: country.name,
        acledCountryName: countryQueryName(country),
        fetchedEventCount: events.length,
        totalCount,
        latestAvailableEventDate: null,
        countedWindow: null,
        requestUrl: url,
        warning: "No ACLED events returned in lookback window."
      });
      continue;
    }

    const to = latestAvailableEventDate;
    const from = shiftDate(to, -windowDays);
    const counted = countEvents(events, [country], from, to);
    for (const unmatched of counted.unmatchedCountries) {
      unmatchedCountries.add(unmatched);
    }

    for (const count of counted.counts) {
      counts.push({
        ...count,
        dateFrom: from,
        dateTo: to,
        latestAvailableEventDate
      });
    }

    countryDiagnostics.push({
      iso3: country.iso3,
      name: country.name,
      acledCountryName: countryQueryName(country),
      fetchedEventCount: events.length,
      totalCount,
      latestAvailableEventDate,
      countedWindow: {
        from,
        to
      },
      requestUrl: url,
      warning: totalCount && events.length < totalCount ? "ACLED response exceeded fetched pagination window; increase ACLED_MAX_PAGES or narrow the query." : null
    });
  }

  const countsByIso3 = new Map(counts.map((country) => [country.iso3, country]));
  const refreshedIso3 = new Set(targetCountries.map((country) => country.iso3));
  const output = mergeConflictCounts(currentSignals, countryIndex, countsByIso3, refreshedIso3);

  const diagnostics = {
    generatedAt: output.generatedAt,
    source: "ACLED API",
    windowDays,
    lookbackDays,
    requestLimit,
    maxPages,
    selectedCountries: Array.from(selectedIso3),
    targetCountries: targetCountries.map((country) => ({
      iso3: country.iso3,
      name: country.name,
      acledCountryName: countryQueryName(country)
    })),
    eventTypeFilter: shouldFilterEventTypes ? conflictEventTypes : "ALL",
    countryDiagnostics,
    unmatchedCountries: Array.from(unmatchedCountries).filter(Boolean),
    counts: counts.sort((a, b) => b.conflictEvents - a.conflictEvents)
  };

  fs.writeFileSync(inputPath, `${JSON.stringify(output, null, 2)}\n`);
  fs.writeFileSync(rawOutputPath, `${JSON.stringify(diagnostics, null, 2)}\n`);

  console.log(`Counted ACLED conflict events for ${counts.length} countries.`);
  console.log(`Updated ${output.countries.length} countries in ${inputPath}.`);
  console.log(`Wrote diagnostics to ${rawOutputPath}.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
