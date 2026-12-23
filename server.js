const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { URL } = require("node:url");

const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, "data", "products.json");
const GLOBAL_DATA_FILE = path.join(ROOT, "data", "global-products.json");
const VARIATIONS_FILE = path.join(ROOT, "data", "variations.json");
const PORT = Number(process.env.PORT || 3000);
const SITEMAP = "https://japan.mango.com/sitemap_commodity.xml";
const BASE = "https://japan.mango.com";
const GLOBAL_PRODUCT_SOURCES = [
  "https://shop.mango.com/gb/en/search/women",
  "https://shop.mango.com/gb/en/h/women",
  "https://shop.mango.com/gb/en/c/women/new-now/56b5c5ed"
];
const CRAWL_LIMIT = Number(process.env.CRAWL_LIMIT || 0);
const CRAWL_CONCURRENCY = Number(process.env.CRAWL_CONCURRENCY || 40);
const headers = { "user-agent": process.env.CRAWLER_USER_AGENT || "MangoMonitor/1.0 (+local product monitor)" };
let crawlState = { status: "idle", startedAt: null, finishedAt: null, count: 0, error: null };

async function readProducts() {
  try {
    return JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { updatedAt: null, products: [] };
    throw error;
  }
}

async function readGlobalProducts() {
  try {
    return JSON.parse(await fs.readFile(GLOBAL_DATA_FILE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { updatedAt: null, products: [] };
    throw error;
  }
}

async function writeProducts(value) {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(value, null, 2), "utf8");
}

async function writeGlobalProducts(value) {
  await fs.mkdir(path.dirname(GLOBAL_DATA_FILE), { recursive: true });
  await fs.writeFile(GLOBAL_DATA_FILE, JSON.stringify(value, null, 2), "utf8");
}

function decodeHtml(value) {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function stripTags(value) {
  return decodeHtml(value.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

// 商品名の英字部分(例: "Tシャツ .-- MORI (ブラウン)" → "MORI")。
// 「.--」より前は商品の種類(Tシャツ、ショルダーバッグ M など)で、英字が混ざるため、「.--」より後ろだけから取る
function englishKey(name) {
  const text = String(name || "");
  const part = text.includes(".--") ? text.split(".--").slice(1).join(" ") : text;
  return (part.match(/[A-Za-z][A-Za-z0-9'&+\-/ ]*/g) || []).join(" ")
    .replace(/[^A-Za-z0-9]+/g, " ").trim().toUpperCase();
}

function firstDigit(value) {
  return value.match(/\d/)?.[0] || "";
}

function displayGroupKey(product) {
  return `${product.englishKey}\u0000${product.brandItemFirstDigit || product.productNumber}`;
}

function firstMatch(html, expressions) {
  for (const expression of expressions) {
    const match = html.match(expression);
    if (match && match[1]) return stripTags(match[1]);
  }
  return "";
}

function parseJsonLd(html) {
  const scripts = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const script of scripts) {
    try {
      const value = JSON.parse(script[1].trim());
      const candidates = Array.isArray(value) ? value : [value, ...(value["@graph"] || [])];
      const product = candidates.find((item) => item && (item["@type"] === "Product" || item.name));
      if (product) return product;
    } catch {
      // A malformed JSON-LD block should not prevent other extraction strategies.
    }
  }
  return {};
}

function parseProduct(url, html) {
  const json = parseJsonLd(html);
  const brandCode = firstMatch(html, [
    /<input[^>]+id=["']brandCode["'][^>]+value=["']([^"']+)/i
  ]);
  const brandName = firstMatch(html, [
    /<input[^>]+id=["']searchBrandName["'][^>]+value=["']([^"']+)/i,
    /<p[^>]+class=["']brandName["'][^>]*>([^<{]+)<\/p>/i
  ]).toUpperCase();
  const name = stripTags(String(json.name || firstMatch(html, [
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i,
    /<h1[^>]*>([\s\S]*?)<\/h1>/i,
    /<title[^>]*>([\s\S]*?)<\/title>/i
  ])));
  const image = typeof json.image === "string" ? json.image : Array.isArray(json.image) ? json.image[0] : firstMatch(html, [
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i
  ]);
  const urlProductNumber = url.match(/\/commodity\/[^/]+\/([^/]+)\/?$/i)?.[1] || "";
  const productNumber = urlProductNumber || firstMatch(html, [
    /(?:商品番号|Product\s*(?:code|number)|Ref(?:erence)?)[^<:：]{0,30}[:：]?\s*([A-Z0-9-]{5,})/i
  ]) || url.match(/\/([^/]+)\/?$/)?.[1] || "";
  const brandItemRow = html.match(/<tr[^>]*class=["'][^"']*-brandItemCode[^"']*["'][^>]*>([\s\S]*?)<\/tr>/i)?.[1] || "";
  const brandItemNumber = stripTags(brandItemRow.replace(/<th[\s\S]*?<\/th>/i, "")).trim();
  const relatedSections = [...html.matchAll(/<section[^>]*(?:id=["']related_product["']|related|recommend|おすすめ|関連)[^>]*>([\s\S]*?)<\/section>/gi)]
    .map((match) => match[1]);
  const relatedNames = relatedSections.flatMap((section) => [
    ...section.matchAll(/<img[^>]+alt=["']([^"']+)["']/gi)
  ].map((match) => stripTags(match[1])));
  return {
    name,
    image,
    productNumber,
    brandItemNumber,
    brandItemFirstDigit: firstDigit(brandItemNumber),
    url,
    brandCode,
    brandName,
    englishKey: englishKey(name),
    relatedNames,
    variationProductNumbers: []
  };
}

async function fetchText(url, attempt = 0) {
  try {
    const response = await fetch(url, { headers, redirect: "follow" });
    if (!response.ok) {
      const error = new Error(`${response.status} ${response.statusText} (${url})`);
      error.retryable = response.status === 429 || response.status >= 500;
      throw error;
    }
    return await response.text();
  } catch (error) {
    if (attempt < 2 && (error.retryable !== false)) {
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      return fetchText(url, attempt + 1);
    }
    throw error;
  }
}

// 英字名の最後の数字だけが違う商品(IVY と IVY1 など)は、同じ名前のグループにまとめる。
// 商品の種類(「.--」より前)と、ブランド商品番号の頭の数字も同じものだけを対象にする。
// グループの名前は数字なしの形にそろえ、そろえる前の名前は nameNote に残す(画面で「名前違い」の印を出すため)
function canonicalizeNameVariants(products) {
  const trimDigits = (key) => key.replace(/\s*\d+$/, "");
  const buckets = new Map();
  for (const product of products) {
    if (!product.englishKey) continue;
    const base = trimDigits(product.englishKey);
    if (!base) continue;
    const type = String(product.name || "").split(".--")[0].trim();
    const key = [type, base, product.brandItemFirstDigit || ""].join("\u0000");
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(product);
  }
  let changed = 0;
  for (const items of buckets.values()) {
    const keys = [...new Set(items.map((item) => item.englishKey))];
    if (keys.length < 2) continue;
    const base = trimDigits(keys[0]);
    const canonical = keys.includes(base) ? base : [...keys].sort((a, b) => a.length - b.length)[0];
    for (const item of items) {
      if (item.englishKey === canonical) continue;
      item.nameNote = item.englishKey;
      item.englishKey = canonical;
      changed += 1;
    }
  }
  return changed;
}

// 色違い(同じ商品の別の色)は1つにまとめ、代表の1点だけを残す。
// 色違いどうしは、お互いを「色違い」として挙げ合うため、挙げられた側をすべて除くと、複数の色がある商品が1つも残らない。
function representativeProducts(products) {
  const parent = new Map();
  const find = (code) => {
    if (!parent.has(code)) parent.set(code, code);
    let root = code;
    while (parent.get(root) !== root) root = parent.get(root);
    let current = code;
    while (parent.get(current) !== root) {
      const next = parent.get(current);
      parent.set(current, root);
      current = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  for (const product of products) {
    find(product.productNumber);
    for (const code of product.variationProductNumbers || []) union(product.productNumber, code);
  }
  // 色違いは、商品ページにある品番(8桁の数字)が同じ。日本サイトの色違いAPIが取得できなかったり古かったりしても、つながるようにする
  const byItemCode = new Map();
  let linkedByItemCode = 0;
  for (const product of products) {
    const itemCode = String(product.brandItemNumber || "").match(/^\s*(\d{6,})/)?.[1];
    if (!itemCode) continue;
    const key = `${product.brandCode}:${itemCode}`;
    if (byItemCode.has(key)) {
      if (find(byItemCode.get(key)) !== find(product.productNumber)) linkedByItemCode += 1;
      union(byItemCode.get(key), product.productNumber);
    } else byItemCode.set(key, product.productNumber);
  }
  console.log(`Colour variants linked by item code only: ${linkedByItemCode}`);
  const best = new Map();
  for (const product of products) {
    const root = find(product.productNumber);
    const current = best.get(root);
    if (!current || product.productNumber < current.productNumber) best.set(root, product);
  }
  const keep = new Set([...best.values()].map((product) => product.productNumber));
  return products.filter((product) => keep.has(product.productNumber));
}

// 日本サイトの新着順の一覧(1ページ120件)から、新しい順に商品のURLを集める
async function fetchNewArrivalUrls(pages = 5) {
  const urls = [];
  const seen = new Set();
  for (let page = 1; page <= pages; page += 1) {
    try {
      const html = await fetchText(`${BASE}/search/?alignmentSequence=news%20from%20date%28text%29%3Adescending&currentPage=${page}`);
      let fresh = 0;
      for (const match of html.matchAll(/\/commodity\/([A-Z0-9]+)\/(MA[0-9A-Z]+)/g)) {
        if (seen.has(match[2])) continue;
        seen.add(match[2]);
        urls.push(`${BASE}/commodity/${match[1]}/${match[2]}/`);
        fresh += 1;
      }
      if (!fresh) break;
    } catch (error) {
      console.warn(`New-arrival listing page ${page} failed: ${error.message}`);
      break;
    }
  }
  return urls;
}

// 成功したら色違いの品番の一覧(なければ空)、失敗したら null を返す。失敗を「色違いなし」とは扱わない
async function fetchVariationProductNumbers(productNumber) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const response = JSON.parse(await fetchText(`${BASE}/commodity/${productNumber}/colors`));
      return (response.relatedCommodityStocks || [])
        .map((item) => item.commodityCode)
        .filter((code) => code && code !== productNumber);
    } catch (error) {
      if (attempt === 3) console.warn(`Variation lookup failed for ${productNumber}: ${error.message}`);
      else await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
  return null;
}

const VARIATION_REFRESH_DAYS = 7;
function variationDueToday(productNumber) {
  let hash = 0;
  for (const character of String(productNumber)) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash % VARIATION_REFRESH_DAYS === Math.floor(Date.now() / 86400000) % VARIATION_REFRESH_DAYS;
}

async function readVariationCache() {
  try {
    return JSON.parse(await fs.readFile(VARIATIONS_FILE, "utf8")).variations || {};
  } catch (error) {
    return {};
  }
}

async function mapConcurrent(values, worker, concurrency) {
  const results = new Array(values.length);
  let nextIndex = 0;
  async function consume() {
    while (true) {
      const index = nextIndex++;
      if (index >= values.length) return;
      results[index] = await worker(values[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, consume));
  return results;
}

function extractGlobalProductUrls(html, sourceUrl = "") {
  const urls = new Set();
  const seen = new Set();
  const record = (value) => {
    if (!value || !/\/gb\/en\//.test(value)) return;
    const absolute = value.startsWith("http") ? value : `https://shop.mango.com${value.startsWith("/") ? value : `/${value}`}`;
    const normalized = absolute
      .replace(/\\+$/g, "")
      .replace(/[#?].*$/, "")
      .replace(/\/$/, "");
    if (!/\/gb\/en\/p\//.test(normalized)) return;
    if (seen.has(normalized)) return;
    seen.add(normalized);
    urls.add(normalized);
  };

  for (const pattern of [
    /https?:\/\/shop\.mango\.com\/gb\/en\/p\/[^\s"'<>]+/gi,
    /\/gb\/en\/p\/[^\s"'<>]+/gi,
    /(?:href|data-href|content|src|data-url|product-url|productUrl)=["']([^"']+)["']/gi,
    /https?:\\\/\\\/shop\\.mango\\.com\\\/gb\\\/en\\\/p\\\/[^"\\]+/gi,
    /\\\/gb\\\/en\\\/p\\\/[^"\\]+/gi
  ]) {
    for (const match of html.matchAll(pattern)) {
      const value = (match[1] || match[0])
        .replace(/\\\//g, "/")
        .replace(/\\u002f/gi, "/")
        .replace(/\\u003f/gi, "?");
      record(value.replace(/^"|^'|"$|'$/g, ""));
    }
  }

  if (sourceUrl && /\/gb\/en\/p\//.test(sourceUrl)) {
    const sourceProductNumber = [...sourceUrl.matchAll(/\/(\d{8})\b/g)].at(-1)?.[1];
    const sourceCode = sourceProductNumber || "";
    if (sourceCode) {
      const sourceCandidate = sourceUrl.replace(/\/(\d{8})\b/, `/${sourceCode}`);
      record(sourceCandidate);
    }
  }

  return [...urls];
}

function extractGlobalRelatedUrls(html, sourceUrl) {
  const markers = [...html.matchAll(/see\s*look/gi)];
  const sections = markers.map((match) => html.slice(match.index, match.index + 120000));
  const urls = new Set();
  for (const sectionHtml of sections) {
    for (const url of extractGlobalProductUrls(sectionHtml)) {
      if (url !== sourceUrl) urls.add(url);
    }
  }
  return [...urls].slice(0, 24);
}

function extractGlobalRelatedProductNumbers(html, sourceUrl) {
  const sourceNumber = [...sourceUrl.matchAll(/\/(\d{8})\b/g)].at(-1)?.[1] || "";
  const totalLook = html.match(/\\?"totalLook\\?"\s*:\s*\[([\s\S]*?)\]/i)?.[1] || "";
  const products = [];
  for (const match of totalLook.matchAll(/\\?"productId\\?"\s*:\s*\\?"(\d{8})\\?"[\s\S]*?\\?"colorId\\?"\s*:\s*\\?"([^"\\]+)\\?"/gi)) {
    if (match[1] !== sourceNumber) {
      products.push({ productNumber: match[1], colorId: match[2] });
    }
  }
  return products.slice(0, 24);
}

function extractGlobalProductNumbers(html) {
  const numbers = new Set();
  for (const match of html.matchAll(/\\?"productId\\?"\s*:\s*\\?"(\d{8})\\?"/gi)) {
    numbers.add(match[1]);
  }
  return [...numbers];
}

function parseGlobalProduct(url, html) {
  const title = firstMatch(html, [
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i,
    /<h1[^>]*>([\s\S]*?)<\/h1>/i,
    /<title[^>]*>([\s\S]*?)<\/title>/i
  ]);
  const image = firstMatch(html, [
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i,
    /<img[^>]+src=["']([^"']+)["'][^>]*>/i
  ]);
  const productNumber = [...url.matchAll(/\/(\d{8})\b/g)].at(-1)?.[1] || "";
  const colorId = [...url.matchAll(/\/([^/]+)\/[^/]+$/g)].at(-1)?.[1] || "";
  const baseCode = productNumber.match(/\d{8}/)?.[0] || "";
  if (!productNumber || !baseCode || !title) return null;
  return {
    name: stripTags(title).replace(/\s*\|\s*MANGO.*$/i, "").trim(),
    image,
    productNumber: productNumber,
    baseCode,
    globalCode: baseCode,
    colorId,
    url,
    relatedUrls: [],
    relatedProductNumbers: extractGlobalRelatedProductNumbers(html, url)
  };
}

async function fetchGlobalApiProduct(productNumber, requestedColorId = "") {
  const apiUrl = `https://online-orchestrator.mango.com/v4/products?channelId=shop&countryIso=GB&languageIso=en&productId=${productNumber}`;
  const data = JSON.parse(await fetchText(apiUrl));
  const color = data.colors?.find((entry) => String(entry.id) === String(requestedColorId)) || data.colors?.[0];
  const colorId = color?.id || "99";
  const lookImages = color?.looks?.["00"]?.images || {};
  const imagePath = Object.values(lookImages).find((entry) => entry?.img)?.img;
  const productPath = String(data.url || "").replace(/\/$/, "");
  if (!data.reference || !productPath) return null;
  return {
    name: data.nameEn || data.name || `MANGO ${productNumber}`,
    image: imagePath ? `${data.assetsDomain || "https://media.mango.com"}${imagePath}?wid=1024` : "",
    productNumber: String(data.reference),
    baseCode: String(data.reference),
    globalCode: String(data.reference),
    colorId: String(colorId),
    colorName: color?.nameEn || color?.name || "",
    url: `https://shop.mango.com${productPath}/${colorId}/00`,
    relatedUrls: [],
    relatedProductNumbers: []
  };
}

function normalizeComparisonName(value) {
  if (!value) return "";
  return String(value)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeBrandBaseCode(value) {
  if (!value) return "";
  const match = String(value).match(/(\d{8})/);
  return match ? match[1] : "";
}

function japanProductUrlForGlobal(globalProduct, japanProducts) {
  const globalCode = normalizeBrandBaseCode(globalProduct.baseCode || globalProduct.productNumber);
  const normalizeColor = (value) => String(value || "").toUpperCase().replace(/^0+(?=\d)/, "");
  const globalColor = normalizeColor(globalProduct.colorId);
  if (!globalCode || !globalColor) return "";
  const match = (japanProducts || []).find((item) => {
    const brandMatch = String(item.brandItemNumber || "").match(/(\d{8})\s+([A-Z0-9]+)/i);
    const itemCode = brandMatch?.[1] || "";
    const sameCode = itemCode === globalCode;
    return brandMatch
      && sameCode
      && normalizeColor(brandMatch[2]) === globalColor;
  });
  return match?.url || "";
}

async function crawlGlobalProducts(japanProducts = []) {
  const products = [];
  const visited = new Set();
  const productByUrl = new Map();
  for (const source of GLOBAL_PRODUCT_SOURCES) {
    try {
      const html = await fetchText(source);
      const candidateUrls = extractGlobalProductUrls(html, source);
      for (const productUrl of candidateUrls) {
        if (visited.has(productUrl)) continue;
        visited.add(productUrl);
        try {
          const detailHtml = await fetchText(productUrl);
          const product = parseGlobalProduct(productUrl, detailHtml);
          if (product && product.baseCode) {
            products.push(product);
            productByUrl.set(productUrl, product);
          }
        } catch (error) {
          console.warn(`Skipping global product ${productUrl}: ${error.message}`);
        }
      }
      if (source.includes("/new-now/")) {
        for (const productNumber of extractGlobalProductNumbers(html)) {
          if (products.length >= 100) break;
          if ([...productByUrl.values()].some((product) => product.baseCode === productNumber)) continue;
          try {
            const apiProduct = await fetchGlobalApiProduct(productNumber);
            if (!apiProduct || !apiProduct.url) continue;
            const detailHtml = await fetchText(apiProduct.url);
            const product = parseGlobalProduct(apiProduct.url, detailHtml) || apiProduct;
            if (product && product.baseCode) {
              products.push(product);
              productByUrl.set(apiProduct.url, product);
            }
          } catch (error) {
            console.warn(`Skipping global new-arrival product ${productNumber}: ${error.message}`);
          }
        }
      }
    } catch (error) {
      console.warn(`Global catalog source failed: ${source} :: ${error.message}`);
    }
  }
  const deduped = products.filter((product, index, array) => array.findIndex((entry) => entry.baseCode === product.baseCode) === index);
  if (!deduped.length) {
    console.warn("Global crawl returned no products (blocked?). Keeping existing global-products.json.");
    return readGlobalProducts();
  }
  for (const product of deduped) {
    for (const relatedUrl of product.relatedUrls || []) {
      if (productByUrl.has(relatedUrl)) continue;
      try {
        const relatedHtml = await fetchText(relatedUrl);
        const relatedProduct = parseGlobalProduct(relatedUrl, relatedHtml);
        if (relatedProduct && relatedProduct.baseCode) productByUrl.set(relatedUrl, relatedProduct);
      } catch (error) {
        console.warn(`Skipping global related product ${relatedUrl}: ${error.message}`);
      }
    }
    for (const relatedProduct of product.relatedProductNumbers || []) {
      const relatedNumber = relatedProduct.productNumber;
      const relatedKey = `api:${relatedNumber}:${relatedProduct.colorId}`;
      if (productByUrl.has(relatedKey)) continue;
      try {
        const candidate = await fetchGlobalApiProduct(relatedNumber, relatedProduct.colorId);
        if (candidate && candidate.baseCode) productByUrl.set(relatedKey, candidate);
      } catch (error) {
        console.warn(`Skipping global SEE LOOK product ${relatedNumber}: ${error.message}`);
      }
    }
  }

  const matches = deduped.map((globalProduct) => {
    const baseCode = globalProduct.baseCode || normalizeBrandBaseCode(globalProduct.productNumber || globalProduct.url || "");
    const related = (japanProducts || []).filter((item) => {
      const itemBaseCode = normalizeBrandBaseCode(item.brandItemNumber || item.brandItemFirstDigit || item.productNumber || "");
      if (itemBaseCode !== baseCode) return false;
      const sameName = normalizeComparisonName(item.name || "") === normalizeComparisonName(globalProduct.name || "");
      const sameEnglishKey = englishKey(item.name || "") && englishKey(globalProduct.name || "") && englishKey(item.name || "") === englishKey(globalProduct.name || "");
      return !sameName && !sameEnglishKey;
    });
    const isAlreadyRegisteredInJapan = (candidate) => (japanProducts || []).some((item) =>
      (item.relatedNames || []).some((name) =>
        normalizeComparisonName(name) === normalizeComparisonName(candidate.name)
      )
    );
    const relatedGlobal = (globalProduct.relatedUrls || [])
      .map((url) => productByUrl.get(url))
      .filter(Boolean)
      .filter((candidate) => candidate.baseCode !== globalProduct.baseCode)
      .filter((candidate) => !isAlreadyRegisteredInJapan(candidate))
      .map(({ relatedUrls, ...candidate }) => candidate);
    const apiRelatedGlobal = (globalProduct.relatedProductNumbers || [])
      .map((entry) => productByUrl.get(`api:${entry.productNumber}:${entry.colorId}`))
      .filter(Boolean)
      .filter((candidate) => candidate.baseCode !== globalProduct.baseCode || candidate.colorId !== globalProduct.colorId)
      .filter((candidate) => !isAlreadyRegisteredInJapan(candidate))
      .map(({ relatedUrls, relatedProductNumbers, ...candidate }) => candidate);
    const uniqueRelatedGlobal = [...relatedGlobal, ...apiRelatedGlobal]
      .filter((candidate, index, candidates) => candidates.findIndex((entry) => entry.baseCode === candidate.baseCode) === index);
    const relatedGlobalWithJapanUrl = uniqueRelatedGlobal.map((candidate) => ({
      ...candidate,
      japanUrl: japanProductUrlForGlobal(candidate, japanProducts)
    })).filter((candidate) => candidate.japanUrl);
    const japanUrl = japanProductUrlForGlobal(globalProduct, japanProducts);
    return {
      main: {
        ...globalProduct,
        japanUrl
      },
      related,
      relatedGlobal: relatedGlobalWithJapanUrl,
      baseCode,
      hasJapanRelations: Boolean(japanUrl && relatedGlobalWithJapanUrl.length)
    };
  }).filter((entry) => entry.baseCode && entry.hasJapanRelations);

  const result = {
    updatedAt: new Date().toISOString(),
    products: deduped.map(({ relatedUrls, ...product }) => product).slice(0, 700),
    matches
  };
  await writeGlobalProducts(result);
  await fs.writeFile(path.join(ROOT, "public", "global-products.json"), JSON.stringify(result, null, 2), "utf8");
  return result;
}

async function crawl() {
  if (crawlState.status === "running") return;
  crawlState = { status: "running", startedAt: new Date().toISOString(), finishedAt: null, count: 0, error: null };
  try {
    const sitemap = await fetchText(SITEMAP);
    const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    // サイトマップには、新商品がまだ載っていないことがあるため、新着順の一覧ページからも商品を集めて足す
    const newArrivalUrls = await fetchNewArrivalUrls();
    const sitemapCodes = new Set(sitemapUrls.map((url) => url.match(/\/commodity\/[^/]+\/([^/]+)\/?$/)?.[1]).filter(Boolean));
    const addedFromListing = newArrivalUrls.filter((url) => !sitemapCodes.has(url.match(/\/commodity\/[^/]+\/([^/]+)\/?$/)?.[1]));
    console.log(`New arrivals: ${newArrivalUrls.length} found in listing, ${addedFromListing.length} not in the sitemap`);
    const allUrls = [...addedFromListing, ...sitemapUrls];
    const urls = CRAWL_LIMIT > 0 ? allUrls.slice(0, CRAWL_LIMIT) : allUrls;
    const previous = await readProducts();
    const previouslySeen = new Set(previous.displayedMainProductNumbers || []);
    const variationCache = await readVariationCache();
    const variations = {};
    // 色違いは後から登録されることがある。「色違いなし」と保存された商品は、毎回取り直す(色違いありの商品だけ7日ごと)
    let variationFallback = 0;
    let variationUnknown = 0;
    const products = (await mapConcurrent(urls, async (url) => {
      try {
        const product = parseProduct(url, await fetchText(url));
        // 色違いの結果は保存しておき、毎回は取り直さない。商品ごとに決まった曜日(7日で一巡)と、保存のない新しい商品だけ、取りに行く。
        // 色違いは、お互いを挙げ合うため、新しい色が加わっても、その新しい商品の取得で、古い商品とつながる
        const cached = variationCache[product.productNumber];
        const looked = cached && cached.length > 0 && !variationDueToday(product.productNumber) ? cached : await fetchVariationProductNumbers(product.productNumber);
        if (looked) {
          product.variationProductNumbers = looked;
        } else if (cached) {
          product.variationProductNumbers = variationCache[product.productNumber];
          variationFallback += 1;
        } else {
          product.variationProductNumbers = [];
          variationUnknown += 1;
        }
        variations[product.productNumber] = product.variationProductNumbers;
        const isMangoBrand = product.brandCode === "MA1658" && product.brandName === "MANGO";
        return product.name && product.englishKey && isMangoBrand ? product : null;
      } catch (error) {
        console.warn(`Skipping ${url}: ${error.message}`);
        return null;
      }
    }, CRAWL_CONCURRENCY)).filter(Boolean);
    console.log(`Variations: ${variationFallback} from cache after a failed lookup, ${variationUnknown} unknown`);
    // 色違いを調べられなかった商品が多いと、色違いが別々の商品として出てしまうため、データを公開せずに、クロールを失敗として終える(前回のデータを残す)
    if (variationUnknown > Math.max(5, products.length * 0.01)) {
      throw new Error(`色違いの取得に失敗した商品が多すぎます(${variationUnknown}件)。前回のデータを残します。`);
    }
    await fs.writeFile(VARIATIONS_FILE, JSON.stringify({ updatedAt: new Date().toISOString(), variations }), "utf8");
    const eligibleProducts = representativeProducts(products);
    const eligibleCodes = new Set(eligibleProducts.map((product) => product.productNumber));
    console.log(`Name variants merged into groups: ${canonicalizeNameVariants(eligibleProducts)}`);
    const eligibleGroups = new Map();
    for (const product of eligibleProducts) {
      const key = displayGroupKey(product);
      if (!eligibleGroups.has(key)) eligibleGroups.set(key, []);
      eligibleGroups.get(key).push(product);
    }
    const matchedCandidates = eligibleProducts.filter((product) => {
      const sameNameProducts = eligibleGroups.get(displayGroupKey(product)) || [];
      const hasSameRelated = product.relatedNames.some((related) => englishKey(related).replace(/\s*\d+$/, "") === product.englishKey.replace(/\s*\d+$/, ""));
      return sameNameProducts.length > 1 && !hasSameRelated;
    });
    // 同じ名前のグループの中に、日本サイトで同名の関連が付いていない商品が1つでもあれば、そのグループを出す。
    // すでにお互いが関連付いている商品(例: パンツとスカート)は、関連付いていない商品(例: ジャケット)の相手として、あとに並べる
    const matchedGroups = new Map();
    for (const product of matchedCandidates) {
      const key = displayGroupKey(product);
      if (!matchedGroups.has(key)) matchedGroups.set(key, []);
      matchedGroups.get(key).push(product);
    }
    const matched = [...matchedGroups.entries()]
      .flatMap(([key, items]) => {
        const already = new Set(items.map((item) => item.productNumber));
        const linked = (eligibleGroups.get(key) || []).filter((item) => !already.has(item.productNumber));
        return [...items, ...linked];
      })
      .map(({ variationProductNumbers, ...product }) => product);
    const displayBuckets = new Map();
    for (const product of matched) {
      const bucketKey = displayGroupKey(product);
      if (!displayBuckets.has(bucketKey)) displayBuckets.set(bucketKey, []);
      displayBuckets.get(bucketKey).push(product);
    }
    const displayGroups = [...displayBuckets.entries()]
      .map(([, items]) => {
        const newItems = items.filter((item) => !previouslySeen.has(item.productNumber));
        if (!newItems.length) return null;
        const main = newItems[0];
        return { englishKey: main.englishKey, main, related: items.filter((item) => item !== main) };
      }).filter(Boolean);
    const displayedMainProductNumbers = [...new Set([
      ...previouslySeen,
      ...displayGroups.map((group) => group.main.productNumber)
    ])];
    const result = {
      updatedAt: new Date().toISOString(),
      products: matched,
      groups: displayGroups,
      newCount: displayGroups.length,
      displayedMainProductNumbers,
      scanned: products.length
    };
    await writeProducts(result);
    await fs.writeFile(path.join(ROOT, "public", "products.json"), JSON.stringify(result, null, 2), "utf8");
    await fs.writeFile(path.join(ROOT, "public", "japan-index.json"), JSON.stringify({
      updatedAt: result.updatedAt,
      // グローバル関連付けは色ごとに照合するため、まとめた色違いも variant の印を付けて残す
      products: [...eligibleProducts, ...products.filter((product) => !eligibleCodes.has(product.productNumber))]
        .map(({ name, productNumber, brandItemNumber, url, relatedNames }) => ({
          name, productNumber, brandItemNumber, url, relatedNames,
          ...(eligibleCodes.has(productNumber) ? {} : { variant: true })
        }))
    }), "utf8");
    await crawlGlobalProducts(eligibleProducts);
    crawlState = { ...crawlState, status: "idle", finishedAt: new Date().toISOString(), count: matched.length };
  } catch (error) {
    crawlState = { ...crawlState, status: "error", finishedAt: new Date().toISOString(), error: error.message };
  }
}

function nextFourAmJst() {
  const now = new Date();
  const japanNow = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const targetJapanUtc = Date.UTC(
    japanNow.getUTCFullYear(),
    japanNow.getUTCMonth(),
    japanNow.getUTCDate(),
    4, 0, 0, 0
  ) - 9 * 60 * 60 * 1000;
  const target = new Date(targetJapanUtc <= now.getTime() ? targetJapanUtc + 24 * 60 * 60 * 1000 : targetJapanUtc);
  return target.getTime() - now.getTime();
}

function schedule() {
  setTimeout(() => { crawl(); schedule(); }, nextFourAmJst());
}

async function serve(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);
  if (requestUrl.pathname === "/api/products") {
    response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    return response.end(JSON.stringify(await readProducts()));
  }
  if (requestUrl.pathname === "/api/status") {
    response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    return response.end(JSON.stringify(crawlState));
  }
  if (requestUrl.pathname === "/api/crawl" && request.method === "POST") {
    crawl();
    response.writeHead(202, { "content-type": "application/json; charset=utf-8" });
    return response.end(JSON.stringify({ accepted: true }));
  }
  const relative = requestUrl.pathname === "/" ? "index.html" : requestUrl.pathname.replace(/^\/+/, "");
  const file = path.join(ROOT, "public", relative);
  if (!file.startsWith(path.join(ROOT, "public"))) {
    response.writeHead(403); return response.end("Forbidden");
  }
  try {
    const content = await fs.readFile(file);
    const type = file.endsWith(".css") ? "text/css" : file.endsWith(".js") ? "text/javascript" : "text/html";
    response.writeHead(200, { "content-type": `${type}; charset=utf-8` });
    response.end(content);
  } catch {
    response.writeHead(404); response.end("Not found");
  }
}

const server = http.createServer((request, response) => serve(request, response).catch((error) => {
  response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify({ error: error.message }));
}));

if (process.argv.includes("--crawl")) {
  crawl().then(() => process.exit(crawlState.status === "error" ? 1 : 0));
} else {
  server.listen(PORT, () => console.log(`Mango Monitor: http://localhost:${PORT}`));
  schedule();
}
