// プレス在庫返却リストのデータを作る。
// LOCORE の在庫マスタ「拠点別」(拠点4: ★MANGOプレスルーム★)と「全体」(拠点在庫状態=店舗在庫あり)の
// 検索結果(JSON。1ファイル=1ページ)を受け取り、SKUで突き合わせて public/press-stock.json を書く。
//
//   node scripts/build-press.js <結果1.json> <結果2.json> ...
//
// 拠点別の結果(items に place_code がある)と全体の結果を自動で見分ける。
// 件数が total_count と合わないときは何も書かずに終わる(古いデータを壊さない)。
const fs = require("node:fs");
const path = require("node:path");

const PLACE_CODE = "4";
const OUT_FILE = path.join(__dirname, "..", "public", "press-stock.json");

function readPage(file) {
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "").trim();
  const start = text.indexOf("{");
  const page = JSON.parse(text.slice(start));
  if (!Array.isArray(page.items)) throw new Error(`${file}: items がありません`);
  return page;
}

function cleanName(name, color) {
  let text = String(name || "").replace(/^マンゴ\s*MANGO\s*/, "").trim();
  if (color) text = text.replace(new RegExp(`\\s*（${color.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}）$`), "");
  return text.trim();
}

function num(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

const files = process.argv.slice(2);
if (!files.length) {
  console.error("使い方: node scripts/build-press.js <結果1.json> <結果2.json> ...");
  process.exit(1);
}

const place = new Map();
const stock = new Map();
let placeTotal = null;
let stockTotal = null;
let placeName = "";

for (const file of files) {
  const page = readPage(file);
  const isPlace = page.items.length ? "place_code" in page.items[0] : /place/i.test(file);
  for (const item of page.items) {
    if (isPlace) {
      if (String(item.place_code) !== PLACE_CODE) throw new Error(`${file}: 拠点${item.place_code}の行があります`);
      placeName = item.place_name || placeName;
      place.set(item.sku_code, item);
    } else {
      stock.set(item.sku_code, item);
    }
  }
  if (isPlace) placeTotal = page.total_count;
  else stockTotal = page.total_count;
}

const problems = [];
if (placeTotal === null) problems.push("拠点別の結果がありません");
else if (place.size !== placeTotal) problems.push(`拠点別: ${place.size}行 / total_count ${placeTotal}`);
if (stockTotal === null) problems.push("全体の結果がありません");
else if (stock.size !== stockTotal) problems.push(`全体: ${stock.size}行 / total_count ${stockTotal}`);
const missing = [...place.keys()].filter((sku) => !stock.has(sku));
if (missing.length) problems.push(`EC在庫が取れていないSKU ${missing.length}件(例: ${missing.slice(0, 3).join(", ")})`);
if (problems.length) {
  console.error(`press-stock.json は更新しません:\n- ${problems.join("\n- ")}`);
  process.exit(2);
}

const items = [...place.values()].map((row) => {
  const ec = stock.get(row.sku_code);
  const color = row.brand_color_name || ec.brand_color_name || "";
  return {
    sku: row.sku_code,
    code: row.commodity_code || ec.commodity_code,
    ref: row.supplier_code || ec.supplier_code || "",
    colorCode: row.brand_color_code || ec.brand_color_code || "",
    color,
    size: row.brand_size_name || ec.brand_size_name || "",
    name: cleanName(row.commodity_name || ec.commodity_name, color),
    season: row.season || ec.season || "",
    price: row.unit_price ?? ec.unit_price ?? null,
    salePrice: row.discount_price ?? ec.discount_price ?? null,
    press: num(row.stock_store_sale) + num(row.stock_store_no_sale) + num(row.stock_store_shipping) + num(row.stock_store_arrival),
    ec: num(ec.stock_a_allocatable),
    ecOrder: num(ec.order_remain_ec),
  };
}).sort((a, b) => a.ec - b.ec || b.press - a.press || a.ref.localeCompare(b.ref) || a.sku.localeCompare(b.sku));

const result = { updatedAt: new Date().toISOString(), place: placeName, items };
const body = items.map((item) => JSON.stringify(item)).join(",\n");
fs.writeFileSync(OUT_FILE, `{"updatedAt":${JSON.stringify(result.updatedAt)},"place":${JSON.stringify(result.place)},"items":[\n${body}\n]}\n`, "utf8");
const zero = items.filter((item) => item.ec === 0).length;
console.log(`press-stock.json: ${items.length} SKU (EC在庫0: ${zero}件, プレス在庫合計 ${items.reduce((s, i) => s + i.press, 0)})`);
