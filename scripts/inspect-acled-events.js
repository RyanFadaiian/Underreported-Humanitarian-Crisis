const fs = require("node:fs");
const path = require("node:path");

loadEnvFile(path.join(__dirname, "..", ".env"));

const username = process.env.ACLED_USERNAME;
const password = process.env.ACLED_PASSWORD;
const country = process.env.ACLED_INSPECT_COUNTRY || "Sudan";
const from = process.env.ACLED_INSPECT_FROM || "2025-06-14";
const to = process.env.ACLED_INSPECT_TO || "2026-06-14";
const limit = process.env.ACLED_INSPECT_LIMIT || "100";
const conflictEventTypes = new Set([
  "Battles",
  "Explosions/Remote violence",
  "Violence against civilians",
  "Riots"
]);

if (!username || !password) {
  console.error("Missing ACLED_USERNAME or ACLED_PASSWORD.");
  process.exit(1);
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim().replace(/^["']|["']$/g, "");

    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

async function getAccessToken() {
  const response = await fetch("https://acleddata.com/oauth/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      username,
      password,
      grant_type: "password",
      client_id: "acled",
      scope: "authenticated"
    })
  });

  const json = await response.json();

  if (!response.ok || !json.access_token) {
    throw new Error(`ACLED token request failed with status ${response.status}.`);
  }

  return json.access_token;
}

async function main() {
  const token = await getAccessToken();
  const url = new URL("https://acleddata.com/api/acled/read");
  url.searchParams.set("_format", "json");
  url.searchParams.set("country", country);
  url.searchParams.set("event_date", `${from}|${to}`);
  url.searchParams.set("event_date_where", "BETWEEN");
  url.searchParams.set("fields", "event_id_cnty|event_date|event_type|sub_event_type|admin1|location|actor1|actor2|fatalities|notes");
  url.searchParams.set("limit", limit);

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`
    }
  });
  const json = await response.json();

  if (!response.ok) {
    throw new Error(`ACLED data request failed with status ${response.status}.`);
  }

  const events = (json.data || []).filter((event) => conflictEventTypes.has(event.event_type));

  console.log(`Conflict-relevant ACLED events for ${country}, ${from} to ${to}: ${events.length}`);
  for (const event of events) {
    console.log([
      event.event_date,
      event.event_type,
      event.sub_event_type,
      event.admin1,
      event.location,
      `fatalities=${event.fatalities}`,
      event.actor1,
      event.actor2
    ].filter(Boolean).join(" | "));

    if (event.notes) {
      console.log(`  ${event.notes}`);
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
