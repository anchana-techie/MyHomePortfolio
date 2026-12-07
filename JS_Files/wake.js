/* On-device wake word, so nothing is sent anywhere until Gwen is called.

   The microphone is read in the browser and run through three small ONNX
   models from openWakeWord (github.com/dscripka/openWakeWord, Apache-2.0):

       16 kHz mono audio, 1280 samples (80 ms) at a time
         -> melspectrogram.onnx     8 mel frames per chunk
         -> embedding_model.onnx    one 96-value embedding per chunk
         -> the wake model          a score from the last 16 embeddings

   A score over the threshold means it heard the phrase. No audio, no
   transcript and no score ever leaves the machine.

   Swapping the phrase is one line: point `model` at another .onnx file.

   WakeWord.start({ model, threshold, onWake, onScore, onError }) -> Promise
   WakeWord.stop(), WakeWord.running(), WakeWord.available()                */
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
    raw = new Float32Array(RAW_KEEP); rawLen = 0;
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
    if (!det || loadedModel !== model) {
      det = await ort.InferenceSession.create(BASE + model, opts);
      loadedModel = model;
    }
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
      embLen = push(embBuf, embLen, EMB_KEEP, new Float32Array(eOut.data), EMB_SIZE);
      if (embLen < EMB_WINDOW) { busy = false; return; }

      // 3. the last 16 embeddings give a score
      var feats = embBuf.subarray((embLen - EMB_WINDOW) * EMB_SIZE, embLen * EMB_SIZE);
      var d = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', feats, [1, EMB_WINDOW, EMB_SIZE]) });
      var score = d[det.outputNames[0]].data[0];
      if (cfg.onScore) cfg.onScore(score);
      if (score >= cfg.threshold && Date.now() > cooldownUntil) {
        cooldownUntil = Date.now() + (cfg.cooldownMs || 3000);
        melLen = 0; embLen = 0; rawLen = 0;      // don't fire twice on one phrase
        if (cfg.onWake) cfg.onWake(score);
      }
    } catch (err) {
      if (cfg.onError) cfg.onError(err);
    }
    busy = false;
  }

  async function start(options) {
    if (on) return true;
    cfg = options || {};
    cfg.threshold = typeof cfg.threshold === 'number' ? cfg.threshold : 0.5;
    var model = cfg.model || 'hey_mycroft_v0.1.onnx';
    if (!available()) throw new Error('unsupported');

    await loadModels(model);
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
    reset(); on = true;
    return true;
  }

  function stop() {
    on = false; busy = false;
    if (node) { try { node.port.onmessage = null; node.disconnect(); } catch (e) {} node = null; }
    if (src) { try { src.disconnect(); } catch (e) {} src = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    if (ctx) { try { ctx.close(); } catch (e) {} ctx = null; }
    reset();
  }

  reset();
  window.WakeWord = { start: start, stop: stop, available: available, running: function () { return on; } };
})();
