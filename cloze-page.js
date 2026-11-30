// 阅读填词 · 解题助手 — helps the learner SOLVE 2026 TOEFL “Complete the Words” items; it is not another question bank.
//   1. 解题助手: “我卡住了” (step-by-step guidance with a hint ladder) and “录入一道错题” (post-question review
//      of an item missed on 新东方 / TPO / official practice → error type → targeted practice).
//   2. 今日词汇练习 (~10 min, ~25 items): due review, 识义 (only new / semantic errors), 补后半 (largest share),
//      词形辨析, 单句语境, then same-day remediation. A short 功能词 drill is optional.
//   3. 错题本, grouped by word.
//   4. 可选：整段迁移检测 — the 60 original passages, collapsed; the ≥14/20 metric and the timer live only there.
// Everything is silent: taps and typing only. Progress lives in its own localStorage key (v1 data is migrated).
(function () {
  "use strict";

  const KEY = "toefl-cloze-state-v1"; // key kept so v1 progress is found and migrated in place
  const STATE_VERSION = 2;
  const DAILY_TARGET = 25;
  const EXTRA_ROUND = 10;
  const WARMUP_MAX = 10;
  const RECENT_KEEP = 200;
  const DRILL_KEEP = 400;
  const DAILY_KEEP = 60;
  const MISTAKES_KEEP = 500;
  const TARGET_SECONDS = 150; // transfer check pacing target, not an ETS rule
  const DIM_KEY = { meaning: "m", spelling: "s", context: "c", form: "f" };
  const DIM_LABEL = { meaning: "识义", spelling: "补后半", context: "语境", form: "词形" };
  const POS_CHIPS = [["n", "名词"], ["v", "动词"], ["adj", "形容词"], ["adv", "副词"], ["fn", "功能词"]];
  const POS_NAME = Object.fromEntries(POS_CHIPS);
  const LABEL_TO_CODE = { 名词: "n", 动词: "v", 形容词: "adj", 副词: "adv", 介词: "fn", 代词: "fn", 连词: "fn", 数词: "fn", 功能词: "fn" };
  const W21_CODE = { n: "n", v: "v", a: "adj", ad: "adv", prep: "fn", conj: "fn" };
  const SOURCES = ["新东方", "TPO", "官方样题", "其他"];
  const TYPE_NOTE = {
    semantic: "填成了另一个真实单词，意思不对。先练词义，再放回句子。",
    form: "同一个词族，但词形不对（后缀、单复数、时态）。练词形辨析和补后半。",
    spelling: "只差一两个字母。练补后半。",
    blank: "没填出来。先练补后半，再练句中语境。",
    unsure: "系统判断不了，请在下面选一个类型。先默认练补后半。",
  };

  function create(api) {
    const Core = window.ClozeCore;
    const DATA = window.TOEFL_CLOZE_DATA;
    if (!Core || !DATA?.passages?.length) return null;
    const W21 = window.TOEFL21_DATA || null;
    const { escapeHtml, showToast, announce } = api;
    const passages = DATA.passages;
    const passageById = new Map(passages.map((p, i) => [p.id, { ...p, index: i }]));
    const families = new Map(DATA.families);

    // ---------- dictionary: core words (reviewed, with context) → function words → 21天单词 ----------
    const dict = new Map();
    for (const w of DATA.words) dict.set(w.w.toLowerCase(), { w: w.w, codes: [LABEL_TO_CODE[w.p] || "n"], zh: w.z, kind: "core", core: w });
    for (const [w, cat, zh] of DATA.functionWords) if (!dict.has(w)) dict.set(w, { w, codes: ["fn"], zh: `${cat} · ${zh}`, kind: "function" });
    const w21Ids = new Map();
    for (const row of W21?.words || []) {
      const term = row[2];
      if (!/^[A-Za-z]+$/.test(term)) continue;
      const key = term.toLowerCase();
      w21Ids.set(key, row[0]);
      if (dict.has(key)) continue;
      const codes = [...new Set(String(row[3]).split("&").map((code) => W21_CODE[code]).filter(Boolean))];
      if (codes.length && row[4]) dict.set(key, { w: term, codes, zh: row[4], kind: "w21" });
    }
    const formByKey = new Map();
    for (const f of DATA.forms || []) {
      const b = passages[f.p].blanks.find((x) => x.t === f.t);
      if (b) formByKey.set(b.a.toLowerCase(), { ...f, answer: b.a, k: b.k, pos: b.p, zh: b.z });
    }
    const lexicon = new Set([...DATA.lexicon, ...dict.keys()]);
    const meaningPool = [...dict.values()].filter((d) => d.kind !== "function" && d.zh);

    let state = load();
    for (const m of state.mistakes) lexicon.add(m.w.toLowerCase());
    let flow = null;

    // ---------- state ----------
    function blank() {
      return { version: STATE_VERSION, dataVersion: DATA.version, words: {}, passages: {}, recent: [], daily: {}, remed: { day: 0, items: [] }, mistakes: [], drill: [], settings: { timer: false, coach: "auto" }, firstDay: 0 };
    }
    function normalize(saved) {
      if (!saved || typeof saved !== "object" || typeof saved.words !== "object" || !saved.words || Array.isArray(saved.words)) throw new Error("阅读填词数据格式不匹配");
      const base = blank();
      const out = {
        ...base, ...saved,
        words: saved.words, passages: saved.passages || {}, recent: Array.isArray(saved.recent) ? saved.recent : [],
        daily: saved.daily && typeof saved.daily === "object" ? saved.daily : {}, remed: saved.remed?.items ? saved.remed : base.remed,
        mistakes: Array.isArray(saved.mistakes) ? saved.mistakes : [], drill: Array.isArray(saved.drill) ? saved.drill : [],
        settings: { ...base.settings, ...(saved.settings || {}) },
      };
      // v1 → v2: words typed into the old “录入我的错词” form become entries in the mistake book.
      if ((Number(saved.version) || 1) < 2 && Array.isArray(saved.mine)) {
        for (const m of saved.mine) {
          if (!m || !/^[A-Za-z]{2,}$/.test(m.w || "")) continue;
          out.mistakes.push({ id: `v1-${m.at || 0}-${m.w}`, at: m.at || 0, src: "旧版录入", w: m.w, prefix: m.w.slice(0, Core.keepCount(m.w)), typed: "", type: "unsure", auto: "unsure", pos: LABEL_TO_CODE[m.pos] || "", zh: m.zh || "", ctx: m.s || "" });
        }
      }
      delete out.mine;
      out.version = STATE_VERSION;
      return out;
    }
    function load() {
      try { return normalize(JSON.parse(localStorage.getItem(KEY))); } catch { return blank(); }
    }
    function save() {
      const keys = Object.keys(state.daily).sort();
      for (const key of keys.slice(0, Math.max(0, keys.length - DAILY_KEEP))) delete state.daily[key];
      if (state.recent.length > RECENT_KEEP) state.recent = state.recent.slice(-RECENT_KEEP);
      if (state.drill.length > DRILL_KEEP) state.drill = state.drill.slice(-DRILL_KEEP);
      if (state.mistakes.length > MISTAKES_KEEP) state.mistakes = state.mistakes.slice(-MISTAKES_KEEP);
      localStorage.setItem(KEY, JSON.stringify(state));
    }
    function dayNumber(key = api.todayKey()) {
      const [y, m, d] = key.split("-").map(Number);
      return Math.round(Date.UTC(y, m - 1, d) / 86400000);
    }
    function today() { return dayNumber(); }
    function examDay() {
      const date = api.getExamDate?.();
      return date ? dayNumber(date) : null;
    }
    function dailyToday() {
      const key = api.todayKey();
      state.daily[key] = { items: 0, ok: 0, blanks: 0, correct: 0, passages: 0, ...(state.daily[key] || {}) };
      return state.daily[key];
    }
    function touchFirstDay() { if (!state.firstDay) state.firstDay = today(); }
    function posLabel(codes) { return (codes || []).map((code) => POS_NAME[code]).filter(Boolean).join("/"); }
    function hash(text) {
      let value = 2166136261;
      for (let i = 0; i < text.length; i += 1) { value ^= text.charCodeAt(i); value = Math.imul(value, 16777619); }
      return value >>> 0;
    }
    function shuffle(list, seed) { return list.map((x, i) => ({ x, r: hash(`${seed}|${i}`) })).sort((a, b) => a.r - b.r).map((y) => y.x); }

    // ---------- word records ----------
    function latestMistake(k) {
      for (let i = state.mistakes.length - 1; i >= 0; i -= 1) if (state.mistakes[i].w.toLowerCase() === k) return state.mistakes[i];
      return null;
    }
    function firstFnContext(k) {
      for (let p = 0; p < passages.length; p += 1) {
        const b = passages[p].blanks.find((x) => x.a.toLowerCase() === k);
        if (b) return { p, t: b.t };
      }
      return null;
    }
    function wordInfo(key) {
      const k = String(key).toLowerCase();
      const d = dict.get(k);
      const m = latestMistake(k);
      if (!d && !m) return null;
      const codes = d?.codes || (m?.pos ? [m.pos] : []);
      let ctx = null; let sentence = null;
      if (d?.kind === "core") { ctx = d.core.c; sentence = d.core.s; }
      if (d?.kind === "function") ctx = firstFnContext(k);
      if (!ctx && !sentence && m?.ctx && Core.checkContext(m.ctx, k).hasWord) sentence = m.ctx;
      return { key: k, w: d?.w || m.w, codes, pos: posLabel(codes), zh: d?.zh || m?.zh || "", ctx, sentence, kind: d?.kind || "mine", form: formByKey.get(k) || null };
    }
    function rec(key) {
      if (!state.words[key]) state.words[key] = { err: {}, lastErr: "" };
      const r = state.words[key];
      r.err = { semantic: 0, form: 0, spelling: 0, blank: 0, unsure: 0, ...(r.err || {}) };
      return r;
    }
    function gradeDim(key, dim, ok) {
      const r = rec(key);
      r[DIM_KEY[dim]] = Core.grade(r[DIM_KEY[dim]], ok, today(), examDay());
    }
    function scheduleDim(key, dim) {
      const r = rec(key);
      const d = r[DIM_KEY[dim]];
      r[DIM_KEY[dim]] = d ? { ...d, d: Math.min(d.d, today()) } : { s: 0, d: today(), n: 0, x: 0 };
    }
    function canDo(info, dim) {
      if (!info) return false;
      if (dim === "meaning") return info.kind !== "function" && Boolean(info.zh) && info.codes.length > 0;
      if (dim === "spelling") return info.kind !== "function" && Boolean(info.zh) && info.w.length >= 3;
      if (dim === "form") return Boolean(info.form);
      return Boolean(info.ctx || info.sentence);
    }

    // ---------- queues ----------
    function dueItems() {
      const day = today();
      const items = [];
      for (const [key, r] of Object.entries(state.words)) {
        let info = null;
        for (const dim of ["meaning", "spelling", "form", "context"]) {
          const d = r[DIM_KEY[dim]];
          if (!d || d.d > day) continue;
          info = info || wordInfo(key);
          if (canDo(info, dim)) items.push({ key, dim, due: d.d });
        }
      }
      return items.sort((a, b) => a.due - b.due || a.key.localeCompare(b.key));
    }
    function remedItems() {
      if (state.remed.day !== today()) return [];
      return state.remed.items.filter((item) => !item.done);
    }
    function addRemediation(key, type, isFunction, ctx = null) {
      const r = rec(key);
      r.err[type] = (r.err[type] || 0) + 1;
      r.lastErr = type;
      const info = wordInfo(key);
      const day = today();
      if (state.remed.day !== day) state.remed = { day, items: [] };
      const dims = Core.remediationFor(type, !isFunction).filter((dim) => canDo(info, dim) || (dim === "context" && ctx));
      for (const dim of dims) {
        scheduleDim(key, dim);
        if (!state.remed.items.some((item) => item.key === key && item.dim === dim && !item.done)) state.remed.items.push({ key, dim, ctx, done: false });
      }
      return dims;
    }
    function dropPendingRemediation(key) {
      state.remed.items = state.remed.items.filter((item) => !(item.key === key && !item.done));
    }
    function w21Known() {
      // read-only: words already recognised in 21天单词 skip the 识义 step
      const known = new Set();
      try {
        const st = JSON.parse(localStorage.getItem("toefl21-state-v1"));
        for (const [key, id] of w21Ids) { const p = st?.progress?.[id]; if (p && !p.w && p.s >= 2) known.add(key); }
      } catch { /* no 21天单词 progress yet */ }
      return known;
    }
    function priorityKeys(known) {
      const keys = []; const seen = new Set();
      const push = (k) => { const key = k.toLowerCase(); if (!seen.has(key) && wordInfo(key)) { seen.add(key); keys.push(key); } };
      [...state.mistakes].reverse().forEach((m) => push(m.w));
      DATA.words.filter((w) => w.g.includes("用户模考错词")).forEach((w) => push(w.w));
      DATA.words.filter((w) => w.c).sort((a, b) => a.c.p - b.c.p || a.c.t - b.c.t).forEach((w) => push(w.w));
      DATA.words.forEach((w) => push(w.w));
      const seed = String(state.firstDay || 1);
      shuffle([...known], seed).forEach(push);
      shuffle([...dict.values()].filter((d) => d.kind === "w21").map((d) => d.w), seed).forEach(push);
      return keys;
    }

    // Today's practice: due review first, then new items mixed so that 补后半 is the largest share.
    function buildDaily(target) {
      const used = new Set(remedItems().map((x) => `${x.key}|${x.dim}`));
      const review = []; const a = []; const b = []; const f = []; const c = [];
      const add = (list, key, dim) => {
        const id = `${key}|${dim}`;
        if (used.has(id) || !canDo(wordInfo(key), dim)) return false;
        used.add(id); list.push({ key, dim }); return true;
      };
      for (const x of dueItems()) { if (review.length >= Math.min(WARMUP_MAX, target)) break; add(review, x.key, x.dim); }
      const slots = target - review.length;
      if (slots > 0) {
        const known = w21Known();
        const keys = priorityKeys(known);
        // one new item type per word per day (except 识义 + 补后半), so one item never gives away the next
        const taken = new Set([...remedItems(), ...review].map((x) => x.key));
        let nF = Math.round(slots * 0.2); let nC = Math.round(slots * 0.25);
        for (const k of keys) { if (nF <= 0) break; if (!taken.has(k) && formByKey.has(k) && !state.words[k]?.f && add(f, k, "form")) { taken.add(k); nF -= 1; } }
        for (const k of keys) { if (nC <= 0) break; if (!taken.has(k) && !state.words[k]?.c && dict.get(k)?.kind !== "function" && add(c, k, "context")) { taken.add(k); nC -= 1; } }
        let rest = slots - f.length - c.length;
        const aCap = Math.max(2, Math.round(slots * 0.15));
        for (const k of keys) {
          if (rest <= 0) break;
          const r = state.words[k];
          if (r?.s || taken.has(k)) continue;
          if (!canDo(wordInfo(k), "spelling")) continue;
          taken.add(k);
          if (!r && !known.has(k) && a.length < aCap && rest >= 2 && add(a, k, "meaning")) rest -= 1;
          if (add(b, k, "spelling")) rest -= 1;
        }
      }
      // order: review → 识义 → 补后半 / 词形 / 语境 interleaved (a word's 补后半 always comes after its 识义)
      const mixed = [];
      for (let i = 0; i < Math.max(b.length, f.length, c.length); i += 1) {
        if (b[i]) mixed.push(b[i]);
        if (f[i]) mixed.push(f[i]);
        if (c[i]) mixed.push(c[i]);
      }
      return [...review, ...a, ...mixed];
    }
    function fnDrillWanted() {
      const fn = state.recent.filter((x) => x.f);
      const lowFn = fn.length >= 10 && fn.filter((x) => x.ok).length / fn.length < 0.8;
      return lowFn || state.mistakes.some((m) => dict.get(m.w.toLowerCase())?.kind === "function");
    }
    function summary() {
      const daily = dailyToday();
      return { left: Math.max(0, DAILY_TARGET - daily.items), done: daily.items, remed: remedItems().length, due: dueItems().length, passagesDone: Object.values(state.passages).filter((p) => p.n).length };
    }

    // ---------- statistics ----------
    function drillStats() {
      const spell = state.drill.filter((x) => x.dim === "spelling").slice(-100);
      const typed = state.drill.filter((x) => x.dim === "spelling" || x.dim === "context").slice(-150);
      const types = { semantic: 0, form: 0, spelling: 0, blank: 0, unsure: 0 };
      for (const x of state.drill) if (!x.ok && types[x.ty] !== undefined) types[x.ty] += 1;
      for (const m of state.mistakes) if (types[m.type] !== undefined) types[m.type] += 1;
      const wrong = Object.values(types).reduce((s, n) => s + n, 0);
      const pct = (x, y) => (y ? Math.round((x / y) * 100) : null);
      return { spellAcc: pct(spell.filter((x) => x.ok).length, spell.length), blankRate: pct(typed.filter((x) => x.ty === "blank").length, typed.length), types, wrong };
    }
    function transferStats() {
      const last20 = state.recent.slice(-20);
      const fn = state.recent.filter((x) => x.f);
      return { last20: last20.length, correct20: last20.filter((x) => x.ok).length, fnAcc: fn.length ? Math.round((fn.filter((x) => x.ok).length / fn.length) * 100) : null };
    }

    // ---------- rendering helpers ----------
    function slots(count) { return "_".repeat(count); }
    function inputHtml({ id, missing, label, value = "" }) {
      const width = Math.max(2, missing) + 0.6;
      return `<span class="cz-slot"><input class="cz-input" id="${id}" data-missing="${missing}" maxlength="${missing}" value="${escapeHtml(value)}" style="width:${width}ch" type="text" inputmode="text" enterkeyhint="next" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" aria-label="${escapeHtml(label)}" placeholder="${slots(missing)}" /><span class="cz-left" aria-hidden="true">${missing}</span></span>`;
    }
    function passageText(passage, renderBlank) {
      const blankAt = new Map(passage.blanks.map((b, i) => [b.t, i]));
      return passage.tokens.map((raw, t) => {
        if (!blankAt.has(t)) return escapeHtml(raw);
        const i = blankAt.get(t);
        const parsed = Core.parseToken(raw);
        return `${escapeHtml(parsed.lead)}${renderBlank(passage.blanks[i], i)}${escapeHtml(parsed.trail)}`;
      }).join(" ");
    }
    function sentenceHtml(passage, t, renderTarget) {
      const s = passage.sentenceOf[t];
      const out = [];
      passage.tokens.forEach((raw, i) => {
        if (passage.sentenceOf[i] !== s) return;
        if (i !== t) { out.push(escapeHtml(raw)); return; }
        const parsed = Core.parseToken(raw);
        out.push(`${escapeHtml(parsed.lead)}${renderTarget(parsed.word)}${escapeHtml(parsed.trail)}`);
      });
      return out.join(" ");
    }
    function formatSecs(secs) { return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`; }

    // ---------- practice-layer shell ----------
    function start(steps, label) {
      steps = steps.filter((step) => step.kind !== "word" || step.items.length || step.remedLate);
      if (!steps.length) { showToast("现在没有要练的内容"); return; }
      touchFirstDay();
      flow = { steps, index: 0, label, results: { passages: [], words: 0, wordsOk: 0 } };
      api.openLayer();
      window.addEventListener("keydown", onKey);
      renderStep();
    }
    function startTool(render) {
      touchFirstDay();
      flow = { steps: [], index: 0, label: "tool", results: { passages: [], words: 0, wordsOk: 0 } };
      api.openLayer();
      window.addEventListener("keydown", onKey);
      render();
    }
    function close(message) {
      clearInterval(flow?.timer);
      window.removeEventListener("keydown", onKey);
      flow = null;
      save();
      api.closeLayer();
      api.rerender();
      api.restoreFocus();
      if (message) showToast(message);
    }
    function exit() { close(flow?.label === "tool" ? "" : "已退出，已完成的部分已保存"); }
    function nextStep() {
      clearInterval(flow.timer);
      flow.index += 1;
      if (flow.index >= flow.steps.length) {
        const r = flow.results;
        const parts = [];
        if (r.passages.length) parts.push(`段落 ${r.passages.map((x) => `${x.correct}/10`).join("、")}`);
        if (r.words) parts.push(`${r.wordsOk}/${r.words} 题答对`);
        close(parts.length ? `本轮完成：${parts.join(" · ")}` : "本轮完成");
        return;
      }
      renderStep();
    }
    function renderStep() {
      const step = flow.steps[flow.index];
      if (step.kind === "passage") renderPassage(step);
      else { step.pos = step.pos || 0; renderWord(step); }
    }
    function shell(inner, { progressLabel = "", progress = 0, bar = true } = {}) {
      api.practiceLayer.innerHTML = `<div class="practice-shell cz-shell">
        <div class="practice-top"><button class="icon-button" id="cz-exit" type="button" aria-label="退出"><span aria-hidden="true">×</span></button>${bar ? `<div class="progress-track" role="progressbar" aria-label="本轮进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(progress * 100)}"><div class="progress-fill" style="width:${Math.round(progress * 100)}%"></div></div>` : `<div class="cz-top-note small muted">练习·复盘辅助 · 考试中勿用</div>`}<span class="small muted practice-count">${escapeHtml(progressLabel)}</span></div>
        ${inner}
      </div>`;
      api.practiceLayer.querySelector("#cz-exit").addEventListener("click", exit);
      api.practiceLayer.scrollTop = 0;
    }

    // ---------- input behaviour: only missing letters, auto-advance, backspace goes back ----------
    function bindInputs(inputs, onChange, onSubmit) {
      inputs.forEach((input, i) => {
        const left = input.parentElement.querySelector(".cz-left");
        const sync = () => {
          const max = Number(input.dataset.missing);
          const clean = input.value.replace(/[^A-Za-z]/g, "").slice(0, max);
          if (clean !== input.value) input.value = clean;
          if (left) left.textContent = String(max - clean.length);
          onChange(i, clean);
          return clean.length >= max;
        };
        input.addEventListener("input", (event) => {
          if (event.isComposing) return;
          const full = sync();
          if (full && event.inputType !== "deleteContentBackward" && inputs[i + 1]) inputs[i + 1].focus();
        });
        input.addEventListener("compositionend", () => { sync(); });
        input.addEventListener("keydown", (event) => {
          if (event.isComposing) return;
          if (event.key === "Backspace" && !input.value && inputs[i - 1]) { event.preventDefault(); inputs[i - 1].focus(); }
          else if (event.key === "Enter") { event.preventDefault(); if (inputs[i + 1]) inputs[i + 1].focus(); else onSubmit(); }
        });
      });
    }
    function onKey(event) {
      if (!flow || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") { event.preventDefault(); exit(); return; }
      if (document.activeElement?.matches("input, textarea, select")) return;
      const options = [...api.practiceLayer.querySelectorAll(".option:not(:disabled)")];
      if (options.length && /^[1-4]$/.test(event.key)) { event.preventDefault(); options[Number(event.key) - 1]?.click(); }
    }

    // =====================================================================================
    // 解题助手 1：我卡住了 — read → part of speech → hint ladder → fill → reread
    // =====================================================================================
    function startSolve() {
      const solve = { prefix: "", missing: 0, before: "", after: "", pos: "", hints: 0, typed: "", phase: "input" };
      startTool(() => renderSolve(solve));
    }
    // For filtering only: a dictionary gives one main part of speech, but -ing / -ed / -s forms often
    // work as several (the founding of / founding members), so the helper must not hide them.
    function looseCodes(word) {
      const codes = new Set(dict.get(word)?.codes || []);
      if (!codes.size) return codes;
      if (word.endsWith("ing")) ["n", "v", "adj"].forEach((c) => codes.add(c));
      if (word.endsWith("ed")) ["v", "adj"].forEach((c) => codes.add(c));
      if (word.endsWith("ly") && codes.has("adj")) codes.add("adv");
      if (word.endsWith("s") && (codes.has("n") || codes.has("v"))) ["n", "v"].forEach((c) => codes.add(c));
      return codes;
    }
    function solveCandidates(solve) {
      const all = Core.matchPrefix(lexicon, solve.prefix, solve.missing);
      const known = all.filter((w) => dict.get(w)?.codes?.length);
      const filtered = solve.pos ? known.filter((w) => looseCodes(w).has(solve.pos)) : known;
      return { all, unknown: all.length - known.length, filtered };
    }
    function stepBadge(n, label) { return `<p class="practice-kicker">解题助手 · 第 ${n} 步 / 5 · ${escapeHtml(label)}</p>`; }
    function renderSolve(solve) {
      const $ = (sel) => api.practiceLayer.querySelector(sel);
      if (solve.phase === "input") {
        shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
            <p class="practice-kicker">解题助手 · 我卡住了</p>
            <p class="practice-prompt">把题目里看到的内容告诉我。我会一步步提示，不直接给答案。</p>
            <form class="stack" id="cz-solve-form" novalidate>
              <div class="field"><label for="cz-s-prefix">题目里已给出的字母（前缀）</label><input id="cz-s-prefix" type="text" value="${escapeHtml(solve.prefix)}" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" placeholder="例如 foun" lang="en" /></div>
              <div class="field"><label for="cz-s-missing">缺几个字母（数下划线）</label><div class="cz-stepper"><button class="button secondary" type="button" id="cz-s-minus" aria-label="减一">−</button><input id="cz-s-missing" type="number" inputmode="numeric" min="1" max="15" value="${solve.missing || ""}" placeholder="例如 4" /><button class="button secondary" type="button" id="cz-s-plus" aria-label="加一">+</button></div></div>
              <div class="grid-2"><div class="field"><label for="cz-s-before">空格前面的词（可选）</label><input id="cz-s-before" type="text" maxlength="40" value="${escapeHtml(solve.before)}" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" lang="en" /></div>
              <div class="field"><label for="cz-s-after">空格后面的词（可选）</label><input id="cz-s-after" type="text" maxlength="40" value="${escapeHtml(solve.after)}" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" lang="en" /></div></div>
              <p class="small muted" style="margin:0">只用于这次提示，不会保存。</p>
              <p class="small cz-warn" id="cz-s-error" role="alert" hidden></p>
            </form>
          </section>
          <div class="practice-actions"><button class="button full" id="cz-s-next" type="button">下一步</button></div>`, { bar: false });
        const missingInput = $("#cz-s-missing");
        const bump = (d) => { missingInput.value = String(Math.min(15, Math.max(1, (Number(missingInput.value) || 0) + d))); };
        $("#cz-s-minus").addEventListener("click", () => bump(-1));
        $("#cz-s-plus").addEventListener("click", () => bump(1));
        const next = () => {
          const prefix = $("#cz-s-prefix").value.trim();
          const missing = Number(missingInput.value);
          const error = $("#cz-s-error");
          const fail = (text) => { error.hidden = false; error.textContent = text; };
          if (!/^[A-Za-z]{1,12}$/.test(prefix)) return fail("前缀只填字母，例如 foun");
          if (!Number.isInteger(missing) || missing < 1 || missing > 15) return fail("缺的字母数填 1–15");
          Object.assign(solve, { prefix, missing, before: $("#cz-s-before").value.trim(), after: $("#cz-s-after").value.trim(), phase: "read", typed: "" });
          renderSolve(solve);
        };
        $("#cz-s-next").addEventListener("click", next);
        $("#cz-solve-form").addEventListener("submit", (event) => { event.preventDefault(); next(); });
        $("#cz-s-prefix").focus();
        return;
      }
      if (solve.phase === "read") {
        shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
            ${stepBadge(1, "读完整句")}
            <h2 class="cz-step-title">先把空格所在的整句读完</h2>
            <ul class="cz-checks"><li>这句话的主语是谁？谓语动词在哪里？</li><li>空格在句子里是哪一块：主语、谓语、宾语，还是修饰语？</li><li>看不懂就再读前一句：这段在讲什么？</li></ul>
            <p class="cz-word" lang="en"><span class="cz-prefix">${escapeHtml(solve.prefix)}</span><span class="cz-static-slots">${slots(solve.missing)}</span></p>
          </section>
          <div class="practice-actions"><button class="button full" id="cz-s-read" type="button">我读完整句了</button></div>`, { bar: false });
        $("#cz-s-read").addEventListener("click", () => { solve.phase = "pos"; renderSolve(solve); });
        $("#cz-s-read").focus({ preventScroll: true });
        return;
      }
      if (solve.phase === "pos") {
        const clue = Core.posClue(solve.before, solve.after);
        shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
            ${stepBadge(2, "判断词性")}
            <h2 class="cz-step-title">这个空需要什么词性？</h2>
            <p class="small cz-clue">${escapeHtml(clue.note)}</p>
            <div class="cz-chips cz-pos-big" role="group" aria-label="选择词性">${POS_CHIPS.map(([code, name]) => `<button class="cz-chip" type="button" data-solve-pos="${code}">${name}${clue.likely.includes(code) ? " ·" : ""}</button>`).join("")}</div>
            <p class="small muted">先自己判断，选好后才会出现提示。带“·”的是根据前后词更可能的词性。</p>
          </section>`, { bar: false });
        api.practiceLayer.querySelectorAll("[data-solve-pos]").forEach((button) => button.addEventListener("click", () => { solve.pos = button.dataset.solvePos; solve.phase = "work"; renderSolve(solve); }));
        $("[data-solve-pos]").focus({ preventScroll: true });
        return;
      }
      renderSolveWork(solve);
    }
    function hintLines(solve) {
      const { all, unknown, filtered } = solveCandidates(solve);
      const lines = [];
      if (solve.hints >= 1) {
        lines.push(all.length
          ? `① 本地词库里，以「<span lang="en">${escapeHtml(solve.prefix)}</span>」开头、再缺 ${solve.missing} 个字母的词有 ${all.length} 个。`
          : `① 本地词库里没有符合的词，我不猜。先核对前缀和缺的字母数；也可能是本地词库未收录。`);
      }
      if (solve.hints >= 2 && all.length) {
        lines.push(filtered.length
          ? `② 按你选的「${POS_NAME[solve.pos]}」筛选后，剩 ${filtered.length} 个${unknown ? `（另有 ${unknown} 个词没有词性信息）` : ""}。`
          : `② 按「${POS_NAME[solve.pos]}」筛选后一个都不剩${unknown ? `（有 ${unknown} 个词没有词性信息）` : ""}。要不要重新判断词性？`);
      }
      const pool = filtered;
      if (solve.hints >= 3 && pool.length) lines.push(`③ 只看中文意思：${shuffle(pool, solve.prefix).slice(0, 8).map((w) => `「${escapeHtml(dict.get(w).zh)}」`).join("　")}。哪个意思放进句子最通顺？`);
      if (solve.hints >= 4 && pool.length) lines.push(`④ 缺的部分第一个字母可能是：${Core.nextLetters(pool, solve.prefix).map((l) => `<strong lang="en">${escapeHtml(l)}</strong>`).join(" / ")}`);
      if (solve.hints >= 5 && pool.length) lines.push(`⑤ 候选词：${pool.map((w) => `<span lang="en">${escapeHtml(solve.prefix)}<strong>${escapeHtml(w.slice(solve.prefix.length))}</strong></span>（${escapeHtml(dict.get(w).zh)}）`).join("、")}`);
      return { lines, maxed: solve.hints >= 5 || (solve.hints >= 1 && !all.length) || (solve.hints >= 2 && !pool.length) };
    }
    function renderSolveWork(solve) {
      const $ = (sel) => api.practiceLayer.querySelector(sel);
      const { lines, maxed } = hintLines(solve);
      const suffixTip = { n: "注意单复数；名词常见后缀 -tion / -ment / -ity / -ness / -er。", v: "注意时态和第三人称 -s；被动或完成时要过去分词。", adj: "形容词常见后缀 -al / -ive / -ous / -ic / -ent / -able。", adv: "副词多以 -ly 结尾。", fn: "功能词通常很短：冠词、介词、连词、代词。" }[solve.pos];
      shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
          ${stepBadge(3, "结合词义、前缀、后缀")}
          <p class="small muted">你判断：需要 <strong>${escapeHtml(POS_NAME[solve.pos])}</strong> <button class="cz-link" type="button" id="cz-s-repos">改</button></p>
          <p class="small">哪个${escapeHtml(POS_NAME[solve.pos])}以「<span lang="en">${escapeHtml(solve.prefix)}</span>」开头、意思放进句子通顺？${escapeHtml(suffixTip)}</p>
          ${stepBadge(4, "补字母")}
          <p class="cz-word" lang="en"><span class="cz-blank"><span class="cz-prefix">${escapeHtml(solve.prefix)}</span>${inputHtml({ id: "cz-s-typed", missing: solve.missing, label: `已给出 ${solve.prefix}，还缺 ${solve.missing} 个字母`, value: solve.typed })}</span></p>
          <div class="cz-hints" id="cz-hints" aria-live="polite">${lines.map((line) => `<p>${line}</p>`).join("")}</div>
          <button class="button ghost full" id="cz-s-hint" type="button" ${maxed ? "disabled" : ""}>${maxed ? "没有更多提示了" : `给我一个提示（${solve.hints + 1}/5）`}</button>
          <div class="answer-panel" id="cz-s-check" hidden></div>
        </section>
        <div class="practice-actions" id="cz-actions"><button class="button full" id="cz-s-verify" type="button">检查我填的词</button></div>`, { bar: false });
      const input = $("#cz-s-typed");
      const verify = () => {
        const panel = $("#cz-s-check");
        panel.hidden = false;
        if (solve.typed.length < solve.missing) { panel.innerHTML = `<p class="cz-result-line bad"><strong>还差 ${solve.missing - solve.typed.length} 个字母。</strong></p>`; input.focus(); return; }
        const shown = `${solve.prefix}${solve.typed}`;
        const word = shown.toLowerCase();
        const d = dict.get(word);
        let message;
        if (d) {
          const match = looseCodes(word).has(solve.pos);
          message = `<p class="cz-result-line ${match ? "ok" : "bad"}"><strong lang="en">${escapeHtml(shown)}</strong> 是真实单词：${escapeHtml(posLabel(d.codes))} · ${escapeHtml(d.zh)}</p><p class="small">${match ? (d.codes.includes(solve.pos) ? "词性和你的判断一致。" : `词典主要标为${posLabel(d.codes)}，这个词形也可以作${POS_NAME[solve.pos]}，放回句子确认。`) : `词性和你判断的「${POS_NAME[solve.pos]}」不一致，再看看句子结构。`}</p>`;
        } else if (lexicon.has(word)) {
          message = `<p class="cz-result-line"><strong lang="en">${escapeHtml(shown)}</strong> 在本地词库里，但没有词性和中文信息。</p>`;
        } else {
          message = `<p class="cz-result-line bad"><strong>本地词库里没有「<span lang="en">${escapeHtml(shown)}</span>」。</strong></p><p class="small">可能拼错或词形不对，也可能是本地词库未收录。</p>`;
        }
        panel.innerHTML = `${message}
          ${stepBadge(5, "回读核对")}
          <div class="cz-checklist" role="group" aria-label="回读核对">${["放回原句，语法通顺", "意思和上下文连贯", "单复数、时态、词形都对"].map((t, i) => `<label class="checkitem"><input type="checkbox" id="cz-s-c${i}" /><span>${t}</span></label>`).join("")}</div>`;
        const actions = $("#cz-actions");
        actions.innerHTML = `<div class="button-row"><button class="button secondary" id="cz-s-log" type="button">录入为错题</button><button class="button" id="cz-s-done" type="button">完成</button></div>`;
        actions.querySelector("#cz-s-done").addEventListener("click", () => close("下一题加油"));
        actions.querySelector("#cz-s-log").addEventListener("click", () => renderMistakeForm({ prefix: solve.prefix, typed: solve.typed }));
        announce("请回读整句核对");
      };
      bindInputs([input], (i, value) => { solve.typed = value; }, verify);
      $("#cz-s-repos").addEventListener("click", () => { solve.phase = "pos"; renderSolve(solve); });
      $("#cz-s-hint").addEventListener("click", () => {
        solve.hints += 1;
        renderSolveWork(solve);
        (api.practiceLayer.querySelector("#cz-s-hint:not(:disabled)") || api.practiceLayer.querySelector("#cz-s-typed")).focus({ preventScroll: true });
        announce("已给出下一级提示");
      });
      $("#cz-s-verify").addEventListener("click", verify);
      if (!lines.length) input.focus();
    }

    // =====================================================================================
    // 解题助手 2：录入一道错题 — classify, let the learner override, schedule targeted practice
    // =====================================================================================
    function startMistake() { startTool(() => renderMistakeForm({})); }
    function renderMistakeForm(pre = {}) {
      const lastSrc = state.mistakes[state.mistakes.length - 1]?.src;
      const src = SOURCES.includes(lastSrc) ? lastSrc : SOURCES[0];
      shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
          <p class="practice-kicker">解题助手 · 录入一道错题</p>
          <p class="practice-prompt">做完新东方、TPO 或官方样题后，把错的空录进来。只存在本机，会随备份导出。</p>
          <form class="stack" id="cz-m-form" novalidate>
            <div class="field"><label for="cz-m-src">来源</label><select id="cz-m-src">${SOURCES.map((s) => `<option ${s === src ? "selected" : ""}>${s}</option>`).join("")}</select></div>
            <div class="field"><label for="cz-m-word">正确的完整单词</label><input id="cz-m-word" type="text" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" lang="en" placeholder="例如 founding" /></div>
            <div class="field"><label for="cz-m-prefix">题目里看到的前缀（可选）</label><input id="cz-m-prefix" type="text" value="${escapeHtml(pre.prefix || "")}" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" lang="en" placeholder="留空就按规则取前一半" /><span class="small muted" id="cz-m-missing" aria-live="polite">填好单词后自动算出缺几个字母</span></div>
            <div class="field"><label for="cz-m-typed">你当时填的（只填缺的字母或整个词都行；没填就空着）</label><input id="cz-m-typed" type="text" value="${escapeHtml(pre.typed || "")}" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" lang="en" /></div>
            <div class="grid-2"><div class="field"><label for="cz-m-pos">词性（可选）</label><select id="cz-m-pos"><option value="">自动 / 不确定</option>${POS_CHIPS.map(([code, name]) => `<option value="${code}">${name}</option>`).join("")}</select></div>
            <div class="field"><label for="cz-m-zh">中文意思</label><input id="cz-m-zh" type="text" autocomplete="off" placeholder="词库里有会自动填" /></div></div>
            <div class="field"><label for="cz-m-ctx">一句话语境或你的改写（可选）</label><textarea id="cz-m-ctx" rows="3" maxlength="${Core.CONTEXT_MAX}" autocomplete="off" autocorrect="off" autocapitalize="sentences" spellcheck="false" lang="en" placeholder="只写这一空所在的一句，不要粘贴整段原文"></textarea><span class="small muted" id="cz-m-count">0 / ${Core.CONTEXT_MAX}</span></div>
            <p class="small cz-warn" id="cz-m-error" role="alert" hidden></p>
          </form>
        </section>
        <div class="practice-actions"><button class="button full" id="cz-m-save" type="button">判断错误类型并安排练习</button></div>`, { bar: false });
      const $ = (id) => api.practiceLayer.querySelector(id);
      const update = () => {
        const word = $("#cz-m-word").value.trim();
        const parsed = word ? Core.parseMistake({ word, prefix: $("#cz-m-prefix").value, typed: "" }) : null;
        $("#cz-m-missing").textContent = parsed && !parsed.error ? `前缀「${parsed.prefix}」，缺 ${parsed.missing} 个字母` : parsed?.error || "填好单词后自动算出缺几个字母";
        const d = dict.get(word.toLowerCase());
        if (!$("#cz-m-zh").dataset.touched) $("#cz-m-zh").value = d?.zh || "";
        if (!$("#cz-m-pos").dataset.touched) $("#cz-m-pos").value = d?.codes?.[0] || "";
      };
      $("#cz-m-word").addEventListener("input", update);
      $("#cz-m-prefix").addEventListener("input", update);
      $("#cz-m-zh").addEventListener("input", () => { $("#cz-m-zh").dataset.touched = "1"; });
      $("#cz-m-pos").addEventListener("change", () => { $("#cz-m-pos").dataset.touched = "1"; });
      $("#cz-m-ctx").addEventListener("input", () => { $("#cz-m-count").textContent = `${$("#cz-m-ctx").value.length} / ${Core.CONTEXT_MAX}`; });
      const saveMistake = () => {
        const error = $("#cz-m-error");
        const fail = (text) => { error.hidden = false; error.textContent = text; error.scrollIntoView?.({ block: "center" }); };
        const parsed = Core.parseMistake({ word: $("#cz-m-word").value, prefix: $("#cz-m-prefix").value, typed: $("#cz-m-typed").value });
        if (parsed.error) return fail(parsed.error);
        const key = parsed.word.toLowerCase();
        const d = dict.get(key);
        const zh = $("#cz-m-zh").value.trim() || d?.zh || "";
        if (!zh) return fail("这个词不在本地词库里，请填中文意思");
        const ctx = Core.checkContext($("#cz-m-ctx").value, key);
        if (!ctx.ok) return fail(ctx.reason);
        const pos = $("#cz-m-pos").value || d?.codes?.[0] || "";
        lexicon.add(key);
        let type = Core.classify({ answer: parsed.word, prefix: parsed.prefix, typed: parsed.typed }, { lexicon, families });
        const typedRight = type === "correct";
        if (typedRight) type = "unsure";
        const entry = { id: `${Date.now()}-${hash(key)}`, at: Date.now(), src: $("#cz-m-src").value, w: parsed.word, prefix: parsed.prefix, typed: parsed.typed, type, auto: type, pos, zh, ctx: ctx.text };
        state.mistakes.push(entry);
        const dims = addRemediation(key, type, d?.kind === "function", null);
        save();
        renderMistakeResult(entry, dims, typedRight);
      };
      $("#cz-m-save").addEventListener("click", saveMistake);
      $("#cz-m-form").addEventListener("submit", (event) => { event.preventDefault(); saveMistake(); });
      $("#cz-m-word").focus();
    }
    function planText(dims) { return dims.length ? dims.map((dim) => DIM_LABEL[dim]).join(" → ") : "暂时没有可用的题型（缺中文意思或语境）"; }
    function renderMistakeResult(entry, dims, typedRight) {
      const key = entry.w.toLowerCase();
      shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
          <p class="practice-kicker">错题已录入 · ${escapeHtml(entry.src)}</p>
          <h2 class="cz-step-title" lang="en">${escapeHtml(entry.prefix)}<strong>${escapeHtml(entry.w.slice(entry.prefix.length))}</strong></h2>
          <p class="small">你填的：<span lang="en">${entry.typed ? `${escapeHtml(entry.prefix)}${escapeHtml(entry.typed)}` : "（留空）"}</span> · ${escapeHtml(posLabel(entry.pos ? [entry.pos] : []))} ${escapeHtml(entry.zh)}</p>
          ${typedRight ? `<p class="small cz-hint">你填的就是正确答案。如果当时是猜的，选一个最接近的类型。</p>` : ""}
          <p class="cz-result-line" id="cz-m-type"><span class="tag cz-type-${entry.type}">${Core.ERROR_LABELS[entry.type]}</span> ${escapeHtml(TYPE_NOTE[entry.type])}</p>
          <div class="cz-chips" role="group" aria-label="错误类型（可改）"><span class="small muted">归因不对可改：</span>${["semantic", "form", "spelling", "blank"].map((type) => `<button class="cz-chip ${entry.type === type ? "on" : ""}" type="button" data-m-type="${type}" aria-pressed="${entry.type === type}">${Core.ERROR_LABELS[type]}</button>`).join("")}</div>
          <p class="small" id="cz-m-plan"><strong>已安排练习：</strong>${escapeHtml(planText(dims))}。会出现在今日词汇练习的“错题补救”里。</p>
        </section>
        <div class="practice-actions"><div class="button-row"><button class="button secondary" id="cz-m-again" type="button">再录一道</button><button class="button" id="cz-m-done" type="button">完成</button></div></div>`, { bar: false });
      api.practiceLayer.querySelectorAll("[data-m-type]").forEach((button) => button.addEventListener("click", () => {
        const type = button.dataset.mType;
        if (type === entry.type) return;
        const r = rec(key);
        if (r.err[entry.type]) r.err[entry.type] -= 1;
        dropPendingRemediation(key);
        entry.type = type;
        const next = addRemediation(key, type, dict.get(key)?.kind === "function", null);
        save();
        renderMistakeResult(entry, next, typedRight);
        api.practiceLayer.querySelector(`[data-m-type="${type}"]`)?.focus();
        announce(`已改为${Core.ERROR_LABELS[type]}`);
      }));
      api.practiceLayer.querySelector("#cz-m-again").addEventListener("click", () => renderMistakeForm({}));
      api.practiceLayer.querySelector("#cz-m-done").addEventListener("click", () => close("已加入错题本"));
      api.practiceLayer.querySelector("#cz-m-done").focus({ preventScroll: true });
      announce(`判断为${Core.ERROR_LABELS[entry.type]}，已安排练习`);
    }

    // =====================================================================================
    // 今日词汇练习: 识义 / 补后半 / 词形 / 语境
    // =====================================================================================
    function renderWord(step) {
      if (step.remedLate && !step.built) {
        step.built = true;
        step.items = remedItems().map((x) => ({ key: x.key, dim: x.dim, ctx: x.ctx }));
        step.pos = 0;
      }
      if (step.pos >= step.items.length) { nextStep(); return; }
      const item = step.items[step.pos];
      const info = wordInfo(item.key);
      if (!canDo(info, item.dim) && !(item.dim === "context" && item.ctx && info)) { step.pos += 1; renderWord(step); return; }
      const label = `${step.pos + 1}/${step.items.length}`;
      const progress = (flow.index + step.pos / Math.max(1, step.items.length)) / flow.steps.length;
      const kicker = step.remedLate ? "错题补救 · " : step.title ? `${step.title} · ` : "";
      if (item.dim === "meaning") renderMeaning(step, item, info, label, progress, kicker);
      else if (item.dim === "spelling") renderSpelling(step, item, info, label, progress, kicker);
      else if (item.dim === "form") renderForm(step, item, info, label, progress, kicker);
      else renderContext(step, item, info, label, progress, kicker);
    }

    function clash(a, b) {
      const bi = (text) => { const c = (String(text).match(/[一-鿿]/g) || []).join(""); const s = new Set(); for (let i = 0; i < c.length - 1; i += 1) s.add(c.slice(i, i + 2)); return s; };
      const x = bi(a); const y = bi(b);
      for (const g of x) if (y.has(g)) return true;
      return false;
    }
    function meaningOptions(info) {
      const seed = hash(info.key + today());
      const pool = shuffle(meaningPool, seed).filter((d) => d.w.toLowerCase() !== info.key && !clash(d.zh, info.zh)).slice(0, 200);
      const pick = [];
      for (const d of [...pool.filter((x) => x.codes[0] === info.codes[0]), ...pool]) { if (pick.length >= 3) break; if (!pick.some((x) => x.zh === d.zh || clash(x.zh, d.zh))) pick.push(d); }
      const options = [{ p: info.pos, z: info.zh, ok: true }, ...pick.map((d) => ({ p: posLabel(d.codes), z: d.zh, ok: false }))];
      return shuffle(options, `${seed}o`);
    }
    function renderMeaning(step, item, info, label, progress, kicker) {
      const options = meaningOptions(info);
      shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
          <p class="practice-kicker">${kicker}识义 · 选出词性和中文意思</p>
          <h2 class="practice-term" lang="en">${escapeHtml(info.w)}</h2>
          <div class="option-list" role="group" aria-label="选项">${options.map((o, i) => `<button class="option" type="button" data-i="${i}"><span class="kbd" aria-hidden="true">${i + 1}</span>${escapeHtml(o.p)} · ${escapeHtml(o.z)}</button>`).join("")}</div>
          <div class="answer-panel" id="cz-feedback" hidden></div>
        </section>
        <div class="practice-actions" id="cz-actions"></div>`, { progressLabel: label, progress });
      const buttons = [...api.practiceLayer.querySelectorAll(".option")];
      buttons.forEach((button) => button.addEventListener("click", () => {
        if (item.answered) return;
        const chosen = options[Number(button.dataset.i)];
        item.answered = true;
        buttons.forEach((b, i) => { b.disabled = true; if (options[i].ok) b.classList.add("correct"); });
        if (!chosen.ok) button.classList.add("wrong");
        finishWord(step, item, info, chosen.ok, chosen.ok ? "正确" : `应为：${info.pos} · ${info.zh}`, chosen.ok ? "correct" : "semantic");
      }));
      buttons[0].focus({ preventScroll: true });
    }

    function renderSpelling(step, item, info, label, progress, kicker) {
      const keep = Core.keepCount(info.w);
      const missing = info.w.length - keep;
      const formHint = rec(item.key).lastErr === "form";
      shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
          <p class="practice-kicker">${kicker}补后半 · 看前缀补出缺的字母</p>
          <p class="practice-meaning">${escapeHtml(info.pos ? `${info.pos} · ` : "")}${escapeHtml(info.zh)}</p>
          ${formHint ? `<p class="small cz-hint">上次是词形错：注意词尾（后缀、单复数、时态）。</p>` : ""}
          <p class="cz-word" lang="en"><span class="cz-blank"><span class="cz-prefix">${escapeHtml(info.w.slice(0, keep))}</span>${inputHtml({ id: "cz-w", missing, label: `已给出 ${info.w.slice(0, keep)}，还缺 ${missing} 个字母` })}</span></p>
          <div class="answer-panel" id="cz-feedback" hidden></div>
        </section>
        <div class="practice-actions" id="cz-actions"><button class="button full" id="cz-check" type="button">检查</button></div>`, { progressLabel: label, progress });
      const input = api.practiceLayer.querySelector("#cz-w");
      const check = () => {
        if (item.answered) return;
        item.answered = true;
        input.readOnly = true;
        const type = Core.classify({ answer: info.w, prefix: info.w.slice(0, keep), typed: input.value }, { lexicon, families });
        finishWord(step, item, info, type === "correct", type === "correct" ? "正确" : `${Core.ERROR_LABELS[type]}：正确拼写是 ${info.w}`, type);
      };
      bindInputs([input], () => {}, check);
      api.practiceLayer.querySelector("#cz-check").addEventListener("click", check);
      input.focus();
    }

    function renderForm(step, item, info, label, progress, kicker) {
      const f = info.form;
      const passage = passages[f.p];
      const answer = f.answer;
      const head = answer.slice(0, f.k);
      const options = shuffle([answer.toLowerCase(), ...f.o], `${item.key}${today()}`);
      shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
          <p class="practice-kicker">${kicker}词形 · 选出句中正确的词形</p>
          <p class="practice-prompt">先看空格在句中做什么成分，再看后缀。</p>
          <p class="cz-sentence" lang="en">${sentenceHtml(passage, f.t, () => `<span class="cz-blank"><span class="cz-prefix">${escapeHtml(head)}</span><span class="cz-static-slots">____</span></span>`)}</p>
          <div class="option-list cz-form-options" role="group" aria-label="词形选项">${options.map((o, i) => `<button class="option" type="button" data-i="${i}" lang="en"><span class="kbd" aria-hidden="true">${i + 1}</span><span>${escapeHtml(head)}<strong>${escapeHtml(o.slice(f.k))}</strong></span></button>`).join("")}</div>
          <div class="answer-panel" id="cz-feedback" hidden></div>
        </section>
        <div class="practice-actions" id="cz-actions"></div>`, { progressLabel: label, progress });
      const buttons = [...api.practiceLayer.querySelectorAll(".option")];
      buttons.forEach((button) => button.addEventListener("click", () => {
        if (item.answered) return;
        item.answered = true;
        const chosen = options[Number(button.dataset.i)];
        const ok = chosen === answer.toLowerCase();
        buttons.forEach((b, i) => { b.disabled = true; if (options[i] === answer.toLowerCase()) b.classList.add("correct"); });
        if (!ok) button.classList.add("wrong");
        const other = dict.get(chosen);
        finishWord(step, item, info, ok, ok ? `正确：${answer}（${f.pos}）` : `应为 ${answer}（${f.pos} · ${f.zh}）${other ? `；${chosen} 是${posLabel(other.codes)}` : ""}`, ok ? "correct" : "form");
      }));
      buttons[0].focus({ preventScroll: true });
    }

    function coachOn(item) {
      const mode = state.settings.coach;
      if (mode === "always") return true;
      if (mode === "off") return false;
      return (state.firstDay && today() - state.firstDay < 7) || rec(item.key).lastErr === "semantic";
    }
    function renderContext(step, item, info, label, progress, kicker) {
      let html = ""; let answer = info.w;
      const ctx = item.ctx || info.ctx;
      const id = "cz-c";
      const blankHtml = (word) => { const keep = Core.keepCount(word); return `<span class="cz-blank"><span class="cz-prefix">${escapeHtml(word.slice(0, keep))}</span>${inputHtml({ id, missing: word.length - keep, label: `已给出 ${word.slice(0, keep)}，还缺 ${word.length - keep} 个字母` })}</span>`; };
      if (ctx) {
        const passage = passages[ctx.p];
        answer = Core.parseToken(passage.tokens[ctx.t]).word;
        html = sentenceHtml(passage, ctx.t, (word) => blankHtml(word));
      } else {
        let done = false;
        html = info.sentence.split(/\s+/).map((raw) => {
          const parsed = Core.parseToken(raw);
          if (done || parsed.word.toLowerCase() !== info.key) return escapeHtml(raw);
          done = true; answer = parsed.word;
          return `${escapeHtml(parsed.lead)}${blankHtml(parsed.word)}${escapeHtml(parsed.trail)}`;
        }).join(" ");
      }
      const keep = Core.keepCount(answer);
      const coach = coachOn(item);
      const truth = info.codes.length ? info.codes : ["fn"];
      shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
          <p class="practice-kicker">${kicker}语境 · ${coach ? "先判断词性，再补字母" : "补全句中的词"}</p>
          ${coach ? `<div class="cz-pos" role="group" aria-label="这个空需要什么词性？"><p class="practice-prompt">这个空需要什么词性？</p><div class="cz-chips">${POS_CHIPS.map(([code, name]) => `<button class="cz-chip" type="button" data-pos="${code}">${name}</button>`).join("")}</div><p class="small" id="cz-pos-feedback" aria-live="polite"></p></div>` : ""}
          <p class="cz-sentence" lang="en">${html}</p>
          <div class="answer-panel" id="cz-feedback" hidden></div>
        </section>
        <div class="practice-actions" id="cz-actions"><button class="button full" id="cz-check" type="button">检查</button></div>`, { progressLabel: label, progress });
      const input = api.practiceLayer.querySelector(`#${id}`);
      if (coach) {
        input.disabled = true;
        api.practiceLayer.querySelectorAll("[data-pos]").forEach((button) => button.addEventListener("click", () => {
          const ok = truth.includes(button.dataset.pos);
          api.practiceLayer.querySelector("#cz-pos-feedback").textContent = ok ? `对，这里需要${posLabel(truth)}。现在补字母。` : `这里需要的是${posLabel(truth)}。看看空格前后是什么词。`;
          api.practiceLayer.querySelectorAll("[data-pos]").forEach((b) => { b.disabled = true; b.classList.toggle("on", truth.includes(b.dataset.pos)); });
          input.disabled = false;
          input.focus();
        }));
        api.practiceLayer.querySelector("[data-pos]").focus({ preventScroll: true });
      }
      const check = () => {
        if (item.answered || input.disabled) return;
        item.answered = true;
        input.readOnly = true;
        const type = Core.classify({ answer, prefix: answer.slice(0, keep), typed: input.value }, { lexicon, families });
        finishWord(step, item, info, type === "correct", type === "correct" ? "正确" : `${Core.ERROR_LABELS[type]}：应为 ${answer}（${posLabel(truth)}${info.zh ? ` · ${info.zh}` : ""}）`, type);
      };
      bindInputs([input], () => {}, check);
      api.practiceLayer.querySelector("#cz-check").addEventListener("click", check);
      if (!coach) input.focus();
    }

    function finishWord(step, item, info, ok, message, type = "") {
      gradeDim(item.key, item.dim, ok);
      if (!ok && type && type !== "correct") rec(item.key).lastErr = type;
      state.drill.push({ d: today(), dim: item.dim, ok: ok ? 1 : 0, ty: ok ? "correct" : type || "unsure" });
      const remed = state.remed.items.find((x) => x.key === item.key && x.dim === item.dim && !x.done);
      if (remed && ok) remed.done = true;
      if (!ok && !item.again) step.items.push({ key: item.key, dim: item.dim, ctx: item.ctx, again: true });
      const daily = dailyToday();
      daily.items += 1; if (ok) daily.ok += 1;
      flow.results.words += 1; if (ok) flow.results.wordsOk += 1;
      save();
      const fb = api.practiceLayer.querySelector("#cz-feedback");
      fb.hidden = false;
      fb.innerHTML = `<p class="cz-result-line ${ok ? "ok" : "bad"}"><strong>${ok ? "✓ " : "✕ "}${escapeHtml(message)}</strong></p>${ok ? "" : `<p class="small muted">本轮稍后会再出现一次。</p>`}`;
      announce(ok ? "正确" : message);
      const actions = api.practiceLayer.querySelector("#cz-actions");
      actions.innerHTML = `<button class="button full" id="cz-next" type="button">下一题</button>`;
      actions.querySelector("#cz-next").addEventListener("click", () => { step.pos += 1; renderWord(step); });
      actions.querySelector("#cz-next").focus({ preventScroll: true });
    }

    // =====================================================================================
    // 可选：整段迁移检测 (60 original passages)
    // =====================================================================================
    function nextPassage() {
      const unseen = passages.find((p) => !state.passages[p.id]?.n);
      if (unseen) return unseen;
      return [...passages].sort((a, b) => (state.passages[a.id].at || 0) - (state.passages[b.id].at || 0))[0];
    }
    function renderPassage(step) {
      const passage = passageById.get(step.id);
      step.phase = step.phase || "read";
      const modeLabel = step.mode === "exam" ? "迁移检测" : "学习模式";
      if (step.phase === "read") {
        shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
            <p class="practice-kicker">${modeLabel} · ${escapeHtml(passage.id)} ${escapeHtml(passage.topic)}</p>
            <p class="practice-prompt">先通读全段，弄清主题，再开始填空。</p>
            <div class="cz-passage" lang="en">${passageText(passage, (b) => `<span class="cz-static">${escapeHtml(b.a.slice(0, b.k))}<span class="cz-static-slots">${slots(b.a.length - b.k)}</span></span>`)}</div>
          </section>
          <div class="practice-actions"><button class="button full" id="cz-begin" type="button">我读完了，开始填空</button></div>`, { progress: 0 });
        api.practiceLayer.querySelector("#cz-begin").addEventListener("click", () => { step.phase = "answer"; step.startedAt = Date.now(); renderPassage(step); });
        api.practiceLayer.querySelector("#cz-begin").focus({ preventScroll: true });
        return;
      }
      if (step.phase === "answer") {
        step.values = step.values || passage.blanks.map(() => "");
        step.checked = step.checked || passage.blanks.map(() => null);
        const timerOn = step.mode === "exam" && state.settings.timer;
        shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
            <p class="practice-kicker">${modeLabel} · ${escapeHtml(passage.id)}</p>
            <p class="practice-prompt">只输入缺少的字母。先判断词性，补完再通读整句。</p>
            <div class="cz-passage" lang="en">${passageText(passage, (b, i) => `<span class="cz-blank ${step.checked[i] ? `cz-${step.checked[i]}` : ""}"><span class="cz-prefix">${escapeHtml(b.a.slice(0, b.k))}</span>${inputHtml({ id: `cz-b${i}`, missing: b.a.length - b.k, label: `第 ${i + 1} 空，已给出 ${b.a.slice(0, b.k)}，还缺 ${b.a.length - b.k} 个字母`, value: step.values[i] })}</span>`)}</div>
            <p class="small muted cz-meta" id="cz-meta"></p>
          </section>
          <div class="practice-actions"><button class="button full" id="cz-submit" type="button">提交</button></div>`, { progress: 0.5 });
        const inputs = [...api.practiceLayer.querySelectorAll(".cz-input")];
        const meta = api.practiceLayer.querySelector("#cz-meta");
        const updateMeta = () => {
          const empty = step.values.filter((v) => !v).length;
          const secs = Math.round((Date.now() - step.startedAt) / 1000);
          const time = timerOn ? ` · 剩余 ${formatSecs(Math.max(0, TARGET_SECONDS - secs))}${secs > TARGET_SECONDS ? "（已超出练习目标）" : ""}` : ` · 用时 ${formatSecs(secs)}`;
          meta.textContent = `还有 ${empty} 空未填${time}`;
        };
        bindInputs(inputs, (i, value) => { step.values[i] = value; updateMeta(); if (step.mode === "learn") learnCheck(step, passage, i, inputs); }, () => submitPassage(step, passage));
        updateMeta();
        flow.timer = setInterval(updateMeta, 1000);
        api.practiceLayer.querySelector("#cz-submit").addEventListener("click", () => submitPassage(step, passage));
        (inputs.find((input) => !input.value) || inputs[0]).focus({ preventScroll: false });
        return;
      }
      renderPassageFeedback(step, passage);
    }
    function learnCheck(step, passage, i, inputs) {
      const b = passage.blanks[i];
      const value = step.values[i];
      if (value.length < b.a.length - b.k) { step.checked[i] = null; inputs[i].closest(".cz-blank").className = "cz-blank"; return; }
      const type = Core.classify({ answer: b.a, prefix: b.a.slice(0, b.k), typed: value }, { lexicon, families });
      step.checked[i] = type === "correct" ? "ok" : "bad";
      inputs[i].closest(".cz-blank").className = `cz-blank cz-${step.checked[i]}`;
      announce(type === "correct" ? `第 ${i + 1} 空正确` : `第 ${i + 1} 空不对`);
    }
    function submitPassage(step, passage, confirmed = false) {
      const empty = step.values.filter((v) => !v).length;
      if (empty && !confirmed) {
        const actions = api.practiceLayer.querySelector(".practice-actions");
        actions.innerHTML = `<p class="small cz-warn" role="alert">还有 ${empty} 空没填。空着一定没分，猜一个合理的词也可能得分。</p><div class="button-row"><button class="button secondary" id="cz-back" type="button">回去补填</button><button class="button" id="cz-force" type="button">仍然提交</button></div>`;
        actions.querySelector("#cz-back").addEventListener("click", () => {
          actions.innerHTML = `<button class="button full" id="cz-submit" type="button">提交</button>`;
          actions.querySelector("#cz-submit").addEventListener("click", () => submitPassage(step, passage));
          [...api.practiceLayer.querySelectorAll(".cz-input")].find((input) => !input.value)?.focus();
        });
        actions.querySelector("#cz-force").addEventListener("click", () => submitPassage(step, passage, true));
        actions.querySelector("#cz-back").focus();
        return;
      }
      clearInterval(flow.timer);
      step.secs = Math.round((Date.now() - step.startedAt) / 1000);
      step.results = passage.blanks.map((b, i) => {
        const type = Core.classify({ answer: b.a, prefix: b.a.slice(0, b.k), typed: step.values[i] }, { lexicon, families });
        return { i, type, ok: type === "correct", typed: step.values[i] };
      });
      step.phase = "feedback";
      recordPassage(step, passage);
      renderPassageFeedback(step, passage);
    }
    function recordPassage(step, passage) {
      const correct = step.results.filter((r) => r.ok).length;
      const day = today();
      const p = state.passages[passage.id] || { n: 0, best: null, at: 0, last: null };
      p.n += 1; p.at = Date.now();
      if (step.mode === "exam") p.best = p.best === null ? correct : Math.max(p.best, correct);
      p.last = { at: Date.now(), mode: step.mode, correct, secs: step.secs, types: step.results.map((r) => r.type) };
      state.passages[passage.id] = p;
      const daily = dailyToday();
      daily.passages += 1; daily.blanks += 10; daily.correct += correct;
      flow.results.passages.push({ id: passage.id, correct });
      step.results.forEach((r) => {
        const b = passage.blanks[r.i];
        const key = b.a.toLowerCase();
        if (step.mode === "exam") state.recent.push({ d: day, f: b.f, ok: r.ok ? 1 : 0, ty: r.ok ? "correct" : r.type });
        if (b.f && r.ok) return;
        gradeDim(key, "context", r.ok);
        if (!r.ok) addRemediation(key, r.type, b.f === 1, { p: passage.index, t: b.t });
      });
      save();
    }
    function relabel(step, passage, i, type) {
      const b = passage.blanks[i];
      const key = b.a.toLowerCase();
      const old = step.results[i].type;
      if (old === type) return;
      const r = rec(key);
      if (r.err[old]) r.err[old] -= 1;
      dropPendingRemediation(key);
      step.results[i].type = type;
      const recent = [...state.recent].reverse().find((x) => x.ty === old && x.f === b.f && x.d === today());
      if (recent) recent.ty = type;
      addRemediation(key, type, b.f === 1, { p: passage.index, t: b.t });
      save();
    }
    function renderPassageFeedback(step, passage) {
      const results = step.results;
      const correct = results.filter((r) => r.ok).length;
      const fnRes = results.filter((r) => passage.blanks[r.i].f);
      const ctRes = results.filter((r) => !passage.blanks[r.i].f);
      const wrong = results.filter((r) => !r.ok);
      shell(`<section class="practice-card cz-card" id="practice-card" tabindex="-1">
          <p class="practice-kicker">${step.mode === "exam" ? "迁移检测" : "学习模式"} · ${escapeHtml(passage.id)} · 结果</p>
          <h2 class="cz-score">${correct}<small> / 10</small></h2>
          <p class="small muted">功能词 ${fnRes.filter((r) => r.ok).length}/${fnRes.length} · 内容词 ${ctRes.filter((r) => r.ok).length}/${ctRes.length} · 用时 ${formatSecs(step.secs)}${step.mode === "exam" ? "" : " · 学习模式不计入达标统计"}</p>
          <div class="cz-passage cz-result" lang="en">${passageText(passage, (b, i) => {
            const r = results[i];
            const cls = r.ok ? "ok" : r.type === "blank" ? "empty" : "bad";
            return `<span class="cz-answer cz-${cls}">${escapeHtml(b.a.slice(0, b.k))}<strong>${escapeHtml(b.a.slice(b.k))}</strong><sup aria-hidden="true">${i + 1}</sup></span>`;
          })}</div>
          ${wrong.length ? `<h3 class="cz-subhead">错的 ${wrong.length} 空</h3><div class="cz-wrong-list">${wrong.map((r) => wrongRow(passage, r)).join("")}</div>` : `<p class="cz-allright">全部正确。</p>`}
          <p class="small muted">错的词已加入今天的“错题补救”。</p>
        </section>
        <div class="practice-actions"><button class="button full" id="cz-next" type="button">完成</button></div>`, { progress: 1 });
      api.practiceLayer.querySelectorAll("[data-relabel]").forEach((button) => button.addEventListener("click", () => {
        relabel(step, passage, Number(button.dataset.blank), button.dataset.relabel);
        renderPassageFeedback(step, passage);
        api.practiceLayer.querySelector(`[data-blank="${button.dataset.blank}"][data-relabel="${button.dataset.relabel}"]`)?.focus();
        announce(`已改为${Core.ERROR_LABELS[button.dataset.relabel]}`);
      }));
      api.practiceLayer.querySelector("#cz-next").addEventListener("click", nextStep);
      api.practiceLayer.querySelector("#practice-card").focus({ preventScroll: true });
      announce(`本段答对 ${correct} 空，共 10 空`);
    }
    function wrongRow(passage, r) {
      const b = passage.blanks[r.i];
      const typed = r.typed ? `${b.a.slice(0, b.k)}${r.typed}` : "（留空）";
      const cue = b.f ? `这里需要功能词（${b.p}）：${b.z}` : `这里需要${b.p}：${b.z}`;
      const labels = ["semantic", "form", "spelling"].map((type) => `<button class="cz-chip ${r.type === type ? "on" : ""}" type="button" data-blank="${r.i}" data-relabel="${type}" aria-pressed="${r.type === type}">${Core.ERROR_LABELS[type]}</button>`).join("");
      return `<div class="cz-wrong">
        <p><span class="tag">第 ${r.i + 1} 空</span> <span lang="en"><s>${escapeHtml(typed)}</s> → <strong>${escapeHtml(b.a)}</strong></span> <span class="tag cz-type-${r.type}">${Core.ERROR_LABELS[r.type]}</span></p>
        <p class="small">${escapeHtml(cue)}</p>
        ${r.type === "blank" ? "" : `<div class="cz-chips" role="group" aria-label="第 ${r.i + 1} 空的错误类型"><span class="small muted">${r.type === "unsure" ? "系统判断不了，请选：" : "归因不对可改："}</span>${labels}</div>`}
      </div>`;
    }

    // ---------- starters ----------
    function fnItems(count) {
      const met = passages.filter((p) => state.passages[p.id]?.n);
      const pool = (met.length ? met : passages.slice(0, 8)).flatMap((p) => p.blanks.filter((b) => b.f).map((b) => ({ key: b.a.toLowerCase(), dim: "context", ctx: { p: passageById.get(p.id).index, t: b.t } })));
      return shuffle(pool, `fn${today()}`).slice(0, count);
    }
    function startDaily() {
      const s = summary();
      const extra = s.left === 0;
      const items = buildDaily(extra ? EXTRA_ROUND : s.left);
      if (!items.length && !remedItems().length) { showToast("现在没有要练的内容"); return; }
      const steps = [{ kind: "word", items, title: extra ? "加练" : "今日" }];
      if (!extra && fnDrillWanted()) steps.push({ kind: "word", items: fnItems(5), title: "功能词" });
      steps.push({ kind: "word", items: [], remedLate: true });
      start(steps, "今日词汇练习");
    }
    function startFunctionDrill() { start([{ kind: "word", items: fnItems(10), title: "功能词" }], "功能词小专项"); }
    function startPassage(mode) { start([{ kind: "passage", id: nextPassage().id, mode }], mode === "exam" ? "迁移检测" : "学习模式"); }
    function practiceWord(key) {
      const r = rec(key);
      const type = r.lastErr || "unsure";
      const dims = addRemediation(key, type, dict.get(key)?.kind === "function", null);
      r.err[type] = Math.max(0, r.err[type] - 1); // re-queuing is not a new mistake
      save();
      showToast(dims.length ? `已加入今日错题补救：${planText(dims)}` : "这个词暂时没有可练的题型");
      render();
    }

    // =====================================================================================
    // page
    // =====================================================================================
    function mistakeBook() {
      const groups = new Map();
      for (const [key, r] of Object.entries(state.words)) {
        const types = { semantic: 0, form: 0, spelling: 0, blank: 0, unsure: 0, ...(r.err || {}) };
        const n = Object.values(types).reduce((a, b) => a + Math.max(0, b), 0);
        if (!n) continue;
        const info = wordInfo(key);
        groups.set(key, { key, w: info?.w || key, zh: info?.zh || "", n, types, src: "", at: 0 });
      }
      for (const m of state.mistakes) {
        const key = m.w.toLowerCase();
        const g = groups.get(key) || { key, w: m.w, zh: m.zh, n: 0, types: { semantic: 0, form: 0, spelling: 0, blank: 0, unsure: 0 }, src: "", at: 0 };
        g.src = m.src; g.at = Math.max(g.at, m.at || 0); g.zh = g.zh || m.zh;
        groups.set(key, g);
      }
      return [...groups.values()].sort((a, b) => b.at - a.at || b.n - a.n);
    }
    function render() {
      const s = summary();
      const ds = drillStats();
      const ts = transferStats();
      const total = Math.max(1, ds.wrong);
      const typeRow = (type) => `<div class="cz-type-row"><span>${Core.ERROR_LABELS[type]}</span><span class="cz-type-bar"><span style="width:${Math.round((ds.types[type] / total) * 100)}%"></span></span><strong>${ds.wrong ? Math.round((ds.types[type] / total) * 100) : 0}%</strong></div>`;
      const book = mistakeBook();
      const reached = ts.last20 >= 20 && ts.correct20 >= 14;
      api.app.innerHTML = `
        <div class="stack cz-page">
          <section class="cz-helper" aria-labelledby="cz-helper-title">
            <h2 class="sr-only" id="cz-helper-title">解题助手</h2>
            <div class="cz-big-grid">
              <button class="cz-big" id="cz-stuck" type="button"><strong>我卡住了</strong><span>读整句 → 判词性 → 逐级提示 → 回读核对</span></button>
              <button class="cz-big alt" id="cz-log" type="button"><strong>录入一道错题</strong><span>新东方 / TPO 做完后复盘，自动归因、安排练习</span></button>
            </div>
            <p class="small muted cz-helper-note">练习和复盘时用，正式考试中不要使用 · 全程静音，只需点按和打字</p>
          </section>

          <section class="card stack" aria-labelledby="cz-daily-title">
            <div class="section-head"><h2 id="cz-daily-title">今日词汇练习</h2><span class="tag">约 10 分钟</span></div>
            <p class="small muted" style="margin:0">到期复习 → 识义（只出新词和语义错的词）→ 补后半 → 词形辨析 → 单句语境 → 今日错题补救</p>
            <button class="button warm full" id="cz-start" type="button">${s.left ? `开始今日练习 · ${s.left} 题` : "今日练习已完成 · 加练 10 题"}</button>
            <p class="small muted" style="margin:0">今日已做 ${s.done} 题${s.remed ? ` · 待补救 ${s.remed} 项` : ""}${s.due ? ` · 到期 ${s.due} 项` : ""}</p>
            <div class="grid-2 cz-mini">
              <div><span class="metric-label small">补后半正确率</span><strong>${ds.spellAcc ?? "—"}${ds.spellAcc === null ? "" : "%"}</strong></div>
              <div><span class="metric-label small">留空率</span><strong>${ds.blankRate ?? "—"}${ds.blankRate === null ? "" : "%"}</strong></div>
            </div>
            <div><h3 class="cz-subhead" style="margin-top:4px">错误类型占比</h3>${["semantic", "form", "spelling", "blank", "unsure"].map(typeRow).join("")}<p class="small muted" style="margin:8px 0 0">含练习中的错误和录入的错题，共 ${ds.wrong} 次。</p></div>
            <button class="button ghost" id="cz-fn" type="button">功能词小专项 · 10 题</button>
          </section>

          <section class="card stack" aria-labelledby="cz-book-title">
            <div class="section-head"><h2 id="cz-book-title">错题本</h2><span class="small muted">${book.length ? `${book.length} 个词` : ""}</span></div>
            ${book.length ? `<div class="cz-book">${book.slice(0, 40).map((x) => `<div class="cz-book-row"><div class="cz-book-main"><strong lang="en">${escapeHtml(x.w)}</strong> <span class="small muted">${escapeHtml(x.zh || "")}</span><div class="cz-tags">${Object.entries(x.types).filter(([, n]) => n > 0).map(([type, n]) => `<span class="tag cz-type-${type}">${Core.ERROR_LABELS[type]} ×${n}</span>`).join("")}${x.src ? `<span class="tag">${escapeHtml(x.src)}</span>` : ""}</div></div><button class="button secondary cz-book-add" type="button" data-practice="${escapeHtml(x.key)}">加入练习</button></div>`).join("")}</div>` : `<p class="small muted" style="margin:0">还没有错题。做完新东方或 TPO 后，用上面的“录入一道错题”把错的空录进来。</p>`}
          </section>

          <details class="card cz-transfer" id="cz-transfer">
            <summary><strong>可选：整段迁移检测</strong><span class="small muted">每周 1–2 段，检验单词练习能否用到整段</span></summary>
            <div class="stack" style="margin-top:12px">
              <p class="small muted" style="margin:0">原创段落，按官方格式挖空，只做抽查；整套题请用新东方、TPO 或官方样题。已做 ${s.passagesDone} 段。</p>
              <div class="cz-goal"><strong class="metric-value">${ts.correct20}<small> / ${ts.last20 || 20}</small></strong><span class="small muted">最近 20 空 · 目标 ≥ 14 · ${ts.last20 >= 20 ? (reached ? "已达标" : "未达标") : "数据不足"}${ts.fnAcc === null ? "" : ` · 功能词 ${ts.fnAcc}%`}</span></div>
              <label class="checkitem"><input id="cz-timer" type="checkbox" ${state.settings.timer ? "checked" : ""} /><span><strong>显示 2 分 30 秒倒计时</strong><br><span class="small muted">练习目标，不是官方规定；超时也能继续作答。</span></span></label>
              <div class="button-row"><button class="button secondary" id="cz-exam" type="button">做一段（计入统计）</button><button class="button ghost" id="cz-learn" type="button">学习模式（每空即判）</button></div>
            </div>
          </details>

          <section class="card stack">
            <div><h2>设置</h2><p class="small muted">进度独立保存，不影响表达和 21天单词。</p></div>
            <div class="field"><label for="cz-coach">语境题先选词性</label><select id="cz-coach"><option value="auto" ${state.settings.coach === "auto" ? "selected" : ""}>自动（第一周，或上次是语义错时）</option><option value="always" ${state.settings.coach === "always" ? "selected" : ""}>总是</option><option value="off" ${state.settings.coach === "off" ? "selected" : ""}>关闭</option></select></div>
          </section>
        </div>`;
      const on = (id, fn) => api.app.querySelector(id).addEventListener("click", fn);
      on("#cz-stuck", startSolve);
      on("#cz-log", startMistake);
      on("#cz-start", startDaily);
      on("#cz-fn", startFunctionDrill);
      on("#cz-exam", () => startPassage("exam"));
      on("#cz-learn", () => startPassage("learn"));
      api.app.querySelectorAll("[data-practice]").forEach((button) => button.addEventListener("click", () => practiceWord(button.dataset.practice)));
      api.app.querySelector("#cz-timer").addEventListener("change", (event) => { state.settings.timer = event.target.checked; save(); });
      api.app.querySelector("#cz-coach").addEventListener("change", (event) => { state.settings.coach = event.target.value; save(); });
    }

    function entryCard() {
      const s = summary();
      return `<button class="mode-card cz-entry" id="cz-entry" type="button">
        <strong>阅读填词 · 解题助手</strong>
        <span class="small muted">卡住时一步步提示 · 错题复盘 · 静音</span>
        <span class="mode-count">约10分钟 · ${s.left ? `今日 ${s.left} 题` : "今日练习已完成"}</span>
      </button>`;
    }

    return {
      render,
      entryCard,
      summary,
      isPracticing: () => Boolean(flow),
      exportState: () => JSON.parse(JSON.stringify(state)),
      validate(value) { normalize(value); },
      importState(value) { state = normalize(value); for (const m of state.mistakes) lexicon.add(m.w.toLowerCase()); save(); },
      reset() { state = blank(); save(); },
      count: passages.length,
    };
  }

  window.ClozePage = { create };
})();
