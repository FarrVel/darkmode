const API_KEYS = [
    "AQ.Ab8RN6KiRM8r7RkOLsbTkhpYWwDYA0dCvxR_mo3Xf_AGmqftug",
    "AQ.Ab8RN6IJyv6tRtPcE3qBUp0Jpiq_ms9cTMb-wyMK3d_NP5WUcw",
    "AQ.Ab8RN6LtcRrZ1UlQZ5lrmCL40sn--sAnOZ37yt9Kgf-a9ekr9w",
    "AQ.Ab8RN6IUBL3BRZ8PanYKDdmQeF3W7SV57JEiwSnG4N3oT9oROQ",
    "AQ.Ab8RN6IY0EoAu3yEkcsBhlKDJPiV1lN60OqptDlOFVOnG1_9GA",
];

const MODELS = [
    "gemini-3-flash-preview",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini",
];
const REQUEST_TIMEOUT_MS = 12000;
const MAX_CHUNKS = 8;
const MAX_CONTEXT_CHARS = 12000;

const SYSTEM_PROMPT =
    "Analisis soal beserta gambar atau diagram yang ada di screenshot ini. " +
    "Jika terdapat potongan referensi materi yang dilampirkan, jadikan referensi materi tersebut sebagai dasar acuan utama untuk menentukan jawaban yang paling tepat sesuai istilah dan konsep pada materi. " +
    "Perhatikan apakah soal hanya memiliki 1 jawaban (radio button / bulatan) atau lebih dari 1 jawaban (checkbox / kotak / 'Select all that apply'). " +
    "Jika hanya 1 jawaban benar, balas HANYA 1 huruf (misal: A). " +
    "Jika lebih dari 1 jawaban benar, balas HANYA semua huruf jawaban yang benar dipisahkan koma tanpa spasi (misal: B,D). " +
    "Jangan tulis penjelasan, kata tambahan, atau tanda baca lain.";

const ESSAY_SYSTEM_PROMPT =
    "Analisis soal uraian atau isian singkat beserta gambar/diagram yang ada di screenshot ini. " +
    "Jika terdapat potongan referensi materi yang dilampirkan, jadikan referensi materi tersebut sebagai dasar acuan utama sesuai istilah dan konsep pada materi. " +
    "Jawab langsung ke inti jawaban secara akurat, jelas, dan ringkas (1 paragraf pendek atau sesuai kebutuhan soal). " +
    "Gunakan bahasa yang sama dengan bahasa soal (jika soal berbahasa Inggris, jawab dalam bahasa Inggris; jika berbahasa Indonesia, jawab dalam bahasa Indonesia). " +
    "Jangan menulis kalimat pembuka/penutup atau format markdown berlebihan (seperti **bold** atau bullet jika tidak diminta); langsung tulis teks jawaban siap pakai.";

const STOPWORDS = new Set([
    "the",
    "and",
    "for",
    "that",
    "with",
    "this",
    "from",
    "are",
    "was",
    "were",
    "have",
    "has",
    "had",
    "not",
    "but",
    "all",
    "can",
    "will",
    "one",
    "two",
    "its",
    "into",
    "than",
    "then",
    "which",
    "what",
    "when",
    "where",
    "who",
    "why",
    "how",
    "each",
    "only",
    "more",
    "most",
    "such",
    "they",
    "them",
    "their",
    "there",
    "these",
    "those",
    "does",
    "did",
    "been",
    "being",
    "about",
    "between",
    "through",
    "over",
    "under",
    "after",
    "before",
    "same",
    "other",
    "select",
    "apply",
    "question",
    "questions",
    "point",
    "points",
    "previous",
    "next",
    "multiple",
    "choice",
    "current",
    "answered",
    "unanswered",
    "true",
    "false",
    "following",
    "yang",
    "dan",
    "dari",
    "untuk",
    "pada",
    "adalah",
    "dengan",
    "atau",
    "tidak",
    "dalam",
    "akan",
    "bisa",
    "dapat",
    "juga",
    "ini",
    "itu",
    "oleh",
    "sebagai",
    "tersebut",
    "berikut",
]);

let cachedKnowledgeBase = null;
let currentApiKeyIndex = 0;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.action !== "CAPTURE_AND_SOLVE") {
        return false;
    }

    handleCaptureAndSolve(
        sender.tab,
        message.pageText || "",
        message.questionType || "choice",
    )
        .then((result) => {
            sendResponse({ ok: true, ...result });
        })
        .catch((error) => {
            console.error("[QuizVisionHelper]", error);
            sendResponse({
                ok: false,
                error: error.message || "Unknown error",
            });
        });

    return true;
});

function getEndpoints(model) {
    const aiStudioUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const vertexExpressUrl = `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`;

    return [aiStudioUrl, vertexExpressUrl];
}

function tokenize(text) {
    const matches = String(text || "")
        .toLowerCase()
        .match(/[a-z0-9]{3,}/g);

    if (!matches) {
        return [];
    }

    return matches.filter((word) => !STOPWORDS.has(word));
}

