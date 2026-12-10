(function () {
  // プレス在庫返却リスト: press-stock.json(scripts/build-press.js が作る)を EC在庫が少ない順に表示する
  const siteBase = document.currentScript && document.currentScript.src ? new URL("./", document.currentScript.src).href : "";
  const root = document.getElementById("pressView");
  if (!root) return;

  const $ = (id) => document.getElementById(id);
  const rowsBody = $("pressRows");
  const status = $("pressStatus");
  const ecFilter = $("pressEcFilter");
  const search = $("pressSearch");
  let data = null;
  let loading = false;

  const yen = (value) => (value === null || value === undefined ? "" : `¥${Number(value).toLocaleString("ja-JP")}`);
  const escapeHtml = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const imageUrl = (code) => `https://sc3.locondo.jp/contents/commodity_image/${code.slice(0, 2)}/${code}_1_l.jpg`;
  const pageUrl = (code) => `https://japan.mango.com/commodity/SPUN0477D/${code}/`;

  function formatDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function filtered() {
    if (!data) return [];
    const max = ecFilter.value === "" ? Infinity : Number(ecFilter.value);
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return data.items.filter((item) => {
      if (item.ec > max) return false;
      if (!words.length) return true;
      const text = `${item.name} ${item.ref} ${item.colorCode} ${item.color} ${item.code} ${item.sku} ${item.season}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }

  function render() {
    const items = filtered();
    status.textContent = data ? `${items.length.toLocaleString("ja-JP")} SKU を表示中(全 ${data.items.length.toLocaleString("ja-JP")} SKU)` : "";
    rowsBody.innerHTML = items.map((item, index) => {
      const level = item.ec === 0 ? "is-zero" : item.ec <= 1 ? "is-low" : item.ec <= 2 ? "is-warn" : "";
      const price = item.salePrice && item.salePrice < item.price
        ? `<s>${yen(item.price)}</s><br>${yen(item.salePrice)}`
        : yen(item.price);
      return `<tr class="${level}">
        <td class="press-rank">${index + 1}</td>
        <td><a href="${pageUrl(item.code)}" target="_blank" rel="noopener"><img class="press-thumb" src="${imageUrl(item.code)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"></a></td>
        <td class="press-name"><a href="${pageUrl(item.code)}" target="_blank" rel="noopener">${escapeHtml(item.name)}</a></td>
        <td class="press-code">${escapeHtml(item.ref)} ${escapeHtml(item.colorCode)}<br><span>${escapeHtml(item.color)}</span></td>
        <td>${escapeHtml(item.size)}</td>
        <td class="press-season">${escapeHtml(item.season)}</td>
        <td class="num">${price}</td>
        <td class="num press-ec">${item.ec}${item.ecOrder ? `<small>受注残 ${item.ecOrder}</small>` : ""}</td>
        <td class="num">${item.press}</td>
      </tr>`;
    }).join("");
  }

  function downloadCsv() {
    const items = filtered();
    if (!items.length) return;
    const header = ["順位", "商品名", "品番", "カラーコード", "カラー", "サイズ", "シーズン", "ロコンドSKU", "上代(税抜)", "セール価格(税抜)", "EC在庫(引当可能)", "EC受注残", "プレス在庫"];
    const cell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const lines = [header, ...items.map((item, index) => [index + 1, item.name, item.ref, item.colorCode, item.color, item.size, item.season, item.sku, item.price, item.salePrice, item.ec, item.ecOrder, item.press])]
      .map((row) => row.map(cell).join(","));
    const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" });
    const link = document.createElement("a");
    const stamp = data.updatedAt ? data.updatedAt.slice(0, 10).replace(/-/g, "") : "";
    link.href = URL.createObjectURL(blob);
    link.download = `press-return-${stamp}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function load() {
    if (data || loading) return;
    loading = true;
    status.textContent = "読み込み中…";
    fetch(`${siteBase}press-stock.json?v=${Date.now()}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((json) => {
        data = json;
        $("pressCount").textContent = json.items.length.toLocaleString("ja-JP");
        $("pressLowCount").textContent = json.items.filter((item) => item.ec <= 1).length.toLocaleString("ja-JP");
        $("pressUpdatedAt").textContent = formatDate(json.updatedAt);
        render();
      })
      .catch((error) => {
        status.textContent = `データを読み込めませんでした(${error.message})。時間をおいて開き直してください。`;
      })
      .finally(() => { loading = false; });
  }

  ecFilter.addEventListener("change", render);
  search.addEventListener("input", render);
  $("pressCsv").addEventListener("click", downloadCsv);

  // タブが表示されたときに初めて読み込む
  new MutationObserver(() => { if (!root.hidden) load(); }).observe(root, { attributes: true, attributeFilter: ["hidden"] });
  if (!root.hidden) load();
})();
