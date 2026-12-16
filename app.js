/* English on Board · app engine
   One engine for all lessons. Content lives in course.json + lessons/lesson-NN.json.
   Audio: plays audio/lNN/<id>.mp3 when it exists; otherwise falls back to the phone's speech voices.
*/
"use strict";

/* =========================================================
   VOICES — fallback speech settings per character (see BIBLE.md §3)
   ========================================================= */
const VOICES = {
  diego:   {name:"Diego",   langs:["en-US","en-GB"], rate:.92, pitch:.95},
  lars:    {name:"Captain", langs:["en-GB","en-US"], rate:.88, pitch:.80},
  tanya:   {name:"Tanya",   langs:["en-GB"],         rate:.95, pitch:1.08},
  james:   {name:"James",   langs:["en-IE","en-GB"], rate:1.0, pitch:1.0},
  marek:   {name:"Marek",   langs:["en-GB","en-US"], rate:.90, pitch:.85},
  rolando: {name:"Rolando", langs:["en-PH","en-IN","en-AU","en-US"], rate:1.0, pitch:.85, pick:1},
  mario:   {name:"Mario",   langs:["en-PH","en-IN","en-US"], rate:1.0, pitch:1.0},
  chen:    {name:"Lt Chen", langs:["en-US"],         rate:1.0, pitch:1.1},
  pilot:   {name:"Pilot",   langs:["en-GB","en-US"], rate:1.0, pitch:.9},
  mateo:   {name:"Mateo",   langs:["en-GB","en-US"], rate:1.0, pitch:.95},
  skipper: {name:"Cap Béar", langs:["en-GB","en-US"], rate:1.05, pitch:.85},
  tarifa:  {name:"Tarifa Traffic", langs:["en-GB","en-US"], rate:.95, pitch:.9},
  doctor:  {name:"CIRM doctor", langs:["en-GB","en-US"], rate:.95, pitch:.9},
  agent:   {name:"Agent",   langs:["en-US"],         rate:1.0, pitch:1.0},
  terminal:{name:"Terminal",langs:["en-US"],         rate:1.05, pitch:.95},
  model:   {name:"Model",   langs:["en-GB"],         rate:.92, pitch:1.0}
};
/* words the phone's voices tend to mispronounce */
const RESPELL = {starboard:"starbuhd", bosun:"bohsun", forecastle:"fohksul", "fo'c'sle":"fohksul", amidships:"amid-ships"};

/* =========================================================
   STATE
   ========================================================= */
const KEY = "eob-progress-v1";
let progress = {};
try { progress = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) {}
function saveProgress(){ try { localStorage.setItem(KEY, JSON.stringify(progress)); } catch (e) {} accountPushSoon(); }
function lessonProgress(n){ return progress["l"+n] || (progress["l"+n] = {done:[], scores:{}}); }

/* settings (speed) — per device */
const SETKEY = "eob-settings-v1";
let settings = {speed: "normal"};
try { settings = {...settings, ...(JSON.parse(localStorage.getItem(SETKEY) || "{}") || {})}; } catch (e) {}
function saveSettings(){ try { localStorage.setItem(SETKEY, JSON.stringify(settings)); } catch (e) {} }
const defRate = () => settings.speed === "slow" ? .75 : 1;

/* review queue: screens the learner got wrong. key = lesson|session|screen position */
const WELCOME_KEY = "eob-welcome-v1";
function reviewList(){ return Array.isArray(progress.review) ? progress.review : (progress.review = []); }
function addReview(rk, type){
  if (!rk) return; const r = reviewList();
  if (!r.some(x => x.k === rk)) { r.push({k: rk, t: type}); saveProgress(); }
}
function clearReview(rk){
  if (!rk || !Array.isArray(progress.review)) return;
  const before = progress.review.length;
  progress.review = progress.review.filter(x => x.k !== rk);
  if (progress.review.length !== before) saveProgress();
}

let COURSE = null, L = null, PLATE_SVG = "";
const pad = n => String(n).padStart(2, "0");
const lessonDir = () => "l" + pad(L.n);

/* =========================================================
   HELPERS
   ========================================================= */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const norm = s => String(s).toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const clip = id => L.audio[id] || {voice:"model", text:id};
const voiceName = v => (VOICES[v] || {}).name || v;

async function getJSON(url){ const r = await fetch(url, {cache:"no-cache"}); if (!r.ok) throw new Error(url + " " + r.status); return r.json(); }

/* =========================================================
   AUDIO
   ========================================================= */
const canSpeak = "speechSynthesis" in window;
let enVoices = [];
function loadVoices(){ if (canSpeak) enVoices = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang)); }
if (canSpeak) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
function pickVoice(key){
  const cfg = VOICES[key] || VOICES.model;
  if (!enVoices.length) return null;
  for (const lang of cfg.langs) {
    const m = enVoices.filter(v => v.lang.replace("_", "-") === lang);
    if (m.length) return m[Math.min(cfg.pick || 0, m.length - 1)];
  }
  return enVoices[0];
}

let actx = null, noiseSrc = null, noiseGain = null, currentEl = null;
const missing = new Set();
function ctx(){
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
  if (actx && actx.state === "suspended") actx.resume();
  return actx;
}
function staticOn(level){
  const c = ctx(); if (!c) return;
  staticOff();
  const b = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  noiseSrc = c.createBufferSource(); noiseSrc.buffer = b; noiseSrc.loop = true;
  const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1700; bp.Q.value = .8;
  noiseGain = c.createGain(); noiseGain.gain.value = level;
  noiseSrc.connect(bp).connect(noiseGain).connect(c.destination); noiseSrc.start();
}
function staticLevel(v){ if (noiseGain && actx) noiseGain.gain.setTargetAtTime(v, actx.currentTime, .02); }
function staticOff(){ try { noiseSrc && noiseSrc.stop(); } catch (e) {} noiseSrc = null; noiseGain = null; }
async function squelch(){ if (!ctx()) return; staticLevel(.22); await wait(140); staticLevel(.035); }

let playToken = 0;
function stopAll(){
  playToken++;
  if (canSpeak) speechSynthesis.cancel();
  if (currentEl) { try { currentEl.pause(); } catch (e) {} currentEl = null; }
  staticOff();
  releaseMic();
}

/* While the microphone is open, phones switch to "call" audio: louder, processed, sometimes distorted,
   and it stays that way while anything keeps the mic or the audio graph made during it alive.
   So: never keep the mic open between recordings, stop speech recognition when leaving a screen,
   and rebuild the audio graph once the mic is closed. */
let liveSR = null, micUsed = false;
function releaseMic(){
  if (liveSR) { try { liveSR.abort(); } catch (e) {} liveSR = null; }
  if (micStream) { micStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} }); micStream = null; }
  if (micUsed) {
    micUsed = false;
    if (actx) { const old = actx; actx = null; noiseSrc = null; noiseGain = null; try { old.close(); } catch (e) {} }
  }
}

function speakTTS(text, voice, rate){
  return new Promise(res => {
    if (!canSpeak) { res(); return; }
    let t = text;
    for (const [w, r] of Object.entries(RESPELL)) t = t.replace(new RegExp("\\b" + w + "\\b", "gi"), r);
    const cfg = VOICES[voice] || VOICES.model;
    const u = new SpeechSynthesisUtterance(t);
    const v = pickVoice(voice); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = "en-GB";
    u.rate = (rate || 1) * cfg.rate; u.pitch = cfg.pitch;
    let done = false; const fin = () => { if (!done) { done = true; res(); } };
    u.onend = fin; u.onerror = fin; setTimeout(fin, Math.max(3000, text.length * 140 / (rate || 1)));
    speechSynthesis.speak(u);
  });
}

/* Preloaded audio elements, so the lines of a conversation follow each other
   without waiting for each file to load. Each element is used once. */
const prepared = new Map();
function prepFile(file){
  if (missing.has(file) || prepared.has(file)) return;
  const el = new Audio(); el.preload = "auto";
  el.addEventListener("error", () => { missing.add(file); prepared.delete(file); });
  el.src = file; el.load();
  prepared.set(file, el);
}
function clipFiles(id){
  const c = clip(id); if (c.voice === "model") return [];
  const parts = String(c.text).split("|");
  return parts.map((p, i) => `audio/${lessonDir()}/${parts.length > 1 ? `${id}-${"ab"[i]}` : id}.mp3`);
}

/* Try the recorded file; resolve false if it doesn't exist */
function playFile(file, {radio, pa, rate}, tok){
  return new Promise(res => {
    if (missing.has(file)) { res(false); return; }
    const pre = prepared.get(file); prepared.delete(file);
    const el = pre || new Audio(); let started = false, settled = false;
    const end = ok => { if (!settled) { settled = true; res(ok); } };
    if (!pre) { el.preload = "auto"; el.src = file; }
    if ("preservesPitch" in el) el.preservesPitch = true;
    el.playbackRate = rate || 1;
    el.onerror = () => { if (!started) missing.add(file); end(started); };
    el.onended = () => end(true);
    el.onpause = () => { if (started && el.currentTime < el.duration - .05) end(true); };
    const timer = setTimeout(() => { if (!started) { missing.add(file); end(false); } }, 5000);
    if (pre && pre.error) { clearTimeout(timer); missing.add(file); end(false); return; }
    el.oncanplay = () => {
      if (started || tok !== playToken) return;
      started = true; clearTimeout(timer);
      if (pa && !radio && ctx()) {
        /* ship's loudspeaker: narrow band and a short echo off the steel, no static */
        try {
          const c = actx, src = c.createMediaElementSource(el);
          const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 300;
          const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 3600;
          const dl = c.createDelay(1); dl.delayTime.value = .11;
          const fb = c.createGain(); fb.gain.value = .28;
          src.connect(hp).connect(lp);
          lp.connect(c.destination); lp.connect(dl); dl.connect(fb).connect(dl); fb.connect(c.destination);
        } catch (e) {}
      }
      if (radio && ctx()) {
        try {
          const c = actx, src = c.createMediaElementSource(el);
          const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 380;
          const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2900;
          const ws = c.createWaveShaper(); const k = new Float32Array(256);
          for (let i = 0; i < 256; i++) { const x = i / 128 - 1; k[i] = Math.tanh(2.2 * x); }
          ws.curve = k;
          src.connect(hp).connect(lp).connect(ws).connect(c.destination);
        } catch (e) {}
      }
      currentEl = el;
      el.play().catch(() => end(false));
    };
    if (pre && pre.readyState >= 3) el.oncanplay();
  });
}

async function playPart(id, text, voice, radio, rate, tok, pa){
  /* the model voice (words, examples, model answers) uses its recording once the lesson has
     them ("modelAudio": true in the lesson file); otherwise, or if one is missing, the phone's voice */
  if (voice === "model" && !L.modelAudio) { await speakTTS(text, voice, rate); return; }
  const file = `audio/${lessonDir()}/${id}.mp3`;
  const ok = await playFile(file, {radio, pa, rate}, tok);
  if (!ok && tok === playToken) await speakTTS(text, voice, rate);
}

/* Play one clip by id. Text with "|" = two halves cut by static. */
async function playClip(id, {rate = 1, garble = false} = {}, tokIn){
  const tok = tokIn ?? ++playToken;
  if (tokIn == null && canSpeak) speechSynthesis.cancel();
  const c = clip(id), radio = !!c.radio;
  if (radio) { staticOn(.035); await squelch(); }
  const parts = String(c.text).split("|");
  for (let i = 0; i < parts.length; i++) {
    if (tok !== playToken) return;
    const pid = parts.length > 1 ? `${id}-${"ab"[i]}` : id;
    if (parts[i].trim()) await playPart(pid, parts[i], c.voice, radio, rate, tok, !!c.pa);
    if (i < parts.length - 1) { staticLevel(.32); await wait(c.garble || garble ? 900 : 400); staticLevel(.035); }
  }
  if (radio && tok === playToken) { await squelch(); staticOff(); }
}
async function playSeq(ids, {rate = 1, onLine} = {}){
  const tok = ++playToken;
  if (canSpeak) speechSynthesis.cancel();
  /* load the whole conversation first, then play it line after line with a short, natural gap.
     A line can ask for a longer silence before it ("pause", in ms): someone walks in, the scene moves on,
     people react after an announcement */
  ids.forEach(id => clipFiles(id).forEach(prepFile));
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    if (tok !== playToken) return;
    onLine && onLine(id);
    await playClip(id, {rate}, tok);
    const nx = ids[k + 1];
    if (nx && tok === playToken) {
      const a = clip(id), b = clip(nx);
      await wait(b.pause || (a.pa ? 900 : a.radio || b.radio || b.pa ? 350 : a.voice === b.voice ? 250 : 180));
    }
  }
  onLine && onLine(null);
}


/* =========================================================
   BETA · DEVICE · OUTBOX (feedback and anonymous progress, sent when there is signal)
   ========================================================= */
const APP_VERSION = "1.1.1";
const PREVIEW_KEY = "eob-preview", DEVICE_KEY = "eob-device", OUTBOX_KEY = "eob-outbox", INSTALL_ASKED_KEY = "eob-install-asked";
const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
const PREVIEW = false;   /* the old "tap the version 5 times" preview is gone; the author sees everything through AUTHOR_EMAILS */
try { localStorage.removeItem(PREVIEW_KEY); } catch (e) {}
function deviceId(){ let id = lsGet(DEVICE_KEY); if (!id) { id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now().toString(36)); lsSet(DEVICE_KEY, id); } return id; }
const UA = navigator.userAgent || "";
const isIOS = /iphone|ipad|ipod/i.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
const isAndroid = /android/i.test(UA);
const platform = () => isIOS ? (/ipad/i.test(UA) || /Macintosh/.test(UA) ? "iPad" : "iPhone") : isAndroid ? "Android" : "Computer";
const isStandalone = () => (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;

function outbox(){ try { const o = JSON.parse(lsGet(OUTBOX_KEY) || "[]"); return Array.isArray(o) ? o : []; } catch (e) { return []; } }
function saveOutbox(o){ lsSet(OUTBOX_KEY, JSON.stringify(o.slice(-50))); }
function enqueue(url, body){
  let o = outbox();
  if (url === "/api/progress") o = o.filter(x => x.url !== url);   /* only the latest snapshot matters */
  if (url === "/api/me/progress") {
    if (o.some(x => x.url === url && x.body.replace)) body = {...body, replace: true};   /* a reset still waiting must not be lost */
    o = o.filter(x => x.url !== url);
  }
  o.push({url, body}); saveOutbox(o); flushOutbox();
}
let flushing = false;
async function flushOutbox(){
  if (flushing || !navigator.onLine || (location.protocol !== "https:" && location.hostname !== "localhost")) return;
  flushing = true;
  try {
    for (const item of outbox()) {
      let ok = false;
      try {
        const r = await fetch(item.url, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(item.body), keepalive: true});
        ok = r.ok || (r.status >= 400 && r.status < 500);   /* a 4xx will never succeed: drop it */
      } catch (e) {}
      if (!ok) break;
      saveOutbox(outbox().filter(x => !(x.url === item.url && JSON.stringify(x.body) === JSON.stringify(item.body))));
    }
  } finally { flushing = false; }
}
window.addEventListener("online", flushOutbox);
function syncProgress(open){
  const lessons = {};
  Object.keys(progress).forEach(k => { const m = /^l(\d+)$/.exec(k); if (m) lessons[m[1]] = Math.min(6, (progress[k].done || []).length); });
  const tests = {};
  Object.entries(progress.tests || {}).forEach(([k, v]) => tests[k] = {best: v.best, passed: v.passed});
  enqueue("/api/progress", {id: deviceId(), device: platform(), installed: isStandalone(), open: !!open, lessons, tests});
}

/* ---------- account ----------
   Lesson 1 works without an account; from Lesson 2 on the learner signs in (6-digit code by e-mail, or Google).
   The progress lives on the phone and in the account: every change is sent, and on start-up the account copy
   (maybe from another phone) is merged in. Switched on in course.json → "accounts": {"enabled": true, "google": "<client id>"}. */
