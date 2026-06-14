const { spawnSync } = require("node:child_process");
const path = require("node:path");

const root = path.join(__dirname, "..");

function run(script) {
  const result = spawnSync(process.execPath, [path.join("scripts", script)], {
    cwd: root,
    stdio: "inherit"
  });

  if (result.status !== 0) {
    process.exit(result.status);
  }
}

run("build-country-index.js");
run("score-countries.js");
