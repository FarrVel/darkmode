const AUTO_CLICK = true;
const extApi = typeof browser !== "undefined" ? browser : chrome;

let isProcessing = false;
let lastMarkedItems = [];

window.addEventListener(
  "keydown",
  (e) => {
    const isAltQ =
      e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      (e.code === "KeyQ" || e.key.toLowerCase() === "q");

    if (!isAltQ) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    if (isProcessing) {
      return;
    }

    isProcessing = true;

    const pageText = (document.body && document.body.innerText ? document.body.innerText : "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 4000);

    const essayField = findEssayInput();
    const hasChoiceOptions = hasVisibleChoiceOptions();
    const questionType = essayField && !hasChoiceOptions ? "essay" : "choice";

    const handleResponse = (response) => {
      isProcessing = false;

      if ((extApi.runtime && extApi.runtime.lastError) || !response || !response.ok) {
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
    };

    try {
      const payload = { action: "CAPTURE_AND_SOLVE", pageText, questionType };
      if (typeof browser !== "undefined") {
        browser.runtime
          .sendMessage(payload)
          .then(handleResponse)
          .catch(() => {
            isProcessing = false;
          });
      } else {
        chrome.runtime.sendMessage(payload, handleResponse);
      }
    } catch (_) {
      isProcessing = false;
    }
  },
  true
);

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
  // 1. Prioritaskan <textarea> yang terlihat dan aktif
  const textareas = Array.from(document.querySelectorAll("textarea")).filter(
    (el) => !el.disabled && !el.readOnly && isElementVisible(el)
  );
  if (textareas.length > 0) {
    return textareas[0];
  }

  // 2. Editor rich-text ([contenteditable="true"] atau [role="textbox"])
  const editables = Array.from(
    document.querySelectorAll('[contenteditable="true"], [role="textbox"]')
  ).filter((el) => isElementVisible(el));
  if (editables.length > 0) {
    return editables[0];
  }

  // 3. Input teks / angka untuk soal isian singkat (abaikan kolom search)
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

  // Untuk elemen contenteditable / rich-text editor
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
      boxShadow: optionEl.style.boxShadow
    }
  });

  optionEl.style.border = "1px solid #cccccc";
  optionEl.style.boxShadow = "inset -3px -3px 0 0 #cccccc";
}
