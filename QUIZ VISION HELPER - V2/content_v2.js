const AUTO_CLICK = true;

let isProcessing = false;
let lastMarkedItems = [];
const pressedKeys = new Set();

window.addEventListener(
  "keydown",
  (e) => {
    if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
      pressedKeys.add(e.code);
    }

    const isAltQ =
      e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      (e.code === "KeyQ" || e.key.toLowerCase() === "q");

    const isLeftRightCombo =
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      (e.code === "ArrowLeft" || e.code === "ArrowRight") &&
      pressedKeys.has("ArrowLeft") &&
      pressedKeys.has("ArrowRight");

    if (!isAltQ && !isLeftRightCombo) {
      return;
    }

    if (e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    triggerSolve();
  },
  true
);

window.addEventListener(
  "keyup",
  (e) => {
    if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
      pressedKeys.delete(e.code);
    }
  },
  true
);

window.addEventListener("blur", () => {
  pressedKeys.clear();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    pressedKeys.clear();
  }
});

function triggerSolve() {
  if (isProcessing) {
    return;
  }

  isProcessing = true;

  const pageText = (document.body && document.body.innerText ? document.body.innerText : "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4000);

  const matchingRows = findMatchingRows();
  const orderingInfo = matchingRows.length === 0 ? findOrderingInfo() : null;
  const essayField = findEssayInput();
  const hasChoiceOptions = hasVisibleChoiceOptions();

  let questionType = "choice";
  let questionData = null;

  if (matchingRows.length >= 2) {
    questionType = "matching";
    questionData = {
      items: matchingRows.map((row, idx) => ({
        index: idx + 1,
        prompt: row.prompt,
        options: row.options.map((opt) => opt.text),
      })),
    };
  } else if (orderingInfo && orderingInfo.items.length >= 2) {
    questionType = "ordering";
    questionData = {
      mode: orderingInfo.mode,
      items: orderingInfo.items.map((item, idx) => ({
        index: idx + 1,
        text: item.text,
      })),
    };
  } else if (essayField && !hasChoiceOptions) {
    questionType = "essay";
  }

  try {
    chrome.runtime.sendMessage(
      { action: "CAPTURE_AND_SOLVE", pageText, questionType, questionData },
      async (response) => {
        try {
          if (chrome.runtime.lastError || !response || !response.ok) {
            return;
          }

          if (response.type === "matching" && Array.isArray(response.matches)) {
            applyMatchingAnswers(matchingRows, response.matches);
            return;
          }

          if (response.type === "ordering" && Array.isArray(response.order)) {
            await applyOrderingAnswers(orderingInfo, response.order);
            return;
          }

          if (response.type === "essay" && response.essayAnswer) {
            const targetField = findEssayInput() || essayField;
            if (!targetField) {
              return;
            }

            if (AUTO_CLICK) {
              fillEssayInput(targetField, response.essayAnswer);
            } else {
              clearPreviousMarks();
              markOptionSubtly(targetField);
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(response.essayAnswer).catch(() => {});
              }
            }
            return;
          }

          const answers = Array.isArray(response.answers)
            ? response.answers
            : response.answer
              ? [response.answer]
              : [];

          if (answers.length === 0) {
            return;
          }

          if (!AUTO_CLICK) {
            clearPreviousMarks();
          }

          for (const letter of answers) {
            const optionEl = findOptionElement(letter);
            if (!optionEl) {
              continue;
            }

            if (AUTO_CLICK) {
              clickOption(optionEl);
            } else {
              markOptionSubtly(optionEl);
            }
          }
        } finally {
          isProcessing = false;
        }
      }
    );
  } catch (_) {
    isProcessing = false;
  }
}

/* ===========================
   1. MATCHING (DROPDOWN)
   =========================== */

function isPlaceholderOption(optionEl, index) {
  const text = (optionEl.textContent || "").trim().toLowerCase();
  const value = (optionEl.value || "").trim().toLowerCase();

  if (index === 0) {
    if (!value || value === "default" || value === "placeholder" || value === "none") {
      return true;
    }
    if (
      text.startsWith("--") ||
      text.startsWith("—") ||
      text.startsWith("pilih") ||
      text.startsWith("select ") ||
      text === "select" ||
      text.startsWith("choose ") ||
      text === "choose"
    ) {
      return true;
    }
  }
  return false;
}

