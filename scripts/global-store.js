// グローバル商品の蓄積データ(data/global-store.json)。
// 1回の収集(data/global-raw.json)で運べる件数には上限があるため、収集のたびに上書きせず、色ごとに足していく。
const { colorKey, japanIndex, buildGlobalResult } = require("../public/tools/global-match.js");

const KEEP_DAYS = 45;
const RETRY_MISSING_DAYS = 14;
const DAY = 86400000;

function emptyStore() {
  return { mergedAt: "", products: {}, candidates: {} };
}

// raw.candidates の null は「グローバルに、その色の商品が無かった」の記録
function mergeRaw(store, raw) {
  const at = raw && raw.collectedAt;
  if (!at || (store.mergedAt && at <= store.mergedAt)) return false;
  for (const [key, value] of Object.entries(raw.candidates || {})) {
    const [code, color] = key.split(":");
    store.candidates[colorKey(code, color)] = value ? { ...value, seenAt: at } : { missing: true, seenAt: at };
  }
  const collected = new Set();
  for (const { relatedUrls, ...product } of raw.products || []) {
    if (!product.baseCode || !product.colorId) continue;
    const key = colorKey(product.baseCode, product.colorId);
    collected.add(key);
    store.products[key] = { ...product, seenAt: at };
  }
  // 以前はあったが、今回「無い」と分かった色は、外す
  for (const [key, value] of Object.entries(store.candidates)) {
    if (value.missing && value.seenAt === at && !collected.has(key)) delete store.products[key];
  }
  store.mergedAt = at;
  const oldest = new Date(new Date(at).getTime() - KEEP_DAYS * DAY).toISOString();
  for (const group of [store.products, store.candidates]) {
    for (const [key, value] of Object.entries(group)) if (value.seenAt < oldest) delete group[key];
  }
  return true;
}

function rawFromStore(store) {
  const candidates = {};
  const strip = ({ seenAt, relatedProductNumbers, ...item }) => item;
  for (const [key, value] of Object.entries(store.products)) candidates[key] = strip(value);
  for (const [key, value] of Object.entries(store.candidates)) if (!value.missing) candidates[key] = strip(value);
  return { collectedAt: store.mergedAt, products: Object.values(store.products).map(({ seenAt, ...product }) => product), candidates };
}

// 収集する側が「まだ見ていない色」「古い色」を選ぶための一覧。日付は 1970年からの日数
function buildCoverage(store, japanProducts) {
  const day = (iso) => Math.floor(new Date(iso).getTime() / DAY);
  const japan = japanIndex(japanProducts);
  const retryBefore = new Date(new Date(store.mergedAt || 0).getTime() - RETRY_MISSING_DAYS * DAY).toISOString();
  const products = {};
  const missing = {};
  for (const [key, value] of Object.entries(store.products)) products[key] = day(value.seenAt);
  for (const [key, value] of Object.entries(store.candidates)) if (value.missing && !products[key]) missing[key] = day(value.seenAt);
  const wanted = new Set();
  for (const [key, product] of Object.entries(store.products)) {
    if (!japan.has(key)) continue;
    for (const related of product.relatedProductNumbers || []) {
      const relatedKey = colorKey(related.productNumber, related.colorId);
      const known = store.candidates[relatedKey];
      if (!japan.has(relatedKey) || store.products[relatedKey]) continue;
      if (!known || (known.missing && known.seenAt < retryBefore)) wanted.add(`${related.productNumber}:${related.colorId}`);
    }
  }
  return { updatedAt: store.mergedAt, products, missing, wanted: [...wanted] };
}

function buildFromStore(store, japanProducts) {
  return buildGlobalResult(rawFromStore(store), japanProducts);
}

module.exports = { emptyStore, mergeRaw, buildCoverage, buildFromStore };
