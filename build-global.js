const fs = require("node:fs");
const path = require("node:path");
const { emptyStore, mergeRaw, buildCoverage, buildFromStore } = require("./scripts/global-store.js");

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, file), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

const raw = readJson("data/global-raw.json");
const japan = readJson("public/japan-index.json");
if (!raw || !japan) {
  console.log("Skipped: data/global-raw.json or public/japan-index.json is missing.");
  process.exit(0);
}

const store = readJson("data/global-store.json") || emptyStore();
const merged = mergeRaw(store, raw);
const result = buildFromStore(store, japan.products || []);
if (!result.matches.length) {
  console.warn("No matches built; keeping existing global-products.json.");
  process.exit(0);
}

// 1商品1行で書く(毎日の差分を小さくするため)
const lines = (group) => `{\n${Object.keys(group).sort().map((key) => `${JSON.stringify(key)}:${JSON.stringify(group[key])}`).join(",\n")}\n}`;
if (merged) {
  fs.writeFileSync(path.join(__dirname, "data/global-store.json"), `{"mergedAt":${JSON.stringify(store.mergedAt)},"products":${lines(store.products)},"candidates":${lines(store.candidates)}}\n`, "utf8");
}
fs.writeFileSync(path.join(__dirname, "public/global-coverage.json"), JSON.stringify(buildCoverage(store, japan.products || [])), "utf8");
for (const file of ["public/global-products.json", "data/global-products.json"]) {
  fs.writeFileSync(path.join(__dirname, file), JSON.stringify(result, null, 2), "utf8");
}
console.log(`Built global-products.json: ${result.matches.length} matches / ${result.productCount} products stored.`);
