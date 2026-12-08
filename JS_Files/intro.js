/* ═══════════════════════════════════════════════════════════════════════
   The opening (markup in index.html, styling in CSS_Files/intro.css)

   A phoenix rises out of fire and leaves through the top of frame, and what
   it leaves behind is the mark, a name and a line. It plays once per tab
   session, it can be skipped at any moment, and it is skipped for anyone who
   has asked for less motion.

   The page behind it has already rendered: this is a curtain, never a gate.
   Everything below is written so that the worst outcome is not seeing it -
   no video, autoplay refused, a slow connection, a thrown error, all end
   the same way, with the curtain simply gone.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var KEY = 'mh-intro-seen';
  var WAIT = 900;        // longest anyone waits on a black screen for it
  var OFFER = 1000;      // the way out, once it is worth offering
  var CARD = 2450;       // the bird is clearing the top of frame by now
  var FADE = 4250;       // long enough to read a name and a line
  var RISE = 5000;       // the page comes up once the name is nearly out
  var END = 5950;        // after the page has finished arriving

  var intro = document.getElementById('intro');
  if (!intro) return;

  function drop() {
    document.body.classList.remove('intro-up', 'intro-hold', 'intro-reveal');
    if (intro && intro.parentNode) intro.parentNode.removeChild(intro);
    intro = null;
  }

  var less = false;
  try { less = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}
  var seen = false;
  try { seen = sessionStorage.getItem(KEY) === '1'; } catch (e) {}
  if (seen || less) { drop(); return; }
  // written before anything can go wrong, so a failure here is never a
  // failure the visitor has to sit through twice
  try { sessionStorage.setItem(KEY, '1'); } catch (e) {}

  var film = document.getElementById('introFilm');
  var skip = document.getElementById('introSkip');
  var timers = [], done = false;

  function at(ms, fn) { timers.push(setTimeout(fn, ms)); }
  function clear() { for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]); timers = []; }

  function listen(on) {
    var fn = on ? 'addEventListener' : 'removeEventListener';
    document[fn]('keydown', bail, true);
    intro[fn]('pointerdown', bail);
  }

  /* What the phoenix leaves behind: the mark in its own colours, the name,
     the line. Then the whole curtain goes together. */
  function card() {
    if (done || !intro) return;
    intro.classList.add('carded');
    at(FADE - CARD, function () { if (intro) intro.classList.add('gone'); });
    at(RISE - CARD, function () { document.body.classList.add('intro-reveal'); });
    at(END - CARD, drop);
  }

  /* Any reason at all to stop: skipped, refused, too slow, broken. */
  function bail() {
    if (done || !intro) return;
    done = true; clear(); listen(false);
    // the page is brought back while the curtain is still opaque, so there is
    // nothing to see in the switch
    document.body.classList.remove('intro-hold');
    intro.classList.add('gone');
    at(320, drop);
  }

  if (!film || !film.canPlayType) { drop(); return; }
  setTimeout(drop, END + 3000);                // whatever happens, it ends
  document.body.classList.add('intro-up');     // nothing floats over the film
  document.body.classList.add('intro-hold');   // and the page waits its turn
  if (skip) skip.addEventListener('click', bail);
  listen(true);

  // nobody stares at black waiting for this
  var guard = setTimeout(bail, WAIT);

  film.addEventListener('playing', function () {
    clearTimeout(guard);
    at(OFFER, function () { if (intro) intro.classList.add('asking'); });
    at(CARD, card);
  }, { once: true });

  film.addEventListener('error', bail);

  try {
    var go = film.play();
    if (go && go.catch) go.catch(bail);          // autoplay refused
  } catch (e) { bail(); }
}());
