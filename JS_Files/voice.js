/* "Talk to Me": a live voice conversation with a Gemini-powered assistant.

   Flow
   1. Ask the backend (Render) for a short-lived token. The backend picks one of
      the Gemini keys, so the real key never reaches this page.
   2. Open a Gemini Live session straight from the browser (Google's JS SDK).
   3. Stream the microphone to Gemini (16 kHz PCM) and play its spoken answer
      (24 kHz PCM). The visitor can interrupt at any time.
   4. When Gemini needs facts it calls search_portfolio; we run that on the
      backend (same index as the text chat) and hand the result back.

   If a session breaks in its first seconds (a key out of quota, say) we ask the
   backend for a fresh token, which rotates to another key, and try again.

   The SDK is loaded only when someone presses Start. Its address is in
   data-sdk on #talkRoot, so it can be changed without touching this file. */
(function () {
  'use strict';

  var root = document.getElementById('talkRoot');
  if (!root) return;

  var BACKEND = (function () {
    var local = location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    return local ? 'http://127.0.0.1:8000' : 'https://myhome-zb8s.onrender.com';
  })();
  var SDK_URL = root.getAttribute('data-sdk') || 'https://esm.run/@google/genai';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    orb: $('talkOrb'), art: $('talkArt'), wake: $('talkWake'), teach: $('talkTeach'), cards: $('talkCards'),
    files: $('talkFiles'), filesHead: document.querySelector('.talk-files-head'),
    side: document.querySelector('.talk-side'), orbwrap: document.querySelector('.talk-orbwrap'),
    modes: document.querySelector('.talk-modes'), langs: $('talkLangs'),
    interview: $('talkInterview'), status: $('talkStatus'), hint: $('talkHint'),
    log: $('talkLog'), langs: $('talkLangs'), suggest: $('talkSuggest'),
    consent: $('talkConsent'), contact: $('talkContact'), unavailable: $('talkUnavailable'),
    stage: $('talkStage'), openChat: $('talkOpenChat'), end: $('talkEnd')
  };

  var state = 'idle';           // idle | connecting | listening | thinking | speaking | ended | error
  var lang = 'auto';            // follow whatever the visitor speaks
  var spoken = '';              // the language being spoken right now, in auto mode
  var heard = '';               // what the last transcript looked like
  var LANG_NAME = { auto: '', en: 'English', ta: 'Tamil', hi: 'Hindi', fr: 'French', ja: 'Japanese' };
  var session = null, tokenInfo = null, startedAt = 0, ready = false, retries = 0, closing = false;
  var micCtx = null, micStream = null, micNode = null, outCtx = null, outGain = null, outAnalyser = null;
  var nextPlay = 0, playing = new Set(), micLevel = 0;
  var curUser = null, curBot = null, pendingTools = 0, sdk = null, byeTimer = 0;
  var freqBins = new Uint8Array(128), botSaid = '', turnText = '', interviewMode = false;
  try { interviewMode = localStorage.getItem('gwen-mode') === 'interview'; } catch (e) {}

  /* ---------------------------------------------------------------- UI */
  var STATUS = {
    idle: 'Tap the fire to talk',
    connecting: 'Connecting…',
    listening: 'Listening…',
    thinking: 'Thinking…',
    speaking: 'Speaking… (talk to interrupt)',
    ended: 'Conversation ended. Tap the fire to talk again',
    error: ''
  };
  function setState(s, msg) {
    state = s;
    // the phrase is only promised while the wake word is actually listening
    STATUS.idle = (!wakeOff && window.WakeWord && window.WakeWord.running())
      ? 'Tap the fire, or say \u201c' + WAKE_PHRASE + '\u201d' : 'Tap the fire to talk';
    root.setAttribute('data-state', s);
    if (window.TalkPhoenix) window.TalkPhoenix.setState(s === 'error' ? 'ended' : s);
    var base = msg || STATUS[s] || '';
    var live = (s === 'listening' || s === 'speaking' || s === 'thinking');
    var name = LANG_NAME[lang] || LANG_NAME[spoken] || '';
    els.status.textContent = (live && name) ? base + ' \u00b7 ' + name : base;
    els.orb.setAttribute('aria-pressed', (s !== 'idle' && s !== 'ended' && s !== 'error') ? 'true' : 'false');
    els.orb.setAttribute('aria-label', (s === 'idle' || s === 'ended' || s === 'error') ? 'Start talking' : 'Stop the conversation');
    if (els.end) els.end.hidden = (s === 'idle' || s === 'ended' || s === 'error');
  }
  function fail(msg) { teardown(); setState('error', msg); }

  function bubble(who, text) {
    var d = document.createElement('div');
    d.className = 'talk-msg talk-' + who;
    d.textContent = text || '';
    els.log.appendChild(d);
    els.log.hidden = false;
    els.log.scrollTop = els.log.scrollHeight;
    return d;
  }
  function addText(which, text) {
    if (!text) return;
    if (which === 'user') {
      curBot = null; if (!curUser) curUser = bubble('user', '');
      curUser.textContent += text;
    } else {
      curUser = null; if (!curBot) { curBot = bubble('bot', ''); turnText = ''; }
      // Gemini sends the transcript in pieces and sometimes repeats the whole
      // utterance at the end, occasionally reworded. Take only what is new.
      var add = String(text);
      if (turnText && turnText.indexOf(add.trim()) >= 0 && add.trim().length > 12) add = '';
      else if (add.indexOf(turnText) === 0 && turnText) add = add.slice(turnText.length);
      turnText += add;
      curBot.textContent = tidy(turnText);
      collapseRepeat();
      if (!cardTimer) cardTimer = setTimeout(function () { cardTimer = 0; syncCards(); }, 250);
    }
    els.log.scrollTop = els.log.scrollHeight;
  }

  // Gwen sometimes answers, looks something up, and answers again. As soon as
  // what she is saying now is recognisably what she already said, the older
  // bubble goes, so the transcript carries it once.
  function collapseRepeat() {
    if (words(turnText).length < 12) return;
    var msgs = els.log.querySelectorAll('.talk-bot');
    for (var i = msgs.length - 2; i >= 0 && i >= msgs.length - 4; i--) {
      if (msgs[i] === curBot) continue;
      if (alreadySaid(msgs[i].textContent, turnText) > 0.85) { msgs[i].remove(); return; }
    }
  }
  // how much of what is being said now was in that earlier reply
  function alreadySaid(older, now) {
    var wa = words(now), wb = words(older);
    if (!wa.length || !wb.length) return 0;
    var seen = {}, hit = 0;
    wb.forEach(function (w) { seen[w] = (seen[w] || 0) + 1; });
    wa.forEach(function (w) { if (seen[w]) { seen[w]--; hit++; } });
    return hit / wa.length;
  }

  function words(t) { return t.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f\u0900-\u0fff\u3040-\u9fff\s]/g, ' ').split(/\s+/).filter(Boolean); }
  function overlap(a, b) {
    var wa = words(a), wb = words(b);
    if (!wa.length || !wb.length) return 0;
    var seen = {}, hit = 0;
    wa.forEach(function (w) { seen[w] = (seen[w] || 0) + 1; });
    wb.forEach(function (w) { if (seen[w]) { seen[w]--; hit++; } });
    return hit / Math.max(wa.length, wb.length);
  }
  // one turn, minus any sentence that merely repeats an earlier one
  function tidy(t) {
    var parts = String(t).split(/(?<=[.!?\u3002\uff01\uff1f])\s+/), out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      if (!p) continue;
      var dup = out.some(function (q) { return overlap(q, p) > 0.72; });
      if (!dup) out.push(p);
    }
    return out.join(' ');
  }  // Gemini sometimes repeats a reply's transcript as one final chunk, which would
  // show the same sentence twice. If the last two replies overlap, keep the longer.
  // and if a whole reply comes round twice as two bubbles, keep the fuller one
  function dedupe() {
    var msgs = els.log.querySelectorAll('.talk-bot');
    if (msgs.length < 2) return;
    var last = msgs[msgs.length - 1], tl = last.textContent.trim();
    if (!tl) return;
    // compare against the last few replies, not only the one before: Gemini
    // sometimes repeats an answer a turn or two later, slightly reworded
    for (var i = msgs.length - 2; i >= 0 && i >= msgs.length - 4; i--) {
      var prev = msgs[i], tp = prev.textContent.trim();
      if (!tp || overlap(tp, tl) < 0.72) continue;
      if (tl.length >= tp.length) { prev.remove(); }
      else { last.remove(); if (curBot === last) curBot = prev; }
      return;
    }
  }
  function showContact(text) {
    els.contact.hidden = false;
    var lines = String(text || '').split('\n').filter(Boolean);
    els.contact.innerHTML = '';
    lines.forEach(function (ln) {
      var m = ln.match(/^(Email|LinkedIn):\s*(.+)$/i);
      if (!m) return;
      var a = document.createElement('a');
      a.textContent = m[2];
      a.href = /email/i.test(m[1]) ? 'mailto:' + m[2] : m[2];
      if (!/email/i.test(m[1])) { a.target = '_blank'; a.rel = 'noopener'; }
      var p = document.createElement('p');
      var b = document.createElement('b'); b.textContent = m[1] + ' ';
      p.appendChild(b); p.appendChild(a); els.contact.appendChild(p);
    });
  }


  /* --------------------------------------------------------- backend calls */
  function getJSON(url, opts) {
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; });
    });
  }
  function logTurn(question, answer) {
    if (!question || !question.trim()) return;
    try {
      fetch(BACKEND + '/voice/log', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
        body: JSON.stringify({ question: question.slice(0, 500), answer: (answer || '').slice(0, 1500), lang: spoken || lang })
      }).catch(function () {});
    } catch (e) {}
  }

  function getToken(failedToken) {
    return getJSON(BACKEND + '/voice/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang: lang, mode: interviewMode ? 'interview' : '', failed_token: failedToken || null })
    });
  }

  // Render lets a free service fall asleep after a quiet spell, and the first
  // request then has to wait for it to get back up. A fetch that fails outright
  // here is almost always that, so wait and ask again instead of giving up.
  var WAKE_WAITS = [3000, 6000, 10000, 15000, 20000, 25000], lastPoke = 0;
  function pokeBackend() {
    if (Date.now() - lastPoke < 60000) return Promise.resolve(null);
    lastPoke = Date.now();
    return getJSON(BACKEND + '/voice/health').catch(function () { return null; });
  }
  function tokenWhenAwake(failedToken, n) {
    return getToken(failedToken).catch(function (err) {
      var i = n || 0;
      if (i >= WAKE_WAITS.length) { try { err.stage = 'token'; } catch (e) {} throw err; }
      setState('connecting', 'Waking the assistant\u2026');
      return new Promise(function (go) { setTimeout(go, WAKE_WAITS[i]); })
        .then(function () { return tokenWhenAwake(failedToken, i + 1); });
    });
  }

  /* ------------------------------------------------------------- audio out */
  function b64ToF32(b64) {
    var bin = atob(b64), n = bin.length >> 1, out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var v = (bin.charCodeAt(2 * i + 1) << 8) | bin.charCodeAt(2 * i);
      out[i] = (v & 0x8000 ? v - 0x10000 : v) / 32768;
    }
    return out;
  }
  function playChunk(b64) {
    if (!outCtx) return;
    var f32 = b64ToF32(b64);
    if (!f32.length) return;
    var buf = outCtx.createBuffer(1, f32.length, 24000);
    buf.copyToChannel(f32, 0);
    var src = outCtx.createBufferSource();
    src.buffer = buf; src.connect(outGain);
    var at = Math.max(outCtx.currentTime + 0.03, nextPlay);
    src.start(at); nextPlay = at + buf.duration;
    playing.add(src);
    src.onended = function () { playing.delete(src); if (!playing.size && state === 'speaking') setState('listening'); };
    if (state !== 'speaking' && state !== 'ended') setState('speaking');
  }
  function stopPlayback() {
    playing.forEach(function (s) { try { s.onended = null; s.stop(); } catch (e) {} });
    playing.clear(); nextPlay = 0;
  }

  /* -------------------------------------------------------------- mic in */
  var WORKLET = [
    'class Down extends AudioWorkletProcessor {',
    '  constructor(){ super(); this.r = sampleRate/16000; this.p = 0; this.sum = 0; this.n = 0; this.out = []; this.e = 0; this.c = 0; }',
    '  process(inputs){',
    '    var ch = inputs[0] && inputs[0][0]; if (!ch) return true;',
    '    for (var i = 0; i < ch.length; i++){',
    '      var x = ch[i]; this.sum += x; this.n++; this.e += x*x; this.c++; this.p += 1;',
    '      if (this.p >= this.r){ this.out.push(this.sum/this.n); this.sum = 0; this.n = 0; this.p -= this.r; }',
    '    }',
    '    if (this.out.length >= 640){',
    '      var a = new Int16Array(this.out.length);',
    '      for (var k = 0; k < a.length; k++){ var s = Math.max(-1, Math.min(1, this.out[k])); a[k] = s < 0 ? s*32768 : s*32767; }',
    '      this.port.postMessage({ pcm: a.buffer, level: Math.sqrt(this.e/Math.max(1,this.c)) }, [a.buffer]);',
    '      this.out = []; this.e = 0; this.c = 0;',
    '    }',
    '    return true;',
    '  }',
    '}',
    'registerProcessor("down16", Down);'
  ].join('\n');

  function bufToB64(buf) {
    var bytes = new Uint8Array(buf), s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function startMic() {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
    }).then(function (stream) {
      micStream = stream;
      var AC = window.AudioContext || window.webkitAudioContext;
      micCtx = new AC();
      var url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      return micCtx.audioWorklet.addModule(url).then(function () {
        URL.revokeObjectURL(url);
        var src = micCtx.createMediaStreamSource(stream);
        micNode = new AudioWorkletNode(micCtx, 'down16');
        micNode.port.onmessage = function (e) {
          micLevel = Math.min(1, e.data.level * 6);
          if (!session || !ready) return;
          try { session.sendRealtimeInput({ audio: { data: bufToB64(e.data.pcm), mimeType: 'audio/pcm;rate=16000' } }); } catch (err) {}
        };
        src.connect(micNode);                       // not connected to the speakers: no echo
        return micCtx.resume();
      });
    });
  }

  /* ---------------------------------------------------------------- cards
     As Gwen talks, anything she mentions that has a page of its own appears
     as a card in the transcript, so a visitor can click through instead of
     only hearing about it. The list lives in JSON_Files/voice-cards.json. */
  var CARDS = [], lastQuery = '', question = '', shown = [], CARD_MAX = 4;
  fetch('JSON_Files/voice-cards.json', { cache: 'no-cache' }).then(function (r) { return r.json(); })
    .then(function (j) { CARDS = (j && j.cards) || []; }).catch(function () {});

  // Score every card and take the best, rather than the first that matches at
  // all: a lookup about personal projects also mentions dashboards, and the
  // first-match rule gave the wrong card. What the visitor asked counts double.
  function cardScore(c, said, asked) {
    var best = 0;
    // a longer phrase is a surer match, but only up to a point: left uncapped,
    // one long phrase scored so far above the rest that it raised the bar and
    // hid the other things the same answer mentioned
    function lift(w) { return Math.min(w.length, 12) / 8; }
    function hit(where, weight) {
      (c.match || []).forEach(function (w) {
        if (where.indexOf(w.toLowerCase()) >= 0) best = Math.max(best, (3 + lift(w)) * weight);
      });
      (c.also || []).forEach(function (w) {
        if (where.indexOf(w.toLowerCase()) >= 0) best = Math.max(best, (2 + lift(w)) * weight);
      });
    }
    hit(said, 1); hit(asked, 2);
    return best;
  }
  function clean(t) { return ' ' + String(t || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ') + ' '; }
  // Everything the answer touches on, strongest first. The bar is relative to
  // the best match, so a passing mention inside a reply about something else
  // doesn't earn a card of its own.
  function cardsFor(said, asked) {
    var a = clean(said), b = clean(asked), found = [];
    for (var i = 0; i < CARDS.length; i++) {
      var sc = cardScore(CARDS[i], a, b);
      if (sc > 0) found.push({ card: CARDS[i], score: sc });
    }
    found.sort(function (x, y) { return y.score - x.score; });
    if (!found.length) return found;
    var bar = Math.max(found[0].score * 0.62, 3);
    return found.filter(function (f) { return f.score >= bar; }).slice(0, CARD_MAX);
  }

  // Cards are kept in step with what Gwen is saying as she says it, rather
  // than appearing once she has finished. Only the difference is applied, so
  // a card already on screen is never rebuilt underneath the visitor.
  function syncCards() {
    if (!els.cards || !CARDS.length) return;
    var keep = cardsFor(botSaid + ' ' + turnText, question + ' ' + lastQuery);
    if (!keep.length) return;
    var wanted = {}, i;
    keep.forEach(function (f) { wanted[f.card.id] = f.card; });

    for (i = shown.length - 1; i >= 0; i--) {
      if (!wanted[shown[i].id]) { shown[i].el.remove(); shown.splice(i, 1); }
    }
    var have = {};
    shown.forEach(function (s) { have[s.id] = true; });
    keep.forEach(function (f) {
      if (have[f.card.id]) return;
      shown.push({ id: f.card.id, el: cardEl(f.card), card: f.card });
      els.cards.appendChild(shown[shown.length - 1].el);
    });

    // with more than one card the photos take less room, so the whole set
    // stays in view instead of pushing the last card out of the column
    els.cards.classList.toggle('many', shown.length > 1);

    // the photos belong to the strongest card that has any
    var owner = null;
    for (i = 0; i < keep.length; i++) if (keep[i].card.gallery) { owner = keep[i].card; break; }
    if (!owner) { stopShots(); if (shotBox) { shotBox.remove(); shotBox = null; } shotOwner = ''; return; }
    if (shotOwner === owner.id) return;
    stopShots();
    if (shotBox) { shotBox.remove(); shotBox = null; }
    shotOwner = owner.id;
    var after = null;
    shown.forEach(function (sc) { if (sc.id === owner.id) after = sc.el; });
    loadShots(owner, after);
  }

  function cardEl(c) {
    var a = document.createElement('a');
    a.className = 'talk-card';
    a.href = c.doc || c.link || '#talk';
    if (c.doc) { a.target = '_blank'; a.rel = 'noopener'; }
    var eb = document.createElement('span'); eb.className = 'talk-card-eyebrow'; eb.textContent = c.eyebrow || '';
    var ti = document.createElement('strong'); ti.className = 'talk-card-title'; ti.textContent = c.title || '';
    var tx = document.createElement('span'); tx.className = 'talk-card-text'; tx.textContent = c.text || '';
    var go = document.createElement('span'); go.className = 'talk-card-go';
    go.textContent = c.doc ? 'Open the document \u2197' : 'Open \u2192';
    a.appendChild(eb); a.appendChild(ti); a.appendChild(tx); a.appendChild(go);
    return a;
  }

  function clearCards() {
    stopShots();
    clearTimeout(cardTimer); cardTimer = 0;
    shown = []; shotOwner = ''; shotBox = null;
    if (els.cards) els.cards.innerHTML = '';
  }

  /* ------------------------------------------------------------ the photos
     A section with pictures shows them in the column itself, under the link,
     rather than over the conversation: nothing has to be opened or dismissed
     while Gwen is still talking. A card with no pictures to find stays a
     plain link.                                                           */
  var shotTimer = 0, shotToken = 0, shotBox = null, shotOwner = '', cardTimer = 0;

  function stopShots() { clearInterval(shotTimer); shotTimer = 0; shotToken++; }

  function loadShots(c, after) {
    var mine = ++shotToken;
    var box = document.createElement('div');
    box.className = 'talk-shots';
    box.innerHTML = '<p class="talk-shots-wait">Loading photos\u2026</p>';
    shotBox = box;
    if (after && after.parentNode) after.parentNode.insertBefore(box, after.nextSibling);
    else els.cards.appendChild(box);
    fetch(c.gallery, { cache: 'no-cache' }).then(function (r) { return r.text(); }).then(function (raw) {
      if (mine !== shotToken) return;
      var shots = (raw.match(/"[^"]+\.(?:jpg|jpeg|png|webp)"/gi) || [])
        .map(function (q) { return q.slice(1, -1); })
        .filter(function (v, i, arr) { return arr.indexOf(v) === i; });
      if (!shots.length) { box.remove(); if (shotBox === box) shotBox = null; return; }  // a link on its own
      carousel(box, shots, c.title || '', mine);
    }).catch(function () { if (mine === shotToken) { box.remove(); if (shotBox === box) shotBox = null; } });
  }

  function carousel(box, shots, title, mine) {
    box.innerHTML = '';
    var i = 0, held = false;
    var frame = document.createElement('div'); frame.className = 'talk-shots-frame';
    var link = document.createElement('a'); link.className = 'talk-shots-link';
    link.target = '_blank'; link.rel = 'noopener'; link.title = 'Open this photo full size';
    var img = document.createElement('img'); img.alt = title; img.loading = 'lazy';
    link.appendChild(img);
    var prev = document.createElement('button'); prev.className = 'talk-shot-nav prev'; prev.type = 'button';
    prev.setAttribute('aria-label', 'Previous photo'); prev.textContent = '\u2039';
    var next = document.createElement('button'); next.className = 'talk-shot-nav next'; next.type = 'button';
    next.setAttribute('aria-label', 'Next photo'); next.textContent = '\u203a';
    var count = document.createElement('span'); count.className = 'talk-shots-count';

    function show(n) {
      i = (n + shots.length) % shots.length;
      img.src = shots[i];
      link.href = shots[i];
      count.textContent = (i + 1) + ' / ' + shots.length;
    }
    function step() { if (!held && mine === shotToken) show(i + 1); }
    prev.addEventListener('click', function () { show(i - 1); });
    next.addEventListener('click', function () { show(i + 1); });
    // it turns by itself so the photos can be watched hands-free, and waits
    // while anyone is actually looking at one
    box.addEventListener('mouseenter', function () { held = true; });
    box.addEventListener('mouseleave', function () { held = false; });

    frame.appendChild(link);
    if (shots.length > 1) { frame.appendChild(prev); frame.appendChild(next); }
    box.appendChild(frame); box.appendChild(count);
    show(0);
    clearInterval(shotTimer);
    if (shots.length > 1) shotTimer = setInterval(step, 4500);
  }

  /* ------------------------------------------------- which language is this?
     Gemini's own guess is unreliable for Indian-accented speech (it hears Hindi
     where Tamil was spoken), so the visitor's transcript decides instead: the
     script is proof, and for Latin text a short word list separates romanised
     Tamil and French from English. */
  var TANGLISH = /\b(naan|nee|neenga|avanga|avaru|avalo|enakku|unakku|ungaluku|irukku|irukkum|iruku|illa|illai|enna|yenna|epdi|eppadi|epadi|romba|konjam|venum|vendam|theriyuma|theriyum|sollu|sollunga|panni|pannunga|pathi|paathi|kekkanum|seri|vanakkam|nandri|aama|ama|appuram|apram|ippo|anga|inga|ennoda|avanoda|avaloda|ungaloda|da|la|ya)\b/i;
  var HINGLISH = /\b(ke|ki|ka)\s+(bare|baare)\s+mein\b|\b(batao|bataiye|bataye|kya|kaise|kaun|kahan|mujhe|aapko|unke|unki|uske|uski|hain|nahi|accha|theek|bahut|thoda|kitna|kyun)\b/i;
  var FRENCH = /\b(bonjour|salut|merci|oui|non|parle|parlez|pouvez|peux|quoi|quelle|quel|comment|pourquoi|est-ce|s'il|vous|elle|je|tu|nous|avec|dans|pour|ses|son|sa|une|des|les|c'est|qu'est)\b/i;
  function detect(text) {
    if (!text) return '';
    if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
    if (/[\u0900-\u097F]/.test(text)) return 'hi';
    if (/[\u3040-\u30FF\u4E00-\u9FFF]/.test(text)) return 'ja';
    var words = text.trim().split(/\s+/);
    if (words.length < 2 && text.trim().length < 7) return '';   // too little to judge
    if (TANGLISH.test(text)) return 'ta';
    if (HINGLISH.test(text)) return 'hi';
    if (FRENCH.test(text) || /[\u00e0\u00e2\u00e7\u00e8\u00e9\u00ea\u00ee\u00f4\u00f9\u00fb]/.test(text)) return 'fr';
    return 'en';
  }
  function follow(text) {
    if (lang !== 'auto' || !session || !ready) return;           // a chosen language wins
    heard += ' ' + text;
    if (heard.length > 400) heard = heard.slice(-400);
    question = heard;             // kept past turnComplete, so the card keeps its context
    var d = detect(heard);
    if (!d || d === spoken) return;
    var first = !spoken;
    spoken = d;
    setState(state);
    if (first && d === 'en') return;        // English is where she starts anyway
    steer(d);
  }

  // The note goes into the conversation without asking for a reply. Sent as
  // ordinary input it reads as a second question, and Gwen answers the first
  // one all over again - which is what used to put the same paragraph on the
  // screen twice.
  function steer(d) {
    var note = 'The visitor is speaking ' + LANG_NAME[d] + '. Reply in ' + LANG_NAME[d] +
      ' from now on, and keep following them if they change again. Do not mention this note.';
    try {
      if (session.sendClientContent) {
        session.sendClientContent({ turns: [{ role: 'user', parts: [{ text: note }] }], turnComplete: false });
      } else {
        session.sendRealtimeInput({ text: note });
      }
    } catch (e) {}
  }

  /* --------------------------------------------------------------- session */
  function handleMessage(m) {
    if (!m) return;
    if (m.setupComplete) { markReady(); }
    var sc = m.serverContent;
    if (sc) {
      markReady();
      if (sc.interrupted) { stopPlayback(); curBot = null; if (state === 'speaking') setState('listening'); }
      if (sc.inputTranscription && sc.inputTranscription.text) {
        // a new question: start the panel, the stored question and the lookups over
        if (!heard) { question = ''; lastQuery = ''; clearCards(); }
        addText('user', sc.inputTranscription.text); follow(sc.inputTranscription.text); maybeBye(sc.inputTranscription.text);
      }
      if (sc.outputTranscription && sc.outputTranscription.text) { addText('bot', sc.outputTranscription.text); botSaid += ' ' + sc.outputTranscription.text; }
      var parts = sc.modelTurn && sc.modelTurn.parts;
      if (parts) parts.forEach(function (p) { if (p.inlineData && p.inlineData.data) playChunk(p.inlineData.data); });
      if (sc.turnComplete) {
        dedupe();
        clearTimeout(cardTimer); cardTimer = 0;
        if (botSaid.trim()) { syncCards(); logTurn(heard || question, botSaid); }
        botSaid = ''; turnText = ''; heard = ''; curBot = null; curUser = null; if (!playing.size && !pendingTools && state !== 'ended') setState('listening'); }
    }
    if (m.toolCall && m.toolCall.functionCalls) m.toolCall.functionCalls.forEach(runTool);
    if (m.goAway) { finish('The conversation is wrapping up. Tap the orb to start another.'); }
  }
  function markReady() {
    if (ready) return;
    ready = true; retries = 0;
    if (state === 'connecting') setState('listening');
  }
  // Gwen ends the call herself through the end_call tool, which understands any
  // phrasing. These are only the unmistakable farewells, as a backstop. \b does
  // not work around Tamil, Devanagari or Japanese, so those are matched plainly,
  // and a bare "thanks" is left out: it is said mid-conversation all the time.
  var BYE_LATIN = /\b(bye|bye bye|byebye|goodbye|good bye|see you|see ya|catch you later|that'?s all for now|poitu varen|poyittu varen|poitu vaanga|appuram paakalam|alvida|au revoir|a bientot|sayonara|mata ne)\b/i;
  var BYE_OTHER = /(\u0baa\u0bcb\u0baf\u0bbf\u0b9f\u0bcd\u0b9f\u0bc1\s*\u0bb5\u0bb0\u0bc7\u0ba9\u0bcd|\u0b85\u0baa\u0bcd\u0baa\u0bc1\u0bb1\u0bae\u0bcd\s*\u0baa\u0bbe\u0bb0\u0bcd\u0b95\u0bcd\u0b95\u0bb2\u0bbe\u0bae\u0bcd|\u0905\u0932\u0935\u093f\u0926\u093e|\u092b\u093f\u0930\u0020\u092e\u093f\u0932\u0947\u0902\u0917\u0947|\u3055\u3088\u3046\u306a\u3089|\u307e\u305f\u306d|\u30d0\u30a4\u30d0\u30a4)/;
  function maybeBye(text) {
    if (!text || !session || !ready) return;
    if (!BYE_LATIN.test(text) && !BYE_OTHER.test(text)) return;
    byeTimer = setTimeout(function () { if (state !== 'idle' && state !== 'ended') finish('Thanks for stopping by. Tap the fire to talk again.'); }, 4200);
  }

  function runTool(call) {
    if (call.name === 'end_call') {
      if (session) { try { session.sendToolResponse({ functionResponses: [{ id: call.id, name: call.name, response: { output: 'ok' } }] }); } catch (e) {} }
      setTimeout(function () { finish('Thanks for stopping by. Tap the fire to talk again.'); }, 2600);
      return;
    }
    pendingTools++; setState('thinking');
    var args = call.args || {};
    var job = call.name === 'get_contact_info'
      ? getJSON(BACKEND + '/voice/contact')
      : getJSON(BACKEND + '/voice/search', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: String(args.query || '') })
        });
    job.then(function (j) {
      var text = j.result || 'No relevant information found.';
      if (call.name === 'get_contact_info') showContact(text);
      else lastQuery += ' ' + String(args.query || '');   // the card waits for the full answer
      return text;
    }).catch(function () { return 'The lookup failed. Suggest emailing anchana.techie@gmail.com.'; })
      .then(function (text) {
        pendingTools--;
        if (session) { try { session.sendToolResponse({ functionResponses: [{ id: call.id, name: call.name, response: { output: text } }] }); } catch (e) {} }
        if (!pendingTools && !playing.size && state === 'thinking') setState('listening');
      });
  }

  function openSession(info) {
    ready = false; closing = false;
    return sdk.GoogleGenAI
      ? new sdk.GoogleGenAI({ apiKey: info.token, httpOptions: { apiVersion: info.api_version } }).live.connect({
          model: info.model,
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: info.language_code
              ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: info.voice } }, languageCode: info.language_code }
              : { voiceConfig: { prebuiltVoiceConfig: { voiceName: info.voice } } },
            systemInstruction: info.instruction,
            tools: [{ functionDeclarations: info.tools }],
            inputAudioTranscription: {},
            outputAudioTranscription: {}
          },
          callbacks: {
            onopen: function () {},
            onmessage: handleMessage,
            onerror: function (e) { onDrop(e && e.message ? e.message : 'error'); },
            onclose: function (e) { onDrop(e && e.reason ? e.reason : 'closed'); }
          }
        })
      : Promise.reject(new Error('The voice library did not load.'));
  }

  /* The session ended by itself. Early on, that usually means a key problem. */
  function onDrop(reason) {
    if (closing || state === 'idle' || state === 'ended') return;
    var early = !ready || (Date.now() - startedAt) < 8000;
    if (early && retries < 2 && tokenInfo) {
      retries++;
      var bad = tokenInfo.token;
      setState('connecting', 'Reconnecting…');
      closeSessionOnly();
      getToken(bad).then(function (info) {
        if (info._status !== 200) return fail(info.message || 'The voice assistant is unavailable right now. Try the text chat.');
        tokenInfo = info; startedAt = Date.now();
        return openSession(info).then(function (s) { session = s; });
      }).catch(function () { fail('The voice connection failed. Please try again, or use the text chat.'); });
    } else if (!early && retries < 6) {
      // the Gemini session reached its own limit, or the network blipped: pick the
      // conversation straight back up on a fresh token
      retries++;
      setState('connecting', 'One moment\u2026');
      closeSessionOnly();
      getToken(null).then(function (info) {
        if (info._status !== 200) return fail(info.message || 'The voice assistant is unavailable right now. Try the text chat.');
        tokenInfo = info; startedAt = Date.now();
        return openSession(info).then(function (s) { session = s; });
      }).catch(function () { finish('The connection dropped. Tap the orb to start again.'); });
    } else if (!early) {
      finish('The connection dropped. Tap the orb to start again.');
    } else {
      fail('The voice connection failed. Please try again, or use the text chat.');
    }
  }

  function releaseToken() {
    // let the backend free this key's slot right away
    if (!tokenInfo || !tokenInfo.token) return;
    var body = JSON.stringify({ failed_token: tokenInfo.token });
    tokenInfo = null;
    try {
      if (navigator.sendBeacon) navigator.sendBeacon(BACKEND + '/voice/done', new Blob([body], { type: 'application/json' }));
      else fetch(BACKEND + '/voice/done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true });
    } catch (e) {}
  }

  function closeSessionOnly() {
    var s = session; session = null; ready = false;
    if (s) { closing = true; try { s.close(); } catch (e) {} setTimeout(function () { closing = false; }, 50); }
  }
  function teardown() {
    closeSessionOnly();
    releaseToken();
    stopPlayback();
    if (micNode) { try { micNode.port.onmessage = null; micNode.disconnect(); } catch (e) {} micNode = null; }
    if (micStream) { micStream.getTracks().forEach(function (t) { t.stop(); }); micStream = null; }
    [micCtx, outCtx].forEach(function (c) { if (c) { try { c.close(); } catch (e) {} } });
    micCtx = outCtx = outGain = outAnalyser = null;
    clearTimeout(byeTimer); micLevel = 0; pendingTools = 0; curUser = curBot = null;
  }
  function finish(msg) { teardown(); setState('ended', msg); setTimeout(armWake, 900); }

  /* ------------------------------------------------------- "Hey Gwen" ----
     The wake word runs on the device through JS_Files/wake.js: the microphone
     is read here, scored here, and nothing leaves the browser until it fires.
     It is off until a visitor turns it on, and the choice is remembered. */
  var wakeOff = true, wakeBusy = false, teaching = false,
      wakeDebug = /[?&]wake=debug/.test(location.search),
      // ?wake=0.84 tries a stricter or looser bar without teaching it again
      wakeBar = parseFloat((location.search.match(/[?&]wake=(0?\.\d+)/) || [])[1]);
  try { wakeOff = localStorage.getItem('gwen-wake') !== 'on'; } catch (e) {}
  // The first file that loads wins. Drop a trained hey_gwen.onnx into
  // Models/wake/ and the phrase changes on its own, with nothing else to edit;
  // until then a voice taught in the browser carries "Hey Gwen", and the
  // Mycroft model is the last resort so the feature still works untaught.
  var WAKE_MODELS = ['hey_gwen.onnx', 'hey_mycroft_v0.1.onnx'];
  var WAKE_PHRASE = 'Hey Gwen';

  function phraseNow() {
    var W = window.WakeWord;
    if (!W) return 'Hey Gwen';
    if (W.mode() === 'voice' || W.loaded() === 'hey_gwen.onnx') return 'Hey Gwen';
    return W.taught() ? 'Hey Gwen' : 'Hey Mycroft';
  }
  function wakeReady() {
    return 'Say \u201c' + WAKE_PHRASE + '\u201d \u2014 heard on your device only, nothing is sent anywhere.';
  }
  function wakeHint(on, msg) {
    els.hint.textContent = on ? (msg || wakeReady()) : '';
    if (els.wake) {
      els.wake.hidden = !(window.WakeWord && window.WakeWord.available());
      els.wake.textContent = on ? '\ud83c\udf99 Wake word on' : '\ud83c\udf99 Wake word off';
      els.wake.setAttribute('aria-pressed', String(!!on));
    }
    if (state === 'idle') setState('idle');     // the status line follows the phrase
    if (els.teach) {
      els.teach.hidden = !(window.WakeWord && window.WakeWord.available()) || teaching;
      var W = window.WakeWord;
      els.teach.textContent = (W && (W.taught() || W.stale()))
        ? '\ud83d\udd01 Teach \u201cHey Gwen\u201d again' : '\ud83c\udfa7 Teach it \u201cHey Gwen\u201d';
    }
  }
  function startWake() {
    if (wakeOff || wakeBusy || !window.WakeWord || !window.WakeWord.available()) return;
    if (window.WakeWord.running()) return;
    if (!page.classList.contains('active')) return;
    if (state !== 'idle' && state !== 'ended' && state !== 'error') return;
    wakeBusy = true;
    wakeHint(true, 'Getting the wake word ready\u2026');
    window.WakeWord.start({
      models: WAKE_MODELS,
      cooldownMs: 3000,
      threshold: isNaN(wakeBar) ? undefined : wakeBar,
      onWake: function () { wakeHint(true, 'Heard you \u2014 starting\u2026'); stopWake(); start(); },
      onScore: function (v) {
        if (!wakeDebug) return;
        wakeHint(true, WAKE_PHRASE + ' ' + v.toFixed(3) + ' / ' + window.WakeWord.threshold().toFixed(2) +
          ' (' + window.WakeWord.mode() + ')');
      },
      onError: function (err) { if (window.console) console.debug('[Gwen] wake error:', err); }
    }).then(function () { wakeBusy = false; WAKE_PHRASE = phraseNow(); wakeHint(true); })
      .catch(function (err) {
        wakeBusy = false; wakeOff = true;
        try { localStorage.setItem('gwen-wake', 'off'); } catch (e) {}
        var name = err && err.name;
        wakeHint(false);
        els.hint.textContent = (name === 'NotAllowedError' || name === 'SecurityError')
          ? 'The microphone was blocked, so the wake word is off. Tap the fire to talk.'
          : 'The wake word couldn\u2019t start on this browser. Tap the fire to talk.';
      });
  }
  function stopWake() { if (window.WakeWord) window.WakeWord.stop(); wakeBusy = false; wakeHint(false); }
  function armWake() {
    if (els.wake) els.wake.hidden = !(window.WakeWord && window.WakeWord.available());
    WAKE_PHRASE = phraseNow();
    if (wakeOff) { wakeHint(false); return; }
    startWake();
  }

  if (els.interview) {
    els.interview.setAttribute('aria-pressed', String(interviewMode));
    els.interview.addEventListener('click', function () {
      interviewMode = !interviewMode;
      els.interview.setAttribute('aria-pressed', String(interviewMode));
      try { localStorage.setItem('gwen-mode', interviewMode ? 'interview' : ''); } catch (e) {}
      if (state !== 'idle' && state !== 'ended' && state !== 'error') finish('Interview mode ' + (interviewMode ? 'on' : 'off') + '. Tap the fire to start again.');
    });
  }

  // Teaching the phrase: three takes, kept as embeddings in this browser. It
  // is the way to get "Hey Gwen" without training a model, and it is tuned to
  // whoever teaches it.
  if (els.teach) els.teach.addEventListener('click', function () {
    if (teaching || !window.WakeWord) return;
    teaching = true;
    var wasOn = !wakeOff;
    stopWake();
    els.teach.hidden = true;
    window.WakeWord.enroll({
      onPrompt: function (step, i, n) {
        els.hint.textContent =
          step === 'warming' ? 'Getting the microphone ready\u2026' :
          step === 'ready' ? 'Get ready\u2026 (' + i + ' of ' + n + ')' :
          step === 'listening' ? 'Say \u201cHey Gwen\u201d now (' + i + ' of ' + n + ')' :
          step === 'got' ? 'Got it (' + i + ' of ' + n + ')' :
          step === 'talk' ? 'Now a few seconds of ordinary talk, so it learns what to ignore\u2026' :
          step === 'talking' ? 'Say anything at all \u2014 anything except \u201cHey Gwen\u201d' :
          step === 'again' ? 'That was too quiet \u2014 once more, a little louder.' : '';
      }
    }).then(function (r) {
      teaching = false; wakeOff = false;
      try { localStorage.setItem('gwen-wake', 'on'); } catch (e) {}
      WAKE_PHRASE = 'Hey Gwen';
      startWake();
      // how far the phrase sat above ordinary speech is worth saying out loud:
      // a thin margin is why it would start on its own
      if (r && r.margin < 0.12) setTimeout(function () {
        els.hint.textContent = '\u201cHey Gwen\u201d came out close to your ordinary speech. ' +
          'If it starts on its own, teach it again somewhere quieter, saying it more sharply.';
      }, 2200);
    }).catch(function (err) {
      teaching = false;
      var m = err && err.message, name = err && err.name;
      wakeHint(false);
      els.hint.textContent =
        (name === 'NotAllowedError' || name === 'SecurityError') ? 'The microphone was blocked, so there was nothing to learn from.' :
        m === 'quiet' ? 'I couldn\u2019t hear the phrase \u2014 try again somewhere quieter.' :
        m === 'inconsistent' ? 'Those takes sounded quite different from each other. Try again, saying it the same way each time.' :
        'Teaching the phrase didn\u2019t work on this browser.';
      if (wasOn) setTimeout(startWake, 1200);
    });
  });

  if (els.wake) els.wake.addEventListener('click', function () {
    wakeOff = !wakeOff;
    try { localStorage.setItem('gwen-wake', wakeOff ? 'off' : 'on'); } catch (e) {}
    if (wakeOff) stopWake(); else startWake();
  });

  /* ----------------------------------------------------------------- start */
  function start() {
    if (state !== 'idle' && state !== 'ended' && state !== 'error') return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !(window.AudioContext || window.webkitAudioContext) || !window.AudioWorkletNode) {
      return setState('error', 'This browser can’t do live voice. Try Chrome, Edge, Safari or Firefox, or use the text chat.');
    }
    stopWake();
    retries = 0; spoken = ''; heard = ''; botSaid = ''; turnText = ''; lastQuery = ''; question = '';
    clearCards();
    els.log.innerHTML = ''; els.log.hidden = true; els.contact.hidden = true;
    setState('connecting');
    // audio contexts must be created inside the tap, or phones keep them muted
    var AC = window.AudioContext || window.webkitAudioContext;
    try { outCtx = new AC({ sampleRate: 24000 }); } catch (e) { outCtx = new AC(); }
    outGain = outCtx.createGain(); outAnalyser = outCtx.createAnalyser(); outAnalyser.fftSize = 256;
    outGain.connect(outAnalyser); outAnalyser.connect(outCtx.destination);
    outCtx.resume();

    var tokenP = tokenWhenAwake(null, 0);
    var sdkP = sdk ? Promise.resolve(sdk) : import(SDK_URL).then(function (m) { sdk = m; return m; });
    Promise.all([tokenP, sdkP, startMic()]).then(function (r) {
      var info = r[0];
      if (info._status !== 200) return fail(info.message || 'The voice assistant is unavailable right now. Try the text chat.');
      tokenInfo = info; startedAt = Date.now();
      return openSession(info).then(function (s) {
        session = s;
        setTimeout(function () { if (session === s && !ready) markReady(); }, 1500);   // some versions send no setup message
        try { s.sendRealtimeInput({ text: (interviewMode
          ? 'A visitor who is hiring just opened the voice chat. In ONE short English sentence: say you are Gwen, Anchana\u2019s assistant, and ask what role they are hiring for.'
          : 'A visitor just opened the voice chat. In ONE short English sentence: say you are Gwen, Anchana\u2019s assistant, mention they can also speak Tamil, Hindi, French or Japanese, and invite a question.') }); } catch (e) {}
      });
    }).catch(function (err) {
      var name = err && err.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') fail('Microphone access was blocked. Allow the microphone for this site, then tap the orb again.');
      else if (name === 'NotFoundError') fail('No microphone found on this device.');
      else if (err && /did not load|Failed to fetch dynamically|import/i.test(String(err.message))) fail('Couldn’t load the voice library. Check your connection, or use the text chat.');
      else if (err && err.stage === 'token') fail('Couldn\u2019t reach the voice service \u2014 it may still be waking up. Give it a few seconds and tap again, or use the text chat.');
      else fail('The voice connection failed. Please try again, or use the text chat.');
    });
  }
  function stop() { if (state !== 'idle' && state !== 'ended' && state !== 'error') finish('Conversation ended. Tap to talk again'); }

  /* ------------------------------------------------------------------ wire */
  els.orb.addEventListener('click', function () {
    if (state === 'idle' || state === 'ended' || state === 'error') start(); else stop();
  });
  if (els.end) els.end.addEventListener('click', stop);
  els.langs.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-lang]'); if (!b) return;
    lang = b.getAttribute('data-lang');
    spoken = ''; heard = '';
    els.langs.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
    if (session && ready) {
      var name = LANG_NAME[lang];
      try {
        session.sendRealtimeInput({ text: name
          ? 'The visitor switched the language to ' + name + '. From now on reply only in ' + name + '. Say one short line in ' + name + ' to confirm.'
          : 'The visitor switched to automatic language. From now on reply in whatever language they speak, and follow them whenever they change.' });
      } catch (err) {}
      setState(state);
    }
  });
  els.suggest.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-q]'); if (!b) return;
    var q = b.getAttribute('data-q');
    if (session && ready) {
      addText('user', q); curUser = null;
      try { session.sendRealtimeInput({ text: q }); } catch (err) {}
    } else { els.hint.textContent = 'Start the conversation first, then you can tap a question – or just ask it out loud.'; }
  });
  if (els.openChat) els.openChat.addEventListener('click', function () { var b = document.getElementById('pai-bubble'); if (b) b.click(); });

  // Leaving this page does not end the conversation. Gwen's own cards link
  // to other pages of the site, so following one and coming back is part of
  // talking to her; the call only drops if the visitor stays away.
  var page = document.getElementById('page-talk'), away = 0, AWAY_MS = 5 * 60 * 1000;
  new MutationObserver(function () {
    var on = page.classList.contains('active');
    root.classList.toggle('is-visible', on);
    if (on && window.TalkPhoenix) window.TalkPhoenix.load();
    clearTimeout(away); away = 0;
    // coming back to a call still running: put the page back the way it was
    if (on && state !== 'idle' && state !== 'ended' && state !== 'error') setState(state);
    if (on) { if (state === 'idle' || state === 'ended' || state === 'error') pokeBackend(); armWake(); }
    else {
      stopWake();
      if (state === 'idle' || state === 'ended' || state === 'error') stop();
      else away = setTimeout(function () { away = 0; stop(); }, AWAY_MS);
    }
    fitPage(on);
  }).observe(page, { attributes: true, attributeFilter: ['class'] });
  root.classList.toggle('is-visible', page.classList.contains('active'));
  window.addEventListener('pagehide', function () { stopWake(); teardown(); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopWake(); else if (page.classList.contains('active')) armWake();
  });

  /* Where there are three columns, the language chips and the mode buttons
     move into the left one. They are settings, not part of the call, and
     taking them out of the middle hands their height to the phoenix - about
     110px of it. Narrow screens have no left column, so they go back. */
  var threeUp = null;
  function relayout() {
    var wide = matchMedia('(min-width: 1250px) and (min-height: 600px)').matches;
    if (wide === threeUp || !els.files || !els.side) return;
    threeUp = wide;
    if (wide) {
      els.files.insertBefore(els.langs, els.filesHead);
      els.files.appendChild(els.modes);
    } else {
      els.side.insertBefore(els.langs, els.orbwrap);
      els.side.insertBefore(els.modes, els.hint);
    }
  }

  // On a wide screen the page is sized to the window so nothing scrolls but the
  // transcript. Narrow or short screens keep the normal stacked, scrolling page.
  function fitPage(on) {
    relayout();
    var wide = matchMedia('(min-width: 950px) and (min-height: 600px)').matches;
    document.body.classList.toggle('talk-fixed', !!on && wide);
    if (!on || !wide) { root.style.removeProperty('--talk-h'); return; }
    var top = els.stage.getBoundingClientRect().top;
    root.style.setProperty('--talk-h', Math.max(340, window.innerHeight - top - 36) + 'px');
  }
  window.addEventListener('resize', function () { fitPage(page.classList.contains('active')); });

  // is voice set up on the server?
  pokeBackend().then(function (j) {
    if (j && j.enabled === false) { els.stage.hidden = true; els.unavailable.hidden = false; }
  });

  if (window.TalkPhoenix) window.TalkPhoenix.mount(els.art);

  // the phoenix breathes with whoever is talking
  (function levelLoop() {
    requestAnimationFrame(levelLoop);
    if (!window.TalkPhoenix || !window.TalkPhoenix.setLevel) return;
    var v = 0;
    if (state === 'speaking' && outAnalyser) {
      outAnalyser.getByteFrequencyData(freqBins);
      var sum = 0;
      for (var i = 0; i < 28; i++) sum += freqBins[i];
      v = Math.min(1, sum / 28 / 135);
    } else if (state === 'listening' || state === 'thinking') {
      v = micLevel * 0.55;
    }
    window.TalkPhoenix.setLevel(v);
  })();
  fitPage(page.classList.contains('active'));
  setState('idle');
  armWake();

  window.talkVoice = { start: start, stop: stop, state: function () { return state; } };
  window.__detect = detect;
})();
