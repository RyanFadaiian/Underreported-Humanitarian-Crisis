const fs = require("node:fs");
const path = require("node:path");

const countriesPath = path.join(__dirname, "..", "data", "countries.json");
const inputPath = path.join(__dirname, "..", "data", "crisis-signals.json");
const outputPath = path.join(__dirname, "..", "data", "country-scores.json");

const countryIndex = JSON.parse(fs.readFileSync(countriesPath, "utf8"));
const source = JSON.parse(fs.readFileSync(inputPath, "utf8"));
const signalsByIso3 = new Map(source.countries.map((country) => [country.iso3, country]));
const countriesWithSignals = countryIndex.countries.map((country) => ({
  ...country,
  ...signalsByIso3.get(country.iso3)
}));
function isFiniteValue(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

const scorableCountries = countriesWithSignals.filter((country) =>
  ["conflictEvents", "civilianImpact", "humanitarianReports", "mediaMentions"].every(
    (field) => isFiniteValue(country[field])
  )
);
const countriesWithAnySignals = countriesWithSignals.filter((country) =>
  ["conflictEvents", "civilianImpact", "humanitarianReports", "mediaMentions"].some(
    (field) => isFiniteValue(country[field])
  )
);

function maxOf(field) {
  return Math.max(...scorableCountries.map((country) => Number(country[field]) || 0), 1);
}

const maxima = {
  conflictEvents: maxOf("conflictEvents"),
  civilianImpact: maxOf("civilianImpact"),
  humanitarianReports: maxOf("humanitarianReports"),
  mediaMentions: maxOf("mediaMentions")
};

function normalize(value, max) {
  return Math.min((Number(value) || 0) / max, 1);
}

function round(value) {
  return Math.round(value * 100) / 100;
}

const scoredCountries = countriesWithSignals
  .map((country) => {
    const hasSignals = scorableCountries.includes(country);

    if (!hasSignals) {
      const hasAnySignals = countriesWithAnySignals.includes(country);

      return {
        iso3: country.iso3,
        iso2: country.iso2,
        name: country.name,
        region: country.region,
        subregion: country.subregion,
        severityScore: null,
        mediaAttentionScore: null,
        underreportedScore: null,
        dataStatus: hasAnySignals ? "partial_crisis_signals" : "missing_crisis_signals",
        rankExplanation: hasAnySignals
          ? "Some sourced inputs are connected, but this country needs conflict, civilian-impact, humanitarian, and media-attention inputs before it can be scored."
          : "No sourced crisis and media inputs have been connected for this country yet.",
        inputs: {
          conflictEvents: country.conflictEvents ?? null,
          civilianImpact: country.civilianImpact ?? null,
          humanitarianReports: country.humanitarianReports ?? null,
          mediaMentions: country.mediaMentions ?? null
        },
        sources: country.sources || []
      };
    }

    const conflictScore = normalize(country.conflictEvents, maxima.conflictEvents) * 100;
    const civilianScore = normalize(country.civilianImpact, maxima.civilianImpact) * 100;
    const humanitarianScore = normalize(country.humanitarianReports, maxima.humanitarianReports) * 100;
    const mediaAttentionScore = Math.max(
      normalize(country.mediaMentions, maxima.mediaMentions) * 100,
      5
    );

    const severityScore = conflictScore * 0.45 + civilianScore * 0.4 + humanitarianScore * 0.15;
    const underreportedScore = severityScore / mediaAttentionScore;

    return {
      iso3: country.iso3,
      iso2: country.iso2,
      name: country.name,
      region: country.region,
      subregion: country.subregion,
      severityScore: round(severityScore),
      mediaAttentionScore: round(mediaAttentionScore),
      underreportedScore: round(underreportedScore),
      dataStatus: "scored",
      rankExplanation: `${country.name} ranks higher when severity signals are high relative to media attention.`,
      inputs: {
        conflictEvents: country.conflictEvents,
        civilianImpact: country.civilianImpact,
        humanitarianReports: country.humanitarianReports,
        mediaMentions: country.mediaMentions
      },
      sources: country.sources || [],
      notes: country.notes || null
    };
  })
  .sort((a, b) => {
    if (a.underreportedScore === null && b.underreportedScore === null) {
      return a.name.localeCompare(b.name);
    }

    if (a.underreportedScore === null) {
      return 1;
    }

    if (b.underreportedScore === null) {
      return -1;
    }

    return b.underreportedScore - a.underreportedScore;
  })
  .map((country, index) => ({
    rank: country.underreportedScore === null ? null : index + 1,
    ...country
  }));

const output = {
  generatedAt: new Date().toISOString(),
  methodology: {
    warning: "Countries are real all-country coverage. Scores remain null until sourced crisis and media inputs are connected.",
    windowDays: source.windowDays,
    formula: "underreportedScore = severityScore / mediaAttentionScore",
    severityWeights: {
      conflictEvents: 0.45,
      civilianImpact: 0.4,
      humanitarianReports: 0.15
    },
    mediaAttentionFloor: 5
  },
  coverage: {
    countryCount: countryIndex.count,
    scoredCountryCount: scorableCountries.length,
    partialCrisisSignalCount: countriesWithAnySignals.length - scorableCountries.length,
    missingCrisisSignalCount: countryIndex.count - countriesWithAnySignals.length
  },
  countries: scoredCountries
};

fs.writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`);
console.log(`Wrote ${scoredCountries.length} country scores to ${outputPath}`);
