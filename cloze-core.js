// 阅读填词 — rules shared by the build validator (Node) and the page (browser).
// Official Complete the Words format (checked against ETS TOEFL iBT Practice Test 1, 2026 format):
//   * the first sentence is left intact;
//   * counting words continuously from the first word of sentence 2, words 2, 4, 6 … 20 are blanked;
//   * each blanked word keeps its first floor(n/2) letters; one slot is shown per missing letter;
//   * exactly 10 blanks, the rest of the paragraph stays intact.
(function (root) {
  "use strict";

  const BLANKS = 10;
  // Days until the next review, indexed by stage (0 = just failed / new).
  const INTERVALS = [0, 1, 3, 7, 14, 30];

  // ---------- passage → blanks ----------
  function splitSentences(text) {
    return String(text).trim().split(/(?<=[.!?])\s+(?=[A-Z])/);
  }

  function parseToken(raw) {
    const m = /^([^A-Za-z]*)([A-Za-z][A-Za-z'’-]*[A-Za-z]|[A-Za-z])([^A-Za-z]*)$/.exec(raw);
    if (!m) return { raw, lead: raw, word: "", trail: "" };
    return { raw, lead: m[1], word: m[2], trail: m[3] };
  }

  function keepCount(word) {
    return Math.floor(word.length / 2);
  }

  // Returns { tokens, blanks, problems } — tokens keep their original order; blanks point into tokens.
  function buildPassage(text, { properNouns = [] } = {}) {
    const sentences = splitSentences(text);
    const problems = [];
    const tokens = [];
    sentences.forEach((sentence, s) => {
      sentence.split(/\s+/).filter(Boolean).forEach((raw, w) => {
        tokens.push({ ...parseToken(raw), sentence: s, sentenceStart: w === 0 });
      });
    });
    const words = tokens.filter((token) => token.word);
    const proper = new Set(properNouns.map((value) => value.toLowerCase()));
    const blanks = [];
    if (sentences.length < 2) problems.push("段落少于两句");
    const rest = tokens.map((token, index) => ({ token, index })).filter(({ token }) => token.sentence >= 1);
    for (let k = 1; k <= BLANKS; k += 1) {
      const entry = rest[2 * k - 1];
      if (!entry) { problems.push(`第二句起不足 ${2 * BLANKS} 个词`); break; }
      const { token, index } = entry;
      const word = token.word;
      let bad = "";
      if (!word || token.lead) bad = "目标位不是普通单词";
      else if (!/^[A-Za-z]+$/.test(word)) bad = "含连字符、撇号或数字";
      else if (word.length < 2) bad = "单字母词";
      else if (/^[A-Z]/.test(word) && !token.sentenceStart) bad = "句中大写（专有名词）";
      else if (proper.has(word.toLowerCase())) bad = "专有名词";
      if (bad) problems.push(`第 ${k} 空「${token.raw}」：${bad}`);
      const keep = keepCount(word);
      blanks.push({
        n: k,
        tokenIndex: index,
        answer: word,
        prefix: word.slice(0, keep),
        missing: word.slice(keep),
      });
    }
    const wordCount = words.length;
    return { tokens, blanks, wordCount, sentences: sentences.length, problems };
  }

  // The sentence (as plain text) that contains a token — used for single-sentence remediation.
  function sentenceOf(passage, tokenIndex) {
    const s = passage.tokens[tokenIndex].sentence;
    return passage.tokens.filter((token) => token.sentence === s);
  }

  // ---------- answer checking & error attribution ----------
  function norm(value) {
    return String(value || "").normalize("NFKC").toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, "");
  }

  function levenshtein(a, b) {
    const m = a.length; const n = b.length;
    if (!m) return n; if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i += 1) {
      const cur = [i];
      for (let j = 1; j <= n; j += 1) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }

  function commonPrefix(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
    return i;
  }

  // Simple inflection stripping so that "animals" is recognised as the real word "animal".
  function baseForms(word) {
    const w = word.toLowerCase();
    const out = new Set([w]);
    if (w.endsWith("ies") && w.length > 4) out.add(`${w.slice(0, -3)}y`);
    if (w.endsWith("es") && w.length > 3) out.add(w.slice(0, -2));
    if (w.endsWith("s") && w.length > 3) out.add(w.slice(0, -1));
    if (w.endsWith("ed") && w.length > 4) { out.add(w.slice(0, -2)); out.add(w.slice(0, -1)); if (w.endsWith("ied")) out.add(`${w.slice(0, -3)}y`); if (/(.)\1ed$/.test(w)) out.add(w.slice(0, -3)); }
    if (w.endsWith("ing") && w.length > 5) { out.add(w.slice(0, -3)); out.add(`${w.slice(0, -3)}e`); if (/(.)\1ing$/.test(w)) out.add(w.slice(0, -4)); }
    if (w.endsWith("ly") && w.length > 4) out.add(w.slice(0, -2));
    return [...out];
  }

  function inLexicon(word, lexicon) {
    return baseForms(word).some((form) => lexicon.has(form));
  }

  function sameFamily(a, b, families) {
    const x = a.toLowerCase(); const y = b.toLowerCase();
    if (x === y) return true;
    const fx = families?.get(x); const fy = families?.get(y);
    if (fx && fy && fx === fy) return true;
    const bx = baseForms(x); const by = baseForms(y);
    if (bx.some((form) => by.includes(form))) return true;
    const shared = commonPrefix(x, y);
    return shared >= 5 && shared >= Math.ceil(Math.min(x.length, y.length) * 0.75);
  }

  /**
   * Classify one answer.
   * @returns {"correct"|"blank"|"spelling"|"form"|"semantic"|"unsure"}
   * blank    — nothing typed
   * spelling — not a known word, within 1–2 letters of the target
   * form     — a form of the target's family (real or not), wrong ending / inflection
   * semantic — another real word (or a near-miss of another real word): the meaning was guessed from the prefix
   * unsure   — none of the above can be decided; the learner picks the category on the feedback screen
   */
  function classify({ answer, prefix, typed, accepted = [] }, { lexicon, families } = {}) {
    const lex = lexicon || new Set();
    const full = norm(prefix) + norm(typed);
    const target = norm(answer);
    if (!norm(typed)) return "blank";
    if (full === target || accepted.map(norm).includes(full)) return "correct";
    const known = inLexicon(full, lex);
    if (known) return sameFamily(full, target, families) ? "form" : "semantic";
    const distance = levenshtein(full, target);
    if (distance === 1 || (distance === 2 && target.length >= 6)) return "spelling";
    // A near-miss of some other real word means the learner was aiming at that word.
    if (full.length >= 4) {
      for (const word of lex) {
        if (Math.abs(word.length - full.length) > 1 || word[0] !== full[0]) continue;
        if (sameFamily(word, target, families)) continue;
        if (levenshtein(word, full) <= 1) return "semantic";
      }
    }
    const shared = commonPrefix(full, target);
    if (shared >= Math.max(norm(prefix).length + 1, Math.ceil(target.length * 0.6))) return "form";
    return "unsure";
  }

  const ERROR_LABELS = { semantic: "语义错", form: "词形错", spelling: "拼写错", blank: "留空", unsure: "待确认" };

  // Where a wrong blank is sent for remediation (decided jointly with Codex).
  // Remediation route per error type (joint decision v2). The page drops a dimension that a word
  // cannot be practised in (e.g. no word-form item, or no context sentence).
  function remediationFor(type, isContentWord) {
    if (!isContentWord) return ["context"];
    if (type === "semantic") return ["meaning", "context"];
    if (type === "form") return ["form", "spelling"];
    if (type === "spelling") return ["spelling"];
    if (type === "blank") return ["spelling", "context"];
    return ["spelling"];
  }

  // ---------- scheduling ----------
  // A dimension record: { s: stage 0–5, d: next due day number, n: attempts, x: misses }
  function nextDue(stage, today, examDay) {
    let due = today + INTERVALS[Math.min(stage, INTERVALS.length - 1)];
    if (Number.isFinite(examDay) && examDay > today) due = Math.min(due, examDay - 1 > today ? examDay - 1 : today + 1);
    return due;
  }

  function grade(record, ok, today, examDay) {
    const r = record ? { ...record } : { s: 0, d: today, n: 0, x: 0 };
    r.n += 1;
    if (ok) {
      // at most one stage per day, so a same-day repeat does not inflate the stage
      if (r.last !== today) r.s = Math.min(r.s + 1, INTERVALS.length - 1);
    } else {
      r.x += 1;
      r.s = 0;
    }
    r.last = today;
    r.d = ok ? nextDue(r.s, today, examDay) : today;
    return r;
  }

  // ---------- 解题助手 (solve helper) ----------
  // Words in the local lexicon that fit a visible prefix plus an exact number of missing letters.
  function matchPrefix(words, prefix, missing) {
    const p = String(prefix || "").toLowerCase();
    const total = p.length + Number(missing || 0);
    if (!p || !(missing > 0)) return [];
    const out = new Set();
    for (const word of words) { const w = word.toLowerCase(); if (w.length === total && w.startsWith(p)) out.add(w); }
    return [...out].sort();
  }

  // Possible next letters after the prefix, for the 4th hint (never the whole word).
  function nextLetters(words, prefix) {
    const p = String(prefix || "").length;
    return [...new Set(words.map((w) => w[p]).filter(Boolean))].sort();
  }

  // Part-of-speech clue from the word right before / after the blank. Codes: n v adj adv fn.
  const DETERMINERS = ["the", "a", "an", "this", "that", "these", "those", "its", "their", "his", "her", "our", "your", "my", "some", "many", "several", "each", "every", "such", "no", "few", "most", "other"];
  const MODALS = ["can", "could", "will", "would", "may", "might", "must", "should", "shall", "to", "did", "does", "do"];
  const BE = ["is", "are", "was", "were", "be", "been", "being", "am", "become", "became", "seem", "seems", "remain", "remains"];
  const HAVE = ["has", "have", "had"];
  const DEGREE = ["very", "more", "most", "so", "too", "less", "quite", "rather", "extremely", "highly", "relatively", "increasingly"];
  function posClue(before, after) {
    const b = String(before || "").trim().toLowerCase().split(/\s+/).pop().replace(/[^a-z]/g, "");
    const a = String(after || "").trim().toLowerCase().split(/\s+/)[0]?.replace(/[^a-z]/g, "") || "";
    if (DETERMINERS.includes(b)) return { likely: ["n", "adj"], note: `前面是「${b}」：后面多半是名词；如果再后面还跟着名词，这里就是形容词。` };
    if (MODALS.includes(b)) return { likely: ["v"], note: `前面是「${b}」：通常接动词原形（to 也可能是介词，后接名词或 -ing）。` };
    if (HAVE.includes(b)) return { likely: ["v"], note: `前面是「${b}」：多半是过去分词（-ed / 不规则形式）。` };
    if (BE.includes(b)) return { likely: ["adj", "v", "n"], note: `前面是「${b}」：常见形容词、过去分词（被动）或 -ing；也可能是名词。` };
    if (DEGREE.includes(b)) return { likely: ["adj", "adv"], note: `前面是「${b}」：程度词后面多半是形容词或副词。` };
    if (["of", "in", "on", "for", "with", "by", "from", "about", "into", "through", "between", "among", "without", "during"].includes(b)) return { likely: ["n", "v"], note: `前面是介词「${b}」：后面要名词，或动词的 -ing 形式。` };
    if (b.endsWith("ly") && b.length > 4) return { likely: ["v", "adj"], note: `前面是副词「${b}」：后面常是动词或形容词。` };
    if (["of", "that", "to"].includes(a)) return { likely: ["n", "adj"], note: `后面是「${a}」：前面常是名词，也可能是形容词。` };
    if (a && DETERMINERS.includes(a)) return { likely: ["v", "fn"], note: `后面是「${a}」：这里常是动词或介词，后面接它的宾语。` };
    return { likely: [], note: b || a ? "前后词没有明显线索：看整句的主语、谓语在哪里，缺的是哪一块。" : "没填前后的词：先找整句的主语和谓语，再看这个空缺的是哪一块。" };
  }

  // Normalise one logged mistake. The visible prefix defaults to the test's rule; the wrong answer may be
  // typed either as just the missing letters or as the whole word.
  function parseMistake({ word, prefix, typed }) {
    const w = String(word || "").trim();
    if (!/^[A-Za-z]{2,}$/.test(w)) return { error: "正确答案要写完整的英文单词（只含字母）" };
    let p = String(prefix || "").trim();
    if (!p) p = w.slice(0, keepCount(w));
    if (!/^[A-Za-z]+$/.test(p)) return { error: "前缀只能是字母" };
    if (!w.toLowerCase().startsWith(p.toLowerCase())) return { error: `前缀「${p}」不是「${w}」的开头` };
    if (p.length >= w.length) return { error: "前缀要比完整单词短" };
    p = w.slice(0, p.length);
    let t = String(typed || "").trim();
    if (t && !/^[A-Za-z]+$/.test(t)) return { error: "你的答案只能是字母（没填就留空）" };
    if (t && t.length > w.length - p.length && t.toLowerCase().startsWith(p.toLowerCase())) t = t.slice(p.length);
    return { word: w, prefix: p, missing: w.length - p.length, typed: t };
  }

  // A one-sentence context the learner typed. Never a whole passage.
  const CONTEXT_MAX = 300;
  function checkContext(text, word) {
    const t = String(text || "").trim();
    if (!t) return { ok: true, text: "", hasWord: false };
    if (t.length > CONTEXT_MAX) return { ok: false, reason: `语境最多 ${CONTEXT_MAX} 字` };
    const ends = (t.match(/[.!?。！？](\s|$)/g) || []).length;
    if (ends > 1) return { ok: false, reason: "只保留一句话（或你自己的改写），不要粘贴整段原文" };
    const hasWord = Boolean(word) && t.split(/\s+/).some((raw) => parseToken(raw).word.toLowerCase() === String(word).toLowerCase());
    return { ok: true, text: t, hasWord };
  }

  const api = { BLANKS, matchPrefix, nextLetters, posClue, parseMistake, checkContext, CONTEXT_MAX, INTERVALS, splitSentences, parseToken, keepCount, buildPassage, sentenceOf, norm, levenshtein, commonPrefix, baseForms, inLexicon, sameFamily, classify, ERROR_LABELS, remediationFor, nextDue, grade };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ClozeCore = api;
})(typeof window !== "undefined" ? window : globalThis);
