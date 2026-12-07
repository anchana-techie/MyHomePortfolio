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
    orb: $('talkOrb'), art: $('talkArt'), wake: $('talkWake'), interview: $('talkInterview'), status: $('talkStatus'), hint: $('talkHint'),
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
  var freqBins = new Uint8Array(128), botSaid = '', interviewMode = false;
  try { interviewMode = localStorage.getItem('gwen-mode') === 'interview'; } catch (e) {}

  /* ---------------------------------------------------------------- UI */
  var STATUS = {
    idle: 'Tap the fire, or say \u201cHey Gwen\u201d',
    connecting: 'Connecting…',
    listening: 'Listening…',
    thinking: 'Thinking…',
    speaking: 'Speaking… (talk to interrupt)',
    ended: 'Conversation ended. Tap the fire to talk again',
    error: ''
  };
  function setState(s, msg) {
    state = s;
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
    if (which === 'user') { curBot = null; if (!curUser) curUser = bubble('user', ''); curUser.textContent += text; }
    else { curUser = null; if (!curBot) curBot = bubble('bot', ''); curBot.textContent += text; }
    els.log.scrollTop = els.log.scrollHeight;
  }
  // Gemini sometimes repeats a reply's transcript as one final chunk, which would
  // show the same sentence twice. If the last two replies overlap, keep the longer.
  function dedupe() {
    var msgs = els.log.querySelectorAll('.talk-bot');
    if (msgs.length < 2) return;
    var a = msgs[msgs.length - 2], b = msgs[msgs.length - 1];
    var ta = a.textContent.trim(), tb = b.textContent.trim();
    if (!ta || !tb) return;
    if (ta.indexOf(tb) === 0) { b.remove(); if (curBot === b) curBot = a; }
    else if (tb.indexOf(ta) === 0) { a.remove(); }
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
  var CARDS = [], cardsShown = {};
  fetch('JSON_Files/voice-cards.json?v=20261207').then(function (r) { return r.json(); })
    .then(function (j) { CARDS = (j && j.cards) || []; }).catch(function () {});

  function cardFor(text) {
    var t = ' ' + text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ') + ' ';
    for (var i = 0; i < CARDS.length; i++) {
      var c = CARDS[i];
      if (cardsShown[c.id]) continue;
      var all = (c.match || []).length > 0 &&
        (c.match || []).every(function (w) { return t.indexOf(w.toLowerCase()) >= 0; });
      var any = (c.also || []).some(function (w) { return t.indexOf(w.toLowerCase()) >= 0; });
      if (all || any) return c;
    }
    return null;
  }
  function showCard(c) {
    if (!c || cardsShown[c.id]) return;
    cardsShown[c.id] = true;
    var a = document.createElement('a');
    a.className = 'talk-card';
    a.href = c.link || '#talk';
    a.innerHTML = '';
    var eb = document.createElement('span'); eb.className = 'talk-card-eyebrow'; eb.textContent = c.eyebrow || '';
    var ti = document.createElement('strong'); ti.className = 'talk-card-title'; ti.textContent = c.title || '';
    var tx = document.createElement('span'); tx.className = 'talk-card-text'; tx.textContent = c.text || '';
    var go = document.createElement('span'); go.className = 'talk-card-go'; go.textContent = 'Open \u2192';
    a.appendChild(eb); a.appendChild(ti); a.appendChild(tx); a.appendChild(go);
    els.log.appendChild(a);
    els.log.hidden = false;
    els.log.scrollTop = els.log.scrollHeight;
  }

  /* ------------------------------------------------- which language is this?
     Gemini's own guess is unreliable for Indian-accented speech (it hears Hindi
     where Tamil was spoken), so the visitor's transcript decides instead: the
     script is proof, and for Latin text a short word list separates romanised
     Tamil and French from English. */
  var TANGLISH = /\b(naan|nee|neenga|avanga|avaru|avalo|enakku|unakku|ungaluku|irukku|irukkum|iruku|illa|illai|enna|yenna|epdi|eppadi|epadi|romba|konjam|venum|vendam|theriyuma|theriyum|sollu|sollunga|panni|pannunga|pathi|paathi|kekkanum|seri|vanakkam|nandri|aama|ama|appuram|apram|ippo|anga|inga|ennoda|avanoda|avaloda|ungaloda|da|la|ya)\b/i;
  var FRENCH = /\b(bonjour|salut|merci|oui|non|parle|parlez|pouvez|peux|quoi|quelle|quel|comment|pourquoi|est-ce|s'il|vous|elle|je|tu|nous|avec|dans|pour|ses|son|sa|une|des|les|c'est|qu'est)\b/i;
  function detect(text) {
    if (!text) return '';
    if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
    if (/[\u0900-\u097F]/.test(text)) return 'hi';
    if (/[\u3040-\u30FF\u4E00-\u9FFF]/.test(text)) return 'ja';
    var words = text.trim().split(/\s+/);
    if (words.length < 2 && text.trim().length < 7) return '';   // too little to judge
    if (TANGLISH.test(text)) return 'ta';
    if (FRENCH.test(text) || /[\u00e0\u00e2\u00e7\u00e8\u00e9\u00ea\u00ee\u00f4\u00f9\u00fb]/.test(text)) return 'fr';
    return 'en';
  }
  function follow(text) {
    if (lang !== 'auto' || !session || !ready) return;           // a chosen language wins
    heard += ' ' + text;
    if (heard.length > 400) heard = heard.slice(-400);
    var d = detect(heard);
    if (!d || d === spoken) return;
    spoken = d;
    setState(state);
    try {
      session.sendRealtimeInput({ text: 'The visitor is speaking ' + LANG_NAME[d] +
        '. Reply in ' + LANG_NAME[d] + ' from now on, and keep following them if they change again. Do not mention this note.' });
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
      if (sc.inputTranscription && sc.inputTranscription.text) { addText('user', sc.inputTranscription.text); follow(sc.inputTranscription.text); maybeBye(sc.inputTranscription.text); }
      if (sc.outputTranscription && sc.outputTranscription.text) { addText('bot', sc.outputTranscription.text); botSaid += ' ' + sc.outputTranscription.text; }
      var parts = sc.modelTurn && sc.modelTurn.parts;
      if (parts) parts.forEach(function (p) { if (p.inlineData && p.inlineData.data) playChunk(p.inlineData.data); });
      if (sc.turnComplete) {
        dedupe();
        if (botSaid.trim()) { showCard(cardFor(botSaid)); logTurn(heard, botSaid); }
        botSaid = ''; heard = ''; curBot = null; curUser = null; if (!playing.size && !pendingTools && state !== 'ended') setState('listening'); }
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
      else showCard(cardFor(String(args.query || '') + ' ' + text));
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
     The browser can only hear a wake word if the microphone is already on, so
     this arms itself only where permission has been granted: after someone has
     talked to Gwen once, or on a later visit. Otherwise the orb is tapped and
     the browser asks for the microphone in the usual way. */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var wake = null, wakeWanted = false, wakeFails = 0, wakeOff = false;
  var wakeLastHeard = 0, wakeWatch = 0, wakeSaid = '', wakeEcho = 0;
  try { wakeOff = localStorage.getItem('gwen-wake') === 'off'; } catch (e) {}
  // Chrome mangles the name badly - "hagwan", "hey when", "gwyn", "haguan" - so
  // this matches by shape rather than spelling: the letters g-w-vowel-n running
  // together anywhere, or a greeting followed by a word one letter away from
  // "gwen". The "n" guard keeps "penguin" and "language" out.
  var WAKE_SHAPE = /(^|[^n])g[uw]{1,2}[aeiouy]n/i;
  var WAKE_GREET = /\b(hey|hi|hello|ok|okay|hay|a|ah|yo)\b/i;
  function near(a, b) {                       // one edit apart at most
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    var i = 0, j = 0, diff = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++diff > 1) return false;
      if (a.length > b.length) i++;
      else if (a.length < b.length) j++;
      else { i++; j++; }
    }
    return diff + (a.length - i) + (b.length - j) <= 1;
  }
  // things Chrome reports that are two edits away, allowed only after a greeting
  var WAKE_AFTER = /\b(when|wen|glen|gwyn|queen|quinn|gwaine|gran|grin|guinn|kwan)\b/i;
  function isWake(t) {
    var low = String(t).toLowerCase();
    if (WAKE_SHAPE.test(low.replace(/[^a-z]/g, ''))) return true;
    if (!WAKE_GREET.test(low)) return false;
    if (WAKE_AFTER.test(low)) return true;
    var words = low.replace(/[^a-z\s]/g, ' ').split(/\s+/);
    for (var i = 0; i < words.length; i++) {
      if (words[i].length >= 3 && near(words[i], 'gwen')) return true;
    }
    return false;
  }
  var WAKE_READY = 'Say \u201cHey Gwen\u201d to start \u2014 your mic stays on while you\u2019re on this page.';
  function wakeHint(on, msg) {
    wakeSaid = on ? (msg || WAKE_READY) : '';
    els.hint.textContent = wakeSaid;
    if (els.wake) {
      els.wake.hidden = !SR;
      els.wake.textContent = on ? '\ud83c\udf99 Wake word on' : '\ud83c\udf99 Wake word off';
      els.wake.setAttribute('aria-pressed', String(!!on));
    }
  }
  function startWake() {
    if (!SR || wake || wakeOff || !page.classList.contains('active')) return;
    if (state !== 'idle' && state !== 'ended' && state !== 'error') return;
    var r;
    try { r = new SR(); } catch (e) { return; }
    r.continuous = true; r.interimResults = true; r.lang = 'en-IN';
    r.onstart = function () { wakeHint(true, 'Listening for \u201cHey Gwen\u201d\u2026'); setTimeout(function () { if (wakeWanted && wakeSaid.indexOf('Listening for') === 0) wakeHint(true); }, 1800); };
    r.onresult = function (e) {
      for (var i = e.resultIndex; i < e.results.length; i++) {
        var t = e.results[i][0].transcript;
        wakeLastHeard = Date.now();
        if (e.results[i].isFinal || t.length > 6) {
          clearTimeout(wakeEcho);
          wakeHint(true, '\u201c' + t.trim().slice(0, 48) + '\u201d');
          wakeEcho = setTimeout(function () { if (wakeWanted) wakeHint(true); }, 2500);
        }

        if (window.console && console.debug) console.debug('[Gwen] heard:', t);
        if (isWake(t)) { wakeHint(true, 'Heard you \u2014 starting\u2026'); stopWake(); start(); return; }
      }
    };
    r.onerror = function (ev) {
      // silence and self-restarts are normal: counting them switched the
      // listener off after a minute of quiet, which is what went wrong
      if (ev.error === 'no-speech' || ev.error === 'aborted') return;
      if (window.console && console.debug) console.debug('[Gwen] wake error:', ev.error);
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') { wakeWanted = false; wakeHint(false); }
      else if (ev.error === 'audio-capture') {
        wakeHint(true, 'No microphone found \u2014 check it\u2019s plugged in and not disabled.');
      } else if (ev.error === 'network') {
        wakeHint(true, 'Speech recognition can\u2019t be reached right now. Tap the fire to talk instead.');
      } else if (++wakeFails > 8) { wakeWanted = false; wakeHint(false); }
    };
    r.onend = function () {                       // browsers stop it every so often
      if (wake === r) wake = null;
      if (wakeWanted) setTimeout(startWake, 500);
    };
    try {
      r.start(); wake = r; wakeWanted = true; wakeLastHeard = Date.now(); wakeHint(true);
      // if nothing at all reaches us, say so rather than looking like it works
      clearInterval(wakeWatch);
      wakeWatch = setInterval(function () {
        if (!wakeWanted || !wake) return;
        if (Date.now() - wakeLastHeard > 22000 && wakeSaid === WAKE_READY) {
          wakeHint(true, 'I can\u2019t hear anything \u2014 is your microphone muted? Tap the fire to talk instead.');
        }
      }, 4000);
    } catch (e) {}
  }
  function stopWake() {
    wakeWanted = false; clearInterval(wakeWatch); wakeWatch = 0; clearTimeout(wakeEcho); wakeHint(false);
    if (wake) { var r = wake; wake = null; try { r.onend = null; r.stop(); } catch (e) {} }
  }
  function armWake() {
    if (els.wake) els.wake.hidden = !SR;
    if (!SR || wakeOff || !page.classList.contains('active')) return;
    if (!navigator.permissions || !navigator.permissions.query) return;   // Safari: after the first talk
    navigator.permissions.query({ name: 'microphone' }).then(function (p) {
      if (p.state === 'granted') startWake();
      p.onchange = function () { if (p.state === 'granted') startWake(); else stopWake(); };
    }).catch(function () {});
  }

  if (els.interview) {
    els.interview.setAttribute('aria-pressed', String(interviewMode));
    els.interview.addEventListener('click', function () {
      interviewMode = !interviewMode;
      els.interview.setAttribute('aria-pressed', String(interviewMode));
      try { localStorage.setItem('gwen-mode', interviewMode ? 'interview' : ''); } catch (e) {}
      els.hint.textContent = interviewMode
        ? 'Interview mode: Gwen will ask what role you\u2019re hiring for, then answer for it.'
        : '';
      if (state !== 'idle' && state !== 'ended' && state !== 'error') finish('Interview mode ' + (interviewMode ? 'on' : 'off') + '. Tap the fire to start again.');
    });
  }

  if (els.wake) els.wake.addEventListener('click', function () {
    wakeOff = !wakeOff;
    try { localStorage.setItem('gwen-wake', wakeOff ? 'off' : 'on'); } catch (e) {}
    wakeFails = 0;
    if (wakeOff) { stopWake(); wakeHint(false); } else armWake();
  });

  /* ----------------------------------------------------------------- start */
  function start() {
    if (state !== 'idle' && state !== 'ended' && state !== 'error') return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !(window.AudioContext || window.webkitAudioContext) || !window.AudioWorkletNode) {
      return setState('error', 'This browser can’t do live voice. Try Chrome, Edge, Safari or Firefox, or use the text chat.');
    }
    stopWake();
    retries = 0; spoken = ''; heard = ''; botSaid = ''; cardsShown = {}; els.log.innerHTML = ''; els.log.hidden = true; els.contact.hidden = true;
    setState('connecting');
    // audio contexts must be created inside the tap, or phones keep them muted
    var AC = window.AudioContext || window.webkitAudioContext;
    try { outCtx = new AC({ sampleRate: 24000 }); } catch (e) { outCtx = new AC(); }
    outGain = outCtx.createGain(); outAnalyser = outCtx.createAnalyser(); outAnalyser.fftSize = 256;
    outGain.connect(outAnalyser); outAnalyser.connect(outCtx.destination);
    outCtx.resume();

    var tokenP = getToken(null);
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

  // stop when the visitor leaves this page or the tab
  var page = document.getElementById('page-talk');
  new MutationObserver(function () {
    var on = page.classList.contains('active');
    root.classList.toggle('is-visible', on);
    if (on && window.TalkPhoenix) window.TalkPhoenix.load();
    if (on) armWake(); else { stopWake(); stop(); }
    fitPage(on);
  }).observe(page, { attributes: true, attributeFilter: ['class'] });
  root.classList.toggle('is-visible', page.classList.contains('active'));
  window.addEventListener('pagehide', function () { stopWake(); teardown(); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopWake(); else if (page.classList.contains('active')) armWake();
  });

  // On a wide screen the page is sized to the window so nothing scrolls but the
  // transcript. Narrow or short screens keep the normal stacked, scrolling page.
  function fitPage(on) {
    var wide = matchMedia('(min-width: 950px) and (min-height: 600px)').matches;
    document.body.classList.toggle('talk-fixed', !!on && wide);
    if (!on || !wide) { root.style.removeProperty('--talk-h'); return; }
    var top = els.stage.getBoundingClientRect().top;
    root.style.setProperty('--talk-h', Math.max(340, window.innerHeight - top - 36) + 'px');
  }
  window.addEventListener('resize', function () { fitPage(page.classList.contains('active')); });

  // is voice set up on the server?
  getJSON(BACKEND + '/voice/health').then(function (j) {
    if (j && j.enabled === false) { els.stage.hidden = true; els.unavailable.hidden = false; }
  }).catch(function () {});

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
  window.__isWake = isWake;   // used by the tests
})();
