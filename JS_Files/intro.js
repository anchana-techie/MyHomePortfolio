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
  /* The phone gets a taller film than the desktop does, and it runs almost a
     second longer, so the beats are measured from whichever one is playing
     rather than written down here. The card lands as the bird clears the
     top, and everything after it follows at a fixed distance. */
  var WAIT = 900;        // longest anyone waits on a black screen for it
  var OFFER = 1000;      // the way out, once it is worth offering
  var LEAD = 400;        // the card starts just before the film runs out
  // The name is not up when the card is: it waits .22s and then takes .7s to
  // arrive, so it lands .92s after the class goes on. Two full seconds of it
  // standing still are measured from there, not from the start of the card.
  var AFTER_CARD = 920 + 2000;
  var AFTER_FADE = 750;  // the page waits for the name to be nearly out
  var AFTER_RISE = 950;  // and then takes this long to arrive
  var CARD = 2450, FADE = 4250, RISE = 5000, END = 5950;   // until measured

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
  setTimeout(drop, 12000);                     // whatever happens, it ends
  document.body.classList.add('intro-up');     // nothing floats over the film
  document.body.classList.add('intro-hold');   // and the page waits its turn
  if (skip) skip.addEventListener('click', bail);
  listen(true);

  // nobody stares at black waiting for this
  var guard = setTimeout(bail, WAIT);

  film.addEventListener('playing', function () {
    clearTimeout(guard);
    var d = film.duration;
    if (d && isFinite(d) && d > 1) {
      CARD = Math.max(1200, Math.round(d * 1000) - LEAD);
      FADE = CARD + AFTER_CARD;
      RISE = FADE + AFTER_FADE;
      END = RISE + AFTER_RISE;
    }
    at(OFFER, function () { if (intro) intro.classList.add('asking'); });
    at(CARD, card);
  }, { once: true });

  film.addEventListener('error', bail);

  try {
    var go = film.play();
    if (go && go.catch) go.catch(bail);          // autoplay refused
  } catch (e) { bail(); }
}());
