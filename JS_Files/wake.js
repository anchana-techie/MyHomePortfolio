/* On-device wake word, so nothing is sent anywhere until Gwen is called.

   The microphone is read in the browser and run through three small ONNX
   models from openWakeWord (github.com/dscripka/openWakeWord, Apache-2.0):

       16 kHz mono audio, 1280 samples (80 ms) at a time
         -> melspectrogram.onnx     8 mel frames per chunk
         -> embedding_model.onnx    one 96-value embedding per chunk
         -> the wake model          a score from the last 16 embeddings

   A score over the threshold means it heard the phrase. No audio, no
   transcript and no score ever leaves the machine.

   There are two ways to listen for a phrase:

     * a trained .onnx wake model, which works for anyone's voice. Point
       `model` at the file; `models` takes a list and the first that loads
       wins, so dropping hey_gwen.onnx in beside it is enough to switch.

     * a voice the visitor teaches it here and now, with no training and no
       download: WakeWord.enroll() records the phrase three times, keeps the
       embeddings of each as a template, and afterwards scores what it hears
       against them. It is tuned to that voice, so it is the quicker road to a
       phrase no trained model exists for. Templates stay in localStorage.

   WakeWord.start({ model, models, threshold, onWake, onScore, onError })
   WakeWord.stop(), WakeWord.running(), WakeWord.available()
   WakeWord.enroll({ takes, onPrompt, onLevel }) -> Promise<{takes, threshold}>
   WakeWord.taught(), WakeWord.forget(), WakeWord.mode()                    */