function splitIntoChunks(fileName, content) {
    const normalized = content.replace(/\r\n/g, "\n").trim();
    if (!normalized) {
        return [];
    }

    // Pisahkan per halaman ([Page N]) jika berasal dari hasil ekstraksi PDF
    const rawSections = normalized.split(/(?=\[Page \d+\])/g);
    const chunks = [];

    for (const section of rawSections) {
        const clean = section.trim();
        if (clean.length < 30) {
            continue;
        }

        // Jika satu bagian terlalu panjang (> 2000 karakter), pecah lagi per paragraf
        if (clean.length <= 2000) {
            chunks.push({ source: fileName, text: clean });
        } else {
            for (let i = 0; i < clean.length; i += 1800) {
                const slice = clean.slice(i, i + 1800).trim();
                if (slice.length >= 30) {
                    chunks.push({ source: fileName, text: slice });
                }
            }
        }
    }

    return chunks;
}

async function getKnowledgeBase() {
    if (cachedKnowledgeBase) {
        return cachedKnowledgeBase;
    }

    let fileList = [];
    try {
        const indexUrl = chrome.runtime.getURL("materi/index.json");
        const indexRes = await fetch(indexUrl, { cache: "no-store" });
        if (!indexRes.ok) {
            cachedKnowledgeBase = { chunks: [], idf: new Map() };
            return cachedKnowledgeBase;
        }
        const parsed = await indexRes.json();
        if (Array.isArray(parsed)) {
            fileList = parsed.filter(
                (name) => typeof name === "string" && name.trim().length > 0,
            );
        }
    } catch (err) {
        console.warn(
            "[QuizVisionHelper] Tidak bisa membaca materi/index.json:",
            err,
        );
        cachedKnowledgeBase = { chunks: [], idf: new Map() };
        return cachedKnowledgeBase;
    }

    const seenFingerprints = new Set();
    const chunks = [];
    const docFreq = new Map();

    for (const fileName of fileList) {
        const lower = fileName.toLowerCase();
        if (!lower.endsWith(".txt") && !lower.endsWith(".md")) {
            continue;
        }

        const encodedPath = fileName
            .split("/")
            .map((segment) => encodeURIComponent(segment))
            .join("/");
        const fileUrl = chrome.runtime.getURL(`materi/${encodedPath}`);

        try {
            const res = await fetch(fileUrl, { cache: "no-store" });
            if (!res.ok) {
                continue;
            }

            const text = await res.text();
            const fileChunks = splitIntoChunks(fileName, text);

            for (const chunk of fileChunks) {
                // Deduplikasi slide yang identik (misal antara part1 dan file full)
                const fingerprint = chunk.text
                    .replace(/\s+/g, " ")
                    .slice(0, 200)
                    .toLowerCase();
                if (seenFingerprints.has(fingerprint)) {
                    continue;
                }
                seenFingerprints.add(fingerprint);

                const words = tokenize(chunk.text);
                if (words.length === 0) {
                    continue;
                }

                const tf = new Map();
                for (const w of words) {
                    tf.set(w, (tf.get(w) || 0) + 1);
                }

                for (const uniqueWord of tf.keys()) {
                    docFreq.set(uniqueWord, (docFreq.get(uniqueWord) || 0) + 1);
                }

                chunks.push({
                    source: chunk.source,
                    text: chunk.text,
                    tf,
                    length: words.length,
                });
            }
        } catch (err) {
            console.warn(
                `[QuizVisionHelper] Gagal memuat materi ${fileName}:`,
                err,
            );
        }
    }

    const totalDocs = Math.max(chunks.length, 1);
    const idf = new Map();
    for (const [word, df] of docFreq.entries()) {
        idf.set(word, Math.log((totalDocs + 1) / (df + 1)) + 1);
    }

    cachedKnowledgeBase = { chunks, idf };
    return cachedKnowledgeBase;
}

async function getRelevantReferenceContext(pageText) {
    const { chunks, idf } = await getKnowledgeBase();
    if (chunks.length === 0) {
        return "";
    }

    const queryTerms = Array.from(new Set(tokenize(pageText)));
    if (queryTerms.length === 0) {
        return "";
    }

    const scored = [];
    for (const chunk of chunks) {
        let score = 0;
        let matchedTerms = 0;

        for (const term of queryTerms) {
            const freq = chunk.tf.get(term);
            if (freq) {
                matchedTerms += 1;
                const weight = idf.get(term) || 1;
                score += (1 + Math.log(freq)) * weight;
            }
        }

        if (score > 0) {
            // Bonus kecil untuk chunk yang cocok dengan banyak kata kunci berbeda
            const finalScore =
                (score * (1 + matchedTerms * 0.1)) /
                Math.sqrt(chunk.length + 20);
            scored.push({ chunk, score: finalScore });
        }
    }

    scored.sort((a, b) => b.score - a.score);

    const selected = [];
    let totalChars = 0;

    for (const item of scored.slice(0, MAX_CHUNKS)) {
        const formatted = `[${item.chunk.source}]\n${item.chunk.text}`;
        if (totalChars + formatted.length > MAX_CONTEXT_CHARS) {
            break;
        }
        selected.push(formatted);
        totalChars += formatted.length;
    }

    if (selected.length === 0) {
        return "";
    }

    return `=== REFERENSI MATERI RELEVAN ===\n${selected.join("\n\n---\n\n")}`;
}

