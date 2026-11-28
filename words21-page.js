// 21天单词 — English → Chinese recognition only. Silent, one-handed, tap to answer.
// Progress lives in its own localStorage key and never touches the 348-expression state.
(function () {
  "use strict";

  const KEY = "toefl21-state-v1";
  const INTERVALS = [0, 1, 3, 7, 14, 30]; // days until next review, indexed by stage
  const MASTERED_STAGE = 4; // reached only after a correct answer following a 7-day gap
  const ROUND_SIZE = 20;
  const REQUEUE_GAP = 5;
  const REQUEUE_MAX = 5;
  const AUTO_NEXT_MS = 800;
  const DAILY_KEEP = 60;
  const NEW_OPTIONS = [30, 50, 100, 150];

  function create(api) {
    const Core = window.Words21Core;
    const DATA = window.TOEFL21_DATA;
    if (!Core || !DATA?.words?.length) return null;
    const words = Core.hydrate(DATA.words);
    const byId = new Map(words.map((word) => [word.id, word]));
    const unitIds = [...new Set(words.map((word) => word.unit))].sort((a, b) => a - b);
    const candidateCache = new Map();
    const { escapeHtml, showToast, announce } = api;
    const ui = { search: "", browseUnit: 0 };
    let state = load();
    let round = null;

    // ---------- state ----------
    function blank() {
      return { version: 1, dataVersion: DATA.version, progress: {}, daily: {}, settings: { dailyNew: 100 }, last: { unit: 0, at: "" } };
    }

    function normalize(saved) {
      if (!saved || typeof saved !== "object" || typeof saved.progress !== "object") throw new Error("21天单词数据格式不匹配");
      const base = blank();
      return { ...base, ...saved, progress: saved.progress || {}, daily: saved.daily || {}, settings: { ...base.settings, ...(saved.settings || {}) }, last: { ...base.last, ...(saved.last || {}) } };
    }

    function load() {
      try { return normalize(JSON.parse(localStorage.getItem(KEY))); } catch { return blank(); }
    }

    function save() {
      const keys = Object.keys(state.daily).sort();
      for (const key of keys.slice(0, Math.max(0, keys.length - DAILY_KEEP))) delete state.daily[key];
      localStorage.setItem(KEY, JSON.stringify(state));
    }

    function dayNumber(key = api.todayKey()) {
      const [y, m, d] = key.split("-").map(Number);
      return Math.round(Date.UTC(y, m - 1, d) / 86400000);
    }

    function dayLabel(number) {
      const date = new Date(number * 86400000);
      return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`;
    }

    function today() { return dayNumber(); }
    function rec(id) { return state.progress[id]; }
    function dailyToday() {
      const key = api.todayKey();
      state.daily[key] ||= { a: 0, ok: 0, wr: 0, uk: 0, nw: 0 };
      return state.daily[key];
    }

    function status(word) {
      const r = rec(word.id);
      if (!r) return { key: "new", label: "新词" };
      if (r.w) return { key: "wrong", label: "错词" };
      if (r.s >= MASTERED_STAGE) return { key: "mastered", label: "已掌握" };
      if (r.s <= 1) return { key: "pending", label: "待确认" };
      return { key: "learning", label: "学习中" };
    }

    function isDue(word, day = today()) {
      const r = rec(word.id);
      return Boolean(r) && r.d <= day && r.lp !== day; // never due twice on the day it was promoted
    }

    function summary() {
      const day = today();
      const counts = { seen: 0, mastered: 0, wrong: 0, due: 0, learning: 0 };
      for (const word of words) {
        const r = rec(word.id);
        if (!r) continue;
        counts.seen += 1;
        if (r.w) counts.wrong += 1;
        if (r.s >= MASTERED_STAGE) counts.mastered += 1; else counts.learning += 1;
        if (r.d <= day && r.lp !== day) counts.due += 1;
      }
      const todayStats = state.daily[api.todayKey()] || { a: 0, ok: 0, wr: 0, uk: 0, nw: 0 };
      const newRemaining = Math.max(0, Number(state.settings.dailyNew) - todayStats.nw);
      const currentUnit = unitIds.find((unit) => words.some((word) => word.unit === unit && !rec(word.id))) || unitIds[unitIds.length - 1];
      return { ...counts, todayStats, newRemaining, newAvailable: words.filter((word) => !rec(word.id)).length, currentUnit };
    }

    // ---------- scheduling rules ----------
    // correct: new → stage 1 (待确认), due tomorrow; due → +1 stage (1→3→7→14→30 days), at most once a day;
    //          not due (same-day repeat / early practice) → no promotion.
    // wrong / 不认识: stage 1, due tomorrow, flagged 错词. The flag clears only on a correct answer on a later day.
    function applyAnswer(word, result) {
      const day = today();
      const stats = dailyToday();
      let r = rec(word.id);
      const isNew = !r;
      if (isNew) { r = state.progress[word.id] = { s: 0, d: day, w: false, lw: 0, lp: 0, c: 0, x: 0, k: 0, f: day }; stats.nw += 1; }
      if (result === "correct") {
        r.c += 1;
        if (r.w && r.lw < day) r.w = false;
        if (isNew) { r.s = 1; r.d = day + INTERVALS[1]; }
        else if (r.d <= day && r.lp !== day) { r.s = Math.min(5, Math.max(1, r.s) + 1); r.d = day + INTERVALS[r.s]; r.lp = day; }
      } else {
        if (result === "unknown") r.k += 1; else r.x += 1;
        r.s = 1; r.d = day + INTERVALS[1]; r.w = true; r.lw = day;
      }
    }

    function countAnswer(result) {
      const stats = dailyToday();
      stats.a += 1;
      if (result === "correct") stats.ok += 1; else if (result === "unknown") stats.uk += 1; else stats.wr += 1;
    }

    // ---------- queues ----------
    function byDueOrder(a, b) {
      const ra = rec(a.id); const rb = rec(b.id);
      return Number(rb.w) - Number(ra.w) || ra.d - rb.d || a.index - b.index;
    }

    function buildQueue(pool) {
      return pool.slice(0, ROUND_SIZE).map((word) => ({ id: word.id, again: false }));
    }

    function todayPool() {
      const { newRemaining } = summary();
      const due = words.filter((word) => isDue(word)).sort(byDueOrder);
      const fresh = words.filter((word) => !rec(word.id)).slice(0, newRemaining);
      const dueTake = due.slice(0, ROUND_SIZE);
      return [...Core.shuffle(dueTake), ...Core.shuffle(fresh.slice(0, Math.max(0, ROUND_SIZE - dueTake.length)))];
    }

    function unitPool(unit) {
      const inUnit = words.filter((word) => word.unit === unit);
      const due = inUnit.filter((word) => isDue(word)).sort(byDueOrder);
      const fresh = inUnit.filter((word) => !rec(word.id));
      let pool = [...Core.shuffle(due.slice(0, ROUND_SIZE)), ...Core.shuffle(fresh).slice(0, Math.max(0, ROUND_SIZE - due.length))];
      if (!pool.length) pool = Core.shuffle([...inUnit].sort((a, b) => rec(a.id).s - rec(b.id).s).slice(0, ROUND_SIZE)); // review ahead: no promotion
      return pool;
    }

    function wrongPool() {
      return Core.shuffle(words.filter((word) => rec(word.id)?.w).sort((a, b) => rec(a.id).lw - rec(b.id).lw).slice(0, ROUND_SIZE));
    }

    function start(kind, unit = 0) {
      const pool = kind === "unit" ? unitPool(unit) : kind === "wrong" ? wrongPool() : todayPool();
      if (!pool.length) {
        showToast(kind === "wrong" ? "没有错词" : "今日任务已完成，可以自由选 Unit 或错词重练");
        return;
      }
      if (kind === "unit") { state.last = { unit, at: new Date().toISOString() }; save(); }
      round = {
        kind, unit,
        label: kind === "unit" ? `Unit ${unit}` : kind === "wrong" ? "错词重练" : "今日任务",
        queue: buildQueue(pool), index: 0, extra: 0, requeued: new Set(), answered: 0, correct: 0,
        current: null, timer: 0,
      };
      api.openLayer();
      renderQuestion();
    }

    // ---------- quiz ----------
    function renderQuestion() {
      clearTimeout(round.timer);
      if (round.index >= round.queue.length) { finish(); return; }
      const item = round.queue[round.index];
      const word = byId.get(item.id);
      const question = Core.makeQuestion(word, words, Math.random, candidateCache);
      round.current = { item, word, question, done: false, reselectUsed: false, undo: null };
      const total = round.queue.length;
      const percent = Math.round((round.index / total) * 100);
      const st = status(word);
      api.practiceLayer.innerHTML = `<div class="practice-shell w21-shell">
        <div class="practice-top"><button class="icon-button" id="exit-practice" type="button" aria-label="退出练习"><span aria-hidden="true">×</span></button><div class="progress-track" role="progressbar" aria-label="本轮进度" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${round.index}" aria-valuetext="第 ${round.index + 1} 题，共 ${total} 题"><div class="progress-fill" style="width:${percent}%"></div></div><span class="small muted practice-count" aria-hidden="true">${round.index + 1}/${total}</span></div>
        <section class="practice-card w21-card" id="practice-card" tabindex="-1">
          <p class="practice-kicker">21天单词 · ${escapeHtml(round.label)} · <span class="w21-state">${item.again ? "再练一次" : escapeHtml(st.label)}</span></p>
          <h2 class="practice-term w21-term" lang="en">${escapeHtml(word.term)}</h2>
          <p class="practice-prompt" id="w21-question">选出中文意思</p>
          <div class="option-list w21-options" role="group" aria-labelledby="w21-question">${question.options.map((option, index) => `<button class="option" type="button" data-index="${index}"><span class="kbd" aria-hidden="true">${index + 1}</span>${escapeHtml(option.gloss)}</button>`).join("")}</div>
          <button class="button ghost w21-unknown" id="w21-unknown" type="button">不认识</button>
          <div class="answer-panel w21-feedback" id="w21-feedback" hidden></div>
        </section>
        <div class="practice-actions" id="practice-actions"></div>
      </div>`;
      api.practiceLayer.scrollTop = 0;
      api.practiceLayer.querySelector("#exit-practice").addEventListener("click", exit);
      api.practiceLayer.querySelectorAll(".w21-options .option").forEach((button) => button.addEventListener("click", () => answer(Number(button.dataset.index))));
      api.practiceLayer.querySelector("#w21-unknown").addEventListener("click", () => answer(-1));
      api.practiceLayer.querySelector("#practice-card").focus({ preventScroll: true });
    }

    function answer(index) {
      const current = round.current;
      if (!current || current.done) return;
      current.done = true;
      const { word, question, item } = current;
      const result = index === -1 ? "unknown" : index === question.answer ? "correct" : "wrong";
      // Snapshot so a single "点错了，重选" can undo this answer completely.
      current.undo = { rec: state.progress[word.id] ? { ...state.progress[word.id] } : null, daily: { ...dailyToday() }, queueLength: round.queue.length, extra: round.extra, requeued: round.requeued.has(word.id), answered: round.answered, correct: round.correct };
      countAnswer(result);
      round.answered += 1;
      if (result === "correct") round.correct += 1;
      if (!item.again) applyAnswer(word, result); // repeats inside a round never change progress
      if (result !== "correct" && !item.again && !round.requeued.has(word.id) && round.extra < REQUEUE_MAX) {
        round.queue.splice(Math.min(round.queue.length, round.index + 1 + REQUEUE_GAP), 0, { id: word.id, again: true });
        round.requeued.add(word.id);
        round.extra += 1;
      }
      save();
      showFeedback(result, index);
    }

    function formatMeaning(meaning) {
      const senses = meaning.split(/(?:^|\s+)(?=\d\s)/).map((part) => part.trim()).filter(Boolean);
      return senses.map((sense) => {
        let html = escapeHtml(sense)
          .replace(/^(\d)\s+/, '<span class="w21-num">$1</span>')
          .replace(/\[opp\]/g, "反义：").replace(/\[pl\]/g, "复数：").replace(/\[常pl\]/g, "常用复数").replace(/\[sing\]/g, "单数")
          .replace(/\[([^\]]+)\]/g, "〔$1〕")
          .replace(/(^|<\/span>|\s)((?:n|v|a|ad|prep|conj)(?:&amp;(?:n|v|a|ad|prep|conj))*)\s/g, '$1<span class="w21-pos">$2</span> ');
        return `<p class="w21-sense">${html}</p>`;
      }).join("");
    }

    function showFeedback(result, index) {
      const { word, question } = round.current;
      const buttons = [...api.practiceLayer.querySelectorAll(".w21-options .option")];
      buttons.forEach((button, i) => {
        button.disabled = true;
        button.classList.toggle("correct", i === question.answer);
        button.classList.toggle("wrong", i === index && index !== question.answer);
      });
      api.practiceLayer.querySelector("#w21-unknown").disabled = true;
      const feedback = api.practiceLayer.querySelector("#w21-feedback");
      const title = result === "correct" ? "答对了" : result === "unknown" ? "正确答案" : "选错了，正确答案";
      feedback.innerHTML = `<p class="w21-result ${result}"><strong>${title}</strong> <span lang="en">${escapeHtml(word.term)}</span> = ${escapeHtml(word.gloss)}</p><div class="w21-full">${formatMeaning(word.meaning)}</div>`;
      feedback.hidden = false;
      const actions = api.practiceLayer.querySelector("#practice-actions");
      if (result === "correct") {
        actions.innerHTML = `<p class="small muted w21-tap-hint">点屏幕任意处继续</p>`;
        announce(`答对了，${word.gloss}`);
        round.timer = setTimeout(next, AUTO_NEXT_MS);
        // Any tap skips the wait (the exit button keeps its own meaning).
        setTimeout(() => api.practiceLayer.addEventListener("pointerup", skipOnTap), 0);
      } else {
        actions.innerHTML = `<button class="button full w21-next" id="w21-next" type="button">下一题</button>${round.current.reselectUsed ? "" : `<button class="w21-reselect" id="w21-reselect" type="button">点错了，重选</button>`}`;
        actions.querySelector("#w21-next").addEventListener("click", next);
        actions.querySelector("#w21-reselect")?.addEventListener("click", reselect);
        announce(`${result === "unknown" ? "不认识" : "选错了"}，正确答案是 ${word.gloss}`);
        actions.querySelector("#w21-next").focus({ preventScroll: true });
        feedback.scrollIntoView({ block: "nearest" });
      }
    }

    function skipOnTap(event) {
      if (event.target.closest("#exit-practice")) return;
      next();
    }

    function reselect() {
      const current = round.current;
      if (!current?.undo || current.reselectUsed) return;
      const { undo, word } = current;
      if (undo.rec) state.progress[word.id] = undo.rec; else delete state.progress[word.id];
      state.daily[api.todayKey()] = undo.daily;
      if (round.queue.length > undo.queueLength) {
        const at = round.queue.findIndex((entry, i) => i > round.index && entry.id === word.id && entry.again);
        if (at > -1) round.queue.splice(at, 1);
      }
      round.extra = undo.extra;
      if (!undo.requeued) round.requeued.delete(word.id);
      round.answered = undo.answered; round.correct = undo.correct;
      save();
      current.done = false; current.undo = null; current.reselectUsed = true;
      const buttons = [...api.practiceLayer.querySelectorAll(".w21-options .option")];
      buttons.forEach((button) => { button.disabled = false; button.classList.remove("correct", "wrong"); });
      api.practiceLayer.querySelector("#w21-unknown").disabled = false;
      api.practiceLayer.querySelector("#w21-feedback").hidden = true;
      api.practiceLayer.querySelector("#practice-actions").innerHTML = `<p class="small muted w21-tap-hint">已撤销，这次不计成绩，请重新选择</p>`;
      buttons[0]?.focus({ preventScroll: true });
    }

    function next() {
      if (!round) return;
      clearTimeout(round.timer);
      api.practiceLayer.removeEventListener("pointerup", skipOnTap);
      round.index += 1;
      renderQuestion();
    }

    function close(message) {
      clearTimeout(round?.timer);
      api.practiceLayer.removeEventListener("pointerup", skipOnTap);
      round = null;
      api.closeLayer();
      api.rerender();
      api.restoreFocus();
      showToast(message);
    }

    function finish() {
      close(`本轮完成 ${round.answered} 题 · 答对 ${round.correct}`);
    }

    function exit() {
      close("已退出，进度已保存");
    }

    function onKey(event) {
      if (!round || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      const current = round.current;
      if (event.key === "Escape") { event.preventDefault(); exit(); return; }
      if (!current?.done && /^[1-4]$/.test(event.key)) { event.preventDefault(); answer(Number(event.key) - 1); return; }
      if (!current?.done && (event.key === "0" || event.key === "5")) { event.preventDefault(); answer(-1); return; }
      if (current?.done && (event.key === "Enter" || event.key === " ") && !document.activeElement?.matches("#w21-reselect")) { event.preventDefault(); next(); }
    }
    window.addEventListener("keydown", onKey);

    // ---------- page ----------
    function render() {
      const s = summary();
      const todayTotal = Math.min(s.due, 9999) + Math.min(s.newRemaining, s.newAvailable);
      const t = s.todayStats;
      const accuracy = t.a ? Math.round((t.ok / t.a) * 100) : 0;
      api.app.innerHTML = `
        <div class="stack w21-page">
          <section class="hero-card">
            <p class="muted small">全程静音 · 每轮 ${ROUND_SIZE} 题 · 随时退出，进度即时保存</p>
            <div class="hero-number">${todayTotal}</div>
            <p class="muted">${s.due} 复习 · 新词 ${Math.min(t.nw, state.settings.dailyNew)}/${state.settings.dailyNew} · 当前 Unit ${s.currentUnit}</p>
            <button class="button warm full hero-start" id="w21-start" type="button" ${todayTotal ? "" : "disabled"}>${todayTotal ? "继续今日任务" : "今日任务已完成"}</button>
          </section>
          <button class="mode-card w21-wrong-card" id="w21-wrong" type="button" ${s.wrong ? "" : "disabled"}>
            <strong>错词重练</strong><span class="small muted">隔天答对才移出错词</span><span class="mode-count">${s.wrong ? `${s.wrong} 个错词` : "没有错词"}</span>
          </button>
          <section class="card">
            <div class="section-head"><h2>今日统计</h2><span class="small muted">${t.a ? `正确率 ${accuracy}%` : "今天还没答题"}</span></div>
            <div class="w21-stat-grid">
              ${statCell("答题", t.a)}${statCell("新词", t.nw)}${statCell("答错", t.wr)}${statCell("不认识", t.uk)}
            </div>
            ${weekBars()}
            <div class="w21-stat-grid w21-totals">
              ${statCell("已见", `${s.seen}<small>/${words.length}</small>`)}${statCell("学习中", s.learning)}${statCell("错词", s.wrong)}${statCell("已掌握", s.mastered)}
            </div>
            <p class="small muted" style="margin:10px 0 0">首次答对为“待确认”，之后按 1→3→7→14→30 天复习，每天最多升一阶；隔 7 天仍答对记为“已掌握”。</p>
          </section>
          <section aria-labelledby="w21-units-title">
            <div class="section-head"><h2 id="w21-units-title">Unit 1–21</h2><span class="small muted">每天一个 Unit，也可自由选择</span></div>
            <div class="w21-unit-grid">${unitIds.map((unit) => unitCell(unit, s.currentUnit)).join("")}</div>
          </section>
          <section class="card stack">
            <div><h2>搜索与浏览</h2><p class="small muted">英文或中文均可搜索；点开查看完整释义与进度。</p></div>
            <div class="field"><label for="w21-search">搜索 2,134 个单词</label><input id="w21-search" type="search" enterkeyhint="search" autocomplete="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(ui.search)}" placeholder="例如 abandon、积累" /></div>
            <div class="field"><label for="w21-browse">按 Unit 浏览</label><select id="w21-browse"><option value="0">选择 Unit</option>${unitIds.map((unit) => `<option value="${unit}" ${ui.browseUnit === unit ? "selected" : ""}>Unit ${unit}</option>`).join("")}</select></div>
            <div class="section-head" style="margin:0"><h3 id="w21-result-count" aria-live="polite" style="margin:0"></h3></div>
            <div class="library-list w21-list" id="w21-results"></div>
          </section>
          <section class="card stack">
            <div><h2>21天单词设置</h2><p class="small muted">进度独立保存，不影响 348 条表达。</p></div>
            <div class="field"><label for="w21-daily">每日新词</label><select id="w21-daily">${NEW_OPTIONS.map((n) => `<option value="${n}" ${Number(state.settings.dailyNew) === n ? "selected" : ""}>${n === 100 ? "100（约一个 Unit）" : n}</option>`).join("")}</select></div>
          </section>
        </div>`;
      renderResults();
      api.app.querySelector("#w21-start").addEventListener("click", () => start("today"));
      api.app.querySelector("#w21-wrong").addEventListener("click", () => start("wrong"));
      api.app.querySelectorAll("[data-unit]").forEach((button) => button.addEventListener("click", () => start("unit", Number(button.dataset.unit))));
      const search = api.app.querySelector("#w21-search");
      search.addEventListener("input", (event) => { if (event.isComposing) return; ui.search = search.value; renderResults(); });
      search.addEventListener("compositionend", () => { ui.search = search.value; renderResults(); });
      search.addEventListener("keydown", (event) => { if (event.key === "Enter") search.blur(); });
      api.app.querySelector("#w21-browse").addEventListener("change", (event) => { ui.browseUnit = Number(event.target.value); ui.search = ""; search.value = ""; renderResults(); });
      api.app.querySelector("#w21-daily").addEventListener("change", (event) => { state.settings.dailyNew = Number(event.target.value); save(); render(); api.app.querySelector("#w21-daily")?.focus({ preventScroll: true }); });
      api.app.querySelector("#w21-results").addEventListener("click", (event) => {
        const button = event.target.closest("[data-word-id]");
        if (button) openDetail(button.dataset.wordId);
      });
    }

    function statCell(label, value) {
      return `<div class="w21-stat"><strong>${value}</strong><span class="small muted">${escapeHtml(label)}</span></div>`;
    }

    function weekBars() {
      const day = today();
      const days = Array.from({ length: 7 }, (_, i) => day - 6 + i);
      const values = days.map((d) => {
        const date = new Date(d * 86400000);
        const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
        return state.daily[key]?.a || 0;
      });
      const max = Math.max(1, ...values);
      return `<div class="w21-week" role="img" aria-label="近 7 天答题数：${values.join("、")}">${values.map((value, i) => `<div class="w21-bar"><span class="w21-bar-value">${value || ""}</span><span class="w21-bar-fill" style="height:${Math.round((value / max) * 100)}%"></span><span class="w21-bar-day">${i === 6 ? "今" : new Date(days[i] * 86400000).getUTCDate()}</span></div>`).join("")}</div>`;
    }

    function unitCell(unit, currentUnit) {
      const inUnit = words.filter((word) => word.unit === unit);
      const seen = inUnit.filter((word) => rec(word.id)).length;
      const mastered = inUnit.filter((word) => rec(word.id)?.s >= MASTERED_STAGE).length;
      const due = inUnit.filter((word) => isDue(word)).length;
      const current = unit === currentUnit;
      return `<button class="w21-unit ${current ? "current" : ""}" type="button" data-unit="${unit}" aria-label="Unit ${unit}，已见 ${seen}/${inUnit.length}，已掌握 ${mastered}${due ? `，${due} 个到期` : ""}${current ? "，今天的 Unit" : ""}">
        <strong>Unit ${unit}</strong>
        <span class="small muted">${seen}/${inUnit.length}${due ? ` · 到期 ${due}` : ""}</span>
        <span class="w21-unit-track" aria-hidden="true"><span style="width:${Math.round((seen / inUnit.length) * 100)}%"></span><span class="mastered" style="width:${Math.round((mastered / inUnit.length) * 100)}%"></span></span>
      </button>`;
    }

    function renderResults() {
      const list = api.app.querySelector("#w21-results");
      const count = api.app.querySelector("#w21-result-count");
      if (!list) return;
      const query = ui.search.trim().toLowerCase();
      let found = [];
      if (query) found = words.filter((word) => word.term.toLowerCase().includes(query) || word.meaning.includes(ui.search.trim()));
      else if (ui.browseUnit) found = words.filter((word) => word.unit === ui.browseUnit);
      const shown = found.slice(0, 120);
      count.textContent = query || ui.browseUnit ? `${found.length} 个${found.length > shown.length ? `，显示前 ${shown.length} 个` : ""}` : "";
      list.innerHTML = shown.map((word) => {
        const st = status(word);
        return `<button class="library-item w21-item" type="button" data-word-id="${word.id}"><div class="library-meta"><strong lang="en">${escapeHtml(word.term)}</strong><span class="tag w21-tag ${st.key}">${st.label}</span></div><p>${escapeHtml(word.gloss)}</p></button>`;
      }).join("") || (query ? `<div class="empty">没有匹配的单词</div>` : "");
    }

    function openDetail(id) {
      const word = byId.get(id);
      if (!word) return;
      const r = rec(id);
      const st = status(word);
      const dialog = api.dialog;
      dialog.dataset.cardId = "";
      dialog.setAttribute("aria-labelledby", "w21-detail-title");
      dialog.innerHTML = `<div class="detail-body">
        <div class="library-meta"><span class="tag">Unit ${word.unit} · ${word.id}</span><span class="tag w21-tag ${st.key}">${st.label}</span></div>
        <h2 class="practice-term" id="w21-detail-title" lang="en" style="margin-top:16px">${escapeHtml(word.term)}</h2>
        <p class="practice-meaning">${escapeHtml(word.gloss)}</p>
        <div class="w21-full">${formatMeaning(word.meaning)}</div>
        <dl class="detail-grid">
          <div class="detail-row"><dt>复习阶段</dt><dd>${r ? `${r.s}/5${r.s >= MASTERED_STAGE ? "（已掌握）" : ""}` : "尚未学习"}</dd></div>
          <div class="detail-row"><dt>下次复习</dt><dd>${r ? (r.d <= today() ? "已到期" : dayLabel(r.d)) : "—"}</dd></div>
          <div class="detail-row"><dt>答题记录</dt><dd>${r ? `答对 ${r.c} · 答错 ${r.x} · 不认识 ${r.k}` : "—"}</dd></div>
        </dl>
        <div class="detail-actions button-row"><button class="button secondary" id="w21-close-detail" type="button">关闭</button><button class="button" id="w21-detail-unit" type="button">练 Unit ${word.unit}</button></div>
      </div>`;
      dialog.showModal();
      dialog.querySelector(".detail-body").scrollTop = 0;
      dialog.querySelector("#w21-close-detail").addEventListener("click", () => dialog.close());
      dialog.querySelector("#w21-detail-unit").addEventListener("click", () => { dialog.close(); start("unit", word.unit); });
      dialog.querySelector("#w21-close-detail").focus({ preventScroll: true });
    }

    // ---------- integration ----------
    function entryCard() {
      const s = summary();
      const todayTotal = s.due + Math.min(s.newRemaining, s.newAvailable);
      return `<button class="mode-card w21-entry" id="w21-entry" type="button">
        <strong>21天单词</strong>
        <span class="small muted">英文认中文 · 点选即可 · 静音</span>
        <span class="mode-count">${todayTotal ? `今日 ${todayTotal} 题 · 复习 ${s.due}` : "今日任务已完成"}</span>
      </button>`;
    }

    return {
      render,
      entryCard,
      isPracticing: () => Boolean(round),
      exportState: () => JSON.parse(JSON.stringify(state)),
      importState(value) { state = normalize(value); save(); },
      reset() { state = blank(); save(); },
      count: words.length,
    };
  }

  window.Words21Page = { create };
})();
