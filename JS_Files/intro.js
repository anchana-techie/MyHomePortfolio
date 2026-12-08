/* ═══════════════════════════════════════════════════════════════════════
   The opening (markup in index.html, styling in CSS_Files/intro.css)

   A phoenix rises out of fire and flies into the header mark. It plays once
   per tab session, it can be skipped at any moment, and it is skipped for
   anyone who has asked for less motion.

   The page behind it has already rendered: this is a curtain, never a gate.
   Everything below is written so that the worst outcome is not seeing it -
   no video, autoplay refused, a slow connection, a thrown error, all end
   the same way, with the curtain simply gone.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var KEY = 'mh-intro-seen';
  var WAIT = 900;        // longest anyone waits on a black screen for it
  var NAME = 1600;       // the name arrives as the bloom falls away
  var OFFER = 1000;      // and the way out is offered shortly after
  var HANDOFF = 2350;    // the bird is clearing the top of frame by now

  var intro = document.getElementById('intro');
  if (!intro) return;

  function drop() {
    document.body.classList.remove('intro-up');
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
  var mark = document.querySelector('.nav-logo-mark');
  var timers = [], done = false;

  function at(ms, fn) { timers.push(setTimeout(fn, ms)); }
  function clear() { for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]); timers = []; }

  function listen(on) {
    var fn = on ? 'addEventListener' : 'removeEventListener';
    document[fn]('keydown', bail, true);
    intro[fn]('pointerdown', bail);
  }

  /* The ending it was made for: the scene collapses onto the header mark,
     which catches light as it arrives, and the page comes up underneath. */
  function fly() {
    if (done || !intro) return;
    done = true; clear(); listen(false);

    try {
      var f = film.getBoundingClientRect();
      var m = mark ? mark.getBoundingClientRect() : null;
      if (!m || m.width < 4) m = { left: 24, top: 22, width: 38, height: 38 };  // nav packed away
      // the bird is about three fifths of the frame, so the frame has to end
      // up rather larger than the mark for the bird to match it
      intro.style.setProperty('--is', ((m.width * 1.7) / f.width).toFixed(4));
      intro.style.setProperty('--ix', Math.round((m.left + m.width / 2) - (f.left + f.width / 2)) + 'px');
      intro.style.setProperty('--iy', Math.round((m.top + m.height / 2) - (f.top + f.height / 2)) + 'px');
    } catch (e) {}

    intro.classList.add('landing');
    at(430, function () { if (mark) mark.classList.add('caught'); });
    at(500, function () { if (intro) intro.classList.add('gone'); });
    at(1150, drop);
  }

  /* Any reason at all to stop: skipped, refused, too slow, broken. */
  function bail() {
    if (done || !intro) return;
    done = true; clear(); listen(false);
    intro.classList.add('gone');
    at(320, drop);
  }

  if (!film || !film.canPlayType) { drop(); return; }
  document.body.classList.add('intro-up');     // nothing floats over the film
  setTimeout(drop, 9000);                      // whatever happens, it ends
  if (skip) skip.addEventListener('click', bail);
  listen(true);

  // nobody stares at black waiting for this
  var guard = setTimeout(bail, WAIT);

  film.addEventListener('playing', function () {
    clearTimeout(guard);
    at(OFFER, function () { if (intro) intro.classList.add('asking'); });
    at(NAME, function () { if (intro) intro.classList.add('titled'); });
    at(HANDOFF, fly);
  }, { once: true });

  film.addEventListener('ended', fly);          // shorter clip than expected
  film.addEventListener('error', bail);

  try {
    var go = film.play();
    if (go && go.catch) go.catch(bail);          // autoplay refused
  } catch (e) { bail(); }
}());