function getValidSelectOptions(selectEl) {
  const options = [];
  Array.from(selectEl.options || []).forEach((opt, idx) => {
    if (opt.disabled) {
      return;
    }
    if (isPlaceholderOption(opt, idx)) {
      return;
    }
    const text = (opt.textContent || opt.label || "").replace(/\s+/g, " ").trim();
    if (!text) {
      return;
    }
    options.push({ el: opt, value: opt.value, text });
  });
  return options;
}

function extractMatchingPrompt(selectEl) {
  let rowEl = selectEl.parentElement;
  let bestRow = rowEl;
  let depth = 0;

  while (rowEl && rowEl !== document.body && depth < 5) {
    const selectCount = rowEl.querySelectorAll("select").length;
    if (selectCount === 1) {
      bestRow = rowEl;
      const textWithoutSelect = getTextExcludingElement(rowEl, selectEl);
      if (textWithoutSelect.length >= 6) {
        return textWithoutSelect;
      }
    } else {
      break;
    }
    rowEl = rowEl.parentElement;
    depth += 1;
  }

  return bestRow ? getTextExcludingElement(bestRow, selectEl) : "";
}

function getTextExcludingElement(container, excludeEl) {
  const clone = container.cloneNode(true);
  // Hapus semua <select> di dalam clone agar teks opsi tidak ikut terbaca sebagai pernyataan
  clone.querySelectorAll("select").forEach((s) => s.remove());
  return (clone.textContent || "")
    .replace(/[→➜➔➡]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findMatchingRows() {
  const allSelects = Array.from(document.querySelectorAll("select")).filter(
    (sel) => !sel.disabled && isElementVisible(sel)
  );

  if (allSelects.length < 2) {
    return [];
  }

  // Abaikan select di header/nav/footer jika ada select di area utama
  const mainSelects = allSelects.filter(
    (sel) => !sel.closest("header, nav, footer")
  );
  const candidates = mainSelects.length >= 2 ? mainSelects : allSelects;

  const rows = [];
  for (const selectEl of candidates) {
    const options = getValidSelectOptions(selectEl);
    if (options.length < 2) {
      continue;
    }
    const prompt = extractMatchingPrompt(selectEl);
    rows.push({ selectEl, prompt, options });
  }

  return rows;
}

function normalizeText(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function findBestOptionMatch(options, targetText) {
  const normTarget = normalizeText(targetText);
  if (!normTarget) {
    return null;
  }

  // 1. Exact match
  const exact = options.find((opt) => normalizeText(opt.text) === normTarget);
  if (exact) {
    return exact;
  }

  // 2. Substring match
  const substr = options.find((opt) => {
    const normOpt = normalizeText(opt.text);
    return normOpt.includes(normTarget) || normTarget.includes(normOpt);
  });
  if (substr) {
    return substr;
  }

  // 3. Token overlap tertinggi
  const targetTokens = new Set(normTarget.match(/[a-z0-9]+/g) || []);
  let best = null;
  let bestScore = 0;

  for (const opt of options) {
    const optTokens = normalizeText(opt.text).match(/[a-z0-9]+/g) || [];
    let overlap = 0;
    for (const t of optTokens) {
      if (targetTokens.has(t)) {
        overlap += 1;
      }
    }
    if (overlap > bestScore) {
      bestScore = overlap;
      best = opt;
    }
  }

  return best;
}

function setSelectValue(selectEl, optionObj) {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLSelectElement.prototype,
    "value"
  )?.set;

  optionObj.el.selected = true;
  if (nativeSetter) {
    nativeSetter.call(selectEl, optionObj.value);
  } else {
    selectEl.value = optionObj.value;
  }

  selectEl.dispatchEvent(new Event("input", { bubbles: true }));
  selectEl.dispatchEvent(new Event("change", { bubbles: true }));
}

function applyMatchingAnswers(rows, matches) {
  if (!AUTO_CLICK) {
    clearPreviousMarks();
  }

  rows.forEach((row, idx) => {
    const answerText = matches[idx];
    if (!answerText) {
      return;
    }

    const bestOption = findBestOptionMatch(row.options, answerText);
    if (!bestOption) {
      return;
    }

    if (AUTO_CLICK) {
      setSelectValue(row.selectEl, bestOption);
    } else {
      markOptionSubtly(row.selectEl);
      row.selectEl.title = bestOption.text;
    }
  });
}

/* ===========================
   2. ORDERING (URUTKAN ↑↓ & DRAG-AND-DROP)
   =========================== */

function getButtonDirection(btn) {
  const text = (btn.innerText || btn.textContent || "").trim();
  const meta = `${btn.getAttribute("aria-label") || ""} ${btn.getAttribute("title") || ""} ${btn.className || ""}`.toLowerCase();

  const isUpText = /^[↑▲⬆⬆️⇧∧]$/.test(text) || /^up$/i.test(text) || /^naik$/i.test(text);
  const isDownText = /^[↓▼⬇⬇️⇩∨]$/.test(text) || /^down$/i.test(text) || /^turun$/i.test(text);

  if (isUpText || /\b(move[-_\s]?up|up|naik|atas)\b/.test(meta)) {
    if (!isDownText && !/\b(down|turun|bawah)\b/.test(meta)) {
      return "up";
    }
  }

  if (isDownText || /\b(move[-_\s]?down|down|turun|bawah)\b/.test(meta)) {
    if (!isUpText && !/\b(up|naik|atas)\b/.test(meta)) {
      return "down";
    }
  }

  return null;
}

function extractCleanOrderingText(rowEl) {
  const clone = rowEl.cloneNode(true);
  clone.querySelectorAll("button, [role='button'], svg").forEach((el) => el.remove());

  let text = (clone.textContent || "")
    .replace(/[≡⋮⠿☰↑↓▲▼⬆⬇⬆️⬇️]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Hapus nomor urut di depan (misal: "1 Datagram..." atau "1. Datagram...")
  text = text.replace(/^\d+\s*[.):-]?\s+/, "").trim();
  return text;
}

function findButtonOrderingInfo() {
  const buttons = Array.from(document.querySelectorAll("button, [role='button']")).filter(
    (btn) => isElementVisible(btn)
  );

  const upButtons = [];
  for (const btn of buttons) {
    if (getButtonDirection(btn) === "up") {
      upButtons.push(btn);
    }
  }

  if (upButtons.length < 2) {
    return null;
  }

  // Untuk setiap tombol Up, cari row ancestor yang memiliki tepat 1 Up dan 1 Down
  const rowCandidates = [];
  for (const upBtn of upButtons) {
    let parent = upBtn.parentElement;
    let depth = 0;
    let foundRow = null;

    while (parent && parent !== document.body && depth < 5) {
      const btnsInside = Array.from(parent.querySelectorAll("button, [role='button']")).filter(
        (b) => isElementVisible(b)
      );
      const ups = btnsInside.filter((b) => getButtonDirection(b) === "up");
      const downs = btnsInside.filter((b) => getButtonDirection(b) === "down");

      if (ups.length === 1 && downs.length === 1) {
        const cleanText = extractCleanOrderingText(parent);
        if (cleanText.length > 0) {
          foundRow = {
            el: parent,
            upBtn: ups[0],
            downBtn: downs[0],
            text: cleanText,
          };
          break;
        }
      } else if (ups.length > 1 || downs.length > 1) {
        break;
      }

      parent = parent.parentElement;
      depth += 1;
    }

    if (foundRow) {
      rowCandidates.push(foundRow);
    }
  }

  if (rowCandidates.length < 2) {
    return null;
  }

  // Kelompokkan berdasarkan parentElement yang sama
  const groups = new Map();
  for (const row of rowCandidates) {
    const listParent = row.el.parentElement;
    if (!listParent) continue;
    if (!groups.has(listParent)) {
      groups.set(listParent, []);
    }
    const group = groups.get(listParent);
    if (!group.some((r) => r.el === row.el)) {
      group.push(row);
    }
  }

  let bestGroup = null;
  let bestParent = null;
  for (const [parent, group] of groups.entries()) {
    if (group.length >= 2 && (!bestGroup || group.length > bestGroup.length)) {
      bestGroup = group;
      bestParent = parent;
    }
  }

  if (!bestGroup) {
    return null;
  }

  // Urutkan berdasarkan posisi visual dari atas ke bawah
  bestGroup.sort((a, b) => a.el.getBoundingClientRect().top - b.el.getBoundingClientRect().top);

  return {
    mode: "buttons",
    container: bestParent,
    items: bestGroup,
  };
}

function findDragOrderingInfo() {
  // 1. Cari elemen dengan [draggable="true"] atau atribut sortable umum
  const draggableSelectors = [
    '[draggable="true"]',
    '[data-rbd-draggable-id]',
    '[data-sortable-id]',
    '[aria-roledescription="sortable"]',
  ].join(", ");

  const draggables = Array.from(document.querySelectorAll(draggableSelectors)).filter((el) => {
    if (!isElementVisible(el)) return false;
    if (el.tagName === "A" || el.tagName === "IMG") return false;
    return extractCleanOrderingText(el).length > 0;
  });

  const groups = new Map();
  for (const el of draggables) {
    const parent = el.parentElement;
    if (!parent) continue;
    if (!groups.has(parent)) {
      groups.set(parent, []);
    }
    groups.get(parent).push({
      el,
      text: extractCleanOrderingText(el),
    });
  }

  let bestGroup = null;
  let bestParent = null;
  for (const [parent, group] of groups.entries()) {
    if (group.length >= 2 && (!bestGroup || group.length > bestGroup.length)) {
      bestGroup = group;
      bestParent = parent;
    }
  }

  // 2. Fallback: cari daftar item dengan cursor grab/move atau ikon drag handle (≡) jika tidak ada [draggable="true"]
  if (!bestGroup) {
    const bodyText = (document.body?.innerText || "").toLowerCase();
    const looksLikeOrderQuestion =
      bodyText.includes("drag and drop") ||
      bodyText.includes("reorder") ||
      bodyText.includes("urutkan") ||
      bodyText.includes("in the order");

    if (looksLikeOrderQuestion) {
      const potentialItems = Array.from(
        document.querySelectorAll("div, li")
      ).filter((el) => {
        if (!isElementVisible(el)) return false;
        const style = window.getComputedStyle(el);
        const hasGrabCursor = style.cursor === "grab" || style.cursor === "move";
        const hasHandleChar = /[≡⋮⠿☰]/.test(el.textContent || "");
        const rect = el.getBoundingClientRect();
        return (
          (hasGrabCursor || hasHandleChar) &&
          rect.height >= 28 &&
          rect.height <= 140 &&
          rect.width >= 200 &&
          extractCleanOrderingText(el).length > 0
        );
      });

      const fallbackGroups = new Map();
      for (const el of potentialItems) {
        const parent = el.parentElement;
        if (!parent) continue;
        // Hindari elemen yang membungkus kandidat lain
        if (potentialItems.some((other) => other !== el && el.contains(other))) {
          continue;
        }
        if (!fallbackGroups.has(parent)) {
          fallbackGroups.set(parent, []);
        }
        fallbackGroups.get(parent).push({
          el,
          text: extractCleanOrderingText(el),
        });
      }

      for (const [parent, group] of fallbackGroups.entries()) {
        if (group.length >= 2 && (!bestGroup || group.length > bestGroup.length)) {
          bestGroup = group;
          bestParent = parent;
        }
      }
    }
  }

  if (!bestGroup) {
    return null;
  }

  bestGroup.sort((a, b) => a.el.getBoundingClientRect().top - b.el.getBoundingClientRect().top);

  return {
    mode: "drag",
    container: bestParent,
    items: bestGroup,
  };
}

function findOrderingInfo() {
  return findButtonOrderingInfo() || findDragOrderingInfo();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findItemIndexByText(items, targetNormText, startIdx = 0) {
  for (let i = startIdx; i < items.length; i += 1) {
    if (normalizeText(items[i].text) === targetNormText) {
      return i;
    }
  }
  for (let i = startIdx; i < items.length; i += 1) {
    const norm = normalizeText(items[i].text);
    if (norm.includes(targetNormText) || targetNormText.includes(norm)) {
      return i;
    }
  }
  return -1;
}

async function sortByButtons(desiredNormTexts) {
  for (let targetPos = 0; targetPos < desiredNormTexts.length; targetPos += 1) {
    const targetText = desiredNormTexts[targetPos];
    let guard = desiredNormTexts.length * 3;

    while (guard > 0) {
      guard -= 1;
      const liveInfo = findButtonOrderingInfo();
      if (!liveInfo || liveInfo.items.length < 2) {
        return;
      }

      const currentPos = findItemIndexByText(liveInfo.items, targetText, targetPos);
      if (currentPos === -1 || currentPos === targetPos) {
        break;
      }

      if (currentPos > targetPos) {
        const upBtn = liveInfo.items[currentPos].upBtn;
        if (upBtn && !upBtn.disabled) {
          upBtn.click();
        } else {
          const prevDown = liveInfo.items[currentPos - 1]?.downBtn;
          if (prevDown && !prevDown.disabled) {
            prevDown.click();
          } else {
            break;
          }
        }
        await sleep(60);
      } else {
        break;
      }
    }
  }
}

function dispatchHtml5Drag(sourceEl, targetEl) {
  const sourceRect = sourceEl.getBoundingClientRect();
  const targetRect = targetEl.getBoundingClientRect();

  let dataTransfer = null;
  try {
    dataTransfer = new DataTransfer();
    dataTransfer.effectAllowed = "move";
    dataTransfer.dropEffect = "move";
  } catch (_) {
    dataTransfer = undefined;
  }

  const startX = sourceRect.left + sourceRect.width / 2;
  const startY = sourceRect.top + sourceRect.height / 2;
  const endX = targetRect.left + targetRect.width / 2;
  const endY = targetRect.top + Math.min(10, targetRect.height * 0.25);

  const common = { bubbles: true, cancelable: true, dataTransfer };

  sourceEl.dispatchEvent(
    new DragEvent("dragstart", { ...common, clientX: startX, clientY: startY })
  );
  targetEl.dispatchEvent(
    new DragEvent("dragenter", { ...common, clientX: endX, clientY: endY })
  );
  targetEl.dispatchEvent(
    new DragEvent("dragover", { ...common, clientX: endX, clientY: endY })
  );
  targetEl.dispatchEvent(
    new DragEvent("drop", { ...common, clientX: endX, clientY: endY })
  );
  sourceEl.dispatchEvent(
    new DragEvent("dragend", { ...common, clientX: endX, clientY: endY })
  );
}

async function dispatchPointerDrag(sourceEl, targetEl) {
  const sourceRect = sourceEl.getBoundingClientRect();
  const targetRect = targetEl.getBoundingClientRect();

  const startX = sourceRect.left + Math.min(24, sourceRect.width / 2);
  const startY = sourceRect.top + sourceRect.height / 2;
  const endX = targetRect.left + Math.min(24, targetRect.width / 2);
  const endY = targetRect.top + Math.min(8, targetRect.height * 0.2);

  const pointerOpts = {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    buttons: 1,
  };

  sourceEl.dispatchEvent(
    new PointerEvent("pointerdown", { ...pointerOpts, clientX: startX, clientY: startY })
  );
  sourceEl.dispatchEvent(
    new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      clientX: startX,
      clientY: startY,
    })
  );

  await sleep(30);

  const steps = 6;
  for (let s = 1; s <= steps; s += 1) {
    const x = startX + ((endX - startX) * s) / steps;
    const y = startY + ((endY - startY) * s) / steps;
    document.dispatchEvent(
      new PointerEvent("pointermove", { ...pointerOpts, clientX: x, clientY: y })
    );
    document.dispatchEvent(
      new MouseEvent("mousemove", {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
        clientX: x,
        clientY: y,
      })
    );
    await sleep(18);
  }

  targetEl.dispatchEvent(
    new PointerEvent("pointerup", {
      ...pointerOpts,
      buttons: 0,
      clientX: endX,
      clientY: endY,
    })
  );
  targetEl.dispatchEvent(
    new MouseEvent("mouseup", {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 0,
      clientX: endX,
      clientY: endY,
    })
  );
}

async function sortByDrag(desiredNormTexts) {
  for (let targetPos = 0; targetPos < desiredNormTexts.length; targetPos += 1) {
    const targetText = desiredNormTexts[targetPos];
    const liveInfo = findDragOrderingInfo();
    if (!liveInfo || liveInfo.items.length < 2) {
      return;
    }

    const currentPos = findItemIndexByText(liveInfo.items, targetText, targetPos);
    if (currentPos === -1 || currentPos === targetPos) {
      continue;
    }

    const sourceEl = liveInfo.items[currentPos].el;
    const targetEl = liveInfo.items[targetPos].el;

    // 1. Coba HTML5 Drag & Drop dulu
    dispatchHtml5Drag(sourceEl, targetEl);
    await sleep(90);

    // Cek apakah posisi sudah berubah
    const afterHtml5 = findDragOrderingInfo();
    const newPos = afterHtml5
      ? findItemIndexByText(afterHtml5.items, targetText, 0)
      : -1;

    if (newPos === targetPos) {
      continue;
    }

    // 2. Fallback ke Pointer + Mouse drag (untuk @dnd-kit / SortableJS)
    const retryInfo = afterHtml5 || liveInfo;
    const retryCurrent = findItemIndexByText(retryInfo.items, targetText, targetPos);
    if (retryCurrent !== -1 && retryCurrent !== targetPos) {
      await dispatchPointerDrag(
        retryInfo.items[retryCurrent].el,
        retryInfo.items[targetPos].el
      );
      await sleep(90);
    }
  }
}

async function applyOrderingAnswers(initialInfo, orderIndices) {
  if (!initialInfo || !Array.isArray(initialInfo.items)) {
    return;
  }

  const desiredNormTexts = orderIndices
    .map((oneBasedIdx) => initialInfo.items[oneBasedIdx - 1])
    .filter(Boolean)
    .map((item) => normalizeText(item.text));

  if (desiredNormTexts.length !== initialInfo.items.length) {
    return;
  }

  if (!AUTO_CLICK) {
    clearPreviousMarks();
    orderIndices.forEach((oneBasedIdx, rank) => {
      const item = initialInfo.items[oneBasedIdx - 1];
      if (item && item.el) {
        markOptionSubtly(item.el);
        item.el.title = `Urutan #${rank + 1}`;
      }
    });
    return;
  }

  if (initialInfo.mode === "buttons") {
    await sortByButtons(desiredNormTexts);
  } else {
    await sortByDrag(desiredNormTexts);
  }
}

/* ===========================
   3. CHOICE & ESSAY (EXISTING)
   =========================== */

function hasVisibleChoiceOptions() {
  const choiceSelectors =
    'input[type="radio"], input[type="checkbox"], div[role="radio"], div[role="checkbox"]';
  const elements = document.querySelectorAll(choiceSelectors);
  for (const el of elements) {
    if (isElementVisible(el)) {
      return true;
    }
  }
  return false;
}

function findEssayInput() {
  const textareas = Array.from(document.querySelectorAll("textarea")).filter(
    (el) => !el.disabled && !el.readOnly && isElementVisible(el)
  );
  if (textareas.length > 0) {
    return textareas[0];
  }

  const editables = Array.from(
    document.querySelectorAll('[contenteditable="true"], [role="textbox"]')
  ).filter((el) => isElementVisible(el));
  if (editables.length > 0) {
    return editables[0];
  }

  const textInputs = Array.from(
    document.querySelectorAll('input[type="text"], input[type="number"], input:not([type])')
  ).filter((el) => {
    if (el.disabled || el.readOnly || !isElementVisible(el)) {
      return false;
    }
    const hint = `${el.name || ""} ${el.id || ""} ${el.placeholder || ""}`.toLowerCase();
    return !hint.includes("search");
  });
  if (textInputs.length > 0) {
    return textInputs[0];
  }

  return null;
}

function fillEssayInput(el, answerText) {
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
    const proto =
      el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;

    if (nativeSetter) {
      nativeSetter.call(el, answerText);
    } else {
      el.value = answerText;
    }

    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }

  el.innerText = answerText;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function findOptionElement(letter) {
  const normalizedLetter = String(letter).trim().toUpperCase();
  if (!/^[A-E]$/.test(normalizedLetter)) {
    return null;
  }

  const pattern = new RegExp(`^\\s*\\(?${normalizedLetter}\\)?(?:[.\\):\\-]|\\s+|$)`, "i");
  const candidates = collectOptionCandidates();

  const matches = candidates.filter((el) => {
    if (!isElementVisible(el)) {
      return false;
    }
    const text = (el.innerText || el.textContent || "").trim();
    return text.length > 0 && pattern.test(text);
  });

  if (matches.length === 0) {
    return null;
  }

  matches.sort((a, b) => {
    const textA = (a.innerText || a.textContent || "").trim().length;
    const textB = (b.innerText || b.textContent || "").trim().length;
    return textA - textB;
  });

  return matches[0];
}

function collectOptionCandidates() {
  const candidateSet = new Set();

  const directSelectors = 'label, button, div[role="radio"], div[role="checkbox"]';
  document.querySelectorAll(directSelectors).forEach((el) => {
    candidateSet.add(el);
  });

  const inputSelector = 'input[type="radio"], input[type="checkbox"]';
  document.querySelectorAll(inputSelector).forEach((input) => {
    if (input.id) {
      const linkedLabel = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
      if (linkedLabel) {
        candidateSet.add(linkedLabel);
      }
    }

    const closestLabel = input.closest("label");
    if (closestLabel) {
      candidateSet.add(closestLabel);
    }

    let container = input.parentElement;
    let depth = 0;
    while (container && depth < 3) {
      const inputCount = container.querySelectorAll(inputSelector).length;
      if (inputCount === 1) {
        candidateSet.add(container);
      } else {
        break;
      }
      container = container.parentElement;
      depth += 1;
    }
  });

  return Array.from(candidateSet);
}

function isElementVisible(el) {
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function clickOption(optionEl) {
  const inputEl = findAssociatedInput(optionEl);

  if (inputEl && inputEl.checked) {
    return;
  }
  if (optionEl.getAttribute("aria-checked") === "true") {
    return;
  }

  if (inputEl) {
    inputEl.click();
    if (!inputEl.checked) {
      inputEl.checked = true;
      inputEl.dispatchEvent(new Event("input", { bubbles: true }));
      inputEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  if (!inputEl || !optionEl.contains(inputEl)) {
    optionEl.click();
  }
}

function findAssociatedInput(el) {
  const inputSelector = 'input[type="radio"], input[type="checkbox"]';

  if (el.matches(inputSelector)) {
    return el;
  }

  const nestedInput = el.querySelector(inputSelector);
  if (nestedInput) {
    return nestedInput;
  }

  if (el.tagName === "LABEL" && el.htmlFor) {
    const linked = document.getElementById(el.htmlFor);
    if (linked && linked.matches(inputSelector)) {
      return linked;
    }
  }

  return null;
}

function clearPreviousMarks() {
  for (const item of lastMarkedItems) {
    if (item.el && item.style) {
      item.el.style.border = item.style.border;
      item.el.style.boxShadow = item.style.boxShadow;
    }
  }
  lastMarkedItems = [];
}

function markOptionSubtly(optionEl) {
  lastMarkedItems.push({
    el: optionEl,
    style: {
      border: optionEl.style.border,
      boxShadow: optionEl.style.boxShadow,
    },
  });

  optionEl.style.border = "1px solid #cccccc";
  optionEl.style.boxShadow = "inset -3px -3px 0 0 #cccccc";
}
