// shop.mango.com/gb/en/ のページをブラウザで開いた状態で、DevToolsのコンソールに貼り付けて実行する。
// 完了すると global-raw.json がダウンロードされる。
(async () => {
  const SOURCES = [
    "https://shop.mango.com/gb/en/search/women",
    "https://shop.mango.com/gb/en/h/women",
    "https://shop.mango.com/gb/en/c/women/new-now/56b5c5ed"
  ];
  // 毎日の自動収集(auto-global.ps1)のときだけ、カテゴリ別の一覧も収集する
  const DAILY = window.__mangoDaily === true;
  // 毎日の自動収集には、時間の予算がある。遅い日でも、途中までの結果を公開できるよう、時間が来たら残りを打ち切る
  const softDeadline = Number(window.__mangoSoftDeadline) || 0;
  const hardDeadline = Number(window.__mangoHardDeadline) || 0;
  const pastSoft = () => softDeadline > 0 && Date.now() > softDeadline;
  const pastHard = () => hardDeadline > 0 && Date.now() > hardDeadline;
  let cutShort = false;
  const CATEGORY_SOURCES = [
    "https://shop.mango.com/gb/en/c/women/coats/d1b967bc",
    "https://shop.mango.com/gb/en/c/women/jeans/164d8c42",
    "https://shop.mango.com/gb/en/c/women/jumpers-and-cardigans/f9a8c868",
    "https://shop.mango.com/gb/en/c/women/dresses-and-jumpsuits/e6bb8705",
    "https://shop.mango.com/gb/en/c/women/jackets/5ef3ad3b",
    "https://shop.mango.com/gb/en/c/women/trousers/0bf28b3b",
    "https://shop.mango.com/gb/en/c/women/blazers/193c791e",
    "https://shop.mango.com/gb/en/c/women/trench-coats-and-parkas/f899ebfd",
    "https://shop.mango.com/gb/en/c/women/shirts---blouses/b8003173",
    "https://shop.mango.com/gb/en/c/women/co-ords/0b7f9751",
    "https://shop.mango.com/gb/en/c/women/skirts/a1a0d939",
    "https://shop.mango.com/gb/en/c/women/tops/227371cd",
    "https://shop.mango.com/gb/en/c/women/t-shirts/8e23bdfb",
    "https://shop.mango.com/gb/en/c/women/knitting/7e46863e",
    "https://shop.mango.com/gb/en/c/women/leather/59141c0c",
    "https://shop.mango.com/gb/en/c/women/pyjamas/1ca642a2"
  ];
  if (DAILY) SOURCES.push(...CATEGORY_SOURCES);
  const MAX_PRODUCTS = DAILY ? 240 : 150;
  const HARD_CAP = DAILY ? 650 : 420;
  const SHOP = "https://shop.mango.com";
  const DELAY_MS = 400;
  const API = "https://online-orchestrator.mango.com/v4/products?channelId=shop&countryIso=GB&languageIso=en&productId=";

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const FINDER_ORIGIN = "https://amikitamura285.github.io";
  const banner = document.createElement("div");
  banner.id = "mango-finder-banner";
  banner.style.cssText = "position:fixed;z-index:2147483647;left:0;right:0;top:0;padding:8px 12px;background:#181716;color:#e8ff67;font:14px sans-serif";
  document.body.appendChild(banner);
  const send = (message) => {
    try { window.opener?.postMessage(message, FINDER_ORIGIN); return Boolean(window.opener); } catch { return false; }
  };
  const log = (...args) => {
    console.log("[collect-global]", ...args);
    banner.textContent = `MANGO FINDER 収集中…: ${args.join(" ")}`;
    send({ type: "mango-global-progress", text: args.join(" ") });
  };
  let apiBlocked = false;
  let apiFailureStreak = 0;

  if (location.origin !== "https://shop.mango.com") {
    throw new Error("https://shop.mango.com/gb/en/ のページを開いてから実行してください。");
  }

  // 1回で送れる件数には上限がある。集めた分はサイト側にたまっていくので、毎回「まだ見ていない色」から順に集める
  const JAPAN_EXTRA = DAILY ? 640 : 360;
  function requestContext() {
    return new Promise((resolve) => {
      if (!window.opener) { resolve({}); return; }
      const onMessage = (event) => {
        if (event.origin !== FINDER_ORIGIN || !event.data || event.data.type !== "mango-global-context") return;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(event.data);
      };
      const timer = setTimeout(() => { window.removeEventListener("message", onMessage); resolve({}); }, 10000);
      window.addEventListener("message", onMessage);
      send({ type: "mango-global-context-request" });
    });
  }
  log("表示済みの商品情報を確認しています…");
  const context = await requestContext();
  const colorKey = (code, color) => `${code}:${String(color || "").toUpperCase().replace(/^0+(?=.)/, "")}`;
  const coverage = context.coverage || {};
  const coveredProducts = coverage.products || {};
  const coveredMissing = coverage.missing || {};
  const today = Math.floor(Date.now() / 86400000);
  const FRESH_DAYS = 7;
  const RETRY_MISSING_DAYS = 14;
  const isFresh = (key) => today - (coveredProducts[key] ?? -Infinity) < FRESH_DAYS;
  const japanItems = new Map();
  for (const item of context.japanProducts || []) {
    const brand = String(item.brandItemNumber || "").match(/(\d{8})\s+([A-Za-z0-9]+)/);
    if (!brand) continue;
    const key = colorKey(brand[1], brand[2]);
    if (japanItems.has(key)) continue;
    japanItems.set(key, {
      key, code: brand[1], color: brand[2],
      serial: Number((String(item.productNumber || "").match(/(\d+)$/) || [])[1]) || 0,
      related: (item.relatedNames || []).length > 0
    });
  }
  const japanCodes = new Set([...japanItems.values()].map((item) => item.code));
  // 日本で扱っていない商品は、照合しても表示できないため調べない(日本の一覧が受け取れなかったときは、しぼらない)
  const inJapan = (key) => !japanItems.size || japanItems.has(key);
  let reused = 0;
  log(`収集済み: ${Object.keys(coveredProducts).length}色 / 日本の商品: ${japanItems.size}色`);

  const TIMEOUT_MS = 20000;
  const nativeFetch = window.fetch.bind(window);
  const timed = (url, options = {}) => nativeFetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const pageApiCalls = new Set();
  const nativeXhrOpen = XMLHttpRequest.prototype.open;
  window.fetch = function (input, init) {
    try { pageApiCalls.add(String(typeof input === "string" ? input : input.url)); } catch {}
    return nativeFetch(input, init);
  };
  XMLHttpRequest.prototype.open = function (method, url) {
    try { pageApiCalls.add(String(url)); } catch {}
    return nativeXhrOpen.apply(this, arguments);
  };
  async function pool(items, limit, worker) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        await worker(items[index], index);
      }
    }));
  }

  async function fetchText(url) {
    const response = await timed(url, { credentials: "include" });
    const text = await response.text();
    await sleep(DELAY_MS);
    if (response.status === 429 || text.includes("Vercel Security Checkpoint")) {
      throw new Error("アクセス制限(Security Checkpoint)に当たりました。このタブでMANGOのページを普通に開いて表示されることを確認してから、再実行してください。");
    }
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    return text;
  }

  const unescapeJson = (html) => html.replace(/\\u002f/gi, "/").replace(/\\\//g, "/");

  function extractProductUrls(html) {
    const urls = new Set();
    for (const match of unescapeJson(html).matchAll(/(?:https?:\/\/shop\.mango\.com)?\/gb\/en\/p\/[^\s"'<>\\]+/gi)) {
      const absolute = match[0].startsWith("http") ? match[0] : `https://shop.mango.com${match[0]}`;
      urls.add(absolute.replace(/[#?].*$/, "").replace(/\/$/, ""));
    }
    return [...urls];
  }

  function extractProductIds(html) {
    return [...new Set([...html.matchAll(/\\?"productId\\?"\s*:\s*\\?"(\d{8})\\?"/gi)].map((match) => match[1]))];
  }

  function extractRelatedProductNumbers(html, sourceUrl) {
    const sourceNumber = [...sourceUrl.matchAll(/\/(\d{8})\b/g)].at(-1)?.[1] || "";
    const totalLook = html.match(/\\?"totalLook\\?"\s*:\s*\[([\s\S]*?)\]/i)?.[1] || "";
    const related = [];
    for (const match of totalLook.matchAll(/\\?"productId\\?"\s*:\s*\\?"(\d{8})\\?"[\s\S]*?\\?"colorId\\?"\s*:\s*\\?"([^"\\]+)\\?"/gi)) {
      if (match[1] !== sourceNumber) related.push({ productNumber: match[1], colorId: match[2] });
    }
    return related.slice(0, 24);
  }

  function parseProduct(url, html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const title = doc.querySelector('meta[property="og:title"]')?.content
      || doc.querySelector("h1")?.textContent
      || doc.title;
    const image = doc.querySelector('meta[property="og:image"]')?.content || "";
    const productNumber = [...url.matchAll(/\/(\d{8})\b/g)].at(-1)?.[1] || "";
    const colorId = url.match(/\/\d{8}\/([A-Za-z0-9]{1,4})(?:\/|$)/)?.[1] || "";
    if (!productNumber || !colorId || !title) return null;
    return {
      name: title.replace(/\s+/g, " ").replace(/\s*\|\s*MANGO.*$/i, "").trim(),
      image,
      productNumber,
      baseCode: productNumber,
      globalCode: productNumber,
      colorId,
      url,
      relatedProductNumbers: extractRelatedProductNumbers(html, url)
    };
  }

  const sameColor = (a, b) => colorKey("", a) === colorKey("", b);
  const apiData = new Map();
  // 商品の情報。null は「この商品はグローバルに無い」、undefined は「一時的に取得できなかった」
  async function fetchApiData(productNumber) {
    if (apiData.has(productNumber)) return apiData.get(productNumber);
    if (apiBlocked) return undefined;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await timed(`${API}${productNumber}`);
        await sleep(DELAY_MS);
        if (response.status === 403 || response.status === 429 || response.status >= 500) throw new Error(`HTTP ${response.status}`);
        const data = response.ok ? await response.json() : null;
        apiFailureStreak = 0;
        apiData.set(productNumber, data);
        return data;
      } catch (error) {
        apiFailureStreak += 1;
        if (apiFailureStreak >= 10) {
          apiBlocked = true;
          log("商品APIに連続で失敗したため、残りの関連商品の解決をスキップします:", error.message);
        }
        if (apiBlocked) return undefined;
        await sleep(1500 * (attempt + 1));
      }
    }
    return undefined;
  }

  // 色を指定したときは、その色が無ければ null を返す(別の色で代用しない)
  async function fetchApiProduct(productNumber, requestedColorId = "") {
    const data = await fetchApiData(productNumber);
    if (!data) return data;
    const color = requestedColorId ? data.colors?.find((entry) => sameColor(entry.id, requestedColorId)) : data.colors?.[0];
    if (requestedColorId && !color) return null;
    const colorId = color?.id || "99";
    const imagePath = Object.values(color?.looks?.["00"]?.images || {}).find((entry) => entry?.img)?.img;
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
      url: `https://shop.mango.com${productPath}/${colorId}/00`
    };
  }

  async function scrollToLoadAll() {
    const countLinks = () => new Set([...document.querySelectorAll('a[href*="/gb/en/p/"]')].map((a) => a.getAttribute("href").replace(/[#?].*$/, ""))).size;
    const startY = window.scrollY;
    let best = countLinks();
    let idle = 0;
    for (let step = 0; step < 150 && idle < 5 && best < MAX_PRODUCTS; step += 1) {
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(700);
      const now = countLinks();
      if (now > best) { best = now; idle = 0; } else { idle += 1; }
      if (step % 5 === 0) log(`ページをスクロールして商品を読み込み中… ${best}件`);
    }
    window.scrollTo(0, startY);
    log(`スクロール読み込み完了: 商品リンク ${best}件`);
  }
  await scrollToLoadAll();
  window.fetch = nativeFetch;
  XMLHttpRequest.prototype.open = nativeXhrOpen;

  const apiCalls = [...new Set([...pageApiCalls, ...performance.getEntriesByType("resource").filter((entry) => /^(fetch|xmlhttprequest)$/.test(entry.initiatorType)).map((entry) => entry.name)])]
    .map((url) => { try { return new URL(url, location.href).href; } catch { return ""; } })
    .filter((url) => /mango\.com/.test(url) && !/\.(png|jpe?g|webp|gif|svg|js|css|woff2?|ico)(\?|$)/i.test(url) && !url.startsWith(API.split("?")[0]));
  log(`ページ自身の通信 ${apiCalls.length}件`);
  apiCalls.slice(0, 12).forEach((url) => log("通信:", url.replace("https://", "").slice(0, 150)));

  const apiIds = new Set();
  const idPattern = /"(?:productId|reference|id)"\s*:\s*"?(\d{8})"?/g;
  const pageParam = /([?&](?:page|pageNum|pageNumber|pageIndex|offset|start|from)=)(\d+)/i;
  for (const apiUrl of apiCalls.filter((url) => pageParam.test(url)).slice(0, 4)) {
    const [, prefix, startValue] = apiUrl.match(pageParam);
    const isOffset = /offset|start|from/i.test(prefix);
    let value = Number(startValue);
    let lastSize = 0;
    for (let i = 0; i < 8; i += 1) {
      let text;
      try { text = await (await timed(apiUrl.replace(pageParam, `${prefix}${value}`), { credentials: "include" })).text(); } catch { break; }
      await sleep(DELAY_MS);
      const ids = [...text.matchAll(idPattern)].map((match) => match[1]);
      const fresh = ids.filter((id) => !apiIds.has(id));
      ids.forEach((id) => apiIds.add(id));
      log(`一覧API ${prefix.slice(1, -1)}=${value}: ${ids.length}件(新規${fresh.length}件)`);
      if (!fresh.length) break;
      lastSize = lastSize || ids.length;
      value += isOffset ? lastSize : 1;
    }
  }

  const pages = [{ html: document.documentElement.outerHTML, newArrivals: location.pathname.includes("/new-now/") }];
  const seenUrls = new Set(extractProductUrls(pages[0].html));
  async function loadListing(source, maxPage = 4, startPage = 1) {
    for (let page = startPage; page <= maxPage; page += 1) {
      const url = page === 1 ? source : `${source}${source.includes("?") ? "&" : "?"}page=${page}`;
      let html;
      try {
        html = await fetchText(url);
      } catch (error) {
        log("取得元NG:", url.replace(SHOP, ""), error.message);
        if (error.message.includes("アクセス制限")) throw error;
        return;
      }
      const found = extractProductUrls(html);
      const fresh = found.filter((productUrl) => !seenUrls.has(productUrl));
      found.forEach((productUrl) => seenUrls.add(productUrl));
      pages.push({ html, newArrivals: source.includes("/new-now/") });
      log(`取得元OK ${url.replace(SHOP, "")} 商品URL${found.length}件(新規${fresh.length}件)`);
      if (!found.length || (page > 1 && !fresh.length)) return;
    }
  }
  for (const source of SOURCES) await loadListing(source);

  const knownListings = new Set(SOURCES);
  const categories = [...new Set(pages.flatMap((page) => [...unescapeJson(page.html).matchAll(/\/gb\/en\/c\/women\/[a-z0-9\/-]*\/[0-9a-f]{8}(?![0-9a-z])/gi)].map((match) => SHOP + match[0])))]
    .filter((category) => !knownListings.has(category) && seenUrls.size < MAX_PRODUCTS)
    .slice(0, 8);
  log(`カテゴリページ ${categories.length}件を追加で調べます`);
  for (const category of categories) {
    if (seenUrls.size >= MAX_PRODUCTS) break;
    await loadListing(category);
  }

  // 一覧から取れた商品が少ないとき(TOPページが取れなかった場合など)は、ほかのページをたどって、最低でも MIN_LISTING 件にそろえる
  const MIN_LISTING = Number(window.__mangoMinListing) || 50;
  if (seenUrls.size < MIN_LISTING) {
    log(`一覧から商品が${seenUrls.size}件しか取れていません。最低${MIN_LISTING}件になるまで、カテゴリのページをたどります`);
    const loaded = new Set([...SOURCES, ...categories]);
    const discovered = pages.flatMap((page) => [...unescapeJson(page.html).matchAll(/\/gb\/en\/c\/women\/[a-z0-9\/-]*\/[0-9a-f]{8}(?![0-9a-z])/gi)].map((match) => SHOP + match[0]));
    for (const extra of [...new Set([...CATEGORY_SOURCES, ...discovered])].filter((url) => !loaded.has(url))) {
      if (seenUrls.size >= MIN_LISTING) break;
      await loadListing(extra);
    }
    log(seenUrls.size >= MIN_LISTING ? `一覧の商品が${seenUrls.size}件になりました` : `一覧の商品は${seenUrls.size}件までで、最低${MIN_LISTING}件には届きませんでした`);
  }

  const products = [];
  const byKey = new Set();
  const addProduct = (product) => {
    if (!product || !product.baseCode || products.length >= HARD_CAP) return;
    const key = colorKey(product.baseCode, product.colorId);
    if (byKey.has(key)) return;
    byKey.add(key);
    products.push(product);
  };

  const pageUrls = pages.map((page) => extractProductUrls(page.html));
  // 毎日の収集では、先頭の一覧だけで上限に達しないよう、一覧ごとに順番に取り出す
  const ordered = DAILY
    ? Array.from({ length: Math.max(0, ...pageUrls.map((list) => list.length)) }, (_, index) => pageUrls.map((list) => list[index])).flat().filter(Boolean)
    : pageUrls.flat();
  const urls = [...new Set(ordered)].slice(0, MAX_PRODUCTS);
  log(`[1/4] 商品ページ ${urls.length} 件を読み込みます`);
  let skipped = 0;
  let blocked = null;
  let done = 0;
  await pool(urls, 3, async (url) => {
    if (blocked) return;
    if (pastHard()) { cutShort = true; return; }
    try {
      const urlCode = [...url.matchAll(/\/(\d{8})\b/g)].at(-1)?.[1] || "";
      const urlColor = url.match(/\/\d{8}\/([A-Za-z0-9]{1,4})(?:\/|$)/)?.[1] || "";
      const key = colorKey(urlCode, urlColor);
      if (urlCode && urlColor && (isFresh(key) || !inJapan(key))) {
        reused += 1;
      } else {
        const product = parseProduct(url, await fetchText(url));
        if (!product) skipped += 1;
        addProduct(product);
      }
    } catch (error) {
      skipped += 1;
      if (error.message.includes("アクセス制限")) blocked = error;
    }
    done += 1;
    if (done % 5 === 0 || done === urls.length) log(`[1/4] 商品ページ ${done}/${urls.length} (商品 ${products.length}件)`);
  });
  if (blocked) throw blocked;

  const newIds = [...new Set([...apiIds, ...pages.filter((page) => page.newArrivals).flatMap((page) => extractProductIds(page.html))])]
    .filter((productId) => !japanItems.size || japanCodes.has(productId))
    .filter((productId) => ![...byKey].some((key) => key.startsWith(`${productId}:`)) && !Object.keys(coveredProducts).some((key) => key.startsWith(`${productId}:`)))
    .slice(0, Math.max(0, MAX_PRODUCTS - products.length));
  log(`[2/4] 新着商品 ${newIds.length} 件を追加で読み込みます`);
  done = 0;
  await pool(newIds, 3, async (productId) => {
    if (blocked || products.length >= MAX_PRODUCTS) return;
    if (pastSoft()) { cutShort = true; return; }
    const apiProduct = await fetchApiProduct(productId);
    if (apiProduct) {
      try {
        addProduct(parseProduct(apiProduct.url, await fetchText(apiProduct.url)) || { ...apiProduct, relatedProductNumbers: [] });
      } catch (error) {
        skipped += 1;
        if (error.message.includes("アクセス制限")) blocked = error;
      }
    }
    done += 1;
    if (done % 5 === 0 || done === newIds.length) log(`[2/4] 新着 ${done}/${newIds.length} (商品 ${products.length}件)`);
  });
  if (blocked) throw blocked;

  // 日本の商品を色ごとに調べる。まだ見ていない色を新商品から順に、そのあとは前回から日がたっている順
  const japanTargets = [...japanItems.values()]
    .filter((item) => !item.related && !byKey.has(item.key))
    .filter((item) => !(item.key in coveredMissing) || today - coveredMissing[item.key] >= RETRY_MISSING_DAYS)
    .map((item) => ({ ...item, day: coveredProducts[item.key] ?? 0 }))
    .sort((a, b) => a.day - b.day || b.serial - a.serial)
    .slice(0, DAILY ? 1500 : 700);
  const unseen = japanTargets.filter((item) => !item.day).length;
  log(`[3/4] 日本の未関連付け商品 ${japanTargets.length} 色(未収集 ${unseen})からグローバルの商品を探します(最大 ${JAPAN_EXTRA} 件)`);
  const candidates = {};
  let japanAdded = 0;
  let notFound = 0;
  done = 0;
  await pool(japanTargets, 3, async (target) => {
    if (blocked || japanAdded >= JAPAN_EXTRA || products.length >= HARD_CAP) return;
    if (pastSoft()) { cutShort = true; return; }
    const color = String(target.color).padStart(2, "0");
    const apiProduct = await fetchApiProduct(target.code, color);
    if (apiProduct) {
      try {
        const before = products.length;
        addProduct(parseProduct(apiProduct.url, await fetchText(apiProduct.url)) || { ...apiProduct, relatedProductNumbers: [] });
        if (products.length > before) japanAdded += 1;
      } catch (error) {
        skipped += 1;
        if (error.message.includes("アクセス制限")) blocked = error;
      }
    } else if (apiProduct === null) {
      // 「グローバルに無い色」と記録して、毎日調べ直さないようにする
      candidates[`${target.code}:${color}`] = null;
      notFound += 1;
    }
    done += 1;
    if (done % 10 === 0 || done === japanTargets.length) log(`[3/4] 日本商品から ${done}/${japanTargets.length} (追加 ${japanAdded}件)`);
  });
  if (blocked) throw blocked;

  const relatedEntries = new Map();
  for (const product of products) {
    for (const related of product.relatedProductNumbers) relatedEntries.set(`${related.productNumber}:${related.colorId}`, related);
  }
  // 前回までに見つかっていて、まだ情報を取れていない関連候補も調べる
  for (const key of coverage.wanted || []) {
    const [productNumber, colorId] = key.split(":");
    relatedEntries.set(key, { productNumber, colorId });
  }
  const relatedList = [...relatedEntries.entries()]
    .filter(([, related]) => {
      const key = colorKey(related.productNumber, related.colorId);
      return inJapan(key) && !byKey.has(key) && !(key in coveredProducts);
    })
    .slice(0, 800);
  log(`[4/4] 関連候補 ${relatedList.length} 件を調べます`);
  done = 0;
  await pool(relatedList, 3, async ([key, related]) => {
    if (pastHard()) { cutShort = true; done += 1; return; }
    const candidate = await fetchApiProduct(related.productNumber, related.colorId);
    if (candidate !== undefined) candidates[key] = candidate;
    done += 1;
    if (done % 10 === 0 || done === relatedList.length) log(`[4/4] 関連候補 ${done}/${relatedList.length}`);
  });

  const raw = { collectedAt: new Date().toISOString(), products, candidates };
  window.__mangoRaw = raw;
  const summary = `商品 ${products.length} 件(取得できず ${skipped} 件) / 関連候補 ${Object.values(candidates).filter(Boolean).length} 件 / グローバルに無い色 ${notFound} 件 / 収集済みなどで省略 ${reused} 件${cutShort ? " / 時間切れのため、途中まで" : ""}`;
  log(`収集終了: ${summary}`);
  document.title = `【収集完了】${document.title}`;
  banner.style.background = "#1f7a3a";
  banner.style.color = "#fff";
  try { window.opener?.focus(); } catch {}

  if (send({ type: "mango-global-raw", raw })) {
    banner.textContent = `【完了】MANGO FINDER: 収集が完了しました (${summary})。元のページにデータを送信しました。このタブは閉じて構いません。`;
    return;
  }
  banner.textContent = `【完了】MANGO FINDER: 収集が完了しました (${summary})。元のページに送信できなかったため global-raw.json をダウンロードしました。`;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(raw)], { type: "application/json" }));
  link.download = "global-raw.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
})().catch((error) => {
  console.error("[collect-global] 失敗:", error.message);
  const failed = document.getElementById("mango-finder-banner");
  if (failed) {
    failed.textContent = `MANGO FINDER: 失敗 - ${error.message}`;
    failed.style.background = "#b3261e";
    failed.style.color = "#fff";
  }
  document.title = `【収集失敗】${document.title}`;
  try { window.opener?.postMessage({ type: "mango-global-error", text: error.message }, "https://amikitamura285.github.io"); } catch {}
});