const SESSION_KEY = "eob-session-v1";
let session = null;
try { session = JSON.parse(lsGet(SESSION_KEY) || "null"); } catch (e) {}
const ACC = () => !!(COURSE && COURSE.accounts && (COURSE.accounts.enabled || PREVIEW));   /* the author tries it in preview first */
const signedIn = () => !!(session && session.token);
const needAccount = n => ACC() && !signedIn() && n !== 1;
function setSession(s){ session = s; s ? lsSet(SESSION_KEY, JSON.stringify(s)) : (() => { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} })(); }
let pushTimer = 0;
function accountPushSoon(){
  if (!signedIn()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => enqueue("/api/me/progress", {token: session.token, device: platform(), progress}), 1500);
}
async function api(path, body){
  const r = await fetch(path, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (r.status === 401 && body.token) { setSession(null); }
  if (!r.ok) throw Object.assign(new Error(j.error || "error"), {status: r.status, code: j.error});
  return j;
}
/* on start-up: bring in what the account has (another phone may have done more) */
async function accountPull(){
  if (!signedIn() || !navigator.onLine) return;
  try {
    const j = await api("/api/me/progress", {token: session.token, device: platform(), progress});
    progress = j.progress || progress; setSession({...session, user: j.user});
    try { localStorage.setItem(KEY, JSON.stringify(progress)); } catch (e) {}
  } catch (e) {}
}
function signedInAs(j){
  setSession({token: j.token, user: j.user});
  progress = j.progress || progress;
  try { localStorage.setItem(KEY, JSON.stringify(progress)); } catch (e) {}
}
function signInNav(next){ navPush({v: "signin", n: next || 0}); viewSignIn(next || 0); }
function viewSignIn(next){
  stopAll(); clearBar(); clearTabs();
  const g = COURSE.accounts && COURSE.accounts.google;
  app.innerHTML = `<div class="home fb-view signin">
    <button class="back-link" id="sBack">${I.back} Back</button>
    <span class="mono kicker">${next > 1 ? "Free account" : "Your account"}</span>
    <h2 class="prompt" style="font-size:34px">${next > 1 ? "Keep going with a free account" : "Sign in"}</h2>
    <p class="sub" style="margin-top:-8px">${next > 1 ? "The rest of Module 1 is free. Your account keeps your progress safe, also if you change phone." : "Your progress is saved in your account, on every phone you use."}</p>
    <p class="sub" style="margin:-6px 0 0">${next > 1 ? "El resto del Módulo 1 es gratis. Con la cuenta tu avance queda guardado, aunque cambies de celular." : "Tu avance queda guardado en tu cuenta."}</p>
    ${navigator.onLine ? "" : `<p class="note">You need a connection to sign in. Your lessons stay on this phone.</p>`}
    ${g ? `<div id="gBtn" class="g-btn"></div><div class="or"><span>or with your e-mail</span></div>` : ""}
    <section class="panel fb-form" id="sForm">
      <label class="fb-l" for="sMail">E-mail</label>
      <input class="field" id="sMail" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com" value="${esc((session && session.user && session.user.email) || "")}">
      <div id="sCodeBox" hidden>
        <label class="fb-l" for="sCode">Code</label>
        <input class="field code-field" id="sCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 numbers">
        <p class="sub" style="margin:6px 0 0" id="sSent"></p>
      </div>
      <p class="sub err" id="sErr" hidden></p>
    </section>
    <p class="note">We keep your e-mail and your progress, nothing else. You can delete your account in Profile. <a href="/privacy" target="_blank" rel="noopener">Privacy</a></p></div>`;
  setBar(`<button class="cta" id="go">Send me a code</button>`);
  $("#sBack").onclick = navBack;
  const mail = $("#sMail"), code = $("#sCode"), err = t => { const e = $("#sErr"); e.hidden = !t; e.textContent = t || ""; };
  let step = "mail";
  const done = () => {
    syncProgress(false);
    if (next > 0) { navReplace({v: "lesson", n: next}, "#l" + next); openLesson(next); }
    else navBack();
  };
  const go = async () => {
    err("");
    if (!navigator.onLine) { err("No connection. Try again when you have signal."); return; }
    const b = $("#go"); b.disabled = true;
    try {
      if (step === "mail") {
        const e = mail.value.trim();
        if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e)) { err("Check the e-mail address."); return; }
        await api("/api/auth/code", {email: e});
        step = "code"; $("#sCodeBox").hidden = false; mail.readOnly = true;
        $("#sSent").innerHTML = `We sent a code to <b>${esc(e)}</b>. Check also the spam folder. <button class="link-btn" id="sOther">Use another e-mail</button>`;
        $("#sOther").onclick = () => { step = "mail"; mail.readOnly = false; $("#sCodeBox").hidden = true; code.value = ""; b.textContent = "Send me a code"; mail.focus(); };
        b.textContent = "Sign in"; code.focus();
      } else {
        const j = await api("/api/auth/verify", {email: mail.value.trim(), code: code.value.trim(), id: deviceId(), device: platform(), progress});
        signedInAs(j); done();
      }
    } catch (e) {
      err(e.code === "wrong code" ? "That code is not right. Check it and try again."
        : e.code === "expired" ? "The code expired. Ask for a new one."
        : e.code === "too many" ? "Too many codes for this e-mail. Wait an hour and try again."
        : e.code === "bad email" ? "Check the e-mail address."
        : "Something went wrong. Try again in a moment.");
      if (e.code === "expired") { step = "mail"; mail.readOnly = false; $("#sCodeBox").hidden = true; b.textContent = "Send me a code"; }
    } finally { b.disabled = false; }
  };
  $("#go").onclick = go;
  mail.onkeydown = code.onkeydown = e => { if (e.key === "Enter") go(); };
  code.oninput = () => { if (code.value.replace(/\D/g, "").length === 6) go(); };
  if (g && navigator.onLine) loadGoogle().then(() => {
    const el = $("#gBtn"); if (!el || !window.google) return;
    google.accounts.id.initialize({client_id: g, callback: async r => {
      err("");
      try { signedInAs(await api("/api/auth/google", {credential: r.credential, id: deviceId(), device: platform(), progress})); done(); }
      catch (e) { err("Google sign-in didn't work. Try with your e-mail."); }
    }});
    google.accounts.id.renderButton(el, {theme: "outline", size: "large", text: "continue_with", shape: "pill", width: Math.min(360, el.clientWidth || 320)});
  }).catch(() => { const el = $("#gBtn"); if (el) el.remove(); });
  window.scrollTo(0, 0);
}
let gLoad = null;
function loadGoogle(){
  return gLoad || (gLoad = new Promise((ok, no) => {
    const sc = document.createElement("script"); sc.src = "https://accounts.google.com/gsi/client"; sc.async = true;
    sc.onload = ok; sc.onerror = () => { gLoad = null; no(); }; document.head.appendChild(sc);
  }));
}
function accountCardHTML(){
  if (!ACC()) return "";
  if (!signedIn()) return `<button class="pcard" id="accIn"><span class="pcard-ico">${I.user}</span><span><b>Sign in</b><small>Keep your progress safe in a free account</small></span>${I.chev}</button>`;
  const u = session.user || {}, sb = u.sub;
  const day = t => t ? new Date(t).toLocaleDateString("en-GB", {day: "numeric", month: "long", year: "numeric"}) : "";
  const cancelled = !!(sb && sb.cancelAt);
  const plan = !u.access ? "Module 1 is open. Modules 2–7 come with the full course."
    : !sb ? (u.accessUntil ? `Open until ${day(u.accessUntil)}` : "All modules open")
    : sb.status === "past_due" ? "The last payment didn't go through: update your card."
    : cancelled ? `Cancelled · open until ${day(sb.cancelAt)}`
    : `Renews on ${day(sb.ends)}`;
  const btns = [
    sb && sb.updateUrl ? `<a class="chip-btn" href="${esc(sb.updateUrl)}" target="_blank" rel="noopener">Update card</a>` : "",
    sb && !cancelled && sb.cancelUrl ? `<a class="chip-btn" href="${esc(sb.cancelUrl)}" target="_blank" rel="noopener">Cancel subscription</a>` : "",
    `<button class="chip-btn" id="accOut">Sign out</button>`].join("");
  return `<section class="plist">
    <div class="prow"><span class="pcard-ico">${I.user}</span><div class="pt"><b class="pmail">${esc(u.email || "")}</b><small>${u.google ? "Signed in with Google" : "Signed in with e-mail"}</small></div></div>
    <div class="prow"><span class="pcard-ico">${u.access ? I.check : I.lock}</span><div class="pt"><b>${u.access ? "Full course" : "Free plan"}</b><small>${plan}</small></div></div>
    <div class="prow prow-btns">${btns}</div>
  </section>
  ${u.access ? "" : `<button class="pcard pcard-buy" data-buy><span class="pcard-ico">${I.lock}</span><span><b>Unlock the full course</b><small>Modules 2–7, final test and certificate · ${priceLine()}</small></span>${I.chev}</button>`}`;
}
function wireAccount(){
  const i = $("#accIn"); if (i) i.onclick = () => signInNav(0);
  const o = $("#accOut");
  if (o) o.onclick = async () => {
    if (!confirm("Sign out? Your progress stays in your account. This phone starts empty until you sign in again.")) return;
    try { await api("/api/auth/logout", {token: session.token}); } catch (e) {}
    setSession(null); progress = {}; try { localStorage.setItem(KEY, "{}"); } catch (e) {}
    goHome();
  };
  const d = $("#accDel");
  if (d) d.onclick = async () => {
    if (!navigator.onLine) { alert("You need a connection to delete your account."); return; }
    if (!confirm("Delete your account? Your e-mail and your saved progress are erased from the server. This can't be undone.")) return;
    try { await api("/api/me/delete", {token: session.token}); } catch (e) { if (e.status !== 401) { alert("It didn't work. Try again later."); return; } }
    setSession(null); goHome();
  };
}

/* ---------- the full course (Paddle) ----------
   A one-time purchase, access for ever (since 16 Dec 2026; before it was a yearly subscription, still shown in Profile
   for the people who have one). Sold by Paddle (merchant of record). The app opens Paddle's checkout with the account
   e-mail in custom_data; Paddle tells the server (/api/paddle), the account gets the access, and the app reloads to open
   Modules 2–7. Settings in course.json → "paddle": {"env", "token", "price", "usd"}. */
const PAD = () => COURSE && COURSE.paddle;
const USD = () => (PAD() && PAD().usd) || 39;
const priceLine = () => `US$ ${USD()} once, yours for ever`;
const SALE = () => ACC() && !!(PAD() && PAD().token && PAD().price);
const hasFull = () => !!(session && session.user && session.user.access);
function buyRow(m){
  return `<li class="lrow test ready buy"><button class="lrow-btn" data-buy>
      <span class="lrow-num">${I.lock}</span>
      <span class="lrow-body"><span class="lrow-title">Unlock the full course</span><span class="lrow-meta">Modules 2–7, final test and certificate · ${priceLine()}</span></span>
      <span class="lrow-end">${I.chev}</span></button></li>`;
}
function buyNav(){
  if (!signedIn()) { signInNav(0); return; }
  navPush({v: "buy"}); viewBuy();
}
let paddleLoad = null;
function loadPaddle(){
  return paddleLoad || (paddleLoad = new Promise((ok, no) => {
    const sc = document.createElement("script"); sc.src = "https://cdn.paddle.com/paddle/v2/paddle.js"; sc.async = true;
    sc.onload = () => {
      const p = PAD();
      if (p.env === "sandbox") Paddle.Environment.set("sandbox");
      Paddle.Initialize({token: p.token, eventCallback: ev => { if (ev && ev.name === "checkout.completed") afterPayment(); }});
      ok();
    };
    sc.onerror = () => { paddleLoad = null; no(); };
    document.head.appendChild(sc);
  }));
}
function viewBuy(){
  stopAll(); clearBar(); clearTabs();
  if (hasFull()) { goHome(); return; }
  app.innerHTML = `<div class="home fb-view buyview">
    <button class="back-link" id="bBack">${I.back} Back</button>
    <span class="mono kicker">Full course</span>
    <h2 class="prompt" style="font-size:34px">Unlock Modules 2 to 7</h2>
    <p class="sub" style="margin-top:-8px">El curso completo: ${COURSE.modules.filter(m => m.paid).reduce((n, m) => n + m.lessons.length, 0) || "todas las"} lecciones más, los tests, el examen final y el certificado.</p>
    <section class="panel">
      <p class="price-big">US$ ${USD()} <span class="sub">one payment · pago único</span></p>
      <ul class="buy-list">
        <li>Modules 2–7: watch, cargo, port State control, emergencies, radio, the pilot</li>
        <li>Module tests, final test and a certificate anybody can check</li>
        <li>Works without signal, saved in your account</li>
        <li>Pay once, yours for ever. No subscription · Pagás una vez y es tuyo para siempre, sin suscripción</li>
      </ul>
    </section>
    ${PESOS() ? `<button class="pcard pesos-card" id="bPesos"><span class="pcard-ico">$</span><span><b>¿Estás en Argentina? Pagá en pesos</b><small>${(session.user || {}).pesosPending ? "Tu transferencia está por confirmarse" : `Transferencia por Mercado Pago · $ ${ars(PESOS().price)} · cadetes y pilotines $ ${ars(cadetARS())} con código`}</small></span>${I.chev}</button>` : ""}
    <label class="consent"><input type="checkbox" id="bOk"><span>I want the access to start now, and I understand that because of this I lose my right of withdrawal and the payment is not refundable. ·
      <i>Quiero que el acceso empiece ahora y entiendo que por eso pierdo el derecho de desistimiento y no hay reembolso.</i></span></label>
    <p class="note">Payment by Paddle, our reseller. <a href="/terms" target="_blank" rel="noopener">Terms</a> · <a href="/refunds" target="_blank" rel="noopener">Refunds</a> · <a href="/privacy" target="_blank" rel="noopener">Privacy</a> · <a href="/impressum" target="_blank" rel="noopener">Impressum</a></p>
    <p class="sub err" id="bErr" hidden></p>
</div>`;
  setBar(`<button class="cta" id="go" disabled>Continue to payment</button>`);
  if ($("#bPesos")) $("#bPesos").onclick = () => { navPush({v: "pesos"}); viewPesos(); };
  $("#bBack").onclick = navBack;
  $("#bOk").onchange = () => { $("#go").disabled = !$("#bOk").checked; };
  $("#go").onclick = async () => {
    const err = $("#bErr"); err.hidden = true;
    if (!navigator.onLine) { err.textContent = "You need a connection to pay."; err.hidden = false; return; }
    $("#go").disabled = true;
    try {
      await loadPaddle();
      const u = session.user || {};
      Paddle.Checkout.open({items: [{priceId: PAD().price, quantity: 1}], customer: {email: u.email},
        customData: {account: u.email, consent: "immediate-access-waiver", device: platform()},
        settings: {displayMode: "overlay", locale: "es", theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light", allowLogout: false}});
    } catch (e) { err.textContent = "The payment page didn't open. Try again in a moment."; err.hidden = false; }
    $("#go").disabled = !$("#bOk").checked;
  };
  window.scrollTo(0, 0);
}
/* ---------- pay in pesos: transfer to the Mercado Pago alias, then the author confirms it in /admin ---------- */
const PESOS = () => COURSE.pesos || null;
const cadetARS = () => { const P = PESOS() || {}; return P.cadet ? +P.cadet : Math.round(P.price * (100 - (P.discount || 0)) / 100); };
const ars = n => Number(n).toLocaleString("es-AR");
function viewPesos(){
  stopAll(); clearBar(); clearTabs();
  if (hasFull()) { goHome(); return; }
  const P = PESOS(); if (!P) { navBack(); return; }
  let amount = P.price, code = "";
  if ((session.user || {}).pesosPending) {
    app.innerHTML = `<div class="home fb-view"><button class="back-link" id="pBack">${I.back} Volver</button><span class="mono kicker">Pago en pesos</span>
      <h2 class="prompt">Tu transferencia está por confirmarse</h2>
      <p>Cuando confirmemos que llegó, el curso completo se abre solo en tu cuenta. Normalmente tarda menos de 24 horas.</p>
      <p class="note">¿Pasó más de un día? Escribinos a <a href="mailto:info@chartroomlab.com">info@chartroomlab.com</a> con el mail de tu cuenta.</p></div>`;
    $("#pBack").onclick = navBack; return;
  }
  app.innerHTML = `<div class="home fb-view buyview pesos">
    <button class="back-link" id="pBack">${I.back} Volver</button>
    <span class="mono kicker">Pago en pesos · solo desde Argentina</span>
    <h2 class="prompt" style="font-size:30px">Transferencia por Mercado Pago</h2>
    <p class="sub" style="margin-top:-8px">El curso completo para siempre: Módulos 2 a 7, tests, examen final y certificado. Pagás una sola vez.</p>
    <section class="panel">
      <label class="lbl" for="pCode">¿Sos cadete o pilotín? Poné tu código y pagás $ ${ars(cadetARS())}</label>
      <div class="code-row"><input class="field" id="pCode" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="CADETE-XXXX"><button class="chip-btn" id="pApply">Aplicar</button></div>
      <p class="sub" id="pCodeMsg" aria-live="polite"></p>
      <p class="note">Si no tenés código, pedilo por mensaje directo en Instagram: <b>@englishonboard.es</b></p>
    </section>
    <section class="panel">
      <span class="mono kicker">1 · Transferí</span>
      <p class="price-big" id="pAmount">$ ${ars(amount)}</p>
      <div class="alias-row"><span>Alias</span><b id="pAlias">${esc(P.alias)}</b><button class="chip-btn" id="pCopy">Copiar</button></div>
      <p class="note">Desde Mercado Pago o desde cualquier banco de Argentina. Transferí el monto exacto.</p>
    </section>
    <section class="panel">
      <span class="mono kicker">2 · Avisanos</span>
      <label class="lbl" for="pPayer">Nombre del titular de la cuenta desde la que transferiste</label>
      <input class="field" id="pPayer" autocomplete="name" maxlength="80" placeholder="Ej.: Juan Pérez">
      <label class="lbl" for="pOp">Número de operación (opcional)</label>
      <input class="field" id="pOp" inputmode="numeric" autocomplete="off" maxlength="40">
    </section>
    <label class="consent"><input type="checkbox" id="pOk"><span>Quiero que el acceso empiece apenas se confirme la transferencia y entiendo que por eso no hay reembolso. El acceso es para siempre.</span></label>
    <p class="sub err" id="pErr" hidden></p></div>`;
  setBar(`<button class="cta" id="go" disabled>Ya transferí</button>`);
  const ready = () => { $("#go").disabled = !($("#pOk").checked && $("#pPayer").value.trim()); };
  $("#pOk").onchange = ready; $("#pPayer").oninput = ready;
  $("#pBack").onclick = navBack;
  $("#pCopy").onclick = () => { try { navigator.clipboard.writeText(P.alias); $("#pCopy").textContent = "Copiado"; } catch (e) {} };
  $("#pApply").onclick = async () => {
    const msg = $("#pCodeMsg"), v = $("#pCode").value.trim();
    if (!v) return;
    $("#pApply").disabled = true; msg.textContent = "…";
    try {
      const j = await api("/api/pesos/code", {token: session.token, code: v});
      code = j.code; amount = j.amount;
      $("#pAmount").innerHTML = `$ ${ars(amount)} <span class="sub" style="text-decoration:line-through">$ ${ars(P.price)}</span>`;
      msg.textContent = "Código aplicado: precio para cadetes y pilotines."; msg.className = "sub ok";
    } catch (e) {
      code = ""; amount = P.price; $("#pAmount").textContent = `$ ${ars(amount)}`; msg.className = "sub err";
      msg.textContent = e.code === "used" ? "Ese código ya se usó." : e.code === "unknown" ? "Ese código no existe. Revisalo." : "No se pudo comprobar. Probá de nuevo.";
    }
    $("#pApply").disabled = false;
  };
  $("#go").onclick = async () => {
    const err = $("#pErr"); err.hidden = true;
    if (!navigator.onLine) { err.textContent = "Necesitás conexión para avisarnos."; err.hidden = false; return; }
    $("#go").disabled = true;
    try {
      await api("/api/pesos/claim", {token: session.token, code, payer: $("#pPayer").value, op: $("#pOp").value});
      setSession({...session, user: {...session.user, pesosPending: true}});
      clearBar();
      app.innerHTML = `<div class="home fb-view"><span class="mono kicker">Pago en pesos</span><h2 class="prompt">¡Gracias!</h2>
        <p>Recibimos tu aviso. Cuando confirmemos la transferencia, el curso completo se abre solo en tu cuenta (normalmente en menos de 24 horas).</p>
        <button class="cta" id="pHome">Volver al curso</button></div>`;
      $("#pHome").onclick = goHome;
    } catch (e) {
      err.textContent = e.code === "used" ? "Ese código ya se usó. Sacalo o pedí otro." : e.code === "signed out" ? "Tu sesión se cerró. Entrá de nuevo." : "No se pudo enviar. Probá de nuevo en un momento.";
      err.hidden = false; ready();
    }
  };
  window.scrollTo(0, 0);
}
/* Paddle tells our server a few seconds after the payment: wait for it, then reload with Modules 2–7 open */
async function afterPayment(){
  try { Paddle.Checkout.close(); } catch (e) {}
  app.innerHTML = `<div class="home"><span class="mono kicker">Payment received</span><h2 class="prompt">Thank you! Opening the full course…</h2><p class="sub">Gracias. Esto tarda unos segundos.</p></div>`;
  clearBar();
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 2000));
    try {
      const j = await api("/api/me", {token: session.token});
      setSession({...session, user: j.user});
      if (j.user.access) { navReplace({v: "home"}); location.reload(); return; }
    } catch (e) {}
  }
  app.innerHTML = `<div class="home"><h2 class="prompt">Your payment is being confirmed</h2><p>It can take a few minutes. Close the app and open it again. If Modules 2–7 are still locked in an hour, write to info@chartroomlab.com.</p><button class="cta" id="home">Back</button></div>`;
  $("#home").onclick = goHome;
}
function subCardHTML(){ return ""; }   /* merged into accountCardHTML */

