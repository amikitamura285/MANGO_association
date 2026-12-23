(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GlobalMatch = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const MAX_CHECK_TOKENS = 16;

  function normalizeComparisonName(value) {
    return String(value || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function normalizeBrandBaseCode(value) {
    const match = String(value || "").match(/(\d{8})/);
    return match ? match[1] : "";
  }

  function normalizeJapaneseName(value) {
    return String(value || "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  }

  // 品番と色の組み合わせ。色番号の頭の0の有無(5 と 05)はそろえる
  function colorKey(code, color) {
    return `${code}:${String(color || "").toUpperCase().replace(/^0+(?=.)/, "")}`;
  }

  // 日本の商品を「品番:色」で引けるようにする。同じ組み合わせが複数あるときは、先にあるものを使う
  const indexes = new WeakMap();
  function japanIndex(japanProducts) {
    let index = indexes.get(japanProducts);
    if (index) return index;
    index = new Map();
    for (const item of japanProducts) {
      const brand = String(item.brandItemNumber || "").match(/(\d{8})\s+([A-Z0-9]+)/i);
      if (!brand) continue;
      const key = colorKey(brand[1], brand[2]);
      if (!index.has(key)) index.set(key, item);
    }
    indexes.set(japanProducts, index);
    return index;
  }

  function japanItemForGlobal(globalProduct, japanProducts) {
    const globalCode = normalizeBrandBaseCode(globalProduct.baseCode || globalProduct.productNumber);
    if (!globalCode || !globalProduct.colorId) return null;
    return japanIndex(japanProducts).get(colorKey(globalCode, globalProduct.colorId)) || null;
  }

  function japanProductUrlForGlobal(globalProduct, japanProducts) {
    return japanItemForGlobal(globalProduct, japanProducts)?.url || "";
  }

  // 日本サイトの商品ページで、すでに互いを関連商品として表示しているか
  function relatedOnJapan(itemA, itemB) {
    if (!itemA || !itemB) return false;
    const nameA = normalizeJapaneseName(itemA.name);
    const nameB = normalizeJapaneseName(itemB.name);
    const listed = (item, name) => name && (item.relatedNames || []).some((related) => normalizeJapaneseName(related) === name);
    return listed(itemA, nameB) || listed(itemB, nameA);
  }

  // raw: { products: [...], candidates: { "<productNumber>:<colorId>": product | null } }
  function buildGlobalResult(raw, japanProducts, now = new Date()) {
    const keyOf = (product) => colorKey(product.baseCode, product.colorId);
    const candidates = new Map();
    for (const [key, value] of Object.entries(raw.candidates || {})) {
      const [code, color] = key.split(":");
      if (value) candidates.set(colorKey(code, color), value);
    }
    const byKey = new Map();
    for (const product of raw.products || []) {
      if (product.baseCode && !byKey.has(keyOf(product))) byKey.set(keyOf(product), product);
    }

    const matches = [...byKey.values()].map((globalProduct) => {
      const mainItem = japanItemForGlobal(globalProduct, japanProducts);
      if (!mainItem) return null;
      const seen = new Set();
      const related = [];
      for (const entry of globalProduct.relatedProductNumbers || []) {
        const candidate = candidates.get(colorKey(entry.productNumber, entry.colorId));
        if (!candidate || candidate.baseCode === globalProduct.baseCode || seen.has(keyOf(candidate))) continue;
        seen.add(keyOf(candidate));
        const candidateItem = japanItemForGlobal(candidate, japanProducts);
        if (!candidateItem || relatedOnJapan(mainItem, candidateItem)) continue;
        const { relatedUrls, relatedProductNumbers, ...rest } = candidate;
        related.push({ ...rest, japanUrl: candidateItem.url || "" });
      }
      const { relatedUrls, relatedProductNumbers, ...main } = globalProduct;
      return {
        // variant: 日本側で色違いとしてまとめられている色(確認済の記録を、代表の色と分けるための印)
        main: { ...main, japanUrl: mainItem.url || "", ...(mainItem.variant ? { variant: true } : {}) },
        relatedGlobal: related,
        baseCode: globalProduct.baseCode
      };
    }).filter((entry) => entry && entry.relatedGlobal.length);

    // 日本サイトの商品の新着順(商品番号が大きい順)に並べる。新着が先に出て、重複の整理でも新着が優先される
    const serial = (entry) => Number(((entry.main.japanUrl || "").match(/(\d+)\/?$/) || [])[1]) || 0;
    matches.sort((a, b) => serial(b) - serial(a));

    // 代表の色どうしは、まず、同じページ内で先に表示した商品(メイン/候補とも)を後のグループに出さない。
    // 色違いは、ほかのグループに出ている商品でも、組み合わせがまだ出ていなければ出す(出さないと、その色だけ関連付けが漏れる)
    const shown = new Set();
    const shownPairs = new Set();
    const pairKey = (main, candidate) => [keyOf(main), keyOf(candidate)].sort().join("|");
    const uniqueMatches = [];
    const add = (entry, relatedGlobal) => {
      if (!relatedGlobal.length) return;
      relatedGlobal.forEach((candidate) => shownPairs.add(pairKey(entry.main, candidate)));
      uniqueMatches.push({ ...entry, relatedGlobal });
    };
    for (const entry of matches.filter((item) => !item.main.variant)) {
      if (shown.has(keyOf(entry.main))) continue;
      const relatedGlobal = entry.relatedGlobal.filter((candidate) => !shown.has(keyOf(candidate)));
      if (!relatedGlobal.length) continue;
      shown.add(keyOf(entry.main));
      relatedGlobal.forEach((candidate) => shown.add(keyOf(candidate)));
      add(entry, relatedGlobal);
    }
    for (const entry of matches.filter((item) => item.main.variant)) {
      add(entry, entry.relatedGlobal.filter((candidate) => !shownPairs.has(pairKey(entry.main, candidate))));
    }
    // 上の整理でどの行にも出なくなった代表の色も、最後に行として出す(相手の商品は、ほかの行と重なってよい)
    const visible = new Set(uniqueMatches.flatMap((entry) => [entry.main, ...entry.relatedGlobal].map(keyOf)));
    for (const entry of matches.filter((item) => !item.main.variant && !visible.has(keyOf(item.main)))) {
      add(entry, entry.relatedGlobal.filter((candidate) => !shownPairs.has(pairKey(entry.main, candidate))));
    }
    // 「確認済」は、品番ごとに関連商品16個分までしか保存できない(app.js の tokensToKey、中継サーバーの上限)。
    // 超えると、確認済にした色が未確認に戻るため、候補がいちばん多い色の末尾から減らして収める
    const byCode = new Map();
    for (const entry of uniqueMatches) byCode.set(entry.baseCode, [...(byCode.get(entry.baseCode) || []), entry]);
    for (const entries of byCode.values()) {
      while (entries.reduce((sum, entry) => sum + entry.relatedGlobal.length, 0) > MAX_CHECK_TOKENS) {
        const longest = entries.reduce((a, b) => (b.relatedGlobal.length > a.relatedGlobal.length ? b : a));
        if (longest.relatedGlobal.length <= 1) break;
        longest.relatedGlobal = longest.relatedGlobal.slice(0, -1);
      }
    }
    uniqueMatches.sort((a, b) => serial(b) - serial(a));

    return {
      updatedAt: now.toISOString(),
      productCount: byKey.size,
      matches: uniqueMatches
    };
  }

  return { buildGlobalResult, colorKey, japanIndex, japanProductUrlForGlobal, normalizeComparisonName, normalizeBrandBaseCode };
});
