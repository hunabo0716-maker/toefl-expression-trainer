// 21天单词 — distractor rules shared by the build validator (Node) and the page (browser).
// Option texts are the ≤12-char glosses produced at build time; a distractor is only allowed
// when neither word's option could also be a correct reading of the other word's full meaning.
(function (root) {
  "use strict";

  const FUNCTION_POS = new Set(["prep", "conj", "ad", "?"]);
  const MIN_VARIETY = 6;

  function cjk(text) {
    return (String(text).match(/[一-鿿]/g) || []).join("");
  }

  function bigrams(text) {
    const chars = cjk(text);
    const out = new Set();
    for (let i = 0; i < chars.length - 1; i += 1) out.add(chars.slice(i, i + 2));
    return out;
  }

  // words21.js rows: [id, unit, term, pos, gloss, fullMeaning]
  function hydrate(rows) {
    return rows.map(([id, unit, term, pos, gloss, meaning], index) => ({
      id, unit, term, pos, gloss, meaning, index,
      posList: pos.split("&"),
      glossBigrams: bigrams(gloss),
      fullBigrams: bigrams(meaning),
      glossChars: cjk(gloss),
      fullChars: cjk(meaning),
    }));
  }

  // true when the two words' Chinese could make two options correct
  function conflict(a, b) {
    if (a.gloss === b.gloss) return true;
    for (const pair of a.glossBigrams) if (b.fullBigrams.has(pair)) return true;
    for (const pair of b.glossBigrams) if (a.fullBigrams.has(pair)) return true;
    if (a.glossChars.length === 1 && b.fullChars.includes(a.glossChars)) return true;
    if (b.glossChars.length === 1 && a.fullChars.includes(b.glossChars)) return true;
    return false;
  }

  function sharesPos(a, b) {
    return a.posList.some((pos) => b.posList.includes(pos));
  }

  function isFunctionWord(word) {
    return word.posList.every((pos) => FUNCTION_POS.has(pos));
  }

  function closeLength(a, b) {
    return Math.abs(a.gloss.length - b.gloss.length) <= Math.max(2, Math.round(a.gloss.length * 0.35));
  }

  // Ladder: same POS + similar length → (function words) any function POS + similar length
  //         → same POS group, any length → any POS. Always excludes meaning conflicts.
  const LEVELS = [
    (t, o) => sharesPos(t, o) && closeLength(t, o),
    (t, o) => isFunctionWord(t) && isFunctionWord(o) && closeLength(t, o),
    (t, o) => sharesPos(t, o) || (isFunctionWord(t) && isFunctionWord(o)),
    () => true,
  ];

  function candidates(target, words) {
    const base = words.filter((other) => other.id !== target.id && other.term.toLowerCase() !== target.term.toLowerCase() && !conflict(target, other));
    for (let level = 0; level < LEVELS.length; level += 1) {
      const seen = new Set();
      const list = base.filter((other) => LEVELS[level](target, other) && !seen.has(other.gloss) && seen.add(other.gloss));
      if (list.length >= MIN_VARIETY || level === LEVELS.length - 1) return { level, list };
    }
    return { level: LEVELS.length - 1, list: [] };
  }

  function shuffle(values, random = Math.random) {
    const copy = [...values];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  // Fresh question every showing: 3 distractors resampled, 4 options reshuffled.
  function makeQuestion(target, words, random = Math.random, cache = null) {
    let pool = cache?.get(target.id);
    if (!pool) { pool = candidates(target, words).list; cache?.set(target.id, pool); }
    const picked = [];
    const texts = new Set([target.gloss]);
    for (const other of shuffle(pool, random)) {
      if (texts.has(other.gloss)) continue;
      picked.push(other); texts.add(other.gloss);
      if (picked.length === 3) break;
    }
    const options = shuffle([target, ...picked], random);
    return { options, answer: options.indexOf(target) };
  }

  const api = { hydrate, conflict, candidates, makeQuestion, shuffle, bigrams, MIN_VARIETY };
  root.Words21Core = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