/* ---------- install on the phone ---------- */
let installEvt = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; $$(".install-card").forEach(c => c.outerHTML = installCardHTML(c.dataset.where)); wireInstall(); });
window.addEventListener("appinstalled", () => { installEvt = null; $$(".install-card").forEach(c => c.remove()); syncProgress(false); });
function installCardHTML(where){
  if (isStandalone()) return "";
  if (where === "welcome") {
    const h = `<div class="ic-head"><span class="ic-ico">${I.phone}</span><div><b>Instalá la app</b><small>Abrila desde la pantalla de inicio y usala sin señal.</small></div></div>`;
    if (isIOS) return `<div class="panel install-card" data-where="${where}">${h}
    <ol class="ic-steps"><li>Tocá <b>Compartir</b> ${I.share} abajo en Safari.</li><li>Elegí <b>Agregar a inicio</b> ${I.plusbox}.</li><li>Tocá <b>Agregar</b>.</li></ol></div>`;
    if (installEvt) return `<div class="panel install-card" data-where="${where}">${h}<button class="cta ic-go">Instalar</button></div>`;
    return `<div class="panel install-card" data-where="${where}">${h}
    <ol class="ic-steps"><li>Abrí el menú del navegador <b>⋮</b>.</li><li>Elegí <b>Instalar app</b> o <b>Agregar a la pantalla principal</b>.</li></ol></div>`;
  }
  const head = `<div class="ic-head"><span class="ic-ico">${I.phone}</span><div><b>Install the app</b><small>Open it from your home screen, and use it without signal.</small></div></div>`;
  if (isIOS) return `<div class="panel install-card" data-where="${where}">${head}
    <ol class="ic-steps"><li>Tap <b>Share</b> ${I.share} at the bottom of Safari.</li><li>Choose <b>Add to Home Screen</b> ${I.plusbox}.</li><li>Tap <b>Add</b>.</li></ol></div>`;
  if (installEvt) return `<div class="panel install-card" data-where="${where}">${head}<button class="cta ic-go">Install</button></div>`;
  return `<div class="panel install-card" data-where="${where}">${head}
    <ol class="ic-steps"><li>Open the browser menu <b>⋮</b>.</li><li>Choose <b>Install app</b> or <b>Add to Home screen</b>.</li></ol></div>`;
}
function wireInstall(){
  $$(".ic-go").forEach(b => b.onclick = async () => {
    if (!installEvt) return;
    installEvt.prompt();
    try { const r = await installEvt.userChoice; if (r && r.outcome === "accepted") { $$(".install-card").forEach(c => c.remove()); } } catch (e) {}
    installEvt = null;
  });
}

/* ---------- feedback ---------- */
function sendFeedback(f){
  enqueue("/api/feedback", {id: (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36)), device: platform(), version: APP_VERSION, ...f});
}
function starsHTML(){ return `<div class="stars" role="radiogroup" aria-label="Rating">${[1,2,3,4,5].map(n => `<button class="star" data-v="${n}" role="radio" aria-checked="false" aria-label="${n} of 5">${I.star}</button>`).join("")}</div>`; }
function wireStars(root, onChange){
  let v = 0; const bs = root.querySelectorAll(".star");
  bs.forEach(b => b.onclick = () => { v = +b.dataset.v; bs.forEach(x => { const on = +x.dataset.v <= v; x.classList.toggle("on", on); x.setAttribute("aria-checked", String(+x.dataset.v === v)); }); onChange && onChange(v); });
  return () => v;
}


/* =========================================================
   OFFLINE — download the open lessons' recorded voices and pictures
   into the same cache the service worker uses, so they play without signal.
   ========================================================= */
