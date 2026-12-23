(function () {
  // このスクリプトの置き場所を基準に、サイトのデータファイルの場所を決める(ページのURLの形に左右されない)
  const siteBase = document.currentScript && document.currentScript.src ? new URL("./", document.currentScript.src).href : "";
  const root = document.getElementById("earringView");
  if (!root) return;

  const $ = (id) => document.getElementById(id);
  const urlInput = $("earringUrl");
  const loadButton = $("earringLoad");
  const status = $("earringStatus");
  const product = $("earringProduct");
  const nameLabel = $("earringName");
  const images = $("earringImages");
  const sizeNote = $("earringSizeNote");
  const heightInput = $("earringHeight");
  const widthInput = $("earringWidth");
  const promptBox = $("earringPrompt");
  const hookSelect = $("earringHook");
  const copyButton = $("earringCopy");
  const modelShuffle = $("earringModelShuffle");
  const modelReset = $("earringModelReset");
  const modelStatus = $("earringModelStatus");
  const modelImages = $("earringModelImages");

  let loaded = null;
  let busy = false;
  let modelPool = null;
  const MODEL_COUNT = 8;
  const MODEL_PATTERN = /ワンピース|トップス|シャツ|ブラウス|セーター|ニット|カーディガン|ジャケット|ブレザー|コート|カットソー|ベスト|ポロ|スカート|パンツ|ジーンズ|ネックレス|スカーフ/;

  const setStatus = (text, isError = false) => {
    status.textContent = text;
    status.classList.toggle("is-error", isError);
  };

  const setModelStatus = (text, isError = false) => {
    modelStatus.textContent = text;
    modelStatus.classList.toggle("is-error", isError);
  };

  async function callRelay(request) {
    const response = await fetch(GLOBAL_RELAY_URL, {
      method: "POST",
      headers: { "content-type": "text/plain;charset=utf-8" },
      body: JSON.stringify(request)
    });
    let body;
    try {
      body = await response.json();
    } catch (error) {
      throw new Error("中継サーバー(Apps Script)がエラーを返しました。再デプロイが正しく反映されているか確認してください。");
    }
    if (!body.ok) throw new Error(body.error || "処理できませんでした。");
    return body;
  }

  const fmt = (value) => (Number.isFinite(value) && value > 0 ? String(Math.round(value * 10) / 10) : "?");

  function buildPrompt() {
    const height = fmt(Number(heightInput.value) / 10);
    const width = fmt(Number(widthInput.value) / 10);
    const hook = hookSelect.value === "short"
      ? "フックや留め具は短く、耳たぶの穴から本体の上端までを約0.5cmにして、商品画像のとおりの形にし、長くしない"
      : "フックや留め具、チェーンの長さと形は商品画像のとおりにして、別の形に変えたり長くしたりしない";
    // 耳全体の縦幅(約6cm)に対する割合で伝える。小さなピアスは、耳たぶの中に収まる小ささにするよう添える
    const heightMm = Number(heightInput.value);
    const widthMm = Number(widthInput.value);
    const earRatio = heightMm > 0 && widthMm > 0
      ? `ピアスの縦は耳全体の縦幅の約${Math.round(heightMm / 60 * 100)}%、横は約${Math.round(widthMm / 60 * 100)}%。${heightMm <= 30 ? "耳たぶの中に収まる小ささにして、" : ""}`
      : "";
    return [
      "次はこの写真のピアスの着用画像を生成して。質感も忠実に。",
      `ピアスのサイズ：本体（モチーフ）は横${width}cm×縦${height}cm。${hook}（頭の奥行きを約18cm、耳全体の縦幅を6cmとして正確なサイズ感で。${earRatio}実際より大きくならないよう、気持ち小さめ（実寸の約90%）に仕上げる）`,
      "モデル：添付の着用写真を参考に、服の色は変更なし"
    ].join("\n");
  }

  const refreshPrompt = () => { promptBox.value = buildPrompt(); };

  function saveBlob(base64, mime, name) {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes], { type: mime }));
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }

  function fileExt(mime) {
    return mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
  }

  // 画像を、中継サーバー経由で保存する
  async function saveVia(request, fileName, button, report) {
    button.disabled = true;
    const label = button.textContent;
    button.textContent = "取得中…";
    let saved = false;
    try {
      const body = await callRelay(request);
      saveBlob(body.image, body.mime, `${fileName}.${fileExt(body.mime)}`);
      saved = true;
    } catch (error) {
      report(`画像を保存できませんでした: ${error.message}`, true);
    }
    // 保存できたら「ダウンロード済」にする(押せる状態のままなので、もう一度保存もできる)
    button.textContent = saved ? "ダウンロード済" : label;
    button.disabled = false;
  }

  function renderImages(container, info, report) {
    container.replaceChildren(...info.images.map((src, index) => {
      const figure = document.createElement("figure");
      const image = document.createElement("img");
      image.src = src;
      image.alt = info.name || "商品画像";
      const caption = document.createElement("figcaption");
      const number = Number((src.match(/_([0-9]+)_l\.jpg$/) || [])[1]) || index + 1;
      caption.textContent = `${number}枚目`;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "画像を保存";
      const code = info.url.split("/").filter(Boolean).pop() || "image";
      button.addEventListener("click", () => saveVia({ action: "earringPhoto", imageUrl: src }, `earring_${code}_${number}`, button, report));
      figure.append(image, caption, button);
      return figure;
    }));
  }

  async function loadProduct() {
    if (busy) return;
    const url = urlInput.value.trim();
    if (!url) {
      setStatus("商品URLを入力してください。", true);
      return;
    }
    busy = true;
    loadButton.disabled = true;
    loadButton.textContent = "読み込み中…";
    product.hidden = true;
    setStatus("商品ページを読み込んでいます…");
    try {
      const info = await callRelay({ action: "earringInfo", url });
      loaded = info;
      markShownAsSkipped();
      modelSeen.clear();
      shownModels = [];
      modelImages.replaceChildren();
      nameLabel.textContent = info.name || "商品";
      renderImages(images, info, setStatus);
      heightInput.value = info.heightMm ?? "";
      widthInput.value = info.widthMm ?? "";
      sizeNote.textContent = info.sizeText
        ? `商品ページの「${info.sizeLabel}」: ${info.sizeText} cm を、大きい方を縦・小さい方を横として入力しました。実際の向きと違う場合は直してください。`
        : "商品ページにモチーフのサイズが見つかりませんでした。縦と横(mm)を入力してください。";
      refreshPrompt();
      product.hidden = false;
      if (!modelImages.children.length) showModels();
      setStatus("");
    } catch (error) {
      loaded = null;
      setStatus(`読み込めませんでした: ${error.message}`, true);
    }
    loadButton.textContent = "読み込む";
    loadButton.disabled = false;
    busy = false;
  }

  // 日本サイトの商品一覧(japan-index.json)から、ワンピースやトップスなどをランダムに選ぶ
  const productSerial = (item) => Number((item.productNumber.match(/(\d+)$/) || [])[1]) || 0;

  async function loadModelPool() {
    if (modelPool) return modelPool;
    let data = null;
    for (let attempt = 0; attempt < 3 && !data; attempt += 1) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 2000));
      try {
        const response = await fetch(`${siteBase || dataPathPrefix}japan-index.json?v=${Date.now()}`, { cache: "no-store" });
        if (response.ok) data = await response.json();
      } catch (error) {
        data = null;
      }
    }
    if (!data) throw new Error("日本の商品データを読み込めませんでした。少し待ってから、もう一度「次の写真を探す」を押してください。");
    // 商品番号は新しい商品ほど大きいため、降順に並べて新着から順に使う
    modelPool = (data.products || [])
      .filter((item) => !item.variant && MODEL_PATTERN.test(item.name || "") && /^[A-Z]{2}[A-Za-z0-9]+$/.test(item.productNumber || ""))
      .sort((x, y) => productSerial(y) - productSerial(x));
    return modelPool;
  }

  const modelImageUrl = (item, n) => `https://sc3.locondo.jp/contents/commodity_image/${item.productNumber.slice(0, 2)}/${item.productNumber}_${n}_l.jpg`;

  // 顔の検出(MediaPipe)。読み込めなければ null を返す
  let detectorPromise = null;
  function loadDetector() {
    if (!detectorPromise) {
      detectorPromise = (async () => {
        const base = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
        const { FaceDetector, ImageSegmenter, FilesetResolver } = await import(`${base}/vision_bundle.mjs`);
        const fileset = await FilesetResolver.forVisionTasks(`${base}/wasm`);
        const faceDetector = await FaceDetector.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite" },
          runningMode: "IMAGE",
          minDetectionConfidence: 0.6
        });
        const segmenter = await ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite" },
          runningMode: "IMAGE",
          outputCategoryMask: true,
          outputConfidenceMasks: false
        });
        return { faceDetector, segmenter };
      })().catch(() => {
        detectorPromise = null; // 失敗を覚えず、次回もう一度読み込む
        return null;
      });
    }
    return detectorPromise;
  }

  async function loadDetectorWithRetry() {
    let detector = await loadDetector();
    for (let attempt = 0; !detector && attempt < 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      detector = await loadDetector();
    }
    return detector;
  }

  // 耳が見えているか判定する。耳の位置(顔の端)のさらに外側が、髪ではなく肌なら、耳が出ているとみなす
  function earVisible(segmenter, bitmap, detection) {
    const result = segmenter.segment(bitmap);
    const mask = result.categoryMask;
    if (!mask) return false;
    const data = mask.getAsUint8Array();
    const mw = mask.width;
    const mh = mask.height;
    const faceWidth = detection.boundingBox.width / bitmap.width;
    const half = Math.max(2, Math.round(faceWidth * mw * 0.16));
    const noseX = detection.keypoints[2].x;
    let visible = false;
    for (const k of [4, 5]) {
      const point = detection.keypoints[k];
      if (!point) continue;
      const sign = point.x >= noseX ? 1 : -1;
      const cx = Math.round(Math.min(0.999, Math.max(0, point.x + sign * 0.28 * faceWidth)) * mw);
      const cy = Math.round(point.y * mh);
      let skin = 0;
      let total = 0;
      for (let y = Math.max(0, cy - half); y < Math.min(mh, cy + half); y += 1) {
        for (let x = Math.max(0, cx - half); x < Math.min(mw, cx + half); x += 1) {
          const category = data[y * mw + x];
          total += 1;
          if (category === 3 || category === 4) skin += 1;
        }
      }
      if (total && skin / total >= 0.12) visible = true;
    }
    mask.close();
    return visible;
  }

  // 顔がはっきり写っている写真か判定し、点数(大きい顔・横向きほど高い)を返す。写っていなければ 0
  function faceScore(detector, bitmap) {
    const detections = detector.faceDetector.detect(bitmap).detections || [];
    let best = 0;
    for (const detection of detections) {
      const width = detection.boundingBox.width / bitmap.width;
      if (width < 0.15) continue;
      // 後ろ姿や服の模様を顔と誤判定した写真を除く(本物の顔は信頼度が高く、画像の上寄りに写る)
      const confidence = (detection.categories[0] && detection.categories[0].score) || 0;
      const centerY = (detection.boundingBox.originY + detection.boundingBox.height / 2) / bitmap.height;
      if (confidence < 0.85 || centerY > 0.6) continue;
      if (!earVisible(detector.segmenter, bitmap, detection)) continue;
      const [rightEye, leftEye, nose] = detection.keypoints;
      const eyeGap = Math.abs(leftEye.x - rightEye.x) || 1;
      const turn = Math.abs(nose.x - (leftEye.x + rightEye.x) / 2) / eyeGap;
      best = Math.max(best, width * (1 + Math.min(turn, 1)));
    }
    return best;
  }

  function dataBlob(base64, mime) {
    return new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], { type: mime });
  }

  function modelFigure(item, found) {
    const figure = document.createElement("figure");
    const image = document.createElement("img");
    image.src = URL.createObjectURL(found.blob);
    image.alt = item.name;
    const caption = document.createElement("figcaption");
    caption.textContent = item.name.replace(/\s*\.--\s*/, " ").slice(0, 30);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "画像を保存";
    button.addEventListener("click", () => {
      saveBlob(found.base64, found.mime, `model_${item.productNumber}_${found.n}.${fileExt(found.mime)}`);
      markDownloaded(item.productNumber);
    });
    figure.append(image, caption, button);
    return figure;
  }

  let modelRun = 0;
  const modelSeen = new Set();
  let shownModels = [];
  const MODEL_BATCH = 30;
  // 保存したことのあるモデル写真は、次回以降は出さない(このブラウザに記録)
  const DOWNLOADED_KEY = "mango-earring-downloaded-models";
  const downloadedModels = () => {
    try { return new Set(JSON.parse(localStorage.getItem(DOWNLOADED_KEY) || "[]")); } catch (error) { return new Set(); }
  };
  const markDownloaded = (productNumber) => {
    const set = downloadedModels();
    set.add(productNumber);
    try { localStorage.setItem(DOWNLOADED_KEY, JSON.stringify([...set].slice(-6000))); } catch (error) { /* 保存できない場合は記録しない */ }
  };

  // 「次の写真を探す」で飛ばした写真は、ほかの候補が出尽くすまで出さない(このブラウザに記録)
  const SKIPPED_KEY = "mango-earring-skipped-models";
  const skippedModels = () => {
    try { return new Set(JSON.parse(localStorage.getItem(SKIPPED_KEY) || "[]")); } catch (error) { return new Set(); }
  };
  const markShownAsSkipped = () => {
    const downloaded = downloadedModels();
    const set = skippedModels();
    shownModels.forEach((item) => { if (!downloaded.has(item.productNumber)) set.add(item.productNumber); });
    try { localStorage.setItem(SKIPPED_KEY, JSON.stringify([...set].slice(-6000))); } catch (error) { /* 保存できない場合は記録しない */ }
  };

  // 顔の写る写真が無かった商品は、次回以降は調べない(写真は変わらないため。このブラウザに記録)
  const NOFACE_KEY = "mango-earring-noface-models-v2";
  const noFaceModels = () => {
    try { return new Set(JSON.parse(localStorage.getItem(NOFACE_KEY) || "[]")); } catch (error) { return new Set(); }
  };
  const markNoFace = (productNumbers) => {
    if (!productNumbers.length) return;
    const set = noFaceModels();
    productNumbers.forEach((code) => set.add(code));
    try { localStorage.setItem(NOFACE_KEY, JSON.stringify([...set].slice(-4000))); } catch (error) { /* 保存できない場合は記録しない */ }
  };

  const leadingDigit = (value) => (String(value || "").match(/\d/) || [""])[0];

  async function showModels() {
    const run = ++modelRun;
    modelShuffle.disabled = true;
    modelImages.replaceChildren();
    setModelStatus("新着アイテムから、顔が写っている写真を探しています…");
    // 顔の判定機能の読み込みを、写真の取得と同時に進めて、待ち時間を短くする
    const detectorReady = loadDetectorWithRetry();
    detectorReady.catch(() => {});
    try {
      const digit = leadingDigit(loaded && loaded.brandItemNumber);
      const downloaded = downloadedModels();
      const noFace = noFaceModels();
      const baseList = (await loadModelPool()).filter((item) => (!digit || leadingDigit(item.brandItemNumber) === digit) && !downloaded.has(item.productNumber) && !noFace.has(item.productNumber));
      if (!baseList.length) throw new Error("条件に合う写真が見つかりませんでした。");
      const justSkipped = new Set(shownModels.map((item) => item.productNumber));
      let skipped = skippedModels();
      let pool = baseList.filter((item) => !skipped.has(item.productNumber));
      let startedNewCycle = false;
      let passCompleted = false;
      let detectorMissing = false;
      const found = [];
      let tried = 0;
      let failed = 0;
      let lastError = null;
      const noFaceFound = [];
      const render = () => {
        found.sort((x, y) => x.order - y.order);
        modelImages.replaceChildren(...found.slice(0, MODEL_COUNT).map((entry) => modelFigure(entry.item, entry)));
        // 探している途中でURLを変えたり、ページを離れたりしても、画面に出した写真を「飛ばした」として記録できるよう、表示するたびに控える
        shownModels = found.slice(0, MODEL_COUNT).map((entry) => entry.item);
      };
      // 1回目の接続が不安定なことがあるため、失敗したら少し待ってもう一度取得する
      const fetchPhotos = async (item) => {
        for (let attempt = 0; ; attempt += 1) {
          try {
            return await callRelay({ action: "earringPhotos", imageUrls: [1, 2, 3, 4, 5].map((n) => modelImageUrl(item, n)) });
          } catch (error) {
            if (attempt >= 1) throw error;
            await new Promise((resolve) => setTimeout(resolve, 1500));
          }
        }
      };
      let rounds = 0;
      while (run === modelRun && found.length < MODEL_COUNT && rounds < 6) {
        rounds += 1;
        const shownNow = new Set(found.map((entry) => entry.item.productNumber));
        const fresh = pool.filter((item) => !modelSeen.has(item.productNumber) && !shownNow.has(item.productNumber));
        if (!fresh.length) {
          // 飛ばしていない写真を出し尽くした(一巡した)ので、飛ばした記録を消して、もう一度対象にする
          // 新しい写真を出し尽くした。すでに何枚か見つかっているなら、飛ばした写真は混ぜずに、そこで終える
          if (found.length) {
            passCompleted = true;
            break;
          }
          if (!startedNewCycle && skipped.size) {
            startedNewCycle = true;
            try { localStorage.removeItem(SKIPPED_KEY); } catch (error) { /* 消せない場合は何もしない */ }
            skipped = new Set();
            pool = baseList.filter((item) => !justSkipped.has(item.productNumber));
            modelSeen.clear();
            rounds -= 1;
            continue;
          }
          break;
        }
        const candidates = fresh.slice(0, MODEL_BATCH);
        const errored = new Set();
        let next = 0;
        const worker = async () => {
          while (run === modelRun && next < candidates.length && found.length < MODEL_COUNT) {
            const index = next;
            const item = candidates[index];
            next += 1;
            try {
              const body = await fetchPhotos(item);
              const detector = await detectorReady;
              if (!detector) {
                detectorMissing = true;
                next = candidates.length;
                throw new Error("顔の判定機能を読み込めませんでした");
              }
              if (!(body.photos || []).length) throw new Error("写真を取得できませんでした");
              let best = null;
              for (const photo of body.photos || []) {
                const blob = dataBlob(photo.image, photo.mime);
                const bitmap = await createImageBitmap(blob);
                const score = faceScore(detector, bitmap);
                bitmap.close();
                if (score > 0 && (!best || score > best.score)) {
                  best = { order: index + (rounds - 1) * MODEL_BATCH, item, blob, base64: photo.image, mime: photo.mime, score, n: Number((photo.url.match(/_(\d+)_l\.jpg$/) || [])[1]) || 0 };
                }
              }
              if (best && run === modelRun) {
                found.push(best);
                render();
              } else if (!best) {
                noFaceFound.push(item.productNumber);
              }
            } catch (error) {
              failed += 1;
              lastError = error;
              errored.add(item.productNumber);
            }
            tried += 1;
            if (run === modelRun) setModelStatus(`顔が写っている写真を探しています… ${Math.min(found.length, MODEL_COUNT)}枚(${tried}枚を確認)`);
          }
        };
        await Promise.all(Array.from({ length: 8 }, worker));
        markNoFace(noFaceFound.splice(0));
        // 取得に失敗した商品は「確認済み」にせず、次回もう一度試す
        candidates.slice(0, next).filter((item) => !errored.has(item.productNumber)).forEach((item) => modelSeen.add(item.productNumber));
        if (detectorMissing || (!found.length && failed > 0 && failed >= tried / 2)) break;
      }
      shownModels = found.slice(0, MODEL_COUNT).map((entry) => entry.item);
      if (run !== modelRun) return;
      // 顔を判定できないまま写真を並べると、商品だけの写真や後ろ姿が混ざるため、並べない
      if (detectorMissing) throw new Error("顔の判定機能(インターネット上のGoogleの顔検出)を読み込めませんでした。ネットワークを確認して、もう一度「次の写真を探す」を押してください。");
      if (!found.length && lastError && failed >= tried / 2) throw new Error(`写真を取得できませんでした(${lastError.message}) もう一度お試しください。`);
      if (!found.length) throw new Error(`条件に合う写真が見つかりませんでした(${tried}商品を確認)。もう一度「次の写真を探す」を押してください。`);
      setModelStatus((passCompleted ? "条件に合う新しい写真を、ひと通り出し終えました。次に「次の写真を探す」を押すと、飛ばした写真がもう一度出ます。\n" : "") + `${digit ? `ブランド商品番号が「${digit}」で始まる` : ""}新着アイテム順に、顔が写っている写真を並べています(耳が見えるかは写真により異なります)。使いたい写真を「画像を保存」してください。「次の写真を探す」で、さらに古いアイテムの写真を表示します。`);
    } catch (error) {
      setModelStatus(`写真を探せませんでした: ${error.message}`, true);
    }
    if (run === modelRun) modelShuffle.disabled = false;
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(promptBox.value);
    } catch (error) {
      promptBox.select();
      document.execCommand("copy");
    }
    copyButton.textContent = "コピーしました";
    setTimeout(() => { copyButton.textContent = "指示文をコピー"; }, 1500);
  }

  loadButton.addEventListener("click", loadProduct);
  urlInput.addEventListener("keydown", (event) => { if (event.key === "Enter") loadProduct(); });
  modelShuffle.addEventListener("click", () => { markShownAsSkipped(); showModels(); });
  window.addEventListener("pagehide", markShownAsSkipped);
  modelReset.addEventListener("click", () => {
    if (!window.confirm("これまでに飛ばした写真の記録を消します。飛ばした写真が、また表示されるようになります。よろしいですか?")) return;
    try { localStorage.removeItem(SKIPPED_KEY); } catch (error) { /* 消せない場合は何もしない */ }
    shownModels = [];
    modelSeen.clear();
    setModelStatus("飛ばした記録をリセットしました。「次の写真を探す」を押してください。");
  });

  [heightInput, widthInput].forEach((input) => input.addEventListener("input", refreshPrompt));
  hookSelect.addEventListener("change", refreshPrompt);
  copyButton.addEventListener("click", copyPrompt);
})();
