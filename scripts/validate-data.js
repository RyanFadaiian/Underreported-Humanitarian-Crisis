const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const countries = JSON.parse(fs.readFileSync(path.join(root, "data", "countries.json"), "utf8"));
const scores = JSON.parse(fs.readFileSync(path.join(root, "data", "country-scores.json"), "utf8"));
const signals = JSON.parse(fs.readFileSync(path.join(root, "data", "crisis-signals.json"), "utf8"));

const requiredScoreInputs = ["conflictEvents", "humanitarianReports", "mediaMentions"];
const problems = [];

function isFiniteValue(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

function hasAnyInput(country) {
  return requiredScoreInputs.some((field) => isFiniteValue(country.inputs?.[field]));
}

function hasAllInputs(country) {
  return requiredScoreInputs.every((field) => isFiniteValue(country.inputs?.[field]));
}

function problem(message) {
  problems.push(message);
}

const countryIso3 = new Set(countries.countries.map((country) => country.iso3));
const scoreIso3 = new Set(scores.countries.map((country) => country.iso3));

if (scores.countries.length !== countries.count) {
  problem(`Expected ${countries.count} score rows, found ${scores.countries.length}.`);
}

for (const country of countries.countries) {
  if (!scoreIso3.has(country.iso3)) {
    problem(`Missing score row for ${country.iso3} ${country.name}.`);
  }
}

for (const signal of signals.countries) {
  if (!countryIso3.has(signal.iso3)) {
    problem(`Signal row has unknown ISO3 ${signal.iso3}.`);
  }
}

let scoredCount = 0;
let partialCount = 0;
let missingCount = 0;

for (const country of scores.countries) {
  const anyInput = hasAnyInput(country);
  const allInputs = hasAllInputs(country);
  const hasScore = isFiniteValue(country.underreportedScore);

  if (country.dataStatus === "scored") {
    scoredCount += 1;
    if (!allInputs || !hasScore) {
      problem(`${country.iso3} is scored but does not have all required inputs and scores.`);
    }
    if (!country.sources || country.sources.length === 0) {
      problem(`${country.iso3} is scored but has no source metadata.`);
    }
  }

  if (country.dataStatus === "partial_crisis_signals") {
    partialCount += 1;
    if (!anyInput || allInputs || hasScore) {
      problem(`${country.iso3} partial data status does not match its inputs/scores.`);
    }
  }

  if (country.dataStatus === "missing_crisis_signals") {
    missingCount += 1;
    if (anyInput || hasScore) {
      problem(`${country.iso3} missing data status does not match its inputs/scores.`);
    }
  }

  for (const field of requiredScoreInputs) {
    if (country.inputs?.[field] === 0) {
      problem(`${country.iso3} has a literal 0 for ${field}; verify this is sourced and not null coercion.`);
    }
  }

  if (country.dataStatus === "partial_crisis_signals" && country.sources?.length === 0) {
    problem(`${country.iso3} has partial data but no source metadata.`);
  }
}

const coverage = scores.coverage || {};
if (coverage.countryCount !== countries.count) {
  problem(`Coverage countryCount ${coverage.countryCount} does not match country index ${countries.count}.`);
}
if (coverage.scoredCountryCount !== scoredCount) {
  problem(`Coverage scoredCountryCount ${coverage.scoredCountryCount} should be ${scoredCount}.`);
}
if (coverage.partialCrisisSignalCount !== partialCount) {
  problem(`Coverage partialCrisisSignalCount ${coverage.partialCrisisSignalCount} should be ${partialCount}.`);
}
if (coverage.missingCrisisSignalCount !== missingCount) {
  problem(`Coverage missingCrisisSignalCount ${coverage.missingCrisisSignalCount} should be ${missingCount}.`);
}

if (problems.length > 0) {
  console.error(`Data validation failed with ${problems.length} problem(s):`);
  for (const issue of problems) {
    console.error(`- ${issue}`);
  }
  process.exit(1);
}

console.log("Data validation passed.");
console.log(
  JSON.stringify(
    {
      countries: countries.count,
      scored: scoredCount,
      partial: partialCount,
      missing: missingCount
    },
    null,
    2
  )
);
