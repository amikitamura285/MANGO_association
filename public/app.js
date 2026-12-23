// Apps Script (apps-script/Code.gs) をウェブアプリとしてデプロイしたURL(…/exec)。UPDATEと全員共通の確認済で使う
const GLOBAL_RELAY_URL = "https://script.google.com/macros/s/AKfycbxqxYvg2SIIEoEsvY4I0Ehly-eD_B3Thmu5PQvstHRFerVDgUOlievb-AsPgjDjlrCuxQ/exec";
const $ = (selector) => document.querySelector(selector);
const state = {
  groups: [],
  products: [],
  checked: new Set(),
  globalChecked: new Set(),
  globalRows: []
};
let productsReady;
// データの場所は、このスクリプト(サイトの根元にある)の位置から決める。タブを切り替えるとページのURLが変わるため、ページのURLからの相対では、ずれてしまう
const dataPathPrefix = document.currentScript && document.currentScript.src
  ? new URL("./", document.currentScript.src).href
  : (/\/(?:relation|global|resize|compress|earring|press)\/$/.test(window.location.pathname) ? "../" : "");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>\"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[character]));
}

function normalizeName(value) {
  return String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function firstDigit(value) {
  return String(value || "").match(/\d/)?.[0] || "";
}

function buildProductGroups(products) {
  const groups = new Map();
  for (const product of products || []) {
    const key = `${normalizeName(product.englishKey || product.name)}\u0000${firstDigit(product.brandItemNumber || product.brandItemFirstDigit || product.productNumber)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(product);
  }
  return [...groups.values()]
    .filter((items) => items.length > 1)
    .map((items) => ({
      englishKey: items[0].englishKey || normalizeName(items[0].name),
      main: items[0],
      related: items.slice(1)
    }));
}

function getJapanUrl(product) {
  return product.japanUrl || "";
}

// グローバルの確認済は、確認した時点の関連商品(商品ごとの短い印)を一緒に覚える。
// いまの関連商品が、確認した時点の中に全部入っていれば、確認済のまま。新しい関連商品が加わったときだけ、未確認に戻る(減っただけでは戻らない)
function shortHash(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return hash.toString(36).padStart(4, "0").slice(-4);
}

const candidateToken = (item) => shortHash(`${item.productNumber}:${item.colorId}`);
const colorToken = (main, item) => shortHash(`${main.colorId}>${item.productNumber}:${item.colorId}`);

// 確認済は品番(8桁)ごとに1件だけ保存できる。同じ品番の色違いは、印に色を混ぜて区別する。
// 代表の色は、これまでの印をそのまま使う(今までの確認済を引き継ぐため)
function rowTokens(row) {
  return [...new Set((row.related || []).map((item) => (row.main.variant ? colorToken(row.main, item) : candidateToken(item))))];
}

function savedTokens(code) {
  return new Set(globalKeysForMain(code).filter((key) => key[8] === "~").flatMap((key) => key.slice(9).match(/.{4}/g) || []));
}

const sameCodeRows = (row) => state.globalRows.filter((other) => other !== row && other.main.productNumber === row.main.productNumber);

const tokensToKey = (code, tokens) => `${code}~${[...new Set(tokens)].slice(0, 16).sort().join("")}`;

// この商品を確認済にしたときに保存する内容。同じ品番の、ほかの色の確認済も残す
function globalCheckKey(row) {
  const code = row.main.productNumber;
  return tokensToKey(code, [...rowTokens(row), ...sameCodeRows(row).filter(isGlobalRowChecked).flatMap(rowTokens), ...savedTokens(code)]);
}

// 確認済を外したあとに残す内容(ほかの色の確認済)。無ければ空
function globalKeyWithout(row) {
  const rest = sameCodeRows(row).filter(isGlobalRowChecked).flatMap(rowTokens);
  return rest.length ? tokensToKey(row.main.productNumber, rest) : "";
}

// 昔の形式(関連商品の内容を1つの印にまとめたもの)。内容がまったく同じときだけ、確認済として扱う
function legacyGlobalKey(row) {
  const signature = (row.related || []).map((item) => `${item.productNumber}:${item.colorId}`).sort().join(",");
  let hash = 0;
  for (let i = 0; i < signature.length; i += 1) hash = (hash * 31 + signature.charCodeAt(i)) >>> 0;
  return `${row.main.productNumber}-${hash.toString(36).padStart(6, "0").slice(-6)}`;
}

function globalKeysForMain(code) {
  return [...state.globalChecked].filter((key) => key.slice(0, 8) === code);
}

function isGlobalRowChecked(row) {
  if (!row.main.variant && state.globalChecked.has(legacyGlobalKey(row))) return true;
  const saved = savedTokens(row.main.productNumber);
  return saved.size > 0 && (row.related || []).every((item) => saved.has(colorToken(row.main, item)) || (!row.main.variant && saved.has(candidateToken(item))));
}

// 以前に確認済にしたが、新しい関連商品が加わって未確認に戻ったものか(ほかの色を確認済にしただけのときは、含めない)
function wasGlobalRowChecked(row) {
  const code = row.main.productNumber;
  const keys = globalKeysForMain(code);
  if (!keys.length) return false;
  const saved = savedTokens(code);
  if (row.main.variant) return rowTokens(row).some((token) => saved.has(token));
  if (keys.some((key) => key[8] !== "~")) return true;
  const others = new Set(sameCodeRows(row).flatMap(rowTokens));
  return [...saved].some((token) => !others.has(token));
}

function renderProductCards(containerSelector, groups, compact, scope = "main") {
  const container = $(containerSelector);
  if (!container) return;
  const checkedSet = scope === "global" ? state.globalChecked : state.checked;

  const renderImage = (product, small) => {
    const globalUrl = product.globalUrl || product.url || "";
    const japanUrl = compact ? getJapanUrl(product) : "";
    return `
    <a class="card-link" href="${globalUrl || japanUrl || "#"}" target="_blank" rel="noreferrer">
      <img class="${small ? "card-image-small" : "card-image"}" src="${product.image || ""}" alt="${escapeHtml(product.name || "MANGO product")}" loading="lazy">
      <div class="card-info">
        <h3 class="card-name">${escapeHtml(product.name || "MANGO")}</h3>
        ${product.nameNote ? `<p class="name-note">名前違い: ${escapeHtml(product.nameNote)}</p>` : ""}
        <div class="card-number">
          <span>${escapeHtml(product.productNumber || product.baseCode || product.globalCode || "PRODUCT")}</span>
          <span>↗</span>
        </div>
      </div>
    </a>
    ${compact ? `<div class="card-destinations">
      ${globalUrl ? `<a href="${globalUrl}" target="_blank" rel="noreferrer">GLOBAL ↗</a>` : ""}
      ${japanUrl ? `<a href="${japanUrl}" target="_blank" rel="noreferrer">JP ↗</a>` : ""}
    </div>` : ""}
  `;
  };

  container.innerHTML = groups.map((group, groupIndex) => {
    const main = group.main || group.japanese || group;
    const related = Array.isArray(group.related) ? group.related : (Array.isArray(group.global) ? group.global : []);
    const checkKey = main.productNumber;
    const isChecked = scope === "global" ? isGlobalRowChecked(group) : isGroupChecked(group);

    return `
      <section class="product-group">
        <article class="card card-main">
          ${renderImage(main, false)}
          ${group.changed ? '<p class="changed-note">確認済でしたが、新しい関連商品が加わったため、戻りました</p>' : ""}
          <label class="check-toggle">
            <input type="checkbox" data-group-index="${groupIndex}" data-product-number="${escapeHtml(checkKey || "")}" ${isChecked ? "checked" : ""}>
            <span>確認済</span>
          </label>
        </article>
        ${related.length ? `<div class="related-items">${related.map((product) => `<article class="card card-related">${renderImage(product, true)}</article>`).join("")}</div>` : ""}
      </section>
    `;
  }).join("");

  container.classList.toggle("compact", Boolean(compact));

  container.querySelectorAll("[data-product-number]").forEach((checkbox) => {
    checkbox.addEventListener("change", (event) => {
      const target = event.target;
      const productNumber = target.dataset.productNumber;
      if (!productNumber) return;
      // 関連付けページでは、そのとき並んでいた関連アイテムもまとめて確認済にする(あとから加わったアイテムだけが、再び出るようにするため)
      if (scope === "global") {
        const row = groups[Number(target.dataset.groupIndex)];
        const oldKeys = globalKeysForMain(productNumber);
        const nextKey = target.checked ? globalCheckKey(row) : globalKeyWithout(row);
        oldKeys.forEach((key) => checkedSet.delete(key));
        if (nextKey) checkedSet.add(nextKey);
        renderGlobalRows();
        saveChecked("global", nextKey ? [nextKey] : oldKeys, Boolean(nextKey));
        return;
      }
      const group = groups.find((entry) => entry.main.productNumber === productNumber);
      const members = [productNumber, ...(group ? group.related.map((item) => item.productNumber).filter(Boolean) : [])];
      members.forEach((code) => { if (target.checked) checkedSet.add(code); else checkedSet.delete(code); });
      renderMainProducts();
      saveChecked("relation", members, target.checked);
    });
  });
}

// メインが確認済で、関連アイテムの確認済が混ざっている(=まとめて確認した)のに、未確認のアイテムが残っているグループは、あとから加わったアイテムがあるため未確認として出す
function isGroupChecked(group) {
  if (!state.checked.has(group.main.productNumber)) return false;
  const related = group.related.map((item) => item.productNumber);
  if (!related.some((code) => state.checked.has(code))) return true;
  return related.every((code) => state.checked.has(code));
}

// 確認済は、初期状態では閉じておく(開いたときだけカードを作る)
const checkedOpen = { relation: false, global: false };

function syncCheckedSection(name, bodyId, gridSelector, toggleId, items, compact, scope) {
  const open = checkedOpen[name];
  const body = $(bodyId);
  const toggle = $(toggleId);
  if (toggle) {
    toggle.textContent = open ? `確認済を閉じる(${items.length}件)` : `確認済を表示(${items.length}件)`;
    toggle.setAttribute("aria-expanded", String(open));
  }
  if (body) body.hidden = !open;
  if (open) renderProductCards(gridSelector, items, compact, scope);
  else if ($(gridSelector)) $(gridSelector).replaceChildren();
}

function renderMainProducts() {
  const activeGroups = state.groups.filter((group) => !isGroupChecked(group));
  const checkedGroups = state.groups.filter((group) => isGroupChecked(group));

  renderProductCards("#productGrid", activeGroups, false);
  syncCheckedSection("relation", "#checkedBody", "#checkedProductGrid", "#checkedToggle", checkedGroups, false);
  $("#productEmpty").hidden = activeGroups.length > 0;
  $("#checkedEmpty").hidden = checkedGroups.length > 0;
  $("#productCount").textContent = String(activeGroups.length).padStart(2, "0");
}

function loadProducts() {
  productsReady = fetch(`${dataPathPrefix}products.json?v=${Date.now()}`, { cache: "no-store" })
    .then((response) => response.json())
    .then((data) => {
      const groups = buildProductGroups(data.products || []);
      state.products = data.products || [];
      state.groups = groups;
      state.productsUpdatedAt = data.updatedAt || "";
      renderMainProducts();
      $("#updatedAt").textContent = data.updatedAt ? new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(data.updatedAt)) : "—";
      $("#scannedCount").textContent = data.scanned ? `${data.scanned} ITEMS SCANNED` : "";
    })
    .then(() => true)
    .catch(() => {
      if (!state.groups.length) $("#productEmpty").hidden = false;
      return false;
    });
  return productsReady;
}

const refreshButton = $("#productRefresh");
if (refreshButton) {
  const REFRESH_POLL_MS = 30000;
  const REFRESH_TIMEOUT_MS = 25 * 60 * 1000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const fetchUpdatedAt = async () => {
    try {
      const response = await fetch(`${dataPathPrefix}products.json?v=${Date.now()}`, { cache: "no-store" });
      return (await response.json()).updatedAt || "";
    } catch (error) {
      return "";
    }
  };
  const setRefreshLabel = (text) => { refreshButton.textContent = text; };

  refreshButton.addEventListener("click", async () => {
    refreshButton.disabled = true;
    setRefreshLabel("開始中…");
    let label = "UPDATED";
    try {
      const before = state.productsUpdatedAt || await fetchUpdatedAt();
      const response = await fetch(GLOBAL_RELAY_URL, { method: "POST", headers: { "content-type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "crawl" }) });
      const body = await response.json();
      if (!body.ok) throw new Error(body.error || "更新を開始できませんでした。");
      const startedAt = Date.now();
      let updated = false;
      while (Date.now() - startedAt < REFRESH_TIMEOUT_MS) {
        const minutes = Math.floor((Date.now() - startedAt) / 60000);
        setRefreshLabel(`更新中 ${minutes}分`);
        await sleep(REFRESH_POLL_MS);
        const latest = await fetchUpdatedAt();
        if (latest && latest !== before) { updated = true; break; }
      }
      if (!updated) throw new Error("更新が終わるまで時間がかかっています。しばらくしてからもう一度UPDATEを押してください。");
      await loadProducts();
    } catch (error) {
      label = "失敗しました";
      alert(error.message);
    }
    setRefreshLabel(label);
    setTimeout(() => {
      setRefreshLabel("UPDATE");
      refreshButton.disabled = false;
    }, 2000);
  });
}

function renderGlobalData(data) {
  const rows = (Array.isArray(data.matches) ? data.matches : [])
    .map((entry) => ({
      main: entry.main,
      related: entry.relatedGlobal || []
    }))
    .filter((entry) => entry.main && entry.related.length > 0);

  state.globalRows = rows;
  $("#globalUpdatedAt").textContent = data.updatedAt ? new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(data.updatedAt)) : "—";
  $("#globalScannedCount").textContent = data.productCount ? `${data.productCount} GLOBAL PRODUCTS` : "";
  renderGlobalRows();
}

// 昔の形式の確認済を、新しい形式(確認した時点の関連商品つき)に、一度だけ置き換える
let globalUpgradeDone = false;
async function upgradeLegacyGlobalChecks() {
  if (globalUpgradeDone || !state.globalRows.length || !checkedSeq.global.applied) return;
  globalUpgradeDone = true;
  const keys = state.globalRows
    .filter((row) => !row.main.variant && state.globalChecked.has(legacyGlobalKey(row)) && !globalKeysForMain(row.main.productNumber).some((key) => key[8] === "~"))
    .map((row) => globalCheckKey(row));
  if (!keys.length) return;
  try {
    const list = await relayChecked("global", { action: "check", productNumbers: keys, checked: true });
    state.globalChecked = new Set(list);
    renderGlobalRows();
  } catch (error) {
    // 中継サーバーが新しい版でないときは、何もしない(次の機会にやり直す)
    globalUpgradeDone = false;
  }
}

function renderGlobalRows() {
  const rows = state.globalRows;
  const activeRows = rows.filter((row) => !isGlobalRowChecked(row));
  const checkedRows = rows.filter((row) => isGlobalRowChecked(row));
  // 以前に確認済にした商品で、関連商品の内容が変わって未確認に戻ったものには、印を付ける
  rows.forEach((row) => { row.changed = false; });
  activeRows.forEach((row) => { row.changed = wasGlobalRowChecked(row); });
  $("#globalProductCount").textContent = String(activeRows.length).padStart(2, "0");
  renderProductCards("#globalProductGrid", activeRows, true, "global");
  syncCheckedSection("global", "#globalCheckedBody", "#globalCheckedProductGrid", "#globalCheckedToggle", checkedRows, true, "global");
  $("#globalProductEmpty").hidden = rows.length > 0;
  $("#globalCheckedEmpty").hidden = checkedRows.length > 0;
  upgradeLegacyGlobalChecks();
}

async function relayChecked(scope, request) {
  const response = request
    ? await fetch(GLOBAL_RELAY_URL, { method: "POST", headers: { "content-type": "text/plain;charset=utf-8" }, body: JSON.stringify({ ...request, scope }) })
    : await fetch(`${GLOBAL_RELAY_URL}?action=checked&scope=${scope}&v=${Date.now()}`, { cache: "no-store" });
  const body = await response.json();
  if (!body.ok) throw new Error(body.error || "確認済を取得できませんでした。");
  return body.checked || [];
}

const CHECKED_VIEWS = {
  global: { stateKey: "globalChecked", render: () => renderGlobalRows() },
  relation: { stateKey: "checked", render: () => renderMainProducts() }
};

// 保存の完了待ちの間に、古い読み込み結果で画面が戻らないよう、押した直後の状態を重ねて表示する
const pendingChecks = { global: new Map(), relation: new Map() };
const checkedSeq = { global: { started: 0, applied: 0 }, relation: { started: 0, applied: 0 } };

function applyChecked(scope, list, seq) {
  const tracker = checkedSeq[scope];
  if (seq < tracker.applied) return;
  tracker.applied = seq;
  const set = new Set(list);
  for (const [code, checked] of pendingChecks[scope]) {
    if (checked) set.add(code); else set.delete(code);
  }
  state[CHECKED_VIEWS[scope].stateKey] = set;
  CHECKED_VIEWS[scope].render();
}

async function loadChecked(scope) {
  const seq = ++checkedSeq[scope].started;
  try {
    let list = await relayChecked(scope);
    if (scope === "relation") {
      // 以前このブラウザだけに保存していた確認済を、一度だけ共有側へ移す
      const legacy = JSON.parse(localStorage.getItem("mango-monitor-checked") || "[]").filter((code) => /^[A-Za-z0-9]{6,20}$/.test(code));
      if (legacy.length) {
        list = await relayChecked(scope, { action: "check", productNumbers: legacy.slice(-450), checked: true });
        localStorage.removeItem("mango-monitor-checked");
      }
    }
    applyChecked(scope, list, seq);
  } catch (error) {
    console.warn("確認済を読み込めませんでした:", error.message);
  }
}

async function saveChecked(scope, codes, checked) {
  const pending = pendingChecks[scope];
  codes.forEach((code) => pending.set(code, checked));
  const seq = ++checkedSeq[scope].started;
  const settle = () => codes.forEach((code) => { if (pending.get(code) === checked) pending.delete(code); });
  try {
    const list = await relayChecked(scope, { action: "check", productNumbers: codes, checked });
    settle();
    applyChecked(scope, list, seq);
  } catch (error) {
    settle();
    const set = state[CHECKED_VIEWS[scope].stateKey];
    codes.forEach((code) => { if (checked) set.delete(code); else set.add(code); });
    CHECKED_VIEWS[scope].render();
    alert(`確認済の保存に失敗しました。もう一度お試しください。(${error.message})`);
  }
}

function watchChecked() {
  const reload = () => { loadChecked("global"); loadChecked("relation"); };
  reload();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) reload(); });
}

function loadGlobalProducts() {
  const ready = productsReady || Promise.resolve();
  ready.then(() => fetch(`${dataPathPrefix}global-products.json?v=${Date.now()}`, { cache: "no-store" }))
    .then((response) => response.json())
    .then(renderGlobalData)
    .catch(() => {
      $("#globalProductEmpty").hidden = false;
    });
}

function routeForView(targetView) {
  const route = { globalRelationView: "global", resizeView: "resize", compressView: "compress", earringView: "earring", pressView: "press" }[targetView] || "relation";
  const path = window.location.pathname;
  const base = path.replace(/(?:relation|global|resize|compress|earring|press)\/?$/, "").replace(/\/?$/, "/");
  return `${base}${route}/`;
}

function switchTab(targetView, updateUrl = false) {
  document.querySelectorAll(".relation-view").forEach((view) => {
    view.hidden = true;
  });
  document.querySelectorAll(".main-tab").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === targetView);
  });
  const target = document.getElementById(targetView);
  if (target) target.hidden = false;

  if (targetView === "globalRelationView" && !window.globalRelationLoaded) {
    window.globalRelationLoaded = true;
    loadGlobalProducts();
  }
  if (updateUrl && window.location.protocol !== "file:") {
    window.history.pushState({ view: targetView }, "", routeForView(targetView));
  }
}

document.querySelectorAll(".main-tab").forEach((button) => {
  button.addEventListener("click", () => switchTab(button.dataset.view, true));
});

function viewForPath(path) {
  if (path.includes("/global/")) return "globalRelationView";
  if (path.includes("/resize/")) return "resizeView";
  if (path.includes("/compress/")) return "compressView";
  if (path.includes("/earring/")) return "earringView";
  if (path.includes("/press/")) return "pressView";
  return "relationView";
}

[["relation", "#checkedToggle", () => renderMainProducts()], ["global", "#globalCheckedToggle", () => renderGlobalRows()]].forEach(([name, selector, render]) => {
  const toggle = $(selector);
  if (toggle) toggle.addEventListener("click", () => { checkedOpen[name] = !checkedOpen[name]; render(); });
});

window.addEventListener("popstate", () => switchTab(viewForPath(window.location.pathname)));

window.addEventListener("DOMContentLoaded", () => {
  loadProducts();
  watchChecked();
  switchTab(viewForPath(window.location.pathname));
});
