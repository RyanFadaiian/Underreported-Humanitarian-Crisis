const fs = require("node:fs");
const path = require("node:path");

const inputPath = path.join(__dirname, "..", "data", "country-codes.csv");
const outputPath = path.join(__dirname, "..", "data", "countries.json");

function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (char === '"' && inQuotes && next === '"') {
      value += '"';
      index += 1;
      continue;
    }

    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (char === "," && !inQuotes) {
      row.push(value);
      value = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") {
        index += 1;
      }

      row.push(value);
      if (row.some((field) => field.length > 0)) {
        rows.push(row);
      }
      row = [];
      value = "";
      continue;
    }

    value += char;
  }

  row.push(value);
  if (row.some((field) => field.length > 0)) {
    rows.push(row);
  }

  const headers = rows.shift();
  return rows.map((fields) =>
    Object.fromEntries(headers.map((header, index) => [header, fields[index] || ""]))
  );
}

const rawRows = parseCsv(fs.readFileSync(inputPath, "utf8"));

const countries = rawRows
  .map((row) => ({
    iso3: row["ISO3166-1-Alpha-3"].trim(),
    iso2: row["ISO3166-1-Alpha-2"].trim(),
    name: row["CLDR display name"].trim() || row.official_name_en.trim(),
    officialName: row.official_name_en.trim(),
    region: row["Region Name"].trim(),
    subregion: row["Sub-region Name"].trim(),
    capital: row.Capital.trim(),
    continent: row.Continent.trim(),
    isIndependent: row.is_independent.trim() === "Yes",
    wikidataId: row.wikidata_id.trim().replace("https://www.wikidata.org/wiki/", "")
  }))
  .filter((country) => country.iso3 && country.iso2 && country.name)
  .sort((a, b) => a.name.localeCompare(b.name));

const output = {
  generatedAt: new Date().toISOString(),
  source: {
    name: "DataHub country-codes dataset",
    url: "https://github.com/datasets/country-codes",
    rawFile: "data/country-codes.csv"
  },
  count: countries.length,
  countries
};

fs.writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`);
console.log(`Wrote ${countries.length} countries to ${outputPath}`);
