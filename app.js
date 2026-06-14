const canvas = document.querySelector("#globe");
const ctx = canvas.getContext("2d");

const ui = {
  statusLine: document.querySelector("#status-line"),
  liveMode: document.querySelector("#live-mode"),
  sampleMode: document.querySelector("#sample-mode"),
  countryKicker: document.querySelector("#country-kicker"),
  countryName: document.querySelector("#country-name"),
  underreportedScore: document.querySelector("#underreported-score"),
  severityScore: document.querySelector("#severity-score"),
  mediaScore: document.querySelector("#media-score"),
  conflictEvents: document.querySelector("#conflict-events"),
  conflictEventDetails: document.querySelector("#conflict-event-details"),
  conflictEventsList: document.querySelector("#conflict-events-list"),
  humanitarianReports: document.querySelector("#humanitarian-reports"),
  mediaMentions: document.querySelector("#media-mentions"),
  explanation: document.querySelector("#explanation"),
  ranking: document.querySelector("#ranking")
};

const state = {
  features: [],
  liveScores: new Map(),
  sampleScores: new Map(),
  mode: "live",
  rotation: [-18, -8, 0],
  scale: 1,
  dragging: false,
  lastPointer: null,
  hoverIso3: null,
  selectedIso3: null
};

const sphere = { type: "Sphere" };
const graticule = d3.geoGraticule10();
const projection = d3.geoOrthographic().clipAngle(90).precision(0.35);
const path = d3.geoPath(projection, ctx);

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function isFiniteValue(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

function fmt(value) {
  return isFiniteValue(value) ? Number(value).toLocaleString() : "Missing";
}

function fmtScore(value) {
  return isFiniteValue(value) ? Number(value).toFixed(2) : "No score";
}

function normalize(value, max) {
  return Math.min((Number(value) || 0) / max, 1);
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function currentScores() {
  return state.mode === "sample" ? state.sampleScores : state.liveScores;
}

function iso3ForFeature(feature) {
  return feature.properties.ISO_A3 || feature.properties["ISO3166-1-Alpha-3"];
}

function scoreColor(score) {
  if (!isFiniteValue(score)) {
    return "#4c5651";
  }

  const t = clamp(Number(score) / 6, 0, 1);
  const colors = [
    [199, 213, 138],
    [240, 173, 78],
    [232, 93, 80]
  ];
  const start = t < 0.55 ? colors[0] : colors[1];
  const end = t < 0.55 ? colors[1] : colors[2];
  const local = t < 0.55 ? t / 0.55 : (t - 0.55) / 0.45;
  const rgb = start.map((channel, index) => Math.round(channel + (end[index] - channel) * local));
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

function makeScoreMap(scoreFile) {
  return new Map(scoreFile.countries.map((country) => [country.iso3, country]));
}

function makeSampleScoreMap(countryScores, sampleSignals) {
  const countries = countryScores.countries.map((country) => ({ ...country }));
  const signalMap = new Map(sampleSignals.countries.map((country) => [country.iso3, country]));
  const scorable = countries
    .map((country) => ({ ...country, ...signalMap.get(country.iso3) }))
    .filter((country) =>
      ["conflictEvents", "humanitarianReports", "mediaMentions"].every((field) =>
        isFiniteValue(country[field])
      )
    );

  const maxima = {
    conflictEvents: Math.max(...scorable.map((country) => Number(country.conflictEvents)), 1),
    humanitarianReports: Math.max(...scorable.map((country) => Number(country.humanitarianReports)), 1),
    mediaMentions: Math.max(...scorable.map((country) => Number(country.mediaMentions)), 1)
  };

  const scored = countries.map((country) => {
    const signals = signalMap.get(country.iso3);

    if (!signals) {
      return country;
    }

    const conflictScore = normalize(signals.conflictEvents, maxima.conflictEvents) * 100;
    const humanitarianScore = normalize(signals.humanitarianReports, maxima.humanitarianReports) * 100;
    const mediaAttentionScore = Math.max(normalize(signals.mediaMentions, maxima.mediaMentions) * 100, 5);
    const severityScore = conflictScore * 0.65 + humanitarianScore * 0.35;
    const underreportedScore = severityScore / mediaAttentionScore;

    return {
      ...country,
      rank: null,
      severityScore: round(severityScore),
      mediaAttentionScore: round(mediaAttentionScore),
      underreportedScore: round(underreportedScore),
      dataStatus: "sample",
      rankExplanation: `${country.name} is highlighted from sample prototype data.`,
      inputs: {
        conflictEvents: signals.conflictEvents,
        humanitarianReports: signals.humanitarianReports,
        mediaMentions: signals.mediaMentions
      },
      notes: signals.notes,
      sources: [{ name: "Prototype sample data", field: "all inputs" }]
    };
  });

  const ranked = scored
    .filter((country) => isFiniteValue(country.underreportedScore))
    .sort((a, b) => b.underreportedScore - a.underreportedScore)
    .map((country, index) => [country.iso3, { ...country, rank: index + 1 }]);

  const rankedMap = new Map(ranked);
  return new Map(scored.map((country) => [country.iso3, rankedMap.get(country.iso3) || country]));
}

function resize() {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  projection
    .translate([canvas.clientWidth / 2, canvas.clientHeight / 2])
    .scale(Math.min(canvas.clientWidth, canvas.clientHeight) * 0.42 * state.scale);
  draw();
}

function drawGeometry(geometry, fillStyle, strokeStyle, lineWidth = 1, alpha = 1) {
  ctx.beginPath();
  path(geometry);
  if (fillStyle) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = fillStyle;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function draw() {
  ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  projection.rotate(state.rotation);

  const radius = projection.scale();
  const centerX = canvas.clientWidth / 2;
  const centerY = canvas.clientHeight / 2;
  const ocean = ctx.createRadialGradient(
    centerX - radius * 0.35,
    centerY - radius * 0.45,
    radius * 0.2,
    centerX,
    centerY,
    radius
  );
  ocean.addColorStop(0, "#284158");
  ocean.addColorStop(0.62, "#172534");
  ocean.addColorStop(1, "#0c121a");

  drawGeometry(sphere, ocean, "rgba(184, 214, 226, 0.24)", 1.2);
  drawGeometry(graticule, null, "rgba(255,255,255,0.055)", 0.8);

  const scores = currentScores();
  for (const feature of state.features) {
    const iso3 = iso3ForFeature(feature);
    const score = scores.get(iso3);
    const isHot = iso3 === state.hoverIso3 || iso3 === state.selectedIso3;
    drawGeometry(
      feature,
      scoreColor(score?.underreportedScore),
      isHot ? "#8fd8ff" : "rgba(255,255,255,0.16)",
      isHot ? 1.8 : 0.55,
      isFiniteValue(score?.underreportedScore) ? 0.94 : 0.68
    );
  }
}

function countryForPoint(x, y) {
  const lonLat = projection.invert([x, y]);

  if (!lonLat) {
    return null;
  }

  for (let index = state.features.length - 1; index >= 0; index -= 1) {
    const feature = state.features[index];
    if (d3.geoContains(feature, lonLat)) {
      return iso3ForFeature(feature);
    }
  }

  return null;
}

function updateInspector(iso3) {
  const scores = currentScores();
  const country = iso3 ? scores.get(iso3) : null;

  if (!country) {
    ui.countryKicker.textContent = "Country";
    ui.countryName.textContent = "Select a country";
    ui.underreportedScore.textContent = "No score";
    ui.severityScore.textContent = "No score";
    ui.mediaScore.textContent = "No score";
    ui.conflictEvents.textContent = "Missing";
    updateConflictEvents([]);
    ui.humanitarianReports.textContent = "Missing";
    ui.mediaMentions.textContent = "Missing";
    ui.explanation.textContent = "Countries remain neutral until sourced crisis and media inputs are connected.";
    return;
  }

  const dataStatus = country.dataStatus || "missing_crisis_signals";
  ui.countryKicker.textContent = dataStatus.replaceAll("_", " ");
  ui.countryName.textContent = country.name;
  ui.underreportedScore.textContent = fmtScore(country.underreportedScore);
  ui.severityScore.textContent = fmtScore(country.severityScore);
  ui.mediaScore.textContent = fmtScore(country.mediaAttentionScore);
  ui.conflictEvents.textContent = fmt(country.inputs?.conflictEvents);
  updateConflictEvents(country.conflictEventDetails || []);
  ui.humanitarianReports.textContent = fmt(country.inputs?.humanitarianReports);
  ui.mediaMentions.textContent = fmt(country.inputs?.mediaMentions);
  ui.explanation.textContent = country.rankExplanation || "No explanation available yet.";
}

function updateConflictEvents(events) {
  ui.conflictEventsList.textContent = "";
  ui.conflictEventDetails.open = false;

  if (!events || events.length === 0) {
    ui.conflictEventDetails.hidden = true;
    return;
  }

  ui.conflictEventDetails.hidden = false;

  for (const event of events) {
    const item = document.createElement("li");
    const title = document.createElement("strong");
    const meta = document.createElement("span");
    const actors = document.createElement("span");

    title.textContent = `${event.date} - ${event.type}${event.subType ? ` / ${event.subType}` : ""}`;
    meta.textContent = [event.location, event.admin1, `fatalities: ${event.fatalities ?? 0}`].filter(Boolean).join(" | ");
    actors.textContent = [event.actor1, event.actor2].filter(Boolean).join(" vs ");

    item.append(title, meta);
    if (actors.textContent) {
      item.append(actors);
    }

    ui.conflictEventsList.append(item);
  }
}

function updateRanking() {
  const ranked = Array.from(currentScores().values())
    .filter((country) => isFiniteValue(country.underreportedScore))
    .sort((a, b) => b.underreportedScore - a.underreportedScore)
    .slice(0, 8);

  ui.ranking.textContent = "";

  if (ranked.length === 0) {
    const item = document.createElement("li");
    item.innerHTML = '<span class="rank">-</span><span class="name">No scored countries yet</span><span class="score">-</span>';
    ui.ranking.append(item);
    return;
  }

  for (const country of ranked) {
    const item = document.createElement("li");
    item.innerHTML = `<span class="rank">${country.rank || "-"}</span><span class="name"></span><span class="score">${fmtScore(country.underreportedScore)}</span>`;
    item.querySelector(".name").textContent = country.name;
    item.addEventListener("click", () => {
      state.selectedIso3 = country.iso3;
      updateInspector(country.iso3);
      draw();
    });
    ui.ranking.append(item);
  }
}

function setMode(mode) {
  state.mode = mode;
  ui.liveMode.classList.toggle("active", mode === "live");
  ui.sampleMode.classList.toggle("active", mode === "sample");
  const scores = currentScores();
  const scoredCount = Array.from(scores.values()).filter((country) => isFiniteValue(country.underreportedScore)).length;

  ui.statusLine.textContent =
    mode === "sample"
      ? `${scoredCount} sample countries highlighted`
      : `${scoredCount} sourced countries highlighted`;

  updateRanking();
  updateInspector(state.selectedIso3);
  draw();
}

function pointerPosition(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top
  };
}

canvas.addEventListener("pointerdown", (event) => {
  state.dragging = true;
  state.lastPointer = pointerPosition(event);
  canvas.classList.add("dragging");
  canvas.setPointerCapture(event.pointerId);
});

canvas.addEventListener("pointermove", (event) => {
  const pointer = pointerPosition(event);

  if (state.dragging && state.lastPointer) {
    const dx = pointer.x - state.lastPointer.x;
    const dy = pointer.y - state.lastPointer.y;
    state.rotation[0] += dx * 0.25;
    state.rotation[1] = clamp(state.rotation[1] - dy * 0.25, -70, 70);
    state.lastPointer = pointer;
    draw();
    return;
  }

  const hoverIso3 = countryForPoint(pointer.x, pointer.y);
  if (hoverIso3 !== state.hoverIso3) {
    state.hoverIso3 = hoverIso3;
    draw();
  }
});

canvas.addEventListener("pointerup", (event) => {
  const pointer = pointerPosition(event);
  const selected = countryForPoint(pointer.x, pointer.y);

  state.dragging = false;
  state.lastPointer = null;
  canvas.classList.remove("dragging");

  if (selected) {
    state.selectedIso3 = selected;
    updateInspector(selected);
    draw();
  }
});

canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  state.scale = clamp(state.scale + (event.deltaY > 0 ? -0.06 : 0.06), 0.78, 1.35);
  resize();
});

ui.liveMode.addEventListener("click", () => setMode("live"));
ui.sampleMode.addEventListener("click", () => setMode("sample"));
window.addEventListener("resize", resize);

async function load() {
  const [geojson, scores, sampleSignals] = await Promise.all([
    fetch("data/countries.geojson").then((response) => response.json()),
    fetch("data/country-scores.json").then((response) => response.json()),
    fetch("data/crisis-signals.sample.json").then((response) => response.json())
  ]);

  state.features = geojson.features.filter((feature) => {
    const iso3 = iso3ForFeature(feature);
    return iso3 && iso3 !== "-99";
  });
  state.liveScores = makeScoreMap(scores);
  state.sampleScores = makeSampleScoreMap(scores, sampleSignals);

  resize();
  const liveScoredCount = Array.from(state.liveScores.values()).filter((country) =>
    isFiniteValue(country.underreportedScore)
  ).length;
  setMode(liveScoredCount > 0 ? "live" : "sample");
}

load().catch((error) => {
  console.error(error);
  ui.statusLine.textContent = "Unable to load local data";
});