(function () {
  'use strict';

  // overridable so the pipeline can be tested against a local copy
  var ORT_URL = window.GWEN_ORT || 'https://esm.run/onnxruntime-web@1.19.2';
  var WASM_DIR = window.GWEN_ORT_WASM || 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/';
  var BASE = 'Models/wake/';

  var ort = null, mel = null, emb = null, det = null, loadedModel = '';
  var ctx = null, stream = null, node = null, src = null;
  var raw = null, rawLen = 0, melBuf = null, melLen = 0, embBuf = null, embLen = 0;
  var busy = false, on = false, cooldownUntil = 0, cfg = {};
  var mode = 'model';            // 'model' = a trained .onnx, 'voice' = taught here
  var hot = 0;                   // frames in a row over the threshold
  var recent = [], capture = null, levelCb = null;
  var TEMPLATE_KEY = 'gwen-wake-voice';
  var TPL_WINDOW = 10;           // embeddings held side by side when matching

  var CHUNK = 1280;          // 80 ms at 16 kHz
  var CONTEXT = 480;         // the melspectrogram needs a little history
  var MEL_BINS = 32, MEL_WINDOW = 76, EMB_SIZE = 96, EMB_WINDOW = 16;
  var MEL_KEEP = 400, EMB_KEEP = 64, RAW_KEEP = CHUNK + CONTEXT;

  function available() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
              (window.AudioContext || window.webkitAudioContext) && window.AudioWorkletNode &&
              typeof WebAssembly === 'object');
  }

  var WORKLET = [
    'class Wake16 extends AudioWorkletProcessor {',
    '  constructor(){ super(); this.r = sampleRate/16000; this.p = 0; this.sum = 0; this.n = 0; this.out = []; }',
    '  process(inputs){',
    '    const ch = inputs[0] && inputs[0][0]; if (!ch) return true;',
    '    for (let i = 0; i < ch.length; i++){',
    '      this.sum += ch[i]; this.n++; this.p += 1;',
    '      if (this.p >= this.r){ this.out.push(this.sum/this.n); this.sum = 0; this.n = 0; this.p -= this.r; }',
    '    }',
    '    while (this.out.length >= 1280){',
    '      const f = new Float32Array(this.out.splice(0, 1280));',
    '      this.port.postMessage(f, [f.buffer]);',
    '    }',
    '    return true;',
    '  }',
    '}',
    'registerProcessor("wake16", Wake16);'
  ].join('\n');

  function reset() {
    raw = new Float32Array(RAW_KEEP); rawLen = 0; recent = []; hot = 0;
    melBuf = new Float32Array(MEL_KEEP * MEL_BINS); melLen = 0;
    embBuf = new Float32Array(EMB_KEEP * EMB_SIZE); embLen = 0;
  }
  function push(buf, used, keep, data, width) {   // ring-ish: keep the newest
    var n = data.length / width;
    if (used + n > keep) {
      var drop = used + n - keep;
      buf.copyWithin(0, drop * width, used * width);
      used -= drop;
    }
    buf.set(data, used * width);
    return used + n;
  }


  /* ------------------------------------------------- a voice taught here
     Each 80 ms of audio becomes one 96-number embedding. Ten of them side by
     side describe roughly a second and a half of sound, which is a phrase.
     Normalise that and two recordings of the same phrase by the same voice
     point in nearly the same direction, so the cosine between them is the
     score. The threshold comes from how closely the visitor's own three
     takes agree, rather than a number picked in advance.                  */
  var templates = null, tplThreshold = 0.78, tplRms = 0, tplNuis = null, tplStale = false;
  var TPL_FLOOR = 0.70;          // below this, ordinary talk starts to match
  var TPL_V = 2;

  function unit(v) {
    var n = 0, i;
    for (i = 0; i < v.length; i++) n += v[i] * v[i];
    n = Math.sqrt(n) || 1;
    for (i = 0; i < v.length; i++) v[i] /= n;
    return v;
  }
  // one vector for a run of embeddings: each normalised on its own first, so
  // how loudly it was said matters less than how it was said
  function vecOf(list, from) {
    var out = new Float32Array(TPL_WINDOW * EMB_SIZE), i;
    for (i = 0; i < TPL_WINDOW; i++) out.set(unit(Float32Array.from(list[from + i].e)), i * EMB_SIZE);
    return unit(out);
  }
  function cos(a, b) { var d = 0; for (var i = 0; i < a.length; i++) d += a[i] * b[i]; return d; }

  /* Any two pieces of speech point in much the same direction, which is why a
     sentence that is not the phrase could still score highly. The direction
     that ordinary talk has in common is measured during teaching and taken
     out of both sides before they are compared, leaving what is particular to
     this phrase in this voice. */
  function project(v) {
    if (!tplNuis) return v;
    var d = cos(v, tplNuis), out = new Float32Array(v.length), i;
    for (i = 0; i < v.length; i++) out[i] = v[i] - d * tplNuis[i];
    return unit(out);
  }
  function meanOf(list) {
    var out = new Float32Array(TPL_WINDOW * EMB_SIZE), i, j;
    for (i = 0; i < list.length; i++)
      for (j = 0; j < out.length; j++) out[j] += list[i][j];
    return unit(out);
  }

  function loadTemplates() {
    if (templates) return templates;
    try {
      var raw = JSON.parse(localStorage.getItem(TEMPLATE_KEY) || 'null');
      if (raw && raw.w === TPL_WINDOW && raw.t && raw.t.length) {
        if (raw.v === TPL_V && raw.n) {
          templates = raw.t.map(function (a) { return Float32Array.from(a); });
          tplNuis = Float32Array.from(raw.n);
          tplThreshold = Math.max(TPL_FLOOR, raw.thr || tplThreshold);
          tplRms = raw.rms || 0;
        } else {
          // taught before the phrase was measured against ordinary speech, so
          // its bar cannot be trusted: it has to be taught again
          tplStale = true;
        }
      }
    } catch (e) {}
    return templates;
  }
  function taught() { return !!loadTemplates(); }
  function stale() { loadTemplates(); return tplStale; }
  function forget() {
    templates = null; tplNuis = null; tplStale = false;
    try { localStorage.removeItem(TEMPLATE_KEY); } catch (e) {}
  }
  // the loudest run of embeddings in a take is the phrase itself, with the
  // quiet either side left out
  function bestRun(list) {
    if (list.length < TPL_WINDOW) return -1;
    var best = -1, bestSum = -1;
    for (var i = 0; i + TPL_WINDOW <= list.length; i++) {
      var sum = 0;
      for (var j = 0; j < TPL_WINDOW; j++) sum += list[i + j].rms;
      if (sum > bestSum) { bestSum = sum; best = i; }
    }
    return best;
  }

  async function loadModels(model) {
    if (!ort) {
      ort = await import(/* webpackIgnore: true */ ORT_URL);
      ort.env.wasm.wasmPaths = WASM_DIR;
      ort.env.wasm.numThreads = 1;              // no cross-origin isolation needed
      ort.env.logLevel = 'error';
    }
    var opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    if (!mel) mel = await ort.InferenceSession.create(BASE + 'melspectrogram.onnx', opts);
    if (!emb) emb = await ort.InferenceSession.create(BASE + 'embedding_model.onnx', opts);
    if (!model) return '';                       // a taught voice needs no wake model
    var want = [].concat(model);
    if (det && want.indexOf(loadedModel) >= 0) return loadedModel;
    for (var i = 0; i < want.length; i++) {
      try {
        det = await ort.InferenceSession.create(BASE + want[i], opts);
        loadedModel = want[i];
        return loadedModel;
      } catch (e) { if (i === want.length - 1) throw e; }
    }
    return '';
  }

  async function onAudio(frame) {
    if (busy || !on) return;                     // drop a frame rather than queue up
    busy = true;
    try {
      // 1. raw audio, with a little history, into mel frames
      if (rawLen + frame.length > RAW_KEEP) {
        var drop = rawLen + frame.length - RAW_KEEP;
        raw.copyWithin(0, drop, rawLen); rawLen -= drop;
      }
      raw.set(frame, rawLen); rawLen += frame.length;

      var rms = 0;
      for (var r = 0; r < frame.length; r++) rms += frame[r] * frame[r];
      rms = Math.sqrt(rms / frame.length);
      if (levelCb) levelCb(rms);

      var slice = raw.subarray(0, rawLen);
      var m = await mel.run({ [mel.inputNames[0]]: new ort.Tensor('float32', slice, [1, slice.length]) });
      var mOut = m[mel.outputNames[0]], md = mOut.data;
      var frames = mOut.dims[mOut.dims.length - 2];
      var scaled = new Float32Array(frames * MEL_BINS);
      for (var i = 0; i < scaled.length; i++) scaled[i] = md[i] / 10 + 2;   // openWakeWord's scaling
      melLen = push(melBuf, melLen, MEL_KEEP, scaled, MEL_BINS);
      if (melLen < MEL_WINDOW) { busy = false; return; }

      // 2. the newest 76 mel frames become one embedding
      var win = melBuf.subarray((melLen - MEL_WINDOW) * MEL_BINS, melLen * MEL_BINS);
      var e = await emb.run({ [emb.inputNames[0]]: new ort.Tensor('float32', win, [1, MEL_WINDOW, MEL_BINS, 1]) });
      var eOut = e[emb.outputNames[0]];
      var vec = new Float32Array(eOut.data);
      embLen = push(embBuf, embLen, EMB_KEEP, vec, EMB_SIZE);

      recent.push({ e: vec, rms: rms });
      if (recent.length > EMB_KEEP) recent.shift();
      if (capture) { capture.push({ e: vec, rms: rms }); busy = false; return; }
      if (mode === 'enroll') { busy = false; return; }

      // 3. a score, either from the wake model or from the taught voice
      var score = 0;
      if (mode === 'voice') {
        if (recent.length < TPL_WINDOW) { busy = false; return; }
        // something has to have been said: quiet background can drift into a
        // match on shape alone, and a spoken phrase never arrives this softly
        var loud = 0, q;
        for (q = recent.length - TPL_WINDOW; q < recent.length; q++) loud += recent[q].rms;
        loud /= TPL_WINDOW;
        if (tplRms && loud < tplRms * 0.3) { hot = 0; if (cfg.onScore) cfg.onScore(0); busy = false; return; }
        var now = project(vecOf(recent, recent.length - TPL_WINDOW));
        for (var t = 0; t < templates.length; t++) score = Math.max(score, cos(now, templates[t]));
      } else {
        if (embLen < EMB_WINDOW) { busy = false; return; }
        var feats = embBuf.subarray((embLen - EMB_WINDOW) * EMB_SIZE, embLen * EMB_SIZE);
        var d = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', feats, [1, EMB_WINDOW, EMB_SIZE]) });
        score = d[det.outputNames[0]].data[0];
      }
      if (cfg.onScore) cfg.onScore(score);
      hot = score >= cfg.threshold ? hot + 1 : 0;
      if (hot >= (mode === 'voice' ? 3 : 1) && Date.now() > cooldownUntil) {
        hot = 0;
        cooldownUntil = Date.now() + (cfg.cooldownMs || 3000);
        melLen = 0; embLen = 0; rawLen = 0; recent = [];   // don't fire twice on one phrase
        if (cfg.onWake) cfg.onWake(score);
      }
    } catch (err) {
      if (cfg.onError) cfg.onError(err);
    }
    busy = false;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function waitFor(test, ms) {
    var until = Date.now() + ms;
    while (!test()) { if (Date.now() > until) throw new Error('timeout'); await sleep(80); }
  }

  async function openMic() {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
    });
    var AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    var url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    src = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, 'wake16');
    node.port.onmessage = function (ev) { onAudio(ev.data); };
    src.connect(node);                            // not connected to the speakers
    await ctx.resume();
  }

  async function start(options) {
    if (on) return mode;
    cfg = options || {};
    if (!available()) throw new Error('unsupported');

    // A model trained on the phrase itself is better than a taught voice,
    // because it works for everyone: if the first one in the list loads, use
    // it. Otherwise a voice taught here beats a model for the wrong phrase.
    var want = [].concat(cfg.models || cfg.model || 'hey_mycroft_v0.1.onnx');
    var loaded = '';
    try { loaded = await loadModels(want); } catch (e) { loaded = ''; }
    mode = (loaded && loaded === want[0]) || !loadTemplates() ? 'model' : 'voice';
    if (mode === 'model' && !loaded) throw new Error('no wake model');
    cfg.threshold = typeof cfg.threshold === 'number' ? cfg.threshold
      : (mode === 'voice' ? tplThreshold : 0.5);
    cfg.loaded = loaded;

    await openMic();
    reset(); on = true;
    return mode;
  }

  /* Three recordings of the phrase, in the visitor's own voice. Nothing is
     uploaded: what is kept is the embeddings, which cannot be played back. */
  async function enroll(opts) {
    opts = opts || {};
    var takes = opts.takes || 3, say = opts.onPrompt || function () {};
    if (!available()) throw new Error('unsupported');
    stop();
    await loadModels(null);
    await openMic();
    reset(); on = true; mode = 'enroll'; cfg = {}; capture = null;
    levelCb = opts.onLevel || null;
    try {
      say('warming', 0, takes);
      await waitFor(function () { return recent.length >= TPL_WINDOW; }, 12000);
      var vecs = [], notIt = [], said = [], tries = 0;
      while (vecs.length < takes) {
        if (++tries > takes + 3) throw new Error('quiet');
        say('ready', vecs.length + 1, takes);
        await sleep(650);
        capture = [];
        say('listening', vecs.length + 1, takes);
        await sleep(2000);
        var got = capture || []; capture = null;
        var peak = 0;
        got.forEach(function (g) { if (g.rms > peak) peak = g.rms; });
        var at = bestRun(got);
        if (at < 0 || peak < 0.012) { say('again', vecs.length + 1, takes); await sleep(900); continue; }
        var loud = 0, q;
        for (q = at; q < at + TPL_WINDOW; q++) loud += got[q].rms;
        said.push(loud / TPL_WINDOW);
        // everything in the take that was not the phrase: the room, the breath
        // before it, the silence after. The bar has to sit above all of it.
        for (q = 0; q + TPL_WINDOW <= got.length; q++) {
          if (q + TPL_WINDOW > at && q < at + TPL_WINDOW) continue;
          notIt.push(vecOf(got, q));
        }
        vecs.push(vecOf(got, at));
        say('got', vecs.length, takes);
        await sleep(500);
      }

      // A few seconds of ordinary talk. This is what the phrase has to beat,
      // and the reason the bar can be set honestly rather than guessed.
      say('talk', takes, takes);
      await sleep(700);
      capture = [];
      say('talking', takes, takes);
      await sleep(4500);
      var chat = capture || []; capture = null;
      for (var c = 0; c + TPL_WINDOW <= chat.length; c++) notIt.push(vecOf(chat, c));
      // how closely the takes agree sets the bar for everything heard later
      var worst = 1;
      for (var a = 0; a < vecs.length; a++)
        for (var b = a + 1; b < vecs.length; b++) worst = Math.min(worst, cos(vecs[a], vecs[b]));
      if (worst < 0.45) throw new Error('inconsistent');

      // Take out what all of it has in common, then measure again: the gap
      // between the phrase and everything else is what sets the bar.
      var n, m;
      tplNuis = notIt.length ? meanOf(notIt) : null;
      var keep = vecs.map(project), other = notIt.map(project);

      worst = 1;
      for (n = 0; n < keep.length; n++)
        for (m = n + 1; m < keep.length; m++) worst = Math.min(worst, cos(keep[n], keep[m]));
      var noiseTop = 0;
      for (n = 0; n < other.length; n++)
        for (m = 0; m < keep.length; m++) noiseTop = Math.max(noiseTop, cos(other[n], keep[m]));

      // The bar sits in the gap, nearer the speech end of it: a phrase said
      // later never matches as closely as the three takes match each other,
      // so pinning the bar to their agreement would shut it out.
      var thr = worst - noiseTop > 0.1
        ? Math.max(TPL_FLOOR, noiseTop + 0.4 * (worst - noiseTop))
        : Math.max(TPL_FLOOR, (worst + noiseTop) / 2);
      thr = Math.min(0.96, thr);
      var rms = said.reduce(function (x, y) { return x + y; }, 0) / (said.length || 1);

      templates = keep; tplThreshold = thr; tplRms = rms; tplStale = false;
      try {
        localStorage.setItem(TEMPLATE_KEY, JSON.stringify({
          v: TPL_V, w: TPL_WINDOW, thr: thr, rms: rms,
          n: Array.prototype.slice.call(tplNuis),
          t: keep.map(function (v) { return Array.prototype.slice.call(v); })
        }));
      } catch (e) {}
      return { takes: keep.length, threshold: thr, agreement: worst, noise: noiseTop, margin: worst - noiseTop };
    } finally {
      levelCb = null; capture = null; stop();
    }
  }

  function stop() {
    on = false; busy = false; mode = 'model'; capture = null;
    if (node) { try { node.port.onmessage = null; node.disconnect(); } catch (e) {} node = null; }
    if (src) { try { src.disconnect(); } catch (e) {} src = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    if (ctx) { try { ctx.close(); } catch (e) {} ctx = null; }
    reset();
  }

  reset();
  window.WakeWord = {
    start: start, stop: stop, enroll: enroll, available: available,
    running: function () { return on; },
    taught: taught, stale: stale, forget: forget,
    mode: function () { return mode; },
    threshold: function () { return cfg.threshold || tplThreshold; },
    loaded: function () { return loadedModel; }
  };
})();