const MEDIA_CACHE = "eob-media-v3";   /* same name as MEDIA in sw.js */
function lessonMediaFiles(Ln){
  const dir = "l" + pad(Ln.n), files = new Set();
  JSON.stringify(Ln).replace(/"(img\/[^"]+\.(?:jpe?g|png|webp|svg))"/g, (_, f) => files.add(f));
  Object.entries(Ln.audio || {}).forEach(([id, c]) => {
    if (c.voice === "model" && !Ln.modelAudio) return;   /* model voice not recorded yet for this lesson */
    const parts = String(c.text).split("|");
    parts.forEach((p, i) => files.add(`audio/${dir}/${parts.length > 1 ? `${id}-${"ab"[i]}` : id}.mp3`));
  });
  return [...files];
}
let offlineState = {done: 0, total: 0, lessons: [], running: false};
async function saveForOffline(){
  if (offlineState.running || !("caches" in window) || !navigator.onLine) return;
  offlineState.running = true;
  try {
    const cache = await caches.open(MEDIA_CACHE);
    const ready = COURSE.modules.flatMap(m => m.lessons).filter(l => l.ready);
    const jobs = [];
    for (const l of ready) {
      let Ln;
      const jf = `lessons/lesson-${pad(l.n)}.json`;
      try {
        const r = await fetch(jf, {cache: "no-cache"});
        if (!r.ok) continue;
        await cache.put(new URL(jf, location.href).href, r.clone());   /* the lesson text, for opening it without signal */
        Ln = LESSON_CACHE[l.n] = await r.json();
      } catch (e) { continue; }
      /* "mediaRev" in a lesson goes up when its recordings or pictures are replaced:
         throw away this phone's old copies so the new ones are downloaded and played */
      const revKey = "eob-mediarev-" + l.n, rev = String(Ln.mediaRev || 1);
      if (lsGet(revKey) !== rev) {
        await Promise.all(lessonMediaFiles(Ln).map(f => cache.delete(new URL(f, location.href).href)));
        lsSet(revKey, rev);
      }
      lessonMediaFiles(Ln).forEach(f => jobs.push(f));
    }
    if (COURSE.modules.some(m => m.hero)) COURSE.modules.forEach(m => { if (m.hero) jobs.push(m.hero); });
    offlineState.total = jobs.length; offlineState.done = 0;
    const abs = f => new URL(f, location.href).href;
    let i = 0;
    const worker = async () => {
      while (i < jobs.length) {
        const f = jobs[i++];
        try {
          if (!(await cache.match(abs(f)))) {
            const r = await fetch(f);
            if (r.ok && r.status === 200) await cache.put(abs(f), r);
          }
        } catch (e) {}
        offlineState.done++;
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    offlineState.lessons = ready.map(l => l.n);
  } finally { offlineState.running = false; }
}
async function offlineSummary(){
  if (!("caches" in window)) return null;
  try {
    const cache = await caches.open(MEDIA_CACHE), keys = await cache.keys();
    const audio = keys.filter(k => /\/audio\//.test(k.url)).length;
    return {audio};
  } catch (e) { return null; }
}

/* =========================================================
   ICONS
   ========================================================= */
const I = {
  phone:'<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/></svg>',
  share:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="vertical-align:-3px"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5v10h14V11h-1"/></svg>',
  plusbox:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="vertical-align:-3px"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/></svg>',
  star:'<svg width="30" height="30" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6-4.5-4.2 6.1-.8z"/></svg>',
  msg:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/></svg>',
  down:'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  t_home:'<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 10.5L12 4l8 6.5V20h-5v-6h-6v6H4z"/></svg>',
  t_lessons:'<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zM12 6.5v13"/></svg>',
  t_practice:'<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/></svg>',
  t_logbook:'<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M13 4H5v16h14v-8"/><path d="M17.5 3.5l3 3L12 15l-4 1 1-4z"/></svg>',
  t_profile:'<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/></svg>',
  chev:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>',
  user:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
  lock:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  flag:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
  play:'<svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
  stop:'<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  spk:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
  slow:'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  x:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  back:'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  mic:'<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  ear:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/></svg>',
  tag:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5" fill="currentColor"/></svg>',
  chat:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  doc:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 3h9l4 4v14H6z"/><path d="M9 11h7M9 15h7"/></svg>',
  check:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  wheel:'<svg viewBox="15 15 70 70" width="22" height="22" aria-hidden="true"><circle cx="50" cy="50" r="22" fill="none" stroke="currentColor" stroke-width="5.6"/><line x1="50.00" y1="42.52" x2="50.00" y2="28.00" stroke="currentColor" stroke-width="3.81" stroke-linecap="round"/><line x1="50.00" y1="25.80" x2="50.00" y2="18.10" stroke="currentColor" stroke-width="7.28" stroke-linecap="round"/><line x1="55.29" y1="44.71" x2="65.56" y2="34.44" stroke="currentColor" stroke-width="3.81" stroke-linecap="round"/><line x1="67.11" y1="32.89" x2="72.56" y2="27.44" stroke="currentColor" stroke-width="7.28" stroke-linecap="round"/><line x1="57.48" y1="50.00" x2="72.00" y2="50.00" stroke="currentColor" stroke-width="3.81" stroke-linecap="round"/><line x1="74.20" y1="50.00" x2="81.90" y2="50.00" stroke="currentColor" stroke-width="7.28" stroke-linecap="round"/><line x1="55.29" y1="55.29" x2="65.56" y2="65.56" stroke="currentColor" stroke-width="3.81" stroke-linecap="round"/><line x1="67.11" y1="67.11" x2="72.56" y2="72.56" stroke="currentColor" stroke-width="7.28" stroke-linecap="round"/><line x1="50.00" y1="57.48" x2="50.00" y2="72.00" stroke="currentColor" stroke-width="3.81" stroke-linecap="round"/><line x1="50.00" y1="74.20" x2="50.00" y2="81.90" stroke="currentColor" stroke-width="7.28" stroke-linecap="round"/><line x1="44.71" y1="55.29" x2="34.44" y2="65.56" stroke="currentColor" stroke-width="3.81" stroke-linecap="round"/><line x1="32.89" y1="67.11" x2="27.44" y2="72.56" stroke="currentColor" stroke-width="7.28" stroke-linecap="round"/><line x1="42.52" y1="50.00" x2="28.00" y2="50.00" stroke="currentColor" stroke-width="3.81" stroke-linecap="round"/><line x1="25.80" y1="50.00" x2="18.10" y2="50.00" stroke="currentColor" stroke-width="7.28" stroke-linecap="round"/><line x1="44.71" y1="44.71" x2="34.44" y2="34.44" stroke="currentColor" stroke-width="3.81" stroke-linecap="round"/><line x1="32.89" y1="32.89" x2="27.44" y2="27.44" stroke="currentColor" stroke-width="7.28" stroke-linecap="round"/><circle cx="50" cy="50" r="5.06" fill="none" stroke="#FF6B35" stroke-width="4.84"/></svg>',
  gear:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>'
};
const SKILL_ICON = {Listening:"ear", Vocabulary:"tag", Phrases:"chat", Reading:"doc", Speaking:"mic", Review:"check"};

/* =========================================================
   CHECK BAR
   ========================================================= */
const app = $("#app");
function setBar(html, cls){
  let b = $("#checkbar");
  if (!b) { b = document.createElement("div"); b.id = "checkbar"; document.body.appendChild(b); }
  b.className = "checkbar" + (cls ? " " + cls : "");
  b.innerHTML = `<div class="checkbar-in">${html}</div>`;
  return b;
}
function clearBar(){ const b = $("#checkbar"); if (b) b.remove(); const t = $("#tabbar"); if (t) t.remove(); document.documentElement.classList.remove("dark-page"); }

/* =========================================================
   NAVIGATION — every screen is a step in the phone's history,
   so the phone's back button goes back one screen, like any app.
   Depth 0 is Home (or the welcome screen); back from there leaves the app.
   ========================================================= */
const PATH = () => location.pathname + location.search;
const navState = () => history.state || {v: "home", d: 0};
function navPush(st, hash){ history.pushState({...st, d: (navState().d || 0) + 1}, "", hash ? PATH() + hash : PATH()); }
function navReplace(st, hash){ history.replaceState({...st, d: navState().d || 0}, "", hash ? PATH() + hash : PATH()); }
function navBack(){ if ((navState().d || 0) > 0) history.back(); else goHome(); }
let afterRoot = null;
function goHome(then){
  const d = navState().d || 0;
  if (d > 0) { afterRoot = then || null; history.go(-d); return; }
  navReplace({v: "home"}); viewHome(); if (then) then();
}
function tabNav(k){
  if (k === "home") { goHome(); return; }
  const fn = TAB_VIEWS[k];
  if ((navState().d || 0) === 0) navPush({v: k}); else navReplace({v: k});
  fn();
}
function openLessonNav(n){
  if (needAccount(n)) { signInNav(n); return; }
  navPush({v: "lesson", n}, "#l" + n); openLesson(n);
}
function drillNav(kind, mod){
  if ((kind === "test" || kind === "final") && needAccount(0)) { signInNav(0); return; }
  navPush({v: "drill"}); startDrill(kind, mod);
}
function reviewNav(){ navPush({v: "review"}); startReview(); }
window.addEventListener("popstate", e => {
  const st = e.state || {v: "home", d: 0};
  if ((st.d || 0) === 0 && afterRoot) { const f = afterRoot; afterRoot = null; showState(st); f(); return; }
  showState(st);
});
function showState(st){
  stopAll(); clearBar();
  if (st.v === "lesson") { openLesson(st.n); return; }
  if (st.v === "session") { navReplace({v: "lesson", n: st.n}, "#l" + st.n); openLesson(st.n); return; }  /* a session can't be resumed halfway */
  if (st.v === "done") { loadLesson(st.n).then(viewLessonDone, () => openLesson(st.n)); return; }
  if (st.v === "feedback") { viewFeedback(); return; }
  if (st.v === "vocab") { viewVocab(st.m); return; }
  if (st.v === "welcome") { viewWelcome(); return; }
  if (st.v === "cert") { viewCert(); return; }
  if (st.v === "buy") { viewBuy(); return; }
  if (st.v === "pesos") { viewPesos(); return; }
  if (st.v === "signin") { if (signedIn()) { goHome(); return; } viewSignIn(st.n || 0); return; }
  if (st.v === "certform") { viewCertForm(); return; }
  if (TAB_VIEWS[st.v]) { TAB_VIEWS[st.v](); return; }
  /* drills and reviews can't be resumed: land on the screen below */
  if ((st.d || 0) > 0) history.back(); else { navReplace({v: "home"}); viewHome(); }
}

/* =========================================================
   FINAL TEST · CERTIFICATE
   One certificate for the whole course. Its code is registered on the server, so anybody can check it at
   /verify. The name is asked once, when the certificate is made; it is the only name the app ever sends.
   ========================================================= */
const CERT_URL = "https://english.chartroomlab.com/verify";
function finishFinal(pct){
  const t = testsState(), prev = t.final, pass = pct >= TEST_PASS;
  t.final = {best: Math.max(pct, prev ? prev.best : 0), passed: pass || !!(prev && prev.passed), last: pct};
  saveProgress(); syncProgress(false);
  const oral = S.oralN ? `<p class="sub" style="margin:0">Speaking (not graded): ${S.oralOk} of ${S.oralN} clear.</p>` : "";
  $("#stage").innerHTML = `<div class="result"><span class="mono kicker">Final test · English on Board</span>
    <div class="score ${pass ? "" : "low"}">${pct}%</div>
    <h2 class="prompt">${pass ? "Passed. Well done, officer." : "Not yet."}</h2>
    <p style="margin:0">${S.firstRight} of ${S.graded} right. ${pass ? (progress.cert ? "Your certificate is in your profile." : "Now you can get your certificate.") : `You need ${TEST_PASS}% to pass. Every try has new questions.`}</p>
    ${oral}${S.missed ? `<p class="sub" style="margin:0">The questions you missed are in your review.</p>` : ""}</div>`;
  if (pass) {
    setBar(`<button class="cta" id="go">${progress.cert ? "See your certificate" : "Get your certificate"}</button>`, "ok");
    $("#go").onclick = () => openCertNav(true);
  } else {
    setBar(`<div class="self"><button class="opt" id="home2">Back</button><button class="cta" id="go" style="flex:1">Try again</button></div>`, "bad");
    $("#go").onclick = () => startDrill("final"); $("#home2").onclick = navBack;
  }
}
/* after the speaking part Android may still be in "call" audio: a reload clears it */
function openCertNav(replace){
  const st = {v: progress.cert ? "cert" : "certform"};
  if (replace) navReplace(st); else navPush(st);
  if (audioDirty) { location.reload(); return; }
  showState(navState());
}
function certCode(){
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", r = new Uint8Array(8);
  (crypto.getRandomValues ? crypto.getRandomValues(r) : r.forEach((_, i) => r[i] = Math.random() * 256));
  const c = Array.from(r, x => A[x % A.length]).join("");
  return `EOB-${c.slice(0, 4)}-${c.slice(4)}`;
}
function viewCertForm(){
  stopAll(); clearBar(); clearTabs();
  const t = testsState().final;
  if (!t || !t.passed) { goHome(); return; }
  app.innerHTML = `<div class="home fb-view">
    <button class="back-link" id="cBack">${I.back} Back</button>
    <span class="mono kicker">Final test passed · ${t.best}%</span>
    <h2 class="prompt" style="font-size:34px">Your certificate</h2>
    <p class="sub" style="margin-top:-10px">Write your name as it should appear. It can't be changed later.</p>
    <section class="panel fb-form">
      <label class="fb-l" for="cN">Full name</label>
      <input class="field" id="cN" maxlength="60" autocomplete="name" placeholder="e.g. Diego Martínez">
      <p class="sub" style="margin:0">Your name, the date and your result are saved with a code, so a company can check the certificate at english.chartroomlab.com/verify. Nothing else is sent.</p>
    </section></div>`;
  setBar(`<button class="cta" id="go" disabled>Make my certificate</button>`);
  const nm = $("#cN"), ok = () => nm.value.trim().replace(/\s+/g, " ").length >= 3;
  nm.oninput = () => { $("#go").disabled = !ok(); };
  $("#cBack").onclick = navBack;
  $("#go").onclick = () => {
    if (!ok()) return;
    const d = new Date(), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    progress.cert = {name: nm.value.trim().replace(/\s+/g, " "), code: certCode(), date, pct: testsState().final.best};
    saveProgress();
    enqueue("/api/cert", {...progress.cert, id: deviceId()});
    navReplace({v: "cert"}); viewCert();
  };
  window.scrollTo(0, 0);
}
function viewCert(){
  stopAll(); clearBar(); clearTabs();
  const c = progress.cert;
  if (!c) { goHome(); return; }
  const when = new Date(c.date + "T12:00:00").toLocaleDateString("en-GB", {day: "numeric", month: "long", year: "numeric"});
  const link = `${CERT_URL}?c=${c.code}`;
  app.innerHTML = `<div class="home cert-view">
    <button class="back-link" id="cBack">${I.back} Back</button>
    <article class="cert" id="cert">
      ${certRose()}
      <div class="cert-frame">
        <div class="cert-brand"><span class="cert-ico">${I.wheel}</span>English on Board</div>
        <p class="cert-title">Certificate</p>
        <p class="cert-sub">of completion</p>
        <div class="cert-rule" aria-hidden="true"><i></i><b></b><i></i></div>
        <p class="cert-line">This is to certify that</p>
        <h1 class="cert-name">${esc(c.name)}</h1>
        <p class="cert-body">has completed <b>English on Board</b>, Maritime English for deck officers: ${allLessons().length} lessons in ${COURSE.modules.length} modules, from Houston to Marseille, and passed the final test with <b>${c.pct}%</b>.</p>
        <div class="cert-foot">
          <div class="cert-col"><span class="cert-sign"><img src="img/signature.png" alt="Signature of Bianca Tortore"></span><span class="cert-cap"><b class="cert-who">Bianca Tortore</b><br>Course author<br>Deck officer</span></div>
          ${certSeal()}
          <div class="cert-col"><span class="cert-date">${esc(when)}</span><span class="cert-cap">Date of issue</span></div>
        </div>
        <p class="cert-verify">Verify at english.chartroomlab.com/verify · <b>${esc(c.code)}</b></p>
      </div>
      <p class="cert-legal">English on Board is a language course. It is not approved by the IMO and is not an STCW certificate.</p>
    </article>
    <div class="cert-actions"><button class="cta" id="cPdf">Save as PDF</button><button class="chip-btn" id="cShare">Share the check link</button></div>
    <p class="note">To save it: tap Save as PDF, then choose "Save as PDF" as the printer.</p>
  </div>`;
  $("#cBack").onclick = navBack;
  $("#cPdf").onclick = () => window.print();
  $("#cShare").onclick = async () => {
    const text = `My English on Board certificate: ${link}`;
    try { if (navigator.share) { await navigator.share({title: "English on Board certificate", text, url: link}); return; } } catch (e) { return; }
    try { await navigator.clipboard.writeText(link); $("#cShare").textContent = "Link copied"; } catch (e) { prompt("Copy the link:", link); }
  };
  window.scrollTo(0, 0);
}
/* a faint compass rose behind the text, and the round seal of the course */
function certRose(){
  const pts = (r1, r2, n, rot = 0) => Array.from({length: n * 2}, (_, k) => {
    const a = (k * Math.PI / n) + rot, r = k % 2 ? r2 : r1; return `${(100 + r * Math.sin(a)).toFixed(1)},${(100 - r * Math.cos(a)).toFixed(1)}`; }).join(" ");
  return `<svg class="cert-rose" viewBox="0 0 200 200" aria-hidden="true">
    <circle cx="100" cy="100" r="92" fill="none" stroke="currentColor" stroke-width=".8"/><circle cx="100" cy="100" r="86" fill="none" stroke="currentColor" stroke-width=".4"/>
    ${Array.from({length: 72}, (_, k) => { const a = k * 5 * Math.PI / 180, r1 = k % 2 ? 88 : 86.5; return `<line x1="${(100 + r1 * Math.sin(a)).toFixed(1)}" y1="${(100 - r1 * Math.cos(a)).toFixed(1)}" x2="${(100 + 92 * Math.sin(a)).toFixed(1)}" y2="${(100 - 92 * Math.cos(a)).toFixed(1)}" stroke="currentColor" stroke-width=".5"/>`; }).join("")}
    <polygon points="${pts(60, 12, 4, Math.PI / 4)}" fill="none" stroke="currentColor" stroke-width=".7"/>
    <polygon points="${pts(80, 14, 4)}" fill="none" stroke="currentColor" stroke-width=".9"/>
    <circle cx="100" cy="100" r="5" fill="none" stroke="currentColor" stroke-width=".8"/></svg>`;
}
function certSeal(){
  return `<svg class="cert-seal" viewBox="0 0 120 120" aria-hidden="true">
    <defs><path id="sealArc" d="M60,60 m-41,0 a41,41 0 1,1 82,0 a41,41 0 1,1 -82,0"/></defs>
    <circle cx="60" cy="60" r="57" fill="#17324A"/><circle cx="60" cy="60" r="53" fill="none" stroke="#C8A25A" stroke-width="1.4"/>
    <circle cx="60" cy="60" r="31" fill="none" stroke="#C8A25A" stroke-width="1"/>
    <text font-family="IBM Plex Mono, ui-monospace, monospace" font-size="8" fill="#E9D9B2" font-weight="500"><textPath href="#sealArc" textLength="250" lengthAdjust="spacing">ENGLISH ON BOARD · MARITIME ENGLISH ·</textPath></text>
    <g transform="translate(25.7 25.7) scale(.686)" style="color:#FBF8F0">${I.wheel.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "")}</g></svg>`;
}
function finalRow(){
  const open = finalOpen(), t = testsState().final, c = progress.cert;
  const meta = !open ? `Finish all ${allLessons().length} lessons first` : c ? `Passed · ${t ? t.best : c.pct}% · certificate ready` : t ? `Best: ${t.best}%${t.passed ? " · passed" : ""}` : "40 questions · about 25 min · 80% to pass";
  return `<section class="module"><div class="module-head"><h3>Final test</h3><span class="mono">One certificate</span></div>
    <ol class="lrows"><li class="lrow test ${open ? "ready" : "locked"} ${t && t.passed ? "complete" : ""}">
    <button class="lrow-btn" ${open ? "data-final" : "disabled"}>
      <span class="lrow-num">${t && t.passed ? I.check : I.flag}</span>
      <span class="lrow-body"><span class="lrow-title">English on Board final test</span><span class="lrow-meta">${meta}</span></span>
      <span class="lrow-end">${open ? I.chev : I.lock}</span></button></li>
    ${c ? `<li class="lrow ready"><button class="lrow-btn" data-cert><span class="lrow-num">${I.check}</span><span class="lrow-body"><span class="lrow-title">Your certificate</span><span class="lrow-meta">${esc(c.code)}</span></span><span class="lrow-end">${I.chev}</span></button></li>` : ""}</ol></section>`;
}

/* =========================================================
   HOME · TABS (Home, Lessons, Practice, Logbook, Profile)
   ========================================================= */
const SESS_PER_LESSON = 6;
const allLessons = () => COURSE.modules.flatMap(m => m.lessons);
const isDone = l => { const p = progress["l" + l.n]; return !!p && p.done.length >= SESS_PER_LESSON; };
const doneCount = n => Math.min(SESS_PER_LESSON, ((progress["l" + n] || {}).done || []).length);
const started = l => l.ready && doneCount(l.n) > 0;
const moduleOf = n => COURSE.modules.find(m => m.lessons.some(l => l.n === n));
const moduleDone = m => m.lessons.every(l => l.ready && isDone(l));
function currentLesson(){ const all = allLessons(); return all.find(l => l.ready && !isDone(l)) || all.filter(l => l.ready).pop(); }
const thumb = n => `img/l${pad(n)}/hero.jpg`;
function testsState(){ return progress.tests && typeof progress.tests === "object" ? progress.tests : (progress.tests = {}); }

function setTabs(active){
  const tabs = [["home", "Home", viewHome], ["lessons", "Lessons", viewLessons], ["practice", "Practice", viewPractice], ["logbook", "Logbook", viewLogbook], ["profile", "Profile", viewProfile]];
  let t = $("#tabbar");
  if (!t) { t = document.createElement("nav"); t.id = "tabbar"; t.className = "tabbar"; t.setAttribute("aria-label", "Main"); document.body.appendChild(t); }
  t.innerHTML = `<div class="tabbar-in">${tabs.map(([k, label]) => `<button class="tab" data-tab="${k}" ${k === active ? 'aria-current="page"' : ""}>${I["t_" + k]}<span>${label}</span></button>`).join("")}</div>`;
  const onTab = TAB_VIEWS && document.querySelector(".tabview");
  tabs.forEach(([k]) => { t.querySelector(`[data-tab="${k}"]`).onclick = () => { if (k !== active || !onTab) tabNav(k); else window.scrollTo({top: 0, behavior: "smooth"}); }; });
}
function clearTabs(){ const t = $("#tabbar"); if (t) t.remove(); }
function tabView(active, html){
  stopAll(); clearBar();
  app.innerHTML = `<div class="tabview tab-${active}">${html}</div>`;
  setTabs(active);
  window.scrollTo(0, 0);
}

function lessonRow(l, cur){
  const d = isDone(l), dc = doneCount(l.n);
  const meta = !l.ready ? (l.paid ? "Full course" : "Coming soon") : d ? "Done" : `${dc} of ${SESS_PER_LESSON} sessions`;
  return `<li class="lrow ${l.ready ? "ready" : "locked"} ${cur ? "current" : ""} ${d ? "complete" : ""}">
    <button class="lrow-btn" ${l.ready ? `data-n="${l.n}"` : "disabled"}>
      <span class="lrow-num">${d ? I.check : l.n}</span>
      <span class="lrow-thumb"><img src="img/l${pad(l.n)}/thumb.jpg" alt="" loading="lazy" onerror="this.remove()"><i>${l.n}</i></span>
      <span class="lrow-body"><span class="lrow-title">${esc(l.title)}</span><span class="lrow-meta">${meta}</span>
        ${l.ready ? `<span class="lbar"><i style="width:${Math.round(dc / SESS_PER_LESSON * 100)}%"></i></span>` : ""}</span>
      <span class="lrow-end">${l.ready ? I.chev : I.lock}</span></button></li>`;
}
function moduleTestRow(m){
  const open = moduleDone(m) || (PREVIEW && m.lessons.some(l => l.ready)), t = testsState()["m" + m.n];   /* preview: the author can open every test */
  const meta = !open ? "Finish the lessons of this module first" : t ? `Best: ${t.best}%${t.passed ? " · passed" : ""}` : "15 questions · about 8 min";
  return `<li class="lrow test ${open ? "ready" : "locked"} ${t && t.passed ? "complete" : ""}">
    <button class="lrow-btn" ${open ? `data-test="${m.n}"` : "disabled"}>
      <span class="lrow-num">${t && t.passed ? I.check : I.flag}</span>
      <span class="lrow-body"><span class="lrow-title">Module ${m.n} test</span><span class="lrow-meta">${meta}</span></span>
      <span class="lrow-end">${open ? I.chev : I.lock}</span></button></li>`;
}
function moduleSection(m, cur){
  return `<section class="module">
    <div class="module-head"><h3>${m.n} · ${esc(m.title)}</h3><span class="mono">${esc(m.where || "")}</span></div>
    <ol class="lrows">${m.paid && SALE() && m === COURSE.modules.find(x => x.paid) ? buyRow(m) : ""}${m.lessons.map(l => lessonRow({...l, paid: m.paid}, cur && l.n === cur.n)).join("")}${m.lessons.some(l => l.ready) ? moduleTestRow(m) : ""}${PREVIEW && m.lessons.some(l => l.ready) ? vocabRow(m) : ""}</ol></section>`;
}
/* preview only: the author's list of every word and phrase in a module, to check and correct */
function vocabRow(m){
  return `<li class="lrow test ready"><button class="lrow-btn" data-vocab="${m.n}">
      <span class="lrow-num">${I.t_lessons}</span>
      <span class="lrow-body"><span class="lrow-title">Module ${m.n} vocabulary</span><span class="lrow-meta">Preview · every word and phrase</span></span>
      <span class="lrow-end">${I.chev}</span></button></li>`;
}
async function viewVocab(modN){
  stopAll(); clearBar(); clearTabs();
  const mod = COURSE.modules.find(m => m.n === modN);
  app.innerHTML = `<p class="loading">Loading the vocabulary…</p>`;
  const blocks = [];
  for (const l of mod.lessons.filter(l => l.ready)) {
    try { await loadLesson(l.n); } catch (e) { continue; }
    const Ln = L, rows = Object.values(Ln.words || {}).map(w => {
      const ex = Ln.audio[w.ex] || {};
      return `<li class="vrow"><button class="vplay" data-l="${Ln.n}" data-a="${w.audio}" aria-label="Play ${esc(w.en)}">${I.spk}</button>
        <div><b>${esc(w.en)}</b> <span class="vipa">${esc(w.ipa || "")}</span> · <span>${esc(w.es)}</span>
        ${ex.text ? `<div class="vex"><button class="vplay sm" data-l="${Ln.n}" data-a="${w.ex}" aria-label="Play example">${I.spk}</button> ${esc(ex.text)} <span class="sub">${esc(ex.es || "")}</span></div>` : ""}</div></li>`;
    }).join("");
    const phrases = Ln.sessions.flatMap(se => se.screens).filter(sc => sc.type === "tip" && sc.list).flatMap(sc => sc.list)
      .map(([en, es, a]) => `<li class="vrow"><button class="vplay" data-l="${Ln.n}" data-a="${a}" aria-label="Play">${I.spk}</button><div>${esc(en)} <span class="sub">${esc(es)}</span></div></li>`).join("");
    blocks.push(`<section class="module"><div class="module-head"><h3>${Ln.n} · ${esc(Ln.title)}</h3><span class="mono">lesson-${pad(Ln.n)}.json</span></div>
      <ol class="vlist">${rows}</ol><p class="mono kicker" style="margin:14px 0 6px">Phrases</p><ol class="vlist">${phrases}</ol></section>`);
  }
  app.innerHTML = `<div class="tabview vocabview"><button class="back" id="back">${I.back} Back</button>
    <h2 class="tab-title">Module ${mod.n} vocabulary</h2><p class="sub tab-sub">${esc(mod.title)} · preview only. Tap a speaker to hear it.</p>${blocks.join("")}</div>`;
  $("#back").onclick = navBack;
  $$(".vplay").forEach(b => b.onclick = async () => { await loadLesson(+b.dataset.l); playClip(b.dataset.a); });
  window.scrollTo(0, 0);
}
function wireRows(){
  $$("[data-n]").forEach(b => b.onclick = () => openLessonNav(+b.dataset.n));
  $$("[data-test]").forEach(b => b.onclick = () => drillNav("test", +b.dataset.test));
  $$("[data-final]").forEach(b => b.onclick = () => drillNav("final"));
  $$("[data-buy]").forEach(b => b.onclick = () => buyNav());
  $$("[data-cert]").forEach(b => b.onclick = () => openCertNav(false));
  $$("[data-vocab]").forEach(b => b.onclick = () => { navPush({v: "vocab", m: +b.dataset.vocab}); viewVocab(+b.dataset.vocab); });
}

/* the voyage chart: Diego's real passage, Houston → Marseille.
   Simplified coastlines in lon/lat, projected (equirectangular, standard parallel 35°N). */
const MAP = {lon0: -100, lon1: 10, lat0: 52, lat1: 18, W: 340};
MAP.sx = MAP.W / (MAP.lon1 - MAP.lon0); MAP.sy = MAP.sx / Math.cos(35 * Math.PI / 180); MAP.H = Math.round((MAP.lat0 - MAP.lat1) * MAP.sy);
const prj = ([lon, lat]) => [+((lon - MAP.lon0) * MAP.sx).toFixed(1), +((MAP.lat0 - lat) * MAP.sy).toFixed(1)];
const LAND = [
  /* North America */
  [[-100,52],[-56,52],[-53,47.5],[-59.5,46],[-66,45],[-70,42.2],[-74,40.5],[-76,37.2],[-75.5,35.2],[-78,33.8],[-81,31.5],[-80.6,28.5],[-80.1,26],[-80.6,25.2],[-81.8,26.5],[-82.7,28],[-84,30],[-86,30.4],[-89,30.2],[-89.4,29],[-91,29.5],[-94,29.6],[-95,29.3],[-97.2,27.8],[-97.4,25.9],[-97.7,22],[-97,20],[-96,19],[-94,18.3],[-91,18.6],[-90.5,21],[-87,21.5],[-87.5,19],[-88,18],[-100,18]],
  /* Cuba */
  [[-85,21.8],[-82,23.1],[-80,23.1],[-77,21.8],[-74.2,20.2],[-77.7,19.9],[-80,21.7],[-83,22]],
  /* Hispaniola */
  [[-74.4,19.8],[-71,19.9],[-68.4,18.6],[-71.4,17.9],[-74.4,18.4]],
  /* Great Britain (cut at the top) */
  [[-5.7,50],[-3,50.6],[1.3,51.2],[1.8,52],[-4.5,52],[-4.3,51.6]],
  /* Europe */
  [[4,52],[3,51.3],[1.5,50.6],[-1.5,49.7],[-4.7,48.4],[-1.5,46.5],[-1.5,43.4],[-8,43.7],[-9.3,43],[-8.8,41],[-9.5,38.7],[-8.9,37],[-6.3,36.8],[-5.6,36.05],[-4.4,36.7],[-2,36.8],[-0.5,38.3],[0.2,39.8],[0.9,41],[3.2,41.9],[3.1,43],[4.5,43.4],[5.4,43.3],[7,43.6],[8.8,44.3],[10,44],[10,52]],
  /* Africa */
  [[-5.9,35.8],[-6.8,34],[-9.6,30.4],[-13,27.7],[-16.5,22],[-17,20],[-17,18],[10,18],[10,37],[8,37],[3,36.8],[-1,35.3],[-5.3,35.9]]
];
const ROUTE = [[-95,29.1],[-94.4,28.6],[-92,27],[-89,25.6],[-85.5,24.4],[-82,24.2],[-80.6,24.9],[-79.9,26.1],[-79.4,27.6],[-76,30.5],[-68,33.5],[-58,35.3],[-45,36.2],[-30,36.6],[-18,36.5],[-10.5,36.2],[-7,35.9],[-5.6,35.95],[-3,36.3],[0.5,37.6],[3,39.8],[4.6,42],[5.3,43.1]];
/* where each module starts along the route (fraction of its length) */
const LEG = [0, .006, .02, .05, .25, .38, .9, 1];
const PORTS = [["Houston", [-95,29.1], "s"], ["Port Everglades", [-79.9,26.1], "e"], ["Gibraltar", [-5.6,35.95], "s"], ["Marseille", [5.3,43.1], "w"]];

function routeAt(f){
  const P = ROUTE.map(prj), L = [0];
  for (let i = 1; i < P.length; i++) L.push(L[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const target = Math.max(0, Math.min(1, f)) * L[L.length - 1];
  let i = 1; while (i < P.length - 1 && L[i] < target) i++;
  const t = (target - L[i - 1]) / ((L[i] - L[i - 1]) || 1);
  const pt = [P[i - 1][0] + (P[i][0] - P[i - 1][0]) * t, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * t];
  const ang = Math.atan2(P[i][1] - P[i - 1][1], P[i][0] - P[i - 1][0]) * 180 / Math.PI;
  return {pt, ang, sailed: P.slice(0, i).concat([pt]), all: P};
}
function voyageHTML(cur){
  const mods = COURSE.modules, total = allLessons().length * SESS_PER_LESSON;
  const done = allLessons().reduce((a, l) => a + doneCount(l.n), 0);
  const pct = Math.round(done / total * 100);
  const m = cur ? moduleOf(cur.n) : mods[0], mi = mods.indexOf(m);
  const mTot = m.lessons.length * SESS_PER_LESSON, mDone = m.lessons.reduce((a, l) => a + doneCount(l.n), 0);
  const allDone = allLessons().every(isDone);
  const f = allDone ? 1 : LEG[mi] + (LEG[mi + 1] - LEG[mi]) * (mDone / mTot);
  const r = routeAt(f), pts = a => a.map(p => p.join(",")).join(" ");
  const [sx, sy] = r.pt, W = MAP.W, H = MAP.H;
  const grid = [];
  for (let lon = -90; lon <= 0; lon += 15) { const x = prj([lon, 0])[0]; grid.push(`<path d="M${x},0V${H}"/>`); }
  for (let lat = 20; lat <= 50; lat += 10) { const y = prj([0, lat])[1]; grid.push(`<path d="M0,${y}H${W}"/>`); }
  const ports = PORTS.map(([name, ll, pos]) => {
    const [x, y] = prj(ll), reached = f >= ROUTE.findIndex(p => p[0] === ll[0] && p[1] === ll[1]) / (ROUTE.length - 1) - .001;
    const tx = pos === "e" ? x + 7 : pos === "w" ? x - 12 : x, ty = pos === "s" ? y + 13 : pos === "n" ? y - 7 : y + 3, anc = pos === "e" ? "start" : pos === "w" ? "end" : x > W - 30 ? "end" : x < 30 ? "start" : "middle";
    return `<g class="port ${reached ? "reached" : ""}"><circle cx="${x}" cy="${y}" r="2.6"/><text x="${pos === "w" ? tx : anc === "end" ? W - 2 : anc === "start" && pos !== "e" ? Math.max(2, x - 6) : tx}" y="${ty}" text-anchor="${anc}">${name.toUpperCase()}</text></g>`;
  }).join("");
  return `<section class="voyage" aria-label="Training voyage, Houston to Marseille: ${pct}% of the course done. Now in module ${m.n}, ${esc(m.title)}.">
    <span class="voyage-tag mono">Module ${m.n} · ${pct}% of the voyage</span>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-hidden="true">
      <rect class="sea" width="${W}" height="${H}"/>
      <g class="grid">${grid.join("")}</g>
      <g class="land">${LAND.map(poly => `<polygon points="${pts(poly.map(prj))}"/>`).join("")}</g>
      <text class="ocean" x="${prj([-42,30])[0]}" y="${prj([-42,30])[1]}" text-anchor="middle">North Atlantic Ocean</text>
      <polyline class="route-ahead" points="${pts(r.all)}"/>
      <polyline class="route-sailed" points="${pts(r.sailed)}"/>
      ${ports}
      <g class="ship" transform="translate(${sx.toFixed(1)},${sy.toFixed(1)}) rotate(${r.ang.toFixed(0)})"><circle r="9" class="halo"/><path d="M-6,-3 L4,-3 L8,0 L4,3 L-6,3 Z"/></g>
    </svg>
  </section>`;
}

function viewHome(){
  const cur = currentLesson(), cp = cur ? lessonProgress(cur.n) : null, rc = reviewList().length;
  const m = cur ? moduleOf(cur.n) : COURSE.modules[0];
  tabView("home", `
    <div class="home-first">
    <header class="home-hero">
      <img src="${m.hero || (cur ? thumb(cur.n) : "")}" alt="" onload="this.parentNode.classList.add('has-img')" onerror="this.remove()">
      <div class="brand"><div class="brand-mark">${I.wheel}</div><div><h1>${esc(COURSE.title)}</h1></div></div>
      ${cur ? `<div class="hh-body"><span class="mono">${cp.done.length ? "Current lesson" : "Start here"} · Lesson ${cur.n}</span>
        <h2>${esc(cur.title)}</h2>
        <span class="hh-meta">${esc(m.title)} · ${Math.min(cp.done.length, SESS_PER_LESSON)} of ${SESS_PER_LESSON} sessions done</span>
        <div class="hh-actions"><button class="cta hh-go" data-n="${cur.n}">${I.play}<span>${cp.done.length ? "Continue" : "Start"}</span></button></div></div>` : ""}
    </header>
    ${voyageHTML(cur)}
    ${rc ? `<button class="review-strip" id="reviewBtn" aria-label="Review: ${rc} to fix. Start review"><span class="mono">Review · ${rc} to fix</span><span class="go">Start review</span></button>` : ""}
    <button class="scroll-hint" id="toLessons">${esc(m.title)} · lessons ${I.down}</button>
    </div>
    ${moduleSection(m, cur)}
    <button class="chip-btn see-all" id="seeAll">See all 7 modules</button>`);
  wireRows();
  const rb = $("#reviewBtn"); if (rb) rb.onclick = reviewNav;
  $("#seeAll").onclick = () => tabNav("lessons");
  $("#toLessons").onclick = () => $(".tab-home .module").scrollIntoView({behavior: "smooth"});
}

function viewLessons(){
  const cur = currentLesson();
  tabView("lessons", `<h2 class="tab-title">Lessons</h2><p class="sub tab-sub">${allLessons().length} lessons in ${COURSE.modules.length} modules, from the first walk on deck to the radio.</p>
    ${COURSE.modules.map(m => moduleSection(m, cur)).join("")}
    ${finalRow()}
    <p class="note">Progress is saved on this device.</p>`);
  wireRows();
}

function viewPractice(){
  const rc = reviewList().length, any = allLessons().some(started);
  const mods = COURSE.modules.filter(m => m.lessons.some(l => l.ready));
  tabView("practice", `<h2 class="tab-title">Practice</h2><p class="sub tab-sub">Short rounds with what you have already learned.</p>
    <button class="pcard" id="quick"><span class="pcard-ico">${I.t_practice}</span><span><b>Quick practice</b><small>${any ? "8 questions from your lessons · about 5 min" : "8 questions from Lesson 1 · about 5 min"}</small></span>${I.chev}</button>
    <button class="pcard" id="reviewBtn" ${rc ? "" : "disabled"}><span class="pcard-ico">${I.check}</span><span><b>Review your mistakes</b><small>${rc ? `${rc} to fix` : "Nothing to fix right now"}</small></span>${I.chev}</button>
    <section class="module"><div class="module-head"><h3>Module tests</h3><span class="mono">80% to pass</span></div>
      <ol class="lrows">${mods.map(moduleTestRow).join("")}</ol></section>
    ${finalRow()}
    <p class="note">One certificate at the end of the course, when you pass the final test.</p>`);
  $("#quick").onclick = () => drillNav("quick");
  if (rc) $("#reviewBtn").onclick = reviewNav;
  wireRows();
}

async function viewLogbook(){
  const ls = allLessons().filter(started);
  tabView("logbook", `<h2 class="tab-title">Logbook</h2><p class="sub tab-sub">Every word and phrase from the lessons you have started.</p><div id="lb"><p class="loading">Opening the logbook…</p></div>`);
  if (!ls.length) { $("#lb").innerHTML = `<div class="panel"><b>Your logbook is empty.</b> <span class="sub">Finish a session and its words appear here.</span></div>`; return; }
  const groups = [];
  try { for (const l of ls) { await loadLesson(l.n); groups.push({l, words: Object.entries(L.words || {})}); } }
  catch (e) { if ($("#lb")) $("#lb").innerHTML = `<p>The logbook could not be loaded. Check your connection.</p>`; return; }
  if (!$("#lb")) return;
  const total = groups.reduce((a, g) => a + g.words.length, 0);
  $("#lb").innerHTML = `<input class="field lb-search" id="lbq" placeholder="Search ${total} words · English or Spanish" autocomplete="off" aria-label="Search the logbook">
    ${groups.map(g => `<section class="lb-group" data-g><div class="module-head"><h3>${g.l.n} · ${esc(g.l.title)}</h3></div>
      <ul class="lb-list">${g.words.map(([k, w]) => `<li data-s="${esc(norm(w.en + " " + w.es))}"><button class="small-play" data-ln="${g.l.n}" data-a="${esc(w.audio)}" aria-label="Hear: ${esc(w.en)}">${I.spk}</button>
        <div><b>${esc(w.en)}</b> <span class="ipa">${esc(w.ipa || "")}</span><small>${esc(w.es)}</small></div></li>`).join("")}</ul></section>`).join("")}`;
  $$(".lb-list [data-a]").forEach(b => b.onclick = async () => { await loadLesson(+b.dataset.ln); playClip(b.dataset.a); });
  $("#lbq").oninput = e => {
    const q = norm(e.target.value);
    $$(".lb-list li").forEach(li => li.hidden = !!q && !li.dataset.s.includes(q));
    $$("[data-g]").forEach(g => g.hidden = !g.querySelector("li:not([hidden])"));
  };
}

function viewProfile(){
  const all = allLessons(), ld = all.filter(isDone).length;
  const sess = all.reduce((a, l) => a + doneCount(l.n), 0);
  const sc = Object.keys(progress).filter(k => /^l\d+$/.test(k)).flatMap(k => Object.values(progress[k].scores || {}));
  const avg = sc.length ? Math.round(sc.reduce((a, b) => a + b, 0) / sc.length) + "%" : "–";
  const tests = testsState(), passed = Object.entries(tests).filter(([k, t]) => /^m\d$/.test(k) && t.passed).length;
  const seg = (v, label) => `<button class="seg-b" data-speed="${v}" aria-pressed="${settings.speed === v}">${label}</button>`;
  tabView("profile", `<h2 class="tab-title">Profile</h2>
    <div class="stats4">
      <div><b>${ld}</b><span>${ld === 1 ? "lesson" : "lessons"} done</span></div><div><b>${sess}</b><span>sessions</span></div>
      <div><b>${avg}</b><span>right first time</span></div><div><b>${passed}</b><span>module ${passed === 1 ? "test" : "tests"} passed</span></div>
    </div>
    ${progress.cert ? `<button class="pcard" data-cert><span class="pcard-ico">${I.check}</span><span><b>Your certificate</b><small>${esc(progress.cert.code)} · ${progress.cert.pct}%</small></span>${I.chev}</button>` : ""}

    ${ACC() ? `<h3 class="psec">Account</h3>${accountCardHTML()}` : ""}

    <h3 class="psec">Settings</h3>
    <section class="plist">
      <div class="prow prow-wrap"><div class="pt"><b>Listening speed</b><small>Clips start at this speed. You can always tap Slower on a clip.</small></div>
        <div class="seg" role="group" aria-label="Listening speed">${seg("normal", "Normal")}${seg("slow", "Slower")}</div></div>
      <div class="prow"><div class="pt"><b>Offline</b><small id="offState">Checking what is saved on this phone…</small></div></div>
    </section>
    ${installCardHTML("profile")}

    <h3 class="psec">Help</h3>
    <section class="plist">
      <button class="prow prow-link" id="fbOpen"><div class="pt"><b>Send feedback</b><small>Tell us what works and what to improve</small></div>${I.chev}</button>
      <button class="prow prow-link" id="showWelcome"><div class="pt"><b>Show the intro again</b><small>The welcome screen, step by step</small></div>${I.chev}</button>
    </section>

    <h3 class="psec">Erase</h3>
    <section class="plist">
      <div class="prow"><div class="pt"><b>Reset progress</b><small>Clears lessons, scores, tests and the review list${signedIn() ? ", here and in your account" : " on this phone"}.</small></div>
        <button class="chip-btn danger" id="reset">Reset</button></div>
      ${ACC() && signedIn() ? `<div class="prow"><div class="pt"><b>Delete account</b><small>Erases your e-mail and progress from the server.</small></div>
        <button class="chip-btn danger" id="accDel">Delete</button></div>` : ""}
    </section>

    <div class="pfoot">
      ${betaNoteHTML()}
      <p class="note legal-links"><a href="/course" target="_blank" rel="noopener">The course</a> · <a href="/terms" target="_blank" rel="noopener">Terms</a> · <a href="/refunds" target="_blank" rel="noopener">Refunds</a> · <a href="/privacy" target="_blank" rel="noopener">Privacy</a> · <a href="/impressum" target="_blank" rel="noopener">Impressum</a></p>
      <p class="note" id="ver">English on Board · ${APP_VERSION}${PREVIEW ? " · preview: all ready lessons open" : ""}</p>
    </div>`);
  wireInstall(); wireAccount();
  $$("[data-buy]").forEach(b => b.onclick = () => buyNav());
  $("#fbOpen").onclick = () => { navPush({v: "feedback"}); viewFeedback(); };
  $$("[data-cert]").forEach(b => b.onclick = () => openCertNav(false));
  offlineSummary().then(r => {
    const el = $("#offState"); if (!el) return;
    const ready = allLessons().filter(l => l.ready).map(l => l.n);
    if (!r) { el.textContent = "This browser can't save lessons for offline use."; return; }
    if (offlineState.running) el.textContent = `Downloading voices and pictures… ${offlineState.done} of ${offlineState.total}`;
    else if (r.audio) el.textContent = `Lessons ${ready[0]}–${ready[ready.length - 1]} are saved on this phone, with the recorded voices (${r.audio} clips). They work without signal.`;
    else el.textContent = navigator.onLine ? "Downloading now. Open this page again in a minute." : "Connect once to download the lessons for offline use.";
  });
  $$(".seg-b").forEach(b => b.onclick = () => { settings.speed = b.dataset.speed; saveSettings(); viewProfile(); });
  $("#showWelcome").onclick = () => { navPush({v: "welcome"}); viewWelcome(); };
  let armed = false; const reset = $("#reset");
  reset.onclick = () => {
    if (!armed) { armed = true; reset.textContent = "Tap again"; reset.classList.add("armed"); return; }
    progress = {}; try { localStorage.setItem(KEY, "{}"); } catch (e) {}
    if (signedIn()) enqueue("/api/me/progress", {token: session.token, device: platform(), progress: {}, replace: true});
    goHome();
  };
}
const viewSettings = viewProfile;
const TAB_VIEWS = {home: viewHome, lessons: viewLessons, practice: viewPractice, logbook: viewLogbook, profile: viewProfile};
function betaNoteHTML(lang){
  if (lang === "es") return `<div class="beta-note"><span class="mono">Ojo</span><p>English on Board es un curso de idioma: no está aprobado por la OMI y no da un certificado STCW. Al terminar recibís un certificado del curso que cualquiera puede verificar.</p></div>`;
  return `<div class="beta-note"><span class="mono">About</span><p>Module 1 is free. Modules 2 to 7, the final test and the certificate come with the full course.
    English on Board is a language course: it is not approved by the IMO and does not give an STCW certificate.</p></div>`;
}
function viewFeedback(){
  stopAll(); clearBar();
  app.innerHTML = `<div class="home fb-view">
    <button class="back-link" id="fBack">${I.back} Profile</button>
    <h2 class="prompt" style="font-size:34px">Send feedback</h2>
    <p class="sub" style="margin-top:-10px">Puede ser en español. It goes straight to the author.</p>
    <section class="panel fb-form" id="fbf">
      <label class="fb-l">Your rating of the app</label>${starsHTML()}
      <label class="fb-l" for="fbC">Your comment</label>
      <textarea class="field fb-text" id="fbC" rows="5" placeholder="What did you like? What would you change?"></textarea>
      <label class="fb-l" for="fbR">Rank <small>(optional)</small></label>
      <input class="field" id="fbR" placeholder="e.g. 2nd Officer, cadet, AB" autocomplete="organization-title">
      <label class="fb-l" for="fbN">Name, or e-mail if you want an answer <small>(optional)</small></label>
      <input class="field" id="fbN" autocomplete="off">
      <label class="fb-check"><input type="checkbox" id="fbP"> <span>You can publish my comment on chartroomlab.com (with my rank, not my e-mail).</span></label>
    </section>
  </div>`;
  const getV = wireStars($("#fbf"), () => check());
  setBar(`<button class="cta" id="go" disabled>Send</button>`);
  const check = () => { $("#go").disabled = !($("#fbC").value.trim() || getV()); };
  $("#fbC").oninput = check;
  $("#fBack").onclick = navBack;
  $("#go").onclick = () => {
    const nm = $("#fbN").value.trim(), isMail = /@/.test(nm);
    sendFeedback({rating: getV(), comment: $("#fbC").value, rank: $("#fbR").value, name: isMail ? "" : nm, contact: isMail ? nm : "", publish: $("#fbP").checked, where: "Profile"});
    clearBar();
    $("#fbf").outerHTML = `<div class="panel"><b>Thank you.</b> <span class="sub">Your feedback was sent${navigator.onLine ? "" : ". It goes out as soon as you have signal"}.</span></div>
      <button class="cta" id="fDone">Back to profile</button>`;
    $("#fDone").onclick = navBack;
  };
  window.scrollTo(0, 0);
}

/* =========================================================
   DRILLS — Quick practice and the module test
   Both are built from the graded screens of the lessons, plus word questions.
   ========================================================= */
const TEST_N = 15, TEST_PASS = 80, QUICK_N = 8;
const FINAL = {listen: 14, choice: 5, type: 5, read: 6, complete: 10};   /* 40 graded */
/* one round-robin over the modules for the whole test (it carries on from one section to the next),
   so the 40 questions fall 5 or 6 per module; inside a module the lessons take turns, in random order */
function finalPicker(){
  const mods = COURSE.modules.map(m => shuffle(m.lessons.filter(l => l.ready).map(l => l.n))).filter(a => a.length);
  const st = {mi: Math.floor(Math.random() * mods.length)};
  return (pool, k) => {
    const out = [];
    for (let tries = 0; out.length < k && tries < k * mods.length * 2; tries++) {
      const ls = mods[st.mi++ % mods.length];
      for (let j = 0; j < ls.length; j++) {
        const n = ls[0]; ls.push(ls.shift());
        const i = pool.findIndex(x => x.ln === n);
        if (i >= 0) { out.push(pool.splice(i, 1)[0]); break; }
      }
    }
    return out;
  };
}
const finalOpen = () => PREVIEW || allLessons().every(l => l.ready && isDone(l));
async function screenPools(ns){
  const pools = {listen: [], read: [], complete: [], vocab: [], oral: []};
  for (const n of ns) {
    await loadLesson(n);
    L.sessions.forEach(se => se.screens.forEach((s, j) => {
      const it = {...s, ln: n, rk: `${n}|${se.id}|${j}`};
      if (s.type === "listen" || s.type === "tap") pools.listen.push(it);
      else if (s.type === "doc" || s.type === "docfind") pools.read.push(it);
      else if (s.type === "role") pools.oral.push(it);
      else if (s.type === "build" || (s.type === "type" && !s.audio) || (s.type === "choice" && !s.quick && /_{3}/.test(s.q))) pools.complete.push(it);
    }));
    const ws = Object.values(L.words || {});
    ws.forEach(w => {
      const others = shuffle(ws.filter(o => o.en !== w.en)).slice(0, 2).map(o => o.en);
      if (others.length === 2) pools.vocab.push({type: "choice", q: `"${w.es}" in English:`, opts: [w.en, ...others], a: 0, ln: n, rk: null, kind: "choice"});
      pools.vocab.push({type: "type", audio: w.audio, q: "Type what you hear.", accept: [w.en], ln: n, rk: null, kind: "type"});
    });
  }
  /* spread each pool across the lessons */
  for (const k in pools) pools[k] = shuffle(pools[k]);
  return pools;
}
function takeSpread(pool, k, ns){
  const out = [], byL = ns.map(n => pool.filter(x => x.ln === n));
  for (let r = 0; out.length < k && byL.some(b => b.length); r++) byL.forEach(b => { if (out.length < k && b.length) out.push(b.shift()); });
  return out;
}

async function startDrill(kind, modN){
  stopAll(); clearBar(); clearTabs();
  app.innerHTML = `<p class="loading">${kind === "test" ? "Preparing the test…" : "Preparing your practice…"}</p>`;
  let ns, items = [];
  try {
    if (kind === "final") {
      ns = allLessons().filter(l => l.ready).map(l => l.n);
      const p = await screenPools(ns), last = Math.max(...ns), pick = finalPicker();
      items = [
        {type: "intro", ln: last, image: "img/l" + pad(last) + "/scene.jpg", kicker: "Final test · Marseille", title: "Before you sign off",
          body: "The voyage is over. Tanya has one last check before you go down the gangway: 40 questions from the whole course. You need 80% to pass, and then you get your certificate.",
          es: "40 preguntas de todo el curso. Con 80% aprobás y recibís el certificado."},
        ...pick(p.listen, FINAL.listen),
        ...pick(p.vocab.filter(x => x.kind === "choice"), FINAL.choice),
        ...pick(p.vocab.filter(x => x.kind === "type"), FINAL.type),
        ...pick(p.read, FINAL.read),
        ...pick(p.complete, FINAL.complete)
      ];
      /* no speaking part: the check by speech recognition does not work well on every phone */
    } else if (kind === "test") {
      ns = COURSE.modules.find(m => m.n === modN).lessons.filter(l => l.ready).map(l => l.n);
      const p = await screenPools(ns);
      const voc = [...takeSpread(p.vocab.filter(x => x.kind === "choice"), 2, ns), ...takeSpread(p.vocab.filter(x => x.kind === "type"), 2, ns)];
      items = [...takeSpread(p.listen, 5, ns), ...voc, ...takeSpread(p.read, 3, ns), ...takeSpread(p.complete, 3, ns)];
    } else {
      const st = allLessons().filter(started);
      ns = (st.length ? st : allLessons().filter(l => l.ready).slice(0, 1)).map(l => l.n);
      const p = await screenPools(ns), all = shuffle([...p.listen, ...p.vocab, ...p.read, ...p.complete]);
      items = takeSpread(all, QUICK_N, ns);
    }
  } catch (e) {
    app.innerHTML = `<div class="home"><p>This could not be loaded. Check your connection and try again.</p><button class="cta" id="home">Back</button></div>`;
    $("#home").onclick = navBack; return;
  }
  if (!items.length) { navBack(); return; }
  if (kind === "quick") items = shuffle(items);
  S = {drill: kind, mod: modN, review: false, i: -1, sess: null, pos: 0, graded: 0, firstRight: 0, missed: 0, oralN: 0, oralOk: 0, queue: items};
  openPlayer();
  render();
}
function finishDrill(){
  $("#prog").style.width = "100%";
  const pct = S.graded ? Math.round(S.firstRight / S.graded * 100) : 0;
  if (S.drill === "final") { finishFinal(pct); return; }
  if (S.drill === "test") {
    const t = testsState(), key = "m" + S.mod, prev = t[key], pass = pct >= TEST_PASS;
    t[key] = {best: Math.max(pct, prev ? prev.best : 0), passed: pass || !!(prev && prev.passed), last: pct};
    saveProgress(); syncProgress(false);
    const mod = COURSE.modules.find(m => m.n === S.mod);
    $("#stage").innerHTML = `<div class="result"><span class="mono kicker">Module ${mod.n} test · ${esc(mod.title)}</span>
      <div class="score ${pass ? "" : "low"}">${pct}%</div>
      <h2 class="prompt">${pass ? "Passed." : "Not yet."}</h2>
      <p style="margin:0">${S.firstRight} of ${S.graded} right. ${pass ? "Well done." : `You need ${TEST_PASS}% to pass. Practise a little and try again.`}</p>
      ${S.missed ? `<p class="sub" style="margin:0">The questions you missed are in your review.</p>` : ""}</div>`;
    setBar(pass ? `<button class="cta" id="go">Back to home</button>` : `<div class="self"><button class="opt" id="home2">Back</button><button class="cta" id="go" style="flex:1">Try again</button></div>`, pass ? "ok" : "bad");
    if (pass) $("#go").onclick = () => goHome();
    else { $("#go").onclick = () => startDrill("test", S.mod); $("#home2").onclick = navBack; }
  } else {
    $("#stage").innerHTML = `<div class="result"><span class="mono kicker">Quick practice · done</span>
      <div class="score">${pct}%</div><p style="margin:0">${S.firstRight} of ${S.graded} right.${S.missed ? " The ones you missed are in your review." : ""}</p></div>`;
    setBar(`<div class="self"><button class="opt" id="home2">Home</button><button class="cta" id="go" style="flex:1">Another round</button></div>`, pct >= TEST_PASS ? "ok" : "");
    $("#go").onclick = () => startDrill("quick"); $("#home2").onclick = () => goHome();
  }
}

/* =========================================================
   LESSON
   ========================================================= */
async function openLesson(n){
  stopAll(); clearBar(); markWelcomeSeen();
  app.innerHTML = `<p class="loading">Loading lesson ${n}…</p>`;
  try {
    L = await getJSON(`lessons/lesson-${pad(n)}.json`);
    PLATE_SVG = "";
    if (L.plate && L.plate.svg) {
      try { const r = await fetch(L.plate.svg); if (r.ok) PLATE_SVG = await r.text(); } catch (e) {}
    }
  } catch (e) {
    const locked = / 403$/.test(e.message);
    app.innerHTML = `<div class="home"><p>${locked ? `Lesson ${n} is part of the full course. ${signedIn() ? `This account (${esc((session.user || {}).email || "")}) doesn't have the full course yet.` : "Sign in with the account that has the full course."}` : `Lesson ${n} could not be loaded. Check your connection and try again.`}</p><button class="cta" id="home">Back</button></div>`;
    $("#home").onclick = navBack; return;
  }
  viewLesson();
}

function viewLesson(){
  stopAll(); clearBar();
  const p = lessonProgress(L.n);
  const nextIdx = L.sessions.findIndex(s => !p.done.includes(s.id));
  const hero = L.images && L.images.hero;
  app.innerHTML = `<div class="lesson">
    <header class="hero" id="hero">
      ${hero ? `<img src="${esc(hero)}" alt="" onload="this.parentNode.classList.add('has-img')" onerror="this.remove()">` : ""}
      <button class="back" id="back">${I.back} Back</button>
      <span class="mono">${esc(L.place)}</span>
      <h2>${L.n} · ${esc(L.title)}</h2>
      <p>${esc(L.goal)}</p>
    </header>
    <ol class="sessions">${L.sessions.map((s, i) => {
      const d = p.done.includes(s.id), nx = i === nextIdx;
      return `<li><button class="sess ${d ? "done" : ""} ${nx ? "next" : ""}" data-i="${i}">
        <span class="sess-ico">${d ? I.check : I[SKILL_ICON[s.skill] || "chat"]}</span>
        <span class="sess-body"><span class="sess-title">${esc(s.title)}</span><span class="sess-meta">${esc(s.skill)} · ${s.min} min</span></span>
        <span class="sess-go">${d ? "AGAIN" : nx ? "START" : ""}</span></button></li>`;
    }).join("")}</ol>
    ${nextIdx === -1 ? `<div class="panel"><b>Lesson complete.</b> <span class="sub">The words from this lesson go into your daily review.</span></div>` : ""}
  </div>`;
  $("#back").onclick = navBack;
  $$(".sess").forEach(b => b.onclick = () => { navPush({v: "session", n: L.n}, "#l" + L.n); startSession(+b.dataset.i); });
  setTabs("lessons");
  window.scrollTo(0, 0);
}

/* =========================================================
   SESSION PLAYER
   ========================================================= */
let S = null;
function startSession(i){
  const sess = L.sessions[i];
  S = {i, sess, review: false, drill: null, pos: 0, graded: 0, firstRight: 0, missed: 0,
    queue: sess.screens.map((s, j) => ({...s, ln: L.n, rk: `${L.n}|${sess.id}|${j}`}))};
  openPlayer();
  render();
}
function openPlayer(){
  clearTabs();
  app.innerHTML = `<div class="player"><div class="topbar"><button class="x" id="quit" aria-label="Close session">${I.x}</button><div class="bar"><i id="prog"></i></div></div><div class="stage" id="stage"></div></div>`;
  $("#quit").onclick = () => { stopAll(); navBack(); };
}
function showProgress(){ $("#prog").style.width = Math.round(S.pos / S.queue.length * 100) + "%"; }
function next(){
  stopAll(); S.pos++;
  if (audioDirty && resetAudioByReload()) return;
  if (S.pos >= S.queue.length) finish(); else render();
}

/* Android keeps the phone in "call" audio after the page has recorded the microphone, even when the mic is
   closed; only a reload brings normal sound back. So after a recording, when the student moves on, the app
   saves the session, reloads itself and carries on at the next screen. */
let audioDirty = false;
const RESUME_KEY = "eob-resume";
function resetAudioByReload(){
  if (!S || S.drill || S.review || !L) return false;
  try {
    const {sess, ...rest} = S;
    sessionStorage.setItem(RESUME_KEY, JSON.stringify({n: L.n, S: rest, t: Date.now()}));
  } catch (e) { return false; }
  location.reload();
  return true;
}
async function resumeAfterReload(){
  let r = null;
  try { r = JSON.parse(sessionStorage.getItem(RESUME_KEY) || "null"); sessionStorage.removeItem(RESUME_KEY); } catch (e) {}
  if (!r || Date.now() - r.t > 60000) return false;
  try { await loadLesson(r.n); } catch (e) { return false; }
  S = {...r.S, sess: L.sessions[r.S.i]};
  openPlayer();
  if (S.pos >= S.queue.length) finish(); else render();
  return true;
}

function cont(label = "Continue", enabled = true){
  setBar(`<button class="cta" id="go" ${enabled ? "" : "disabled"}>${esc(label)}</button>`);
  $("#go").onclick = next;
}
function checkBtn(evalFn, info = {}){
  setBar(`<button class="cta" id="go" disabled>Check</button>`);
  $("#go").onclick = () => verdict(evalFn(), info.answer, info.why);
}
const isExam = () => S.drill === "test" || S.drill === "final";
function enableCheck(on = true){ const g = $("#go"); if (g) g.disabled = !on; }
function verdict(ok, answer, why){
  const sc = S.queue[S.pos];
  if (!sc.retry) { S.graded++; if (ok) S.firstRight++; }
  if (!ok && !sc.retry) { if (!isExam()) S.queue.push({...sc, retry: true}); S.missed++; }
  if (ok) clearReview(sc.rk); else addReview(sc.rk, sc.type);
  setBar(`<div class="verdict" role="status"><b>${ok ? "Good." : "Not quite."}</b>
    ${!ok && answer ? `<span>Answer: <strong>${esc(answer)}</strong></span>` : ""}
    ${why ? `<span>${esc(why)}</span>` : ""}
    ${!ok && !sc.retry && !isExam() ? `<span class="note">It comes back at the end.</span>` : ""}</div>
    <button class="cta" id="go">Continue</button>`, ok ? "ok" : "bad");
  $("#go").onclick = next; $("#go").focus();
}

function playerHTML(label){
  return `<div class="play-row"><button class="play" id="pl" aria-label="Play">${I.play}</button>
    <button class="chip-btn" id="slow">${I.slow} Slower</button>${label ? `<span class="radio-tag mono"><i></i>${esc(label)}</span>` : ""}</div>`;
}
function wirePlayer(fn){
  const pl = $("#pl");
  const run = async rate => {
    pl.classList.add("playing"); pl.innerHTML = I.stop; pl.setAttribute("aria-label", "Stop");
    await fn(rate);
    if (pl.isConnected) { pl.classList.remove("playing"); pl.innerHTML = I.play; pl.setAttribute("aria-label", "Play"); }
  };
  pl.onclick = () => { if (pl.classList.contains("playing")) { stopAll(); pl.classList.remove("playing"); pl.innerHTML = I.play; } else run(defRate()); };
  $("#slow").onclick = () => { stopAll(); run(.75); };
  return run;
}
const radioLabel = ids => ids.some(id => clip(id).radio) ? (L.radioChannel || "VHF") : ids.some(id => clip(id).pa) ? "PA" : "";

function optsHTML(opts, mix = true){
  const order = mix ? shuffle(opts.map((o, i) => i)) : opts.map((o, i) => i);
  return `<div class="opts" role="group">${order.map(i => `<button class="opt" data-i="${i}" aria-pressed="false">${esc(opts[i])}</button>`).join("")}</div>`;
}
function wireOpts(sc){
  let pick = null;
  $$(".opt").forEach(b => b.onclick = () => {
    $$(".opt").forEach(x => x.setAttribute("aria-pressed", "false"));
    b.setAttribute("aria-pressed", "true"); pick = +b.dataset.i; enableCheck();
  });
  checkBtn(() => {
    $$(".opt").forEach(x => { x.disabled = true; const i = +x.dataset.i; if (i === sc.a) x.classList.add("right"); else if (i === pick) x.classList.add("wrong"); });
    return pick === sc.a;
  }, {answer: sc.opts[sc.a], why: sc.why});
}

/* ---------- plate ---------- */
function plateHTML(mode){
  if (!PLATE_SVG) return `<div class="panel note">The picture for this lesson is missing.</div>`;
  return `<div class="plate" id="plate" data-mode="${mode}">${PLATE_SVG}</div>`;
}
function addPins(onPin){
  const svg = $("#plate svg"); if (!svg) return;
  const ns = "http://www.w3.org/2000/svg";
  L.plate.pins.forEach((p, i) => {
    const w = L.words[p.word];
    const g = document.createElementNS(ns, "g");
    g.setAttribute("class", "pin"); g.dataset.word = p.word;
    g.setAttribute("tabindex", "0"); g.setAttribute("role", "button");
    g.setAttribute("aria-label", "Number " + (i + 1));
    const c = document.createElementNS(ns, "circle"); c.setAttribute("cx", p.x); c.setAttribute("cy", p.y); c.setAttribute("r", 12);
    const t = document.createElementNS(ns, "text"); t.setAttribute("x", p.x); t.setAttribute("y", p.y); t.textContent = i + 1;
    g.append(c, t); svg.appendChild(g);
    const go = () => onPin(g, p, w, i + 1);
    g.addEventListener("click", go);
    g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
}

/* ---------- docs ---------- */
function docHTML(key, tap){
  const d = L.docs[key]; let t = 0;
  const T = () => tap ? ` data-t="${t++}" tabindex="0" role="button"` : "";
  if (d.kind === "message") {
    return `<div class="msg ${tap ? "tapdoc" : ""}" role="figure" aria-label="Message from ${esc(d.from)}">
      <div class="msg-from"><span class="msg-av">${esc(d.from.trim()[0])}</span><div><b>${esc(d.from)}</b><span>${esc(d.role || "")}</span></div></div>
      <div class="bubble">${d.text.map(p => `<p${T()}>${esc(p)}</p>`).join("")}<time>${esc(d.time || "")}</time></div></div>`;
  }
  /* kind: form */
  return `<div class="doc ${tap ? "tapdoc" : ""}" role="figure" aria-label="${esc(d.title)}">
    <div class="doc-head"><b>${esc(d.title)}</b><span>${esc(d.subtitle || "")}</span></div>
    ${d.cells ? `<div class="doc-grid">${d.cells.map(([k, v]) => `<div class="doc-cell"${T()}><small>${esc(k)}</small>${esc(v)}</div>`).join("")}</div>` : ""}
    ${d.table ? `<div style="overflow-x:auto"><table><thead><tr>${d.table.head.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${d.table.rows.map(r => `<tr${T()}>${r.map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : ""}
  </div>`;
}

/* ---------- screens ---------- */
function render(){
  const sc = S.queue[S.pos];
  if (L && L.n === sc.ln) { draw(); return; }
  /* review mixes lessons: load the lesson this screen belongs to first */
  const st = $("#stage"); if (st) st.innerHTML = `<p class="loading">Loading…</p>`;
  loadLesson(sc.ln).then(draw, () => { if ($("#stage")) $("#stage").innerHTML = `<p>This lesson could not be loaded. Check your connection.</p>`; cont("Skip"); });
}
function draw(){
  showProgress();
  const sc = S.queue[S.pos], st = $("#stage");
  window.scrollTo(0, 0);
  const retry = sc.retry ? `<span class="mono kicker" style="color:var(--accent)">Second attempt</span>` : "";
  const R = RENDER[sc.type];
  if (!R) { st.innerHTML = `<p>Unknown screen: ${esc(sc.type)}</p>`; cont(); return; }
  R(sc, st, retry);
}

const RENDER = {
  intro(sc, st){
    const img = sc.image ? `<div class="scene"><img src="${esc(sc.image)}" alt="" onerror="this.parentNode.remove()"></div>` : "";
    st.innerHTML = `${img}<span class="mono kicker">${esc(sc.kicker)}</span><h2 class="prompt" style="font-size:40px">${esc(sc.title)}</h2>
      <p style="margin:0">${esc(sc.body)}</p>${sc.es ? `<p class="sub">${esc(sc.es)}</p>` : ""}`;
    if (sc.skip) {
      setBar(`<div class="self"><button class="opt" id="skipOral">Skip</button><button class="cta" id="go" style="flex:1">Start</button></div>`);
      $("#go").onclick = next; $("#skipOral").onclick = () => { S.pos = S.queue.length - 1; finish(); };
      return;
    }
    cont(sc.button || "Start");
  },

  listen(sc, st, retry){
    const ids = sc.audio;
    const text = ids.map(id => { const c = clip(id); return `<div class="tl"><span class="who">${esc(voiceName(c.voice))}</span><p class="line-text">${esc(c.text.replace("|", " ▒▒▒ "))}</p></div>`; }).join("");
    st.innerHTML = `${retry}<span class="mono kicker">Listen</span>${playerHTML(radioLabel(ids))}
      <details class="hidden-text" ${canSpeak ? "" : "open"}><summary>Can't hear it? Show the text</summary><div class="transcript" style="margin-top:8px">${text}</div></details>
      <h2 class="prompt">${esc(sc.q)}</h2>${optsHTML(sc.opts)}`;
    const run = wirePlayer(rate => playSeq(ids, {rate}));
    wireOpts(sc); run(defRate());
  },

  dialogue(sc, st){
    const ids = L.dialogue;
    st.innerHTML = `<span class="mono kicker">Listen</span><h2 class="prompt">${esc(sc.title)}</h2><p class="sub">${esc(sc.body)}</p>
      ${playerHTML(radioLabel(ids))}
      <div class="play-row"><button class="chip-btn" id="tgT">Show text</button><button class="chip-btn" id="tgE" aria-pressed="false">Show Spanish</button></div>
      <div class="panel transcript" id="tr" hidden>${ids.map(id => { const c = clip(id); return `<div class="tl" data-l="${id}"><span class="who">${esc(voiceName(c.voice))}</span><p class="line-text">${esc(c.text)}</p><span class="es" hidden>${esc(c.es || "")}</span></div>`; }).join("")}</div>`;
    wirePlayer(rate => playSeq(ids, {rate, onLine: id => $$(".tl").forEach(t => t.classList.toggle("speaking", t.dataset.l === id))}));
    $("#tgT").onclick = e => { const t = $("#tr"); t.hidden = !t.hidden; e.currentTarget.textContent = t.hidden ? "Show text" : "Hide text"; };
    $("#tgE").onclick = e => {
      const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
      e.currentTarget.setAttribute("aria-pressed", on); e.currentTarget.textContent = on ? "Hide Spanish" : "Show Spanish";
      $("#tr").hidden = false; $("#tgT").textContent = "Hide text"; $$(".tl .es").forEach(x => x.hidden = !on);
    };
    if (!canSpeak) $("#tr").hidden = false;
    cont(sc.button || "Finish listening");
  },

  plate(sc, st){
    st.innerHTML = `<span class="mono kicker">Vocabulary</span><h2 class="prompt">${esc(sc.title)}</h2><p class="sub">${esc(sc.body)}</p>
      ${plateHTML("learn")}<div class="panel caption" id="cap" aria-live="polite"><span class="sub">Tap a number on the picture.</span></div>`;
    const seen = new Set(), total = L.plate.pins.length;
    cont(`${total} to go`, false);
    addPins((g, p, w) => {
      g.classList.add("seen"); seen.add(p.word);
      $("#cap").innerHTML = `<button class="small-play" id="cp" aria-label="Hear it">${I.spk}</button><div><div class="en">${esc(w.en)}</div><div class="es">${esc(w.es)}</div></div>`;
      $("#cp").onclick = () => playClip(w.audio); playClip(w.audio);
      const left = total - seen.size, go = $("#go");
      go.disabled = left > 0; go.textContent = left > 0 ? `${left} to go` : "Continue";
    });
    if (!PLATE_SVG) { const go = $("#go"); go.disabled = false; go.textContent = "Continue"; }
  },

  card(sc, st){
    const w = L.words[sc.word], ex = w.ex ? clip(w.ex) : null;
    st.innerHTML = `<span class="mono kicker">New word</span><div class="wcard">
      <div class="play-row"><button class="small-play" id="cp" aria-label="Hear the word">${I.spk}</button><span class="ipa">${esc(w.ipa || "")}</span></div>
      <div class="en">${esc(w.en)}</div><div class="es">${esc(w.es)}</div>
      ${ex ? `<div class="ex"><p>${esc(ex.text)}<span>${esc(ex.es || "")}</span></p><button class="small-play" id="ce" aria-label="Hear the example">${I.spk}</button></div>` : ""}</div>`;
    $("#cp").onclick = () => playClip(w.audio);
    if (ex) $("#ce").onclick = () => playClip(w.ex);
    playClip(w.audio);
    cont();
  },

  tip(sc, st){
    st.innerHTML = `<div class="tip"><span class="tip-tag mono">${esc(sc.tag)}</span><h2 class="prompt">${esc(sc.title)}</h2>
      ${(sc.paras || []).map(p => `<p>${p}</p>`).join("")}
      ${sc.list ? `<ul>${sc.list.map(([en, es, a]) => `<li><div><b>${esc(en)}</b><small>${esc(es)}</small></div>${a ? `<button class="small-play" data-a="${esc(a)}" aria-label="Hear: ${esc(en)}">${I.spk}</button>` : ""}</li>`).join("")}</ul>` : ""}
      ${sc.steps ? `<div class="steps3">${sc.steps.map(([k, v]) => `<div class="step3"><span class="mono">${esc(k)}</span><p>${esc(v)}</p></div>`).join("")}</div>` : ""}
      ${sc.good ? `<div class="good"><b>✓</b> ${sc.good}</div>` : ""}
      ${sc.avoid ? `<div class="avoid"><b>✗</b> ${sc.avoid}</div>` : ""}</div>`;
    $$("[data-a]").forEach(b => b.onclick = () => playClip(b.dataset.a));
    cont(sc.button || "Got it");
  },

  tap(sc, st, retry){
    const c = clip(sc.audio);
    st.innerHTML = `${retry}<span class="mono kicker">Listen and tap</span>${playerHTML("")}
      <h2 class="prompt">${esc(sc.q || "Tap what you hear.")}</h2>${plateHTML("tap")}
      <details class="hidden-text"><summary>Can't hear it? Show the text</summary><p class="line-text">${esc(c.text)}</p></details>`;
    const run = wirePlayer(rate => playClip(sc.audio, {rate}));
    setBar(`<button class="cta" disabled>Tap a number</button>`);
    let locked = false;
    addPins((g, p) => {
      if (locked) return; locked = true;
      const ok = p.word === sc.a;
      g.classList.add(ok ? "right" : "wrong");
      const target = $(`.pin[data-word="${sc.a}"]`); if (!ok && target) target.classList.add("right");
      const idx = L.plate.pins.findIndex(x => x.word === sc.a) + 1;
      verdict(ok, `${idx} · ${L.words[sc.a].en}`);
    });
    run(defRate());
  },

  match(sc, st){
    const left = shuffle(sc.pairs.map((p, i) => i)), right = shuffle(sc.pairs.map((p, i) => i));
    st.innerHTML = `<span class="mono kicker">Practice</span><h2 class="prompt">${esc(sc.title || "Match the pairs")}</h2>
      <div class="match"><div class="col">${left.map(i => `<button class="mt" data-s="l" data-i="${i}" aria-pressed="false">${esc(sc.pairs[i][0])}</button>`).join("")}</div>
      <div class="col">${right.map(i => `<button class="mt" data-s="r" data-i="${i}" aria-pressed="false">${esc(sc.pairs[i][1])}</button>`).join("")}</div></div>`;
    let sel = {l: null, r: null}, todo = sc.pairs.length;
    cont("Continue", false);
    $$(".mt").forEach(b => b.onclick = () => {
      if (b.classList.contains("done")) return;
      const s = b.dataset.s;
      $$(`.mt[data-s="${s}"]`).forEach(x => x.setAttribute("aria-pressed", "false"));
      b.setAttribute("aria-pressed", "true"); sel[s] = b;
      if (s === "l") { const w = Object.values(L.words).find(w => w.en === sc.pairs[+b.dataset.i][0]); if (w) playClip(w.audio); }
      if (sel.l && sel.r) {
        const a = sel.l, c = sel.r;
        if (a.dataset.i === c.dataset.i) { [a, c].forEach(x => { x.classList.add("done"); x.setAttribute("aria-pressed", "false"); x.disabled = true; }); if (!--todo) $("#go").disabled = false; }
        else [a, c].forEach(x => { x.classList.add("shake"); x.setAttribute("aria-pressed", "false"); setTimeout(() => x.classList.remove("shake"), 350); });
        sel = {l: null, r: null};
      }
    });
  },

  build(sc, st, retry){
    const toks = shuffle(sc.a.concat(sc.extra || []));
    const cue = sc.cue ? clip(sc.cue) : null;
    st.innerHTML = `${retry}${cue ? `<div class="cue-card"><div><span class="mono">${esc(voiceName(cue.voice))}</span>${esc(cue.text)}</div><button class="small-play" id="cuePlay" aria-label="Hear it">${I.spk}</button></div>` : ""}
      ${sc.situation ? `<p class="sub">${esc(sc.situation)}</p>` : ""}
      <h2 class="prompt">${esc(sc.q)}</h2><div class="answer-line" id="ans" aria-live="polite"></div>
      <div class="bank">${toks.map((t, i) => `<button class="tok" data-k="${i}">${esc(t)}</button>`).join("")}</div>`;
    if (cue) { $("#cuePlay").onclick = () => playClip(sc.cue); playClip(sc.cue); }
    const picked = [];
    checkBtn(() => norm(picked.map(k => toks[k]).join(" ")) === norm(sc.a.join(" ")), {answer: sc.a.join(" ")});
    const draw = () => {
      $("#ans").innerHTML = picked.map((k, j) => `<button class="tok" data-j="${j}">${esc(toks[k])}</button>`).join("");
      $$("#ans .tok").forEach(b => b.onclick = () => { const k = picked.splice(+b.dataset.j, 1)[0]; $(`.bank .tok[data-k="${k}"]`).classList.remove("used"); draw(); });
      enableCheck(picked.length > 0);
    };
    $$(".bank .tok").forEach(b => b.onclick = () => { if (b.classList.contains("used")) return; b.classList.add("used"); picked.push(+b.dataset.k); draw(); });
  },

  choice(sc, st, retry){
    const cue = sc.cue ? clip(sc.cue) : null;
    st.innerHTML = `${retry}<span class="mono kicker">Choose</span>
      ${cue ? `<div class="cue-card"><div><span class="mono">${esc(voiceName(cue.voice))}</span>${esc(cue.text)}</div><button class="small-play" id="cuePlay" aria-label="Hear it">${I.spk}</button></div>` : ""}
      <h2 class="prompt">${esc(sc.q)}</h2>${optsHTML(sc.opts)}`;
    if (cue) { $("#cuePlay").onclick = () => playClip(sc.cue); playClip(sc.cue); }
    wireOpts(sc);
  },

  docfind(sc, st, retry){
    st.innerHTML = `${retry}<span class="mono kicker">Read and tap</span><h2 class="prompt" style="font-size:24px">${esc(sc.q)}</h2>${docHTML(sc.doc, true)}`;
    setBar(`<button class="cta" disabled>Tap the document</button>`);
    let locked = false;
    $$("[data-t]").forEach(el => {
      const go = () => {
        if (locked) return; locked = true;
        const ok = +el.dataset.t === sc.a;
        el.classList.add(ok ? "t-right" : "t-wrong");
        const right = document.querySelector(`[data-t="${sc.a}"]`); if (!ok && right) right.classList.add("t-right");
        verdict(ok, ok ? "" : (right.querySelector("td, small") || right).textContent.replace(/\s+/g, " ").trim(), sc.why || (ok ? "" : "The right one is in green."));
      };
      el.addEventListener("click", go);
      el.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
    });
  },

  doc(sc, st, retry){
    st.innerHTML = `${retry}<span class="mono kicker">Read</span>${docHTML(sc.doc)}<h2 class="prompt" style="font-size:24px">${esc(sc.q)}</h2>${optsHTML(sc.opts)}`;
    wireOpts(sc);
  },

  type(sc, st, retry){
    st.innerHTML = `${retry}<span class="mono kicker">${sc.audio ? "Dictation" : "Write"}</span>${sc.audio ? playerHTML("") : ""}
      <h2 class="prompt">${esc(sc.q)}</h2>
      <input class="field" id="tf" name="eob-answer-${Date.now()}" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" data-gramm="false" aria-label="Your answer">
      ${sc.audio && !canSpeak ? `<p class="note">No voices on this device. The word is: ${esc(clip(sc.audio).text)}</p>` : ""}`;
    let run = null; if (sc.audio) run = wirePlayer(rate => playClip(sc.audio, {rate}));
    checkBtn(() => sc.accept.some(a => norm(a) === norm($("#tf").value)), {answer: sc.accept[0], why: sc.why});
    $("#tf").oninput = () => enableCheck(!!$("#tf").value.trim());
    $("#tf").onkeydown = e => { if (e.key === "Enter" && !$("#go").disabled) $("#go").click(); };
    if (run) run(defRate());
  },

  shadow(sc, st, retry){ speakScreen(sc, st, retry, false); },
  role(sc, st, retry){ speakScreen(sc, st, retry, true); }
};

function speakScreen(sc, st, retry, isRole){
  const model = clip(sc.model);
  const cue = isRole && sc.cue ? clip(sc.cue) : null;
  const canCheck = !!SR && !srOffline;
  st.innerHTML = `${retry}<span class="mono kicker">${isRole ? "Role-play" : "Shadowing"}</span>
    ${!isRole || cue ? playerHTML(cue ? (cue.radio ? (L.radioChannel || "VHF") : voiceName(cue.voice)) : "") : ""}
    ${sc.situation ? `<p class="sub">${esc(sc.situation)}</p>` : ""}
    <h2 class="prompt">${esc(isRole ? sc.task : "Listen, then say it out loud.")}</h2>
    ${!isRole ? `<p class="say">${esc(model.text)}</p><p class="sub">${esc(model.es || "")}</p>` : ""}
    <div class="mic-row">
      <button class="mic" id="mic" aria-label="${canCheck ? "Speak and check" : "Record yourself"}">${I.mic}</button>
      <div class="mic-side"><div id="micInfo" class="note">${canCheck ? "Tap and speak. The app checks your answer." : "Tap to record yourself."}</div>
        ${canCheck ? `<button class="chip-btn" id="recAlt">⏺ Record and compare instead</button>` : ""}</div>
    </div>
    <div class="panel sr-result" id="srRes" hidden aria-live="polite"></div>
    <div class="reveal" id="rev" hidden><span class="mono kicker">Model answer</span><p class="say" style="font-size:24px">${esc(model.text)}</p>
      <div class="play-row"><button class="chip-btn" id="hearModel">${I.spk} Hear the model</button><button class="chip-btn" id="hearMe" hidden>${I.spk} Hear yourself</button></div>
      <p class="sub">${esc(model.es || "")}</p></div>`;
  if (!isRole) wirePlayer(rate => playClip(sc.model, {rate}))(defRate());
  else if (cue) wirePlayer(rate => playClip(sc.cue, {rate}))(defRate());
  $("#hearModel").onclick = () => playClip(sc.model);
  setBar(`<button class="cta" disabled>Say it first</button>`);
  const recordMode = msg => {
    const alt = $("#recAlt"); if (alt) alt.remove();
    $("#mic").setAttribute("aria-label", "Record yourself");
    $("#micInfo").textContent = msg || "Tap to record yourself.";
    setupMic(() => { $("#rev").hidden = false; selfRate(sc); });
  };
  if (!canCheck) { recordMode(); return; }
  $("#recAlt").onclick = () => recordMode("Tap to record. Then compare with the model.");
  setupCheck(sc, model, recordMode);
}

/* ---------- speech recognition: "Check my answer" ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
let srOffline = false;
const CONTRACT = {"it's":"it is","its":"it is","whats":"what is","wheres":"where is","thats":"that is","theres":"there is","that's":"that is","what's":"what is","where's":"where is","who's":"who is","there's":"there is",
  "i'm":"i am","you're":"you are","we're":"we are","they're":"they are","he's":"he is","she's":"she is",
  "can't":"can not","cannot":"can not","don't":"do not","doesn't":"does not","isn't":"is not","aren't":"are not","won't":"will not",
  "i've":"i have","we've":"we have","i'll":"i will","we'll":"we will","let's":"let us","ok":"okay","alfa":"alpha","juliett":"juliet","xray":"x ray"};
const DIGIT = ["zero","one","two","three","four","five","six","seven","eight","nine"];
const TEENS = ["ten","eleven","twelve","thirteen","fourteen","fifteen","sixteen","seventeen","eighteen","nineteen"];
const TENS = ["","","twenty","thirty","forty","fifty","sixty","seventy","eighty","ninety"];
const num2 = n => n < 10 ? DIGIT[n] : n < 20 ? TEENS[n - 10] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + DIGIT[n % 10] : "");
/* numbers the way they are said: 18 → eighteen, 1130 / 11:30 → eleven thirty, 1400 → fourteen hundred,
   0730 → zero seven thirty, 2003 → two thousand and three */
function sayNumbers(t, years){
  return t.replace(/\b(\d{1,2}):?(\d{2})\b|\b\d+\b/g, (m, h, mm) => {
    if (years && /^20\d\d$/.test(m)) return ` two thousand ${+m.slice(2) ? "and " + num2(+m.slice(2)) : ""} `;
    if (h == null && m.length <= 2) return ` ${num2(+m)} `;
    if (h == null && m.length === 4) { h = m.slice(0, 2); mm = m.slice(2); }
    if (h == null) return m;
    const hh = h.length === 2 && h[0] === "0" ? "zero " + DIGIT[+h[1]] : num2(+h);
    const mi = mm === "00" ? "hundred" : mm[0] === "0" ? "zero " + DIGIT[+mm[1]] : num2(+mm);
    return ` ${hh} ${mi} `;
  });
}
function words(s, spoken){
  let t = String(s).toLowerCase().replace(/[’`]/g, "'");
  if (spoken) t = sayNumbers(t, spoken === "y");
  t = t.replace(/\d/g, d => " " + DIGIT[d] + " ").replace(/\bniner\b/g, "nine");
  t = t.replace(/[^a-z'\s]/g, " ").split(/\s+/).filter(Boolean).map(w => CONTRACT[w] || w.replace(/'/g, "")).join(" ");
  return t.split(/\s+/).filter(Boolean);
}
/* which target words appear in order in what was heard (longest common subsequence) */
function matchWords(target, heard){
  const n = target.length, m = heard.length, dp = Array.from({length: n + 1}, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = target[i] === heard[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ok = new Array(n).fill(false); let i = 0, j = 0;
  while (i < n && j < m) { if (target[i] === heard[j]) { ok[i] = true; i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++; }
  return ok;
}
/* "portside" or "port side", "lifejacket" or "life jacket": the recogniser writes compounds either way,
   and they sound the same. Rewrite what was heard so it is split the way the target is. */
function joinLikeTarget(tw, hw){
  const tset = new Set(tw), pairs = new Map();
  for (let i = 0; i < tw.length - 1; i++) pairs.set(tw[i] + tw[i + 1], [tw[i], tw[i + 1]]);
  const out = [];
  for (let j = 0; j < hw.length; j++) {
    const two = j < hw.length - 1 ? hw[j] + hw[j + 1] : "";
    if (two && tset.has(two) && !tset.has(hw[j])) { out.push(two); j++; continue; }
    if (pairs.has(hw[j]) && !tset.has(hw[j])) { out.push(...pairs.get(hw[j])); continue; }
    out.push(hw[j]);
  }
  return out;
}
function bestMatch(targets, alternatives){
  let best = null;
  for (const t of targets) {
    const tw = words(t);
    for (const h of alternatives.flatMap(a => /\d/.test(a) ? [[a, false], [a, "t"], [a, "y"]] : [[a, false]])) {
      const hw = joinLikeTarget(tw, words(h[0], h[1])), ok = matchWords(tw, hw);
      const hits = ok.filter(Boolean).length, extra = Math.max(0, hw.length - hits);
      const score = hits / tw.length - extra * 0.02;
      if (!best || score > best.score) best = {target: t, tw, ok, heard: h[0], score, hits, extra};
    }
  }
  return best;
}
function setupCheck(sc, model, recordMode){
  const mic = $("#mic"), info = $("#micInfo"), res = $("#srRes");
  const targets = [model.text].concat(sc.accept || []);
  let rec = null, listening = false, gotResult = false;
  const stopUI = () => { listening = false; mic.classList.remove("rec"); mic.innerHTML = I.mic; };
  mic.onclick = () => {
    if (listening) { try { rec.stop(); } catch (e) {} return; }
    stopAll();
    rec = new SR(); rec.lang = "en-GB"; rec.interimResults = true; rec.maxAlternatives = 5; rec.continuous = false;
    liveSR = rec; micUsed = true;
    gotResult = false; listening = true;
    mic.classList.add("rec"); mic.innerHTML = I.stop; info.textContent = "Listening… speak now.";
    res.hidden = false; res.innerHTML = `<span class="note">…</span>`;
    rec.onresult = e => {
      const r = e.results[e.results.length - 1];
      if (!r.isFinal) { res.innerHTML = `<span class="mono kicker">Hearing</span><p class="heard">${esc(r[0].transcript)}</p>`; return; }
      gotResult = true;
      const alts = Array.from(r).map(a => a.transcript);
      showCheck(sc, bestMatch(targets, alts));
    };
    rec.onerror = e => {
      stopUI();
      if (e.error === "no-speech" || e.error === "aborted") { info.textContent = "I didn't hear anything. Tap and try again."; res.hidden = true; return; }
      if (e.error === "network") { srOffline = true; res.hidden = true; recordMode("Checking needs internet. Record yourself and compare instead."); return; }
      if (e.error === "not-allowed" || e.error === "service-not-allowed") { res.hidden = true; recordMode("Microphone not allowed. Say it out loud, then tap."); return; }
      info.textContent = "Something went wrong. Tap and try again.";
    };
    rec.onend = () => { if (liveSR === rec) { liveSR = null; releaseMic(); } if (listening && !gotResult) { info.textContent = "I didn't catch that. Tap and try again."; if (res.innerHTML.includes("…")) res.hidden = true; } stopUI(); };
    try { rec.start(); } catch (e) { stopUI(); recordMode(); }
  };
}
function showCheck(sc, m){
  const res = $("#srRes"), info = $("#micInfo");
  const missing = m.tw.filter((w, i) => !m.ok[i]);
  const level = m.hits === m.tw.length && m.extra <= 2 ? "ok" : m.score >= .6 ? "almost" : "no";
  res.innerHTML = `<span class="mono kicker">We heard</span><p class="heard">"${esc(m.heard)}"</p>
    <span class="mono kicker">Target</span><p class="target">${m.tw.map((w, i) => `<span class="${m.ok[i] ? "w-ok" : "w-miss"}">${esc(w)}</span>`).join(" ")}</p>`;
  $("#rev").hidden = false;
  info.textContent = "Tap to try again.";
  if (sc.oral && !sc.counted) { sc.counted = true; S.oralN++; if (level === "ok") S.oralOk++; }
  if (level === "ok") {
    clearReview(sc.rk);
    setBar(`<div class="verdict" role="status"><b>Clear and correct.</b><span>That's what a listener on board would hear.</span></div><button class="cta" id="go">Continue</button>`, "ok");
    $("#go").onclick = next;
  } else {
    const msg = level === "almost" ? `Missing: <strong>${esc(missing.join(", "))}</strong>` : "Not clear yet. Listen to the model and try again.";
    setBar(`<div class="verdict" role="status"><b>${level === "almost" ? "Almost." : "Try again."}</b><span>${msg}</span></div>
      <div class="self"><button class="opt" id="later">Continue</button><button class="cta" id="retryNow" style="flex:1">Try again</button></div>`, "bad");
    $("#retryNow").onclick = () => { setBar(`<button class="cta" disabled>Say it again</button>`); $("#mic").click(); };
    $("#later").onclick = () => { addReview(sc.rk, sc.type); if (!sc.retry && !isExam()) S.queue.push({...sc, retry: true}); next(); };
  }
}

/* Microphone: works on the published app (https). Elsewhere: "say it, then compare". */
let micStream = null, micBlocked = false;
function setupMic(onDone){
  const mic = $("#mic"), info = $("#micInfo"); let rec = null, chunks = [], url = null;
  const fallback = msg => {
    mic.innerHTML = I.check; mic.setAttribute("aria-label", "I said it");
    info.innerHTML = msg || "Say it out loud now, then tap.";
    mic.onclick = () => { mic.disabled = true; onDone(); };
  };
  if (micBlocked || !navigator.mediaDevices || !window.MediaRecorder) { fallback(); return; }
  mic.onclick = async () => {
    if (rec && rec.state === "recording") { rec.stop(); return; }
    stopAll();
    try { micStream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false}}); }
    catch (e) { micBlocked = true; fallback("Microphone not available here. Say it out loud, then tap."); return; }
    micUsed = true; chunks = [];
    rec = new MediaRecorder(micStream);
    rec.ondataavailable = e => chunks.push(e.data);
    rec.onstop = () => {
      releaseMic(); audioDirty = true;
      if (!mic.isConnected) return;   /* left the screen while recording */
      mic.classList.remove("rec"); mic.innerHTML = I.mic; info.textContent = "Tap to record again.";
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(new Blob(chunks, {type: rec.mimeType}));
      const hm = $("#hearMe"); hm.hidden = false; hm.onclick = () => { stopAll(); const a = new Audio(url); a.play().catch(() => {}); };
      onDone();
    };
    rec.start(); mic.classList.add("rec"); mic.innerHTML = I.stop; info.textContent = "Recording… tap to stop.";
  };
}
function selfRate(sc){
  setBar(`<div class="verdict"><b style="color:var(--ink)">How did it go?</b><span>Compare your version with the model.</span></div>
    <div class="self"><button class="opt" id="again">Not yet</button><button class="cta" id="gotit" style="flex:1">Got it</button></div>`);
  $("#gotit").onclick = () => { clearReview(sc.rk); next(); };
  $("#again").onclick = () => { addReview(sc.rk, sc.type); if (!sc.retry && !isExam()) S.queue.push({...sc, retry: true}); next(); };
}

function finish(){
  stopAll();
  if (S.drill) { finishDrill(); return; }
  if (S.review) { finishReview(); return; }
  const s = S.sess, p = lessonProgress(L.n);
  if (!p.done.includes(s.id)) p.done.push(s.id);
  const pct = S.graded ? Math.round(S.firstRight / S.graded * 100) : null;
  p.scores = p.scores || {};
  if (pct !== null) p.scores[s.id] = pct;
  saveProgress(); syncProgress(false);
  $("#prog").style.width = "100%";
  const nextIdx = L.sessions.findIndex(x => !p.done.includes(x.id));
  $("#stage").innerHTML = `<div class="result"><span class="mono kicker">${esc(s.skill)} · done</span>
    ${pct !== null ? `<div class="score">${pct}%</div><p style="margin:0">${S.firstRight} of ${S.graded} right the first time.${S.missed ? " The ones you missed came back once." : ""}</p>` : `<h2 class="prompt" style="font-size:40px">Session done</h2>`}
    <h2 class="prompt">${esc(s.title)}</h2></div>
    ${!isStandalone() && !lsGet(INSTALL_ASKED_KEY) ? installCardHTML("session") : ""}`;
  if (!isStandalone() && !lsGet(INSTALL_ASKED_KEY)) { lsSet(INSTALL_ASKED_KEY, "1"); wireInstall(); }
  setBar(`<button class="cta" id="go">${nextIdx > -1 ? "Next: " + esc(L.sessions[nextIdx].title) : "Lesson summary"}</button>`, "ok");
  $("#go").onclick = () => { if (nextIdx > -1) startSession(nextIdx); else { navReplace({v: "done", n: L.n}, "#l" + L.n); viewLessonDone(); } };
}

/* =========================================================
   LESSON LOADING (shared by lessons and review)
   ========================================================= */
const LESSON_CACHE = {};
async function loadLesson(n){
  if (L && L.n === n) return;
  if (!LESSON_CACHE[n]) LESSON_CACHE[n] = await getJSON(`lessons/lesson-${pad(n)}.json`);
  L = LESSON_CACHE[n];
  PLATE_SVG = "";
  if (L.plate && L.plate.svg) { try { const r = await fetch(L.plate.svg); if (r.ok) PLATE_SVG = await r.text(); } catch (e) {} }
}

/* =========================================================
   REVIEW — the screens the learner got wrong, across lessons
   ========================================================= */
async function startReview(){
  stopAll(); clearBar();
  app.innerHTML = `<p class="loading">Preparing your review…</p>`;
  const items = [];
  try {
    for (const {k, t} of reviewList().slice()) {
      const [n, sid, i] = k.split("|");
      await loadLesson(+n);
      const sess = L.sessions.find(x => x.id === sid), scr = sess && sess.screens[+i];
      if (!scr || scr.type !== t) { clearReview(k); continue; }   /* the lesson changed since the miss */
      items.push({...scr, ln: +n, rk: k});
    }
  } catch (e) {
    app.innerHTML = `<div class="home"><p>The review could not be loaded. Check your connection and try again.</p><button class="cta" id="home">Back</button></div>`;
    $("#home").onclick = navBack; return;
  }
  if (!items.length) { navBack(); return; }
  S = {review: true, drill: null, i: -1, sess: null, pos: 0, graded: 0, firstRight: 0, missed: 0, queue: items};
  openPlayer();
  render();
}
function finishReview(){
  $("#prog").style.width = "100%";
  const left = reviewList().length, n = new Set(S.queue.map(x => x.rk)).size;
  $("#stage").innerHTML = `<div class="result"><span class="mono kicker">Review · done</span>
    <h2 class="prompt" style="font-size:40px">${n} ${n === 1 ? "item" : "items"} checked</h2>
    <p style="margin:0">${left ? `${left} still to fix. They come back next time.` : "Nothing left to fix. Well done."}</p></div>`;
  setBar(`<button class="cta" id="go">Back to home</button>`, "ok");
  $("#go").onclick = () => goHome();
}

/* =========================================================
   LESSON SUMMARY — after the last session of a lesson
   ========================================================= */
function viewLessonDone(){
  stopAll(); clearBar();
  const p = lessonProgress(L.n), scores = Object.values(p.scores || {});
  const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
  const mod = COURSE.modules.find(m => m.lessons.some(l => l.n === L.n));
  const all = COURSE.modules.flatMap(m => m.lessons);
  const nxt = all[all.findIndex(l => l.n === L.n) + 1];
  const modDone = mod.lessons.every(l => { const q = progress["l" + l.n]; return q && q.done.length >= 6; });
  const toReview = reviewList().filter(r => r.k.startsWith(L.n + "|")).length;
  const words = Object.keys(L.words || {}).length;
  app.innerHTML = `<div class="home lesson-done">
    <span class="mono kicker">Lesson ${L.n} · complete</span>
    <h2 class="done-title">${esc(L.title)}</h2>
    <div class="done-stats">
      <div><b>${avg !== null ? avg + "%" : "–"}</b><span>right the first time</span></div>
      <div><b>${words}</b><span>words</span></div>
      <div><b>${toReview}</b><span>to review</span></div>
    </div>
    ${modDone ? `<div class="panel module-done"><span class="mono kicker">Module ${mod.n} · complete</span><h3>${esc(mod.title)}</h3>
      <p class="sub" style="margin:6px 0 10px">Check what you learned: 15 questions, 80% to pass.</p><button class="chip-btn" id="modTest">Take the Module ${mod.n} test</button></div>` : ""}
    ${nxt && nxt.ready ? `<button class="cta" id="nextL">Next: Lesson ${nxt.n} · ${esc(nxt.title)}</button>` : nxt ? `<p class="note">Lesson ${nxt.n} is coming soon.</p>` : ""}
    <section class="panel fb-quick" id="fbq"><b>How was this lesson?</b><span class="sub">Your opinion helps make the course better.</span>
      ${starsHTML()}<textarea class="field fb-text" id="fbqText" rows="3" placeholder="Anything to improve? (optional)" hidden></textarea>
      <button class="chip-btn" id="fbqSend" hidden>Send</button></section>
    <button class="chip-btn" id="allL" style="align-self:center">All lessons</button>
  </div>`;
  const getV = wireStars($("#fbq"), () => { $("#fbqText").hidden = false; $("#fbqSend").hidden = false; });
  $("#fbqSend").onclick = () => {
    sendFeedback({rating: getV(), comment: $("#fbqText").value, where: `Lesson ${L.n} · ${L.title}`});
    $("#fbq").innerHTML = `<b>Thank you.</b><span class="sub">Your opinion was sent${navigator.onLine ? "" : " (it goes out when you have signal)"}.</span>`;
  };
  if ($("#nextL")) $("#nextL").onclick = () => goHome(() => openLessonNav(nxt.n));
  $("#allL").onclick = () => goHome(() => tabNav("lessons"));
  if ($("#modTest")) $("#modTest").onclick = () => { navReplace({v: "drill"}); startDrill("test", mod.n); };
  setTabs("lessons");
  window.scrollTo(0, 0);
}

/* =========================================================
   WELCOME — first time only
   ========================================================= */
function markWelcomeSeen(){ try { localStorage.setItem(WELCOME_KEY, "1"); } catch (e) {} }
function viewWelcome(){
  stopAll(); clearBar();
  document.documentElement.classList.add("dark-page");
  app.innerHTML = `<div class="welcome2">
    <header class="w-hero">
      <img src="img/l01/hero.jpg" alt="" onerror="this.remove()">
      <div class="w-brand">${I.wheel}<span>English on Board</span></div>
      <h1>El inglés que se habla<br>en el puente.</h1>
    </header>
    <div class="w-body">
      <p class="w-lede">Para oficiales y cadetes de cubierta que quieren <b>entender y hacerse entender a bordo</b>: con el capitán, en la VHF y con el práctico.</p>
      <ul class="w-why">
        <li><b>Escuchás situaciones reales</b><span>órdenes, relevos de guardia, llamadas por radio con estática</span></li>
        <li><b>Hablás en voz alta</b><span>el celular te escucha y te dice si se entendió</span></li>
        <li><b>Sin señal, a bordo</b><span>se instala en el celular y funciona offline</span></li>
      </ul>
      <section class="w-author">
        <span class="mono">Quién lo hizo</span>
        <p>Soy Bianca Tortore, oficial de puente. Navego desde 2014 en buques con tripulaciones mixtas, donde todo se habla en inglés. Armé el curso con lo que a mí me sirvió a bordo, y con lo que aprendí estudiando idiomas sobre qué funciona para aprender.</p>
      </section>
      <span class="mono w-kicker">El viaje de Diego · Houston → Marsella</span>
      <ol class="w-voyage" aria-label="El viaje de Diego">
        <li class="on"><span class="mono">Día 1 · Houston</span><p>Diego embarca, nervioso. <q>Sorry, can you say that again?</q></p></li>
        <li><span class="mono">Día 8 · Atlántico</span><p>Zafarranchos, guardias en el puente, reportes por radio.</p></li>
        <li><span class="mono">Día 14 · Marsella</span><p>Al timón con el práctico. <q>Well done, cadet.</q></p></li>
      </ol>
      <button class="w-skip" id="wSkip">¿Ya empezaste? Ir a las lecciones</button>
      <p class="w-meta mono">Módulo 1 gratis · ${allLessons().length} lecciones en ${COURSE.modules.length} módulos · sin señal</p>
      <p class="w-price">Curso completo: <b>US$ ${USD()}</b> pago único${PESOS() ? ` · en Argentina <b>$ ${ars(PESOS().price)}</b> (cadetes y pilotines $ ${ars(cadetARS())})` : ""} · para siempre · <a href="/course">temario y precios</a></p>
      ${betaNoteHTML("es")}
      ${installCardHTML("welcome")}
    </div>
  </div>`;
  wireInstall();
  setBar(`<button class="cta w-go" id="wStart">${I.play}<span>Empezar gratis</span></button>`, "w-bar");
  $("#wStart").onclick = () => { markWelcomeSeen(); goHome(() => openLessonNav(1)); };
  $("#wSkip").onclick = () => { markWelcomeSeen(); goHome(); };
  window.scrollTo(0, 0);
}

/* =========================================================
   BOOT
   ========================================================= */
(async function boot(){
  try { COURSE = await getJSON("course.json"); }
  catch (e) { app.innerHTML = `<p class="loading">The course could not be loaded. Check your connection and reload.</p>`; return; }
  /* beta: only the open modules can be used; preview mode (for the author) opens everything ready */
  if (ACC()) await Promise.race([accountPull(), new Promise(r => setTimeout(r, 2500))]);
  /* modules outside the free ones: open for the author's preview and for accounts with the full course */
  const open = COURSE.beta && COURSE.beta.openModules;
  if (open && !PREVIEW && !hasFull()) COURSE.modules.forEach(m => {
    if (!open.includes(m.n)) { m.paid = m.lessons.some(l => l.ready); m.lessons.forEach(l => { l.ready = false; }); }
  });
  syncProgress(true); flushOutbox();
  setTimeout(saveForOffline, 300);
  window.addEventListener("online", () => setTimeout(saveForOffline, 1500));
  if (navState().v === "session" && await resumeAfterReload()) { registerSW(); return; }
  if (navState().v === "cert" || navState().v === "certform") { showState(navState()); registerSW(); return; }
  const m = /^#l(\d+)$/.exec(location.hash);
  const ready = m && COURSE.modules.some(mod => mod.lessons.some(l => l.n === +m[1] && l.ready));
  let fresh = false;
  try { fresh = !localStorage.getItem(WELCOME_KEY) && Object.keys(progress).length === 0; } catch (e) {}
  if (ready) { history.replaceState({v: "home", d: 0}, "", PATH()); openLessonNav(+m[1]); }
  else if (fresh) { history.replaceState({v: "welcome", d: 0}, "", PATH()); viewWelcome(); }
  else { history.replaceState({v: "home", d: 0}, "", PATH()); viewHome(); }
  registerSW();
})();
function registerSW(){
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    try { navigator.serviceWorker.register("sw.js").catch(() => {}); } catch (e) {}
  }
}
