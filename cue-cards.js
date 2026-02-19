(function () {
  var app = new App();

  // === SHARED STATE ===
  app.state = {
    active: false,
    currentIndex: 0,
    blocks: [],
    cards: [],
    cardEls: [],
    segments: {},
    spectrograms: {},  // cardId → <plosive-spectrogram> element
    stream: null,
    audioCtx: null,
    rmsNode: null,
    mediaRecorder: null,
    recording: false,
    recordingChunks: [],
    recordingCardId: null,
    playing: false,
    playbackAudio: null,
    playbackSources: [],
    playbackCardIndex: -1,
    playbackTimeout: null,
    playingCardId: null,
    playMap: null,
    editing: false,
    serverAvailable: false,
    serverUrl: '',
    projectId: null,
    lastWheelTime: 0,
    config: {
      autoTrim: { threshold: 0.01, maxSilenceMs: 500, paddingMs: 250 },
      ruler: { tickIntervalSec: 0.5 }
    }
  };

  // === DOM REFS ===
  var inputView = document.getElementById('input-view');
  var textarea = document.getElementById('script');
  var startBtn = document.getElementById('start');
  var readerView = document.getElementById('reader-view');
  var cardsEl = document.getElementById('cards');
  var progressFill = document.getElementById('progress-fill');
  var progressText = document.getElementById('progress-text');
  var shortcutBar = document.querySelector('plosive-shortcuts');

  // === UUID ===
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, function (c) {
      var r = crypto.getRandomValues(new Uint8Array(1))[0];
      return (c ^ (r & (15 >> (c / 4)))).toString(16);
    });
  }

  // === TIME MAP ===
  // Builds a map of keep regions (complement of trim markers) with effective↔full time mapping
  function buildTimeMap(segs) {
    var map = [];
    var elapsed = 0;
    var effTime = 0;
    for (var si = 0; si < segs.length; si++) {
      if (!segs[si].audioBuffer) continue;
      var segDur = segs[si].audioBuffer.duration;
      var trims = (segs[si].trimMarkers || []).slice().sort(function (a, b) { return a.start - b.start; });
      var pos = 0;
      for (var ti = 0; ti < trims.length; ti++) {
        if (trims[ti].start > pos) {
          var dur = trims[ti].start - pos;
          map.push({ segIndex: si, bufStart: pos, bufEnd: trims[ti].start, fullStart: elapsed + pos, fullEnd: elapsed + trims[ti].start, effStart: effTime, effEnd: effTime + dur });
          effTime += dur;
        }
        pos = Math.max(pos, trims[ti].end);
      }
      if (pos < segDur) {
        var dur = segDur - pos;
        map.push({ segIndex: si, bufStart: pos, bufEnd: segDur, fullStart: elapsed + pos, fullEnd: elapsed + segDur, effStart: effTime, effEnd: effTime + dur });
        effTime += dur;
      }
      elapsed += segDur;
    }
    return { regions: map, effectiveDuration: effTime, fullDuration: elapsed };
  }

  // Map playback elapsed time to full-audio time using playMap
  function effectiveToFullPlay(elapsed, playMap) {
    for (var i = 0; i < playMap.length; i++) {
      var p = playMap[i];
      if (elapsed <= p.delay + p.dur) {
        return p.fullStart + (elapsed - p.delay);
      }
    }
    if (playMap.length) return playMap[playMap.length - 1].fullEnd;
    return 0;
  }

  // ============================================================
  // PLUGINS
  // ============================================================

  // --- Parser Plugin ---
  function parserPlugin(app) {
    app.parse = function (text) {
      var parts = text.split(/\n{2,}/);
      var result = [];
      for (var i = 0; i < parts.length; i++) {
        var trimmed = parts[i].trim();
        if (!trimmed) continue;
        if (trimmed === '---') {
          result.push({ type: 'break' });
        } else {
          result.push({ type: 'card', text: trimmed, id: uuid() });
        }
      }
      return result;
    };

    app.render = function (parsedBlocks) {
      cardsEl.innerHTML = '';
      app.state.cards = [];
      app.state.cardEls = [];
      app.state.spectrograms = {};
      for (var i = 0; i < parsedBlocks.length; i++) {
        var block = parsedBlocks[i];
        if (block.type === 'break') {
          var hr = document.createElement('hr');
          hr.className = 'cue-break';
          cardsEl.appendChild(hr);
        } else {
          var div = document.createElement('div');
          div.className = 'card';
          div.textContent = block.text;
          var idx = app.state.cards.length;
          div.addEventListener('click', (function (j) {
            return function () { app.emit('focus', j); };
          })(idx));
          cardsEl.appendChild(div);
          app.state.cards.push({ id: block.id, text: block.text, image: null });
          app.state.cardEls.push(div);
        }
      }
      // Append build bar inside cards
      var buildBar = document.getElementById('build-bar');
      if (buildBar) cardsEl.appendChild(buildBar);
    };

    app.updateCardIndicator = function (cardId) {
      var s = app.state;
      var count = s.segments[cardId] ? s.segments[cardId].length : 0;
      for (var i = 0; i < s.cards.length; i++) {
        if (s.cards[i].id === cardId) {
          var el = s.cardEls[i];
          var badge = el.querySelector('.segment-count');
          if (count > 0) {
            if (!badge) {
              badge = document.createElement('span');
              badge.className = 'segment-count';
              el.appendChild(badge);
            }
            badge.textContent = count + (count === 1 ? ' segment' : ' segments');
          } else if (badge) {
            badge.remove();
          }
          break;
        }
      }
    };

    app.ensureSpectrogram = function (cardId) {
      if (app.state.spectrograms[cardId]) return app.state.spectrograms[cardId];
      var cardIndex = -1;
      for (var i = 0; i < app.state.cards.length; i++) {
        if (app.state.cards[i].id === cardId) { cardIndex = i; break; }
      }
      if (cardIndex === -1) return null;

      var el = app.state.cardEls[cardIndex];
      var spec = document.createElement('plosive-spectrogram');
      spec.setAttribute('card-id', cardId);
      spec.bind(app, app.state.segments[cardId]);

      // Insert before badge
      var badge = el.querySelector('.segment-count');
      if (badge) el.insertBefore(spec, badge);
      else el.appendChild(spec);

      app.state.spectrograms[cardId] = spec;
      return spec;
    };
  }

  // --- Navigation Plugin ---
  function navigationPlugin(app) {
    // Progress bar listens to cards announcing their position
    app.on('card:position', function (data) {
      var pct = data.index / data.total * 100;
      progressFill.style.width = pct + '%';
      progressText.textContent = data.index + ' / ' + data.total;
    });

    app.on('focus', function (i) {
      var s = app.state;
      if (i < 0 || i >= s.cardEls.length) return;
      if (i === s.currentIndex && s.editing) return;
      if (s.recording) app.emit('stop-recording');
      app.emit('stop-playback');
      if (s.editing) app.emit('cancel-editing');
      if (s.cardEls[s.currentIndex]) s.cardEls[s.currentIndex].classList.remove('current');
      s.currentIndex = i;
      s.cardEls[s.currentIndex].classList.add('current');
      s.cardEls[s.currentIndex].scrollIntoView({ behavior: 'smooth', block: 'center' });
      // Card announces its position — progress bar is the subscriber
      app.emit('card:position', { index: s.currentIndex + 1, total: s.cardEls.length });
    });

    app.shortcuts.register('\u2190/\u2191', 'Prev');
    app.shortcuts.register('\u2192/\u2193', 'Next');

    // Wheel navigation
    document.addEventListener('wheel', function (e) {
      if (!app.state.active || app.state.editing) return;
      if (e.target.classList && e.target.classList.contains('spectrogram-canvas')) return;
      e.preventDefault();
      var now = Date.now();
      if (now - app.state.lastWheelTime < 150) return;
      app.state.lastWheelTime = now;
      if (e.deltaY > 0) app.emit('focus', app.state.currentIndex + 1);
      else if (e.deltaY < 0) app.emit('focus', app.state.currentIndex - 1);
    }, { passive: false });
  }

  // --- Keyboard Plugin ---
  function keyboardPlugin(app) {
    var handlers = {};

    app.registerKey = function (key, fn) {
      handlers[key.toLowerCase()] = fn;
    };

    document.addEventListener('keydown', function (e) {
      if (!app.state.active) return;
      if (e.target === textarea) return;

      if (app.state.editing) {
        if (e.key === 'Escape') { e.preventDefault(); app.emit('cancel-editing'); }
        return;
      }

      var key = e.key.toLowerCase();
      if (key === 'arrowdown' || key === 'arrowright') {
        e.preventDefault(); app.emit('focus', app.state.currentIndex + 1);
      } else if (key === 'arrowup' || key === 'arrowleft') {
        e.preventDefault(); app.emit('focus', app.state.currentIndex - 1);
      } else if (handlers[key]) {
        e.preventDefault();
        handlers[key]();
      } else if (key === ' ') {
        e.preventDefault();
        app.emit('space-pressed');
      }
    });
  }

  // --- Mic Plugin ---
  function micPlugin(app) {
    function createRMSWorklet() {
      var code =
        'class R extends AudioWorkletProcessor{process(inputs){' +
        'var d=inputs[0]&&inputs[0][0];if(!d)return true;' +
        'var s=0;for(var i=0;i<d.length;i++)s+=d[i]*d[i];' +
        'this.port.postMessage(Math.sqrt(s/d.length));return true;' +
        '}}registerProcessor("rms",R);';
      return URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    }

    app.initMic = function () {
      return navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
        app.state.stream = s;
        app.state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        var source = app.state.audioCtx.createMediaStreamSource(s);

        // Create AnalyserNode for live preview
        app.state.analyser = app.state.audioCtx.createAnalyser();
        app.state.analyser.fftSize = 2048;
        source.connect(app.state.analyser);

        try {
          var url = createRMSWorklet();
          return app.state.audioCtx.audioWorklet.addModule(url).then(function () {
            app.state.rmsNode = new AudioWorkletNode(app.state.audioCtx, 'rms');
            app.state.rmsNode.port.onmessage = function () {};
            source.connect(app.state.rmsNode);
          });
        } catch (e) {
          return Promise.resolve();
        }
      });
    };

    app.closeMic = function () {
      if (app.state.stream) {
        app.state.stream.getTracks().forEach(function (t) { t.stop(); });
        app.state.stream = null;
      }
      if (app.state.audioCtx) { app.state.audioCtx.close(); app.state.audioCtx = null; }
      app.state.rmsNode = null;
      app.state.analyser = null;
    };
  }

  // --- Recorder Plugin ---
  function recorderPlugin(app) {
    function startRecording() {
      var s = app.state;
      if (s.recording || !s.stream) return;
      s.recordingChunks = [];
      s.recordingCardId = s.cards[s.currentIndex].id;
      s.mediaRecorder = new MediaRecorder(s.stream);
      s.mediaRecorder.ondataavailable = function (e) {
        if (e.data.size > 0) s.recordingChunks.push(e.data);
      };
      s.mediaRecorder.onstop = function () {
        var blob = new Blob(s.recordingChunks, { type: s.mediaRecorder.mimeType });
        var cardId = s.recordingCardId;
        if (!s.segments[cardId]) s.segments[cardId] = [];
        var segment = {
          id: uuid(), blob: blob, mimeType: s.mediaRecorder.mimeType,
          audioBuffer: null, spectrogramData: null, trimMarkers: []
        };
        s.segments[cardId].push(segment);
        app.updateCardIndicator(cardId);

        // Save audio to server, then save state
        app.saveSegmentAudio(segment.id, blob).then(function () {
          return app.saveState();
        }).catch(function () {});

        blob.arrayBuffer().then(function (buf) {
          return s.audioCtx.decodeAudioData(buf);
        }).then(function (ab) {
          segment.audioBuffer = ab;
          segment.spectrogramData = computeSpectrogram(ab);
          var spec = app.ensureSpectrogram(cardId);
          if (spec) {
            spec.bind(app, s.segments[cardId]);
            spec._paint();
          }
        }).catch(function (err) { console.error('Decode failed:', err); });

        s.recordingChunks = [];
        s.recordingCardId = null;
      };
      s.mediaRecorder.start();
      s.recording = true;
      s.cardEls[s.currentIndex].classList.add('recording');
      document.body.classList.add('is-recording');
      app.emit('recording:start');
    }

    function stopRecording() {
      var s = app.state;
      if (!s.recording) return;
      s.recording = false;
      s.mediaRecorder.stop();
      for (var i = 0; i < s.cards.length; i++) {
        if (s.cards[i].id === s.recordingCardId) { s.cardEls[i].classList.remove('recording'); break; }
      }
      document.body.classList.remove('is-recording');
      app.emit('recording:stop');
    }

    app.on('stop-recording', stopRecording);

    app.registerKey('r', function () {
      app.emit('stop-playback');
      if (app.state.recording) stopRecording();
      else startRecording();
    });

    app.registerKey('c', function () {
      if (app.state.recording) return;
      app.emit('stop-playback');
      var s = app.state;
      var cardId = s.cards[s.currentIndex].id;
      if (!s.segments[cardId] || !s.segments[cardId].length) return;
      s.segments[cardId] = [];
      app.updateCardIndicator(cardId);
      var spec = s.spectrograms[cardId];
      if (spec) { spec.remove(); delete s.spectrograms[cardId]; }
      app.saveState().catch(function () {});
    });

    app.shortcuts.register('R', 'Record');
    app.shortcuts.register('C', 'Clear');
  }

  // --- Player Plugin ---
  function playerPlugin(app) {
    var playStartTime = 0;
    var animFrame = null;

    function trackPosition() {
      var s = app.state;
      if (!s.playing || !s.audioCtx) return;
      var elapsed = s.audioCtx.currentTime - playStartTime;
      var fullTime = effectiveToFullPlay(elapsed, s.playMap || []);
      app.emit('player:position', { cardId: s.playingCardId, time: fullTime });
      animFrame = requestAnimationFrame(trackPosition);
    }

    function stopPlayback() {
      var s = app.state;
      if (!s.playing) return;
      s.playing = false;
      if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
      if (s.playbackAudio) { s.playbackAudio.pause(); s.playbackAudio.onended = null; s.playbackAudio = null; }
      for (var i = 0; i < s.playbackSources.length; i++) { try { s.playbackSources[i].stop(); } catch (e) {} }
      s.playbackSources = [];
      s.playMap = null;
      if (s.playbackTimeout) { clearTimeout(s.playbackTimeout); s.playbackTimeout = null; }
      if (s.playbackCardIndex >= 0 && s.cardEls[s.playbackCardIndex]) s.cardEls[s.playbackCardIndex].classList.remove('playing');
      s.playbackCardIndex = -1;
      s.playingCardId = null;
      document.body.classList.remove('is-playing');
      app.emit('player:position', { cardId: null, time: -1 });
    }

    function getTotalDuration(cardId) {
      var segs = app.state.segments[cardId];
      if (!segs) return 0;
      var total = 0;
      for (var i = 0; i < segs.length; i++) {
        if (segs[i].audioBuffer) total += segs[i].audioBuffer.duration;
      }
      return total;
    }

    function playRegion(cardId, startTime, endTime) {
      var s = app.state;
      if (s.playing) { stopPlayback(); return; }
      if (!s.audioCtx) return;
      var segs = s.segments[cardId];
      if (!segs || !segs.length) return;

      var tm = buildTimeMap(segs);
      var playMap = [];
      var now = s.audioCtx.currentTime;
      var delay = 0;

      // Schedule only keep regions within [startTime, endTime], back-to-back (no gaps)
      for (var i = 0; i < tm.regions.length; i++) {
        var r = tm.regions[i];
        if (r.fullEnd <= startTime || r.fullStart >= endTime) continue;

        var clipFullStart = Math.max(r.fullStart, startTime);
        var clipFullEnd = Math.min(r.fullEnd, endTime);
        var bufOffset = r.bufStart + (clipFullStart - r.fullStart);
        var dur = clipFullEnd - clipFullStart;
        if (dur <= 0) continue;

        var src = s.audioCtx.createBufferSource();
        src.buffer = segs[r.segIndex].audioBuffer;
        src.connect(s.audioCtx.destination);
        src.start(now + delay, bufOffset, dur);
        s.playbackSources.push(src);

        playMap.push({ delay: delay, fullStart: clipFullStart, fullEnd: clipFullEnd, dur: dur });
        delay += dur;
      }

      if (!playMap.length) return;

      s.playing = true;
      s.playingCardId = cardId;
      s.playbackCardIndex = s.currentIndex;
      s.cardEls[s.currentIndex].classList.add('playing');
      document.body.classList.add('is-playing');
      s.playMap = playMap;
      playStartTime = now;

      trackPosition();
      s.playbackTimeout = setTimeout(function () { stopPlayback(); }, delay * 1000 + 100);
    }

    function playCard() {
      var s = app.state;
      var cardId = s.cards[s.currentIndex].id;
      var segs = s.segments[cardId];
      if (!segs || !segs.length) return;
      if (s.playing) { stopPlayback(); return; }

      if (segs[0].audioBuffer) { playRegion(cardId, 0, getTotalDuration(cardId)); return; }

      // Fallback: blob playback (no trim marker support)
      s.playing = true;
      s.playingCardId = cardId;
      s.playbackCardIndex = s.currentIndex;
      s.cardEls[s.currentIndex].classList.add('playing');
      document.body.classList.add('is-playing');
      var si = 0;
      function next() {
        if (si >= segs.length || !s.playing) { stopPlayback(); return; }
        var url = URL.createObjectURL(segs[si].blob);
        s.playbackAudio = new Audio(url);
        s.playbackAudio.onended = function () { URL.revokeObjectURL(url); si++; next(); };
        s.playbackAudio.play();
      }
      next();
    }

    app.on('stop-playback', stopPlayback);

    // Play from a specific full-time position (used by ruler click)
    app.on('play-from', function (data) {
      if (app.state.recording) return;
      stopPlayback();
      playRegion(data.cardId, data.time, getTotalDuration(data.cardId));
    });

    // Expose for export plugin
    app.getTotalDuration = getTotalDuration;
    app.playRegion = playRegion;

    app.registerKey('p', function () {
      if (!app.state.recording) playCard();
    });

    app.on('space-pressed', function () {
      if (app.state.recording) return;
      var s = app.state;
      var cardId = s.cards[s.currentIndex].id;
      var spec = s.spectrograms[cardId];
      if (spec && spec.selection) playRegion(cardId, spec.selection.start, spec.selection.end);
      else playCard();
    });

    app.shortcuts.register('P', 'Play');
    app.shortcuts.register('Space', 'Preview');
  }

  // --- Editor Plugin ---
  function editorPlugin(app) {
    function startEditing() {
      var s = app.state;
      if (s.recording || s.playing || s.editing) return;
      s.editing = true;
      var el = s.cardEls[s.currentIndex];

      // Save and remove non-text children
      el._savedChildren = [];
      var extras = el.querySelectorAll('plosive-spectrogram, .segment-count, .card-image');
      for (var c = 0; c < extras.length; c++) {
        el._savedChildren.push(extras[c]);
        extras[c].remove();
      }

      el.contentEditable = 'true';
      el.classList.add('editing');
      el.focus();

      var btn = document.createElement('button');
      btn.className = 'save-btn';
      btn.textContent = 'Save';
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        stopEditing();
      });
      btn.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          stopEditing();
        }
      });
      el.appendChild(btn);

      // Tab in contentEditable: intercept to focus Save button
      el.addEventListener('keydown', el._tabHandler = function (e) {
        if (e.key === 'Tab') {
          e.preventDefault();
          btn.focus();
        }
      });

      app.shortcuts.pushContext('editing', [{ key: 'Esc', label: 'Cancel' }, { key: 'Tab', label: 'Save btn' }]);
    }

    function cleanupEditHandlers(el) {
      if (el._tabHandler) {
        el.removeEventListener('keydown', el._tabHandler);
        delete el._tabHandler;
      }
    }

    function stopEditing() {
      var s = app.state;
      if (!s.editing) return;
      var el = s.cardEls[s.currentIndex];
      cleanupEditHandlers(el);
      var btn = el.querySelector('.save-btn');
      if (btn) btn.remove();
      s.cards[s.currentIndex].text = el.textContent.trim();
      el.contentEditable = 'false';
      el.classList.remove('editing');
      s.editing = false;

      el.textContent = s.cards[s.currentIndex].text;
      restoreChildren(el, s.currentIndex);
      app.shortcuts.popContext('editing');
    }

    function cancelEditing() {
      var s = app.state;
      if (!s.editing) return;
      var el = s.cardEls[s.currentIndex];
      cleanupEditHandlers(el);
      var btn = el.querySelector('.save-btn');
      if (btn) btn.remove();
      el.contentEditable = 'false';
      el.classList.remove('editing');
      s.editing = false;

      el.textContent = s.cards[s.currentIndex].text;
      restoreChildren(el, s.currentIndex);
      app.shortcuts.popContext('editing');
    }

    function restoreChildren(el, index) {
      if (el._savedChildren) {
        for (var i = 0; i < el._savedChildren.length; i++) el.appendChild(el._savedChildren[i]);
        delete el._savedChildren;
      }
      var cardId = app.state.cards[index].id;
      app.updateCardIndicator(cardId);
      var spec = app.state.spectrograms[cardId];
      if (spec) spec._paint();
    }

    app.on('cancel-editing', cancelEditing);

    app.registerKey('e', function () {
      startEditing();
    });

    app.shortcuts.register('E', 'Edit');
  }

  // --- Image Plugin ---
  function imagePlugin(app) {
    var fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    fileInput.style.display = 'none';
    document.body.appendChild(fileInput);

    function attachImage() {
      if (app.state.recording || app.state.editing) return;
      fileInput.onchange = function () {
        var file = fileInput.files[0];
        if (!file) return;
        var s = app.state;
        s.cards[s.currentIndex].image = { file: file, url: URL.createObjectURL(file) };
        renderImagePreview(s.currentIndex);
        fileInput.value = '';
        app.shortcuts.pushContext('image', [{ key: 'D', label: 'Delete Image' }]);
        // Save image to server, then save state
        app.saveImageFile(s.cards[s.currentIndex].id, file).then(function () {
          return app.saveState();
        }).catch(function () {});
      };
      fileInput.click();
    }

    function renderImagePreview(index) {
      var el = app.state.cardEls[index];
      var existing = el.querySelector('.card-image');
      if (existing) existing.remove();
      if (!app.state.cards[index].image) return;

      var preview = document.createElement('img');
      preview.className = 'card-image';
      preview.src = app.state.cards[index].image.url;

      var before = el.querySelector('plosive-spectrogram') || el.querySelector('.segment-count');
      if (before) el.insertBefore(preview, before);
      else el.appendChild(preview);
    }

    app.registerKey('i', function () { attachImage(); });
    app.registerKey('d', function () {
      var s = app.state;
      if (!s.cards[s.currentIndex].image) return;
      s.cards[s.currentIndex].image = null;
      var existing = s.cardEls[s.currentIndex].querySelector('.card-image');
      if (existing) existing.remove();
      app.shortcuts.popContext('image');
      app.saveState().catch(function () {});
    });

    app.shortcuts.register('I', 'Image');
  }

  // --- Cue Break Plugin ---
  function cueBreakPlugin(app) {
    // Q toggles a break after the current card
    app.registerKey('q', function () {
      var s = app.state;
      if (s.recording || s.editing) return;
      var cardId = s.cards[s.currentIndex].id;

      // Find the position of this card in blocks
      var blockIdx = -1;
      for (var i = 0; i < s.blocks.length; i++) {
        if (s.blocks[i].id === cardId) { blockIdx = i; break; }
      }
      if (blockIdx === -1) return;

      // Check if next block is already a break
      if (blockIdx + 1 < s.blocks.length && s.blocks[blockIdx + 1].type === 'break') {
        // Remove the break
        s.blocks.splice(blockIdx + 1, 1);
      } else {
        // Insert a break
        s.blocks.splice(blockIdx + 1, 0, { type: 'break' });
      }

      // Re-render keeping state
      rebuildDOM();
    });

    function rebuildDOM() {
      var s = app.state;
      cardsEl.innerHTML = '';
      var newCardEls = [];
      var cardIdx = 0;
      for (var i = 0; i < s.blocks.length; i++) {
        var block = s.blocks[i];
        if (block.type === 'break') {
          var hr = document.createElement('hr');
          hr.className = 'cue-break';
          cardsEl.appendChild(hr);
        } else {
          var div = document.createElement('div');
          div.className = 'card';
          div.textContent = s.cards[cardIdx].text;
          var j = cardIdx;
          div.addEventListener('click', (function (idx) {
            return function () { app.emit('focus', idx); };
          })(j));
          cardsEl.appendChild(div);

          // Restore spectrogram
          var cid = s.cards[cardIdx].id;
          var spec = s.spectrograms[cid];
          if (spec) div.appendChild(spec);

          // Restore image
          if (s.cards[cardIdx].image) {
            var preview = document.createElement('img');
            preview.className = 'card-image';
            preview.src = s.cards[cardIdx].image.url;
            var specEl = div.querySelector('plosive-spectrogram');
            if (specEl) div.insertBefore(preview, specEl);
            else div.appendChild(preview);
          }

          newCardEls.push(div);
          cardIdx++;
        }
      }
      s.cardEls = newCardEls;

      // Re-append build bar
      var buildBar = document.getElementById('build-bar');
      if (buildBar) cardsEl.appendChild(buildBar);

      // Restore indicators
      for (var i = 0; i < s.cards.length; i++) {
        app.updateCardIndicator(s.cards[i].id);
      }

      // Re-focus and re-announce position
      if (s.currentIndex < s.cardEls.length) {
        s.cardEls[s.currentIndex].classList.add('current');
        app.emit('card:position', { index: s.currentIndex + 1, total: s.cardEls.length });
      }
    }

    app.shortcuts.register('Q', 'Break');
  }

  // --- Trim Plugin ---
  function trimPlugin(app) {
    app.registerKey('x', function () {
      if (app.state.editing || app.state.recording) return;
      var s = app.state;
      var cardId = s.cards[s.currentIndex].id;
      var spec = s.spectrograms[cardId];
      if (!spec) return;

      // If a trim marker is selected, remove it
      if (spec.selectedTrim) {
        var st = spec.selectedTrim;
        var segs = s.segments[cardId];
        if (segs && segs[st.segIndex]) {
          segs[st.segIndex].trimMarkers.splice(st.trimIndex, 1);
        }
        spec.selectedTrim = null;
        spec._paint();
        app.shortcuts.popContext('trim-sel');
        app.saveState().catch(function () {});
        return;
      }

      // Otherwise, create trim markers from canvas selection
      if (!spec.selection) return;
      var sel = spec.selection;
      var segs = s.segments[cardId];
      var elapsed = 0;
      for (var si = 0; si < segs.length; si++) {
        if (!segs[si].audioBuffer) continue;
        var segDur = segs[si].audioBuffer.duration;
        var oStart = Math.max(sel.start, elapsed);
        var oEnd = Math.min(sel.end, elapsed + segDur);
        if (oStart < oEnd) {
          segs[si].trimMarkers.push({ start: oStart - elapsed, end: oEnd - elapsed });
        }
        elapsed += segDur;
      }
      spec.selection = null;
      app.saveState().catch(function () {});
    });

    app.shortcuts.register('X', 'Trim');
  }

  // --- Auto Trim Plugin ---
  function autoTrimPlugin(app) {
    function autoTrim() {
      var s = app.state;
      if (s.editing || s.recording || s.playing) return;
      var cardId = s.cards[s.currentIndex].id;
      var segs = s.segments[cardId];
      if (!segs || !segs.length) return;

      var cfg = s.config.autoTrim;
      var changed = false;

      for (var si = 0; si < segs.length; si++) {
        var seg = segs[si];
        if (!seg.audioBuffer) continue;
        var markers = detectSilenceMarkers(seg.audioBuffer, cfg);
        if (markers.length) {
          seg.trimMarkers = markers;
          changed = true;
        }
      }

      if (changed) {
        var spec = app.ensureSpectrogram(cardId);
        if (spec) spec._paint();
        app.saveState().catch(function () {});
      }
    }

    // Detect silence regions and return trim markers (non-destructive)
    function detectSilenceMarkers(buffer, cfg) {
      var data = buffer.getChannelData(0);
      var sr = buffer.sampleRate;
      var blockSize = 1024;
      var threshold = cfg.threshold;
      var maxSilSamples = (cfg.maxSilenceMs / 1000) * sr;
      var padSamples = (cfg.paddingMs / 1000) * sr;
      var duration = buffer.duration;

      // Build block-level silence map
      var blocks = [];
      for (var i = 0; i < data.length; i += blockSize) {
        var end = Math.min(i + blockSize, data.length);
        var sum = 0;
        for (var j = i; j < end; j++) sum += data[j] * data[j];
        blocks.push({ pos: i, rms: Math.sqrt(sum / (end - i)) });
      }

      // Find contiguous silence regions
      var silenceRegions = [];
      var silStart = -1;
      for (var i = 0; i < blocks.length; i++) {
        if (blocks[i].rms < threshold) {
          if (silStart === -1) silStart = blocks[i].pos;
        } else {
          if (silStart !== -1) {
            silenceRegions.push({ start: silStart, end: blocks[i].pos });
            silStart = -1;
          }
        }
      }
      if (silStart !== -1) silenceRegions.push({ start: silStart, end: data.length });

      // Convert to trim markers: only regions >= maxSilenceMs, with padding
      var markers = [];
      for (var i = 0; i < silenceRegions.length; i++) {
        var reg = silenceRegions[i];
        var regSamples = reg.end - reg.start;
        if (regSamples < maxSilSamples) continue;

        var trimStart = (reg.start + padSamples) / sr;
        var trimEnd = (reg.end - padSamples) / sr;

        // Clamp to buffer bounds
        trimStart = Math.max(0, trimStart);
        trimEnd = Math.min(duration, trimEnd);

        // Only add if the marker has meaningful duration
        if (trimEnd - trimStart > 0.01) {
          markers.push({ start: trimStart, end: trimEnd });
        }
      }
      return markers;
    }

    app.registerKey('a', function () { autoTrim(); });
    app.shortcuts.register('A', 'Auto Trim');
  }

  // --- Layout Plugin ---
  function layoutPlugin(app) {
    app.state.layoutFluid = false;

    app.registerKey('l', function () {
      if (app.state.editing || app.state.recording) return;
      app.state.layoutFluid = !app.state.layoutFluid;
      document.body.classList.toggle('layout-fluid', app.state.layoutFluid);
    });

    app.shortcuts.register('L', 'Layout');
  }

  // --- Preview Plugin ---
  function previewPlugin(app) {
    app.state.previewMode = 'waveform';
    var activePreview = null;
    var activeCardIndex = -1;

    function showPreview() {
      var s = app.state;
      if (!s.analyser) return;
      var el = s.cardEls[s.currentIndex];
      if (!el) return;

      activePreview = document.createElement('plosive-preview');
      activePreview.mode = s.previewMode;
      // Insert at top of card content (after text, before spectrogram/badge)
      var before = el.querySelector('plosive-spectrogram') || el.querySelector('.card-image') || el.querySelector('.segment-count');
      if (before) el.insertBefore(activePreview, before);
      else el.appendChild(activePreview);

      activeCardIndex = s.currentIndex;
      activePreview.start(s.analyser);
    }

    function hidePreview() {
      if (activePreview) {
        activePreview.stop();
        activePreview.remove();
        activePreview = null;
        activeCardIndex = -1;
      }
    }

    app.on('recording:start', showPreview);
    app.on('recording:stop', hidePreview);

    // Respond to config changes
    app.on('config:change', function (cfg) {
      if (cfg.previewMode) {
        app.state.previewMode = cfg.previewMode;
        if (activePreview) activePreview.mode = cfg.previewMode;
      }
    });
  }

  // --- Config Plugin ---
  function configPlugin(app) {
    var modal = document.querySelector('plosive-config');
    if (modal) modal.bind(app);

    app.registerKey(',', function () {
      if (app.state.recording || app.state.editing) return;
      if (modal) modal.toggle();
    });

    // Escape also closes config when open
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal && modal.isVisible) {
        e.preventDefault();
        e.stopPropagation();
        modal.hide();
      }
    });

    app.shortcuts.register(',', 'Config');
  }

  // --- Export Plugin ---
  function exportPlugin(app) {
    var buildBtn = document.getElementById('build-btn');
    var buildOutput = document.getElementById('build-output');
    var saveTextLink = document.getElementById('save-text');
    var saveAudioLink = document.getElementById('save-audio');

    function trimSilence(buffer, threshold, maxSilenceMs) {
      var data = buffer.getChannelData(0);
      var sr = buffer.sampleRate;
      var blockSize = 1024;
      var maxSamples = (maxSilenceMs / 1000) * sr;
      var half = Math.floor(maxSamples / 2);
      var regions = [];
      var silStart = -1;
      var keepStart = 0;

      for (var i = 0; i < data.length; i += blockSize) {
        var end = Math.min(i + blockSize, data.length);
        var sum = 0;
        for (var j = i; j < end; j++) sum += data[j] * data[j];
        var rms = Math.sqrt(sum / (end - i));
        if (rms < threshold) {
          if (silStart === -1) silStart = i;
        } else {
          if (silStart !== -1 && (i - silStart) > maxSamples) {
            regions.push({ start: keepStart, end: silStart + half });
            keepStart = i - half;
          }
          silStart = -1;
        }
      }
      regions.push({ start: keepStart, end: data.length });
      return regions;
    }

    function generateExportText() {
      var s = app.state;
      var lines = [];
      var ci = 0;
      for (var i = 0; i < s.blocks.length; i++) {
        if (s.blocks[i].type === 'break') {
          lines.push('---');
          lines.push('');
        } else {
          var card = s.cards[ci];
          lines.push(card.id);
          lines.push(card.text);
          if (card.image) lines.push(card.image.file.name.split('.').pop().toLowerCase());
          lines.push('');
          ci++;
        }
      }
      return lines.join('\n');
    }

    function buildExport() {
      var s = app.state;
      var allBufs = [];
      for (var i = 0; i < s.cards.length; i++) {
        var segs = s.segments[s.cards[i].id];
        if (!segs) continue;
        for (var si = 0; si < segs.length; si++) {
          if (segs[si].audioBuffer) allBufs.push(segs[si]);
        }
      }
      if (!allBufs.length || !s.audioCtx) return;

      var sr = allBufs[0].audioBuffer.sampleRate;
      var totalSamples = 0;
      for (var i = 0; i < allBufs.length; i++) {
        var trimmed = 0;
        for (var t = 0; t < allBufs[i].trimMarkers.length; t++) {
          var tm = allBufs[i].trimMarkers[t];
          trimmed += Math.floor((tm.end - tm.start) * sr);
        }
        totalSamples += allBufs[i].audioBuffer.length - trimmed;
      }

      // Add silence for cue breaks (500ms per break)
      var breakCount = 0;
      for (var i = 0; i < s.blocks.length; i++) {
        if (s.blocks[i].type === 'break') breakCount++;
      }
      var silenceSamples = Math.floor(0.5 * sr) * breakCount;
      totalSamples += silenceSamples;

      if (totalSamples <= 0) return;

      var concat = s.audioCtx.createBuffer(1, totalSamples, sr);
      var out = concat.getChannelData(0);
      var wp = 0;

      var cardIdx = 0;
      for (var bi = 0; bi < s.blocks.length; bi++) {
        if (s.blocks[bi].type === 'break') {
          // Insert 500ms silence
          var silLen = Math.floor(0.5 * sr);
          for (var si = 0; si < silLen && wp < out.length; si++) out[wp++] = 0;
        } else {
          var cardId = s.cards[cardIdx].id;
          var segs = s.segments[cardId];
          if (segs) {
            for (var si = 0; si < segs.length; si++) {
              if (!segs[si].audioBuffer) continue;
              var srcData = segs[si].audioBuffer.getChannelData(0);
              var trims = segs[si].trimMarkers.slice().sort(function (a, b) { return a.start - b.start; });
              var rp = 0;
              for (var t = 0; t < trims.length; t++) {
                var ts = Math.floor(trims[t].start * sr);
                var te = Math.floor(trims[t].end * sr);
                while (rp < ts && wp < out.length) out[wp++] = srcData[rp++];
                rp = te;
              }
              while (rp < srcData.length && wp < out.length) out[wp++] = srcData[rp++];
            }
          }
          cardIdx++;
        }
      }

      // Silence trimming
      var keepRegions = trimSilence(concat, 0.01, 500);
      var finalLen = 0;
      for (var i = 0; i < keepRegions.length; i++) finalLen += keepRegions[i].end - keepRegions[i].start;
      if (finalLen <= 0) return;

      var finalBuf = s.audioCtx.createBuffer(1, finalLen, sr);
      var fd = finalBuf.getChannelData(0);
      var cd = concat.getChannelData(0);
      var fp = 0;
      for (var i = 0; i < keepRegions.length; i++) {
        for (var j = keepRegions[i].start; j < keepRegions[i].end && fp < fd.length; j++) fd[fp++] = cd[j];
      }

      // Re-encode
      var dest = s.audioCtx.createMediaStreamDestination();
      var bufSrc = s.audioCtx.createBufferSource();
      bufSrc.buffer = finalBuf;
      bufSrc.connect(dest);

      var chunks = [];
      var rec = new MediaRecorder(dest.stream);
      rec.ondataavailable = function (e) { if (e.data.size > 0) chunks.push(e.data); };
      rec.onstop = function () {
        var audioBlob = new Blob(chunks, { type: rec.mimeType });
        var ext = rec.mimeType.indexOf('webm') !== -1 ? 'webm' : rec.mimeType.indexOf('ogg') !== -1 ? 'ogg' : 'audio';

        var textBlob = new Blob([generateExportText()], { type: 'text/plain' });
        saveTextLink.href = URL.createObjectURL(textBlob);
        saveTextLink.download = 'project.txt';
        saveAudioLink.href = URL.createObjectURL(audioBlob);
        saveAudioLink.download = 'recording.' + ext;
        buildOutput.hidden = false;
      };
      rec.start();
      bufSrc.start();
      setTimeout(function () { bufSrc.stop(); rec.stop(); }, finalBuf.duration * 1000 + 200);
    }

    buildBtn.addEventListener('click', buildExport);
  }

  // --- Server Plugin ---
  function serverPlugin(app) {
    var plosive = window.__plosive || {};
    app.state.projectId = plosive.projectId || null;
    app.state.serverUrl = location.protocol === 'file:' ? '' : location.origin;

    function apiUrl(path) { return app.state.serverUrl + path; }
    function canSave() { return app.state.serverAvailable && app.state.projectId; }

    function extFromMime(mime) {
      if (mime.indexOf('webm') !== -1) return 'webm';
      if (mime.indexOf('ogg') !== -1) return 'ogg';
      if (mime.indexOf('mp4') !== -1) return 'mp4';
      return 'bin';
    }

    app.checkServer = function () {
      if (!app.state.serverUrl) return Promise.resolve(false);
      return fetch(apiUrl('/health'), { signal: AbortSignal.timeout(2000) })
        .then(function (r) { app.state.serverAvailable = r.ok; return r.ok; })
        .catch(function () { app.state.serverAvailable = false; return false; });
    };

    app.createProject = function (text) {
      if (!app.state.serverAvailable) return Promise.resolve(null);
      return fetch(apiUrl('/api/projects'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text })
      }).then(function (r) { return r.json(); });
    };

    // Load project via .json endpoint (Reddit-style)
    app.loadProject = function (id) {
      return fetch(apiUrl('/project/' + id + '.json'))
        .then(function (r) { return r.json(); });
    };

    // Save state.json — cardIds + segment metadata + image metadata
    app.saveState = function () {
      if (!canSave()) return Promise.resolve();
      var s = app.state;
      var cardIds = s.cards.map(function (c) { return c.id; });
      var segments = {};
      for (var cardId in s.segments) {
        if (!s.segments[cardId] || !s.segments[cardId].length) continue;
        segments[cardId] = s.segments[cardId].map(function (seg) {
          return { id: seg.id, mimeType: seg.mimeType, trimMarkers: seg.trimMarkers };
        });
      }
      var images = {};
      for (var i = 0; i < s.cards.length; i++) {
        var card = s.cards[i];
        if (card.image) {
          var ext = card.image.file ? card.image.file.name.split('.').pop().toLowerCase() : card.image.ext || 'png';
          images[card.id] = { ext: ext };
        }
      }
      return fetch(apiUrl('/api/project/' + s.projectId + '/state'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardIds: cardIds, segments: segments, images: images })
      }).catch(function (err) { console.error('State save failed:', err); });
    };

    // Upload a segment's audio blob to server
    app.saveSegmentAudio = function (segmentId, blob) {
      if (!canSave()) return Promise.resolve();
      var ext = extFromMime(blob.type);
      return fetch(apiUrl('/api/project/' + app.state.projectId + '/audio/' + segmentId + '.' + ext), {
        method: 'PUT',
        body: blob
      }).catch(function (err) { console.error('Audio save failed:', err); });
    };

    // Upload an image file to server
    app.saveImageFile = function (cardId, file) {
      if (!canSave()) return Promise.resolve();
      var ext = file.name.split('.').pop().toLowerCase();
      return fetch(apiUrl('/api/project/' + app.state.projectId + '/image/' + cardId + '.' + ext), {
        method: 'PUT',
        body: file
      }).catch(function (err) { console.error('Image save failed:', err); });
    };

    // Fetch a segment's audio blob from server
    app.fetchSegmentAudio = function (segmentId, mimeType) {
      var ext = extFromMime(mimeType);
      return fetch(apiUrl('/api/project/' + app.state.projectId + '/audio/' + segmentId + '.' + ext))
        .then(function (r) { return r.ok ? r.blob() : null; });
    };

    // Fetch an image from server
    app.fetchImage = function (cardId, ext) {
      return fetch(apiUrl('/api/project/' + app.state.projectId + '/image/' + cardId + '.' + ext))
        .then(function (r) { return r.ok ? r.blob() : null; });
    };
  }

  // ============================================================
  // WIRE UP PLUGINS
  // ============================================================

  app.use(parserPlugin);
  app.use(navigationPlugin);
  app.use(keyboardPlugin);
  app.use(micPlugin);
  app.use(recorderPlugin);
  app.use(playerPlugin);
  app.use(editorPlugin);
  app.use(imagePlugin);
  app.use(cueBreakPlugin);
  app.use(trimPlugin);
  app.use(autoTrimPlugin);
  app.use(layoutPlugin);
  app.use(previewPlugin);
  app.use(configPlugin);
  app.use(exportPlugin);
  app.use(serverPlugin);

  // Bind shortcut bar
  if (shortcutBar) shortcutBar.bind(app);

  // ============================================================
  // INITIALIZATION
  // ============================================================

  function enterReader(text, savedState) {
    if (!text.trim()) return;
    app.state.blocks = app.parse(text);
    if (!app.state.blocks.some(function (b) { return b.type === 'card'; })) return;

    // Restore card IDs from saved state so segments/images map correctly
    if (savedState && savedState.cardIds && savedState.cardIds.length) {
      var cardBlocks = app.state.blocks.filter(function (b) { return b.type === 'card'; });
      for (var i = 0; i < cardBlocks.length && i < savedState.cardIds.length; i++) {
        cardBlocks[i].id = savedState.cardIds[i];
      }
    }

    app.render(app.state.blocks);
    app.state.segments = {};
    app.state.active = true;
    app.state.currentIndex = 0;
    app.emit('focus', 0);
    app.initMic().catch(function (err) { console.error('Mic init failed:', err); });

    // Restore segments and images from server
    if (savedState) restoreSavedState(savedState);
  }

  function restoreSavedState(saved) {
    var s = app.state;
    var segEntries = saved.segments || {};
    var imgEntries = saved.images || {};

    // Wait for audioCtx to be ready (initMic creates it)
    function waitForAudioCtx(cb) {
      if (s.audioCtx) { cb(); return; }
      var check = setInterval(function () {
        if (s.audioCtx) { clearInterval(check); cb(); }
      }, 100);
    }

    // Restore audio segments
    var cardIds = Object.keys(segEntries);
    if (cardIds.length) {
      waitForAudioCtx(function () {
        for (var ci = 0; ci < cardIds.length; ci++) {
          (function (cardId) {
            var segMetas = segEntries[cardId];
            if (!segMetas || !segMetas.length) return;
            s.segments[cardId] = [];

            for (var si = 0; si < segMetas.length; si++) {
              (function (meta, segIndex) {
                var segment = {
                  id: meta.id, blob: null, mimeType: meta.mimeType,
                  audioBuffer: null, spectrogramData: null,
                  trimMarkers: meta.trimMarkers || []
                };
                s.segments[cardId].push(segment);
                app.updateCardIndicator(cardId);

                app.fetchSegmentAudio(meta.id, meta.mimeType).then(function (blob) {
                  if (!blob) return;
                  segment.blob = blob;
                  return blob.arrayBuffer();
                }).then(function (buf) {
                  if (!buf) return;
                  return s.audioCtx.decodeAudioData(buf);
                }).then(function (ab) {
                  if (!ab) return;
                  segment.audioBuffer = ab;
                  segment.spectrogramData = computeSpectrogram(ab);
                  var spec = app.ensureSpectrogram(cardId);
                  if (spec) {
                    spec.bind(app, s.segments[cardId]);
                    spec._paint();
                  }
                }).catch(function (err) { console.error('Restore segment failed:', err); });
              })(segMetas[si], si);
            }
          })(cardIds[ci]);
        }
      });
    }

    // Restore images
    var imgCardIds = Object.keys(imgEntries);
    for (var ii = 0; ii < imgCardIds.length; ii++) {
      (function (cardId) {
        var imgMeta = imgEntries[cardId];
        if (!imgMeta || !imgMeta.ext) return;

        app.fetchImage(cardId, imgMeta.ext).then(function (blob) {
          if (!blob) return;
          var url = URL.createObjectURL(blob);
          // Find card index
          for (var i = 0; i < s.cards.length; i++) {
            if (s.cards[i].id === cardId) {
              s.cards[i].image = { url: url, ext: imgMeta.ext };
              var el = s.cardEls[i];
              var preview = document.createElement('img');
              preview.className = 'card-image';
              preview.src = url;
              var before = el.querySelector('plosive-spectrogram') || el.querySelector('.segment-count');
              if (before) el.insertBefore(preview, before);
              else el.appendChild(preview);
              break;
            }
          }
        }).catch(function (err) { console.error('Restore image failed:', err); });
      })(imgCardIds[ii]);
    }
  }

  // Start button — creates project, enters reader
  startBtn.addEventListener('click', function () {
    var text = textarea.value;
    if (!text.trim()) return;

    if (app.state.serverAvailable) {
      app.createProject(text).then(function (result) {
        if (result && result.id) {
          // Redirect to project URL
          location.href = '/project/' + result.id;
        } else {
          // Fallback: local-only
          inputView.hidden = true;
          readerView.hidden = false;
          enterReader(text);
        }
      }).catch(function () {
        inputView.hidden = true;
        readerView.hidden = false;
        enterReader(text);
      });
    } else {
      inputView.hidden = true;
      readerView.hidden = false;
      enterReader(text);
    }
  });

  // Load config
  fetch('/plosive.config.json').then(function (r) {
    if (!r.ok) throw new Error();
    return r.json();
  }).then(function (cfg) {
    if (cfg.autoTrim) {
      var at = app.state.config.autoTrim;
      if (cfg.autoTrim.threshold != null) at.threshold = cfg.autoTrim.threshold;
      if (cfg.autoTrim.maxSilenceMs != null) at.maxSilenceMs = cfg.autoTrim.maxSilenceMs;
      if (cfg.autoTrim.paddingMs != null) at.paddingMs = cfg.autoTrim.paddingMs;
    }
    if (cfg.ruler) {
      if (cfg.ruler.tickIntervalSec != null) app.state.config.ruler.tickIntervalSec = cfg.ruler.tickIntervalSec;
    }
  }).catch(function () {});

  // Check for server-injected project context
  if (app.state.projectId) {
    // We have a project — load it
    app.checkServer().then(function () {
      return app.loadProject(app.state.projectId);
    }).then(function (data) {
      if (data && data.text) {
        inputView.hidden = true;
        readerView.hidden = false;
        enterReader(data.text, data);
      }
    }).catch(function (err) {
      console.error('Failed to load project:', err);
      readerView.hidden = true;
      inputView.hidden = false;
    });
  } else {
    // No project context — show input view, check server
    readerView.hidden = true;
    inputView.hidden = false;

    app.checkServer().catch(function () {});

    // If served (not file://), don't auto-load sample — show empty textarea
    if (location.protocol === 'file:') {
      // On file://, try to load sample for convenience
      fetch('samples/poem-example.md').then(function (r) {
        if (!r.ok) throw new Error();
        return r.text();
      }).then(function (text) {
        textarea.value = text;
      }).catch(function () {});
    }
  }
})();
