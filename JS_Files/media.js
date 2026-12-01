/* Photos and videos in the site's carousels.

   Any place that takes a photo path (Education, Achievements gallery, Beyond Work,
   CSR) also takes a video:
     - a video file in the repo:  BeyondWork/Pottery/wheel.mp4  (.mp4 .webm .mov .m4v)
     - a YouTube link:            https://youtu.be/XXXXXXXXXXX  (watch, shorts, embed links work too)

   PortfolioMedia.create(src, alt) builds the slide (an <img> for photos).
   PortfolioMedia.player(slide) controls a video slide:
     start(onEnded) plays from the beginning, muted (visitors can unmute),
     pause()/resume() for when the slide scrolls out of view or the page changes,
     stop() when the carousel moves away from it.
   The carousels hold on a video until it ends (or someone clicks Next). */
(function () {
  'use strict';

  function ytId(src) {
    var m = String(src || '').match(/(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
    return m ? m[1] : null;
  }
  function isVideoFile(src) { return /\.(mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i.test(String(src || '')); }
  function kind(src) { return ytId(src) ? 'youtube' : (isVideoFile(src) ? 'video' : 'image'); }

  function create(src, alt, opts) {
    opts = opts || {};
    var k = kind(src);
    if (k === 'image') {
      var img = document.createElement('img');
      img.src = src; img.alt = alt || '';
      img.loading = 'lazy'; img.decoding = 'async';
      if (opts.onerror) img.onerror = opts.onerror;
      return img;
    }
    var box = document.createElement('div');
    box.className = 'media-slide media-' + k;
    box.setAttribute('data-src', src);
    if (alt) box.setAttribute('aria-label', alt);
    if (k === 'video') {
      var v = document.createElement('video');
      v.muted = true; v.defaultMuted = true;
      v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', '');
      v.preload = 'metadata';
      v.controls = true;
      v.setAttribute('controlslist', 'nodownload noplaybackrate');
      v.disablePictureInPicture = true;
      v.src = src + (src.indexOf('#') < 0 ? '#t=0.05' : '');   // shows the first frame before it plays
      if (alt) v.setAttribute('aria-label', alt);
      box.appendChild(v);
    } else {
      var id = ytId(src);
      box.setAttribute('data-yt', id);
      var th = document.createElement('img');
      th.className = 'media-yt-thumb';
      th.src = 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg';
      th.alt = alt || ''; th.loading = 'lazy';
      box.appendChild(th);
      var play = document.createElement('span');
      play.className = 'media-yt-play'; play.setAttribute('aria-hidden', 'true');
      box.appendChild(play);
      var frame = document.createElement('div');
      frame.className = 'media-yt-frame';
      box.appendChild(frame);
    }
    var tag = document.createElement('span');
    tag.className = 'media-badge'; tag.setAttribute('aria-hidden', 'true');
    tag.textContent = 'Video';
    box.appendChild(tag);
    return box;
  }

  function isVideoSlide(elm) { return !!(elm && elm.classList && elm.classList.contains('media-slide')); }

  /* A copy used during the slide animation: no live player inside it. */
  function cloneForAnimation(elm) {
    var c = elm.cloneNode(true);
    var f = c.querySelector('.media-yt-frame'); if (f) f.innerHTML = '';
    c.classList.remove('is-playing');
    var v = c.querySelector('video');
    if (v) { v.removeAttribute('controls'); v.preload = 'auto'; var orig = elm.querySelector('video'); try { if (orig && orig.currentTime) v.currentTime = orig.currentTime; } catch (e) {} }
    return c;
  }

  /* ---- YouTube player API, loaded only when a YouTube slide is first shown ---- */
  var ytReady = null;
  function loadYT() {
    if (ytReady) return ytReady;
    ytReady = new Promise(function (resolve, reject) {
      if (window.YT && window.YT.Player) return resolve(window.YT);
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () { if (prev) try { prev(); } catch (e) {} resolve(window.YT); };
      var s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api'; s.async = true;
      s.onerror = function () { reject(new Error('YouTube API blocked')); };
      document.head.appendChild(s);
      setTimeout(function () { if (!(window.YT && window.YT.Player)) reject(new Error('YouTube API timeout')); }, 8000);
    });
    return ytReady;
  }

  function player(elm) {
    if (!isVideoSlide(elm)) return null;
    if (elm._player) return elm._player;
    var p;
    if (elm.classList.contains('media-video')) {
      var v = elm.querySelector('video'), ended = null, ours = false;
      v.addEventListener('ended', function () { elm.classList.remove('is-playing'); if (ended) ended(); });
      v.addEventListener('play', function () { elm.classList.add('is-playing'); });
      v.addEventListener('pause', function () { elm.classList.remove('is-playing'); if (!ours) p.userPaused = true; ours = false; });
      v.addEventListener('error', function () { elm.classList.add('is-broken'); if (ended) setTimeout(ended, 2500); });
      p = {
        userPaused: false,
        start: function (onEnded) {
          ended = onEnded; p.userPaused = false;
          try { v.currentTime = 0; } catch (e) {}
          var pr = v.play(); if (pr && pr.catch) pr.catch(function () {});
        },
        pause: function () { if (!v.paused) { ours = true; v.pause(); } },
        resume: function () { if (v.paused && !v.ended && !p.userPaused) { var pr = v.play(); if (pr && pr.catch) pr.catch(function () {}); } },
        stop: function () { ended = null; if (!v.paused) { ours = true; v.pause(); } p.userPaused = false; }
      };
    } else {
      var id = elm.getAttribute('data-yt'), frame = elm.querySelector('.media-yt-frame');
      var yp = null, onEnd = null, wantPlay = false, token = 0;
      function plainEmbed() {   // the API could not load: embed only; Next still works
        frame.innerHTML = '<iframe src="https://www.youtube-nocookie.com/embed/' + id +
          '?autoplay=1&mute=1&playsinline=1&rel=0" title="' + (elm.getAttribute('aria-label') || 'Video').replace(/"/g, '&quot;') +
          '" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>';
      }
      p = {
        userPaused: false,
        start: function (onEnded) {
          onEnd = onEnded; wantPlay = true; p.userPaused = false;
          var my = ++token;
          elm.classList.add('is-playing');
          if (yp && yp.seekTo) { try { yp.seekTo(0, true); yp.mute(); yp.playVideo(); } catch (e) {} return; }
          frame.innerHTML = '<div></div>';
          loadYT().then(function (YT) {
            if (my !== token) return;
            yp = new YT.Player(frame.firstChild, {
              videoId: id, host: 'https://www.youtube-nocookie.com',
              playerVars: { autoplay: 1, mute: 1, playsinline: 1, rel: 0, modestbranding: 1 },
              events: {
                onReady: function (e) { try { e.target.mute(); if (wantPlay) e.target.playVideo(); } catch (x) {} },
                onStateChange: function (e) {
                  if (e.data === 0 && onEnd) onEnd();                       // ended
                  if (e.data === 2 && wantPlay) p.userPaused = true;        // visitor paused it
                  if (e.data === 1) p.userPaused = false;
                }
              }
            });
          }).catch(function () { if (my === token) plainEmbed(); });
        },
        pause: function () { wantPlay = false; if (yp && yp.pauseVideo) try { yp.pauseVideo(); } catch (e) {} },
        resume: function () { if (p.userPaused) return; wantPlay = true; if (yp && yp.playVideo) try { yp.playVideo(); } catch (e) {} },
        stop: function () {
          token++; onEnd = null; wantPlay = false; p.userPaused = false;
          if (yp && yp.destroy) try { yp.destroy(); } catch (e) {}
          yp = null; frame.innerHTML = ''; elm.classList.remove('is-playing');
        }
      };
    }
    elm._player = p;
    return p;
  }

  /* Tracks whether an element is on screen (videos pause when scrolled away). */
  function watchVisible(elm, cb) {
    var state = { visible: true };
    if ('IntersectionObserver' in window) {
      state.visible = false;
      new IntersectionObserver(function (entries) {
        entries.forEach(function (en) { state.visible = en.isIntersecting && en.intersectionRatio > 0.25; if (cb) cb(state.visible); });
      }, { threshold: [0, 0.25, 0.5] }).observe(elm);
    }
    return state;
  }

  window.PortfolioMedia = {
    kind: kind, ytId: ytId, create: create, isVideoSlide: isVideoSlide,
    cloneForAnimation: cloneForAnimation, player: player, watchVisible: watchVisible
  };
})();
