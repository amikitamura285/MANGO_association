(function () {
  const RELAY_URL = GLOBAL_RELAY_URL;
  const SHOP_ORIGIN = "https://shop.mango.com";
  const SHOP_URL = `${SHOP_ORIGIN}/gb/en/c/women/new-now/56b5c5ed`;

  const panel = document.getElementById("globalUpdatePanel");
  const status = document.getElementById("globalUpdateStatus");
  if (!panel) return;

  const logLines = [];
  let headline = "";
  const render = () => { status.textContent = [headline, ...logLines.slice(-14)].filter(Boolean).join("\n"); };
  const setStatus = (text, isError = false) => {
    headline = text;
    status.classList.toggle("is-error", isError);
    render();
  };
  const addLog = (text) => { logLines.push(text); render(); };

  async function buildBookmarklet() {
    const source = await (await fetch(`${dataPathPrefix}tools/collect-global.js?v=${Date.now()}`, { cache: "no-store" })).text();
    const code = source.split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n");
    return `javascript:${encodeURIComponent(`${code}\nvoid 0;`)}`;
  }

  async function loadJapanProducts() {
    const problems = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 3000));
      for (const path of ["japan-index.json", "products.json"]) {
        try {
          const response = await fetch(`${dataPathPrefix}${path}?v=${Date.now()}`, { cache: "no-store" });
          if (response.ok) return (await response.json()).products || [];
          problems.push(`${path}:${response.status}`);
        } catch (error) {
          problems.push(`${path}:${error.message}`);
        }
      }
    }
    throw new Error(`日本商品データを読み込めませんでした。(${problems.slice(-2).join(", ")}) ページを再読み込みして、もう一度UPDATEしてください。`);
  }

  async function publish(raw) {
    const response = await fetch(RELAY_URL, {
      method: "POST",
      headers: { "content-type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ raw })
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok) throw new Error(body.error || `公開サイトへの保存に失敗しました (${response.status})`);
  }

  const clock = () => new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  async function handleRaw(raw) {
    const candidateCount = Object.values(raw.candidates || {}).filter(Boolean).length;
    const counts = `収集 商品${(raw.products || []).length}件 / 関連候補${candidateCount}件`;
    setStatus(`${clock()} 収集完了(${counts})。公開サイトへの保存を準備しています…`);
    const found = counts;
    if (!(raw.products || []).length) {
      setStatus(`${clock()} ${found}。商品が0件だったため、既存データを守るため反映しませんでした。`, true);
      return;
    }
    if (!RELAY_URL) {
      setStatus(`${clock()} ${found}。公開サイトへの保存先が未設定のため、反映できません。`);
      return;
    }
    setStatus(`${clock()} ${found}。公開サイトに保存しています…`);
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await publish(raw);
          break;
        } catch (error) {
          const wait = String(error.message).match(/(\d+)分後/);
          if (!wait || attempt >= 2) throw error;
          const seconds = Number(wait[1]) * 60 + 5;
          for (let left = seconds; left > 0; left -= 1) {
            setStatus(`${clock()} ${found}。直前に更新されているため、あと${left}秒待ってから自動で保存します…`);
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          setStatus(`${clock()} ${found}。公開サイトに保存しています…`);
        }
      }
    } catch (error) {
      setStatus(`${clock()} ${found}。公開サイトへの保存に失敗しました: ${error.message}`, true);
      return;
    }
    setStatus(`【完了】${clock()} すべて完了しました。${found}。いままでの収集分に足して照合し直します。数分後にページを再読み込みすると反映されます。`);
  }

  // 何を収集するかは collect-global.js が決める。ここでは、日本の商品一覧と、収集済みの色の一覧を渡すだけ
  async function buildContext() {
    const [coverage, japanProducts] = await Promise.all([
      fetch(`${dataPathPrefix}global-coverage.json?v=${Date.now()}`, { cache: "no-store" }).then((response) => (response.ok ? response.json() : null)).catch(() => null),
      loadJapanProducts()
    ]);
    return { coverage, japanProducts };
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== SHOP_ORIGIN) return;
    const message = event.data || {};
    if (message.type === "mango-global-context-request") {
      buildContext()
        .catch(() => ({}))
        .then((context) => event.source.postMessage({ type: "mango-global-context", ...context }, SHOP_ORIGIN));
      return;
    }
    if (message.type === "mango-global-progress") { if (!logLines.length) setStatus("収集中です。完了と表示されるまでお待ちください…"); addLog(message.text); }
    if (message.type === "mango-global-error") setStatus(`収集に失敗しました: ${message.text}`, true);
    if (message.type === "mango-global-raw") {
      handleRaw(message.raw).catch((error) => setStatus(error.message, true));
    }
  });

  document.getElementById("globalUpdateToggle").addEventListener("click", () => {
    panel.hidden = !panel.hidden;
  });

  const bookmarklet = document.getElementById("globalUpdateBookmarklet");
  buildBookmarklet().then((href) => { bookmarklet.href = href; }).catch(() => setStatus("ブックマークレットを作成できませんでした。", true));
  bookmarklet.addEventListener("click", (event) => {
    event.preventDefault();
    setStatus("このリンクはクリックではなく、ブックマークバーへドラッグしてください。");
  });

  document.getElementById("globalUpdateOpen").addEventListener("click", () => {
    const popup = window.open(SHOP_URL, "mango-finder-shop");
    setStatus(popup
      ? "開いたMANGOのタブで、ブックマーク「MANGO収集」をクリックしてください。"
      : "ポップアップがブロックされました。許可して再度押してください。", !popup);
  });
})();