async function handleCaptureAndSolve(tab, pageText, questionType) {
    const validKeys = API_KEYS.map((key) => String(key || "").trim()).filter(
        (key) => key.length > 0 && key !== "YOUR_API_KEY",
    );

    if (validKeys.length === 0) {
        throw new Error("API_KEYS belum diisi di background.js");
    }

    const isEssay = questionType === "essay";
    const windowId =
        tab && typeof tab.windowId === "number" ? tab.windowId : null;

    const [dataUrl, referenceContext] = await Promise.all([
        chrome.tabs.captureVisibleTab(windowId, {
            format: "jpeg",
            quality: 75,
        }),
        getRelevantReferenceContext(pageText),
    ]);

    if (!dataUrl) {
        throw new Error("Gagal mengambil screenshot tab aktif");
    }

    const base64Image = dataUrl.replace(/^data:image\/\w+;base64,/, "");

    const userParts = [];
    if (referenceContext) {
        userParts.push({ text: referenceContext });
    }
    userParts.push({
        text: isEssay
            ? referenceContext
                ? "Gunakan referensi materi relevan di atas sebagai acuan utama untuk menjawab soal uraian pada screenshot berikut."
                : "Jawab soal uraian pada screenshot berikut secara jelas dan tepat."
            : referenceContext
              ? "Gunakan referensi materi relevan di atas sebagai acuan utama untuk menjawab soal pada screenshot berikut."
              : "Tentukan jawaban yang benar dari soal pada screenshot berikut.",
    });
    userParts.push({
        inlineData: {
            mimeType: "image/jpeg",
            data: base64Image,
        },
    });

    const payload = {
        systemInstruction: {
            parts: [{ text: isEssay ? ESSAY_SYSTEM_PROMPT : SYSTEM_PROMPT }],
        },
        contents: [
            {
                role: "user",
                parts: userParts,
            },
        ],
        generationConfig: {
            temperature: isEssay ? 0.2 : 0,
            maxOutputTokens: 2048,
        },
    };

    let lastError = null;
    let data = null;

    for (let offset = 0; offset < validKeys.length; offset += 1) {
        const keyIndex = (currentApiKeyIndex + offset) % validKeys.length;
        const apiKey = validKeys[keyIndex];

        for (const model of MODELS) {
            const endpoints = getEndpoints(model);

            for (const url of endpoints) {
                const controller = new AbortController();
                const timeoutId = setTimeout(
                    () => controller.abort(),
                    REQUEST_TIMEOUT_MS,
                );

                let response;
                try {
                    response = await fetch(url, {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            "x-goog-api-key": apiKey,
                        },
                        body: JSON.stringify(payload),
                        signal: controller.signal,
                    });
                } catch (fetchErr) {
                    clearTimeout(timeoutId);
                    lastError = new Error(
                        `Gemini API timeout/network [key #${keyIndex + 1}, ${model}]: ${fetchErr.message || fetchErr}`,
                    );
                    break;
                }
                clearTimeout(timeoutId);

                if (response.ok) {
                    data = await response.json();
                    currentApiKeyIndex = keyIndex;
                    break;
                }

                const errorText = await response.text().catch(() => "");
                lastError = new Error(
                    `Gemini API error [key #${keyIndex + 1}, ${model}] (${response.status}): ${errorText}`,
                );

                // Jika kena limit kuota (429) atau server sibuk (503), langsung lanjut ke model/key cadangan
                if (response.status === 429 || response.status === 503) {
                    break;
                }

                // Jika bukan error auth/endpoint mismatch, coba model cadangan
                if (![400, 401, 403, 404].includes(response.status)) {
                    break;
                }
            }

            if (data) {
                break;
            }
        }

        if (data) {
            break;
        }

        if (offset + 1 < validKeys.length) {
            console.warn(
                `[QuizVisionHelper] API key #${keyIndex + 1} gagal/habis kuota, beralih ke API key cadangan berikutnya...`,
            );
        }
    }

    if (!data) {
        throw lastError || new Error("Gagal menghubungi Gemini API");
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const rawContent = parts
        .filter((part) => !part.thought && typeof part.text === "string")
        .map((part) => part.text)
        .join("")
        .trim();

    if (isEssay) {
        if (!rawContent) {
            throw new Error("Respons AI untuk soal uraian kosong");
        }
        return { type: "essay", essayAnswer: rawContent };
    }

    const matches = rawContent.toUpperCase().match(/[A-E]/g);
    const answers = matches ? Array.from(new Set(matches)) : [];

    if (answers.length === 0) {
        // Fallback jika ternyata soal isian/angka meskipun terdeteksi sebagai choice
        if (rawContent) {
            return { type: "essay", essayAnswer: rawContent };
        }
        throw new Error(`Respons AI tidak valid: "${rawContent}"`);
    }

    return { type: "choice", answers };
}
