// <plosive-spectrogram> — FFT visualization, scrollbar, selection, play position
// Attributes: card-id, preview (non-interactive)

var FFT_SIZE = 256;
var HOP_SIZE = 128;
var HALF_FFT = FFT_SIZE / 2;
var hannWindow = new Float32Array(FFT_SIZE);
for (var hw = 0; hw < FFT_SIZE; hw++) {
  hannWindow[hw] = 0.5 * (1 - Math.cos(2 * Math.PI * hw / (FFT_SIZE - 1)));
}

function fft(re, im) {
  var n = re.length;
  for (var i = 1, j = 0; i < n; i++) {
    var bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      var t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (var len = 2; len <= n; len *= 2) {
    var ang = -2 * Math.PI / len;
    var wRe = Math.cos(ang), wIm = Math.sin(ang);
    for (var i = 0; i < n; i += len) {
      var curRe = 1, curIm = 0;
      for (var j = 0; j < len / 2; j++) {
        var uRe = re[i + j], uIm = im[i + j];
        var vRe = re[i + j + len / 2] * curRe - im[i + j + len / 2] * curIm;
        var vIm = re[i + j + len / 2] * curIm + im[i + j + len / 2] * curRe;
        re[i + j] = uRe + vRe; im[i + j] = uIm + vIm;
        re[i + j + len / 2] = uRe - vRe; im[i + j + len / 2] = uIm - vIm;
        var tmpRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = tmpRe;
      }
    }
  }
}

window.computeSpectrogram = function (audioBuffer) {
  var data = audioBuffer.getChannelData(0);
  var frames = [];
  for (var offset = 0; offset + FFT_SIZE <= data.length; offset += HOP_SIZE) {
    var re = new Float32Array(FFT_SIZE);
    var im = new Float32Array(FFT_SIZE);
    for (var i = 0; i < FFT_SIZE; i++) re[i] = data[offset + i] * hannWindow[i];
    fft(re, im);
    var mag = new Float32Array(HALF_FFT);
    for (var i = 0; i < HALF_FFT; i++) mag[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
    frames.push(mag);
  }
  return frames;
};

// Active drag state (document-level)
var activeCanvasDrag = null;
var activeThumbDrag = null;
var activeTrimDrag = null;
var activeRulerPlay = null;

document.addEventListener('mousemove', function (e) {
  if (activeCanvasDrag) {
    var el = activeCanvasDrag.element;
    var rect = el._canvas.getBoundingClientRect();
    var x = e.clientX - rect.left;
    var totalDur = el._getTotalDuration();
    if (totalDur > 0) {
      var s1 = el._pxToTime(activeCanvasDrag.startX, totalDur);
      var s2 = el._pxToTime(x, totalDur);
      el._selection = { start: Math.min(s1, s2), end: Math.max(s1, s2) };
      el._paint();
    }
  }
  if (activeThumbDrag) {
    var el = activeThumbDrag.element;
    var dx = e.clientX - activeThumbDrag.startX;
    var trackW = el._scrollbar.clientWidth;
    var maxScroll = 1 - el._visibleRatio;
    if (maxScroll > 0) {
      el._scrollOffset = Math.max(0, Math.min(1, activeThumbDrag.startOffset + dx / (trackW * maxScroll)));
      el._paint();
    }
  }
  if (activeTrimDrag) {
    var el = activeTrimDrag.element;
    var rect = el._canvas.getBoundingClientRect();
    var x = e.clientX - rect.left;
    var totalDur = el._getTotalDuration();
    if (totalDur <= 0) return;
    var time = el._pxToTime(x, totalDur) - activeTrimDrag.elapsed;
    var seg = el._segments[activeTrimDrag.segIndex];
    if (!seg || !seg.audioBuffer) return;
    var tm = seg.trimMarkers[activeTrimDrag.trimIndex];
    if (!tm) return;
    if (activeTrimDrag.edge === 'start') {
      tm.start = Math.max(0, Math.min(time, tm.end - 0.01));
    } else {
      tm.end = Math.max(tm.start + 0.01, Math.min(time, seg.audioBuffer.duration));
    }
    el._paint();
  }
});

document.addEventListener('mouseup', function () {
  if (activeTrimDrag && activeTrimDrag.element._app) {
    activeTrimDrag.element._app.saveState().catch(function () {});
  }
  if (activeRulerPlay) {
    var el = activeRulerPlay.element;
    el._scrollOffset = activeRulerPlay.scrollOffset;
    if (el._app) el._app.emit('stop-playback');
  }
  activeCanvasDrag = null;
  activeThumbDrag = null;
  activeTrimDrag = null;
  activeRulerPlay = null;
});

class PlosiveSpectrogram extends HTMLElement {
  constructor() {
    super();
    this._app = null;
    this._segments = null; // reference to segments array for this card
    this._canvas = null;
    this._ctx = null;
    this._scrollbar = null;
    this._thumb = null;
    this._scrollOffset = 0;
    this._visibleRatio = 1;
    this._selection = null;
    this._selectedTrim = null; // { segIndex, trimIndex }
    this._playPosition = -1; // current play time in seconds, -1 = hidden
    this._onPosition = this._handlePosition.bind(this);
  }

  connectedCallback() {
    // Guard: only create internal elements once
    if (this._initialized) return;
    this._initialized = true;

    this._ruler = document.createElement('canvas');
    this._ruler.className = 'spectrogram-ruler';
    this._ruler.height = 20;
    this.appendChild(this._ruler);

    this._canvas = document.createElement('canvas');
    this._canvas.className = 'spectrogram-canvas';
    this._canvas.height = 100;
    this.appendChild(this._canvas);
    this._ctx = this._canvas.getContext('2d');

    this._scrollbar = document.createElement('div');
    this._scrollbar.className = 'spectrogram-scrollbar';
    this._thumb = document.createElement('div');
    this._thumb.className = 'spectrogram-thumb';
    this._scrollbar.appendChild(this._thumb);
    this.appendChild(this._scrollbar);

    var self = this;
    var preview = this.hasAttribute('preview');

    // Repaint on resize
    this._resizeObserver = new ResizeObserver(function () { self._paint(); });
    this._resizeObserver.observe(this._canvas);

    if (!preview) {
      this._canvas.addEventListener('mousedown', function (e) {
        if (self._app && self._app.state.editing) return;
        var rect = self._canvas.getBoundingClientRect();
        var clickX = e.clientX - rect.left;

        // Check trim marker hits first
        var hit = self._hitTestTrim(clickX);
        if (hit) {
          if (hit.type === 'handle') {
            activeTrimDrag = { element: self, segIndex: hit.segIndex, trimIndex: hit.trimIndex, edge: hit.edge, elapsed: hit.elapsed };
          } else {
            // Select trim marker
            self._selectedTrim = { segIndex: hit.segIndex, trimIndex: hit.trimIndex };
            self._selection = null;
            self._paint();
            if (self._app) self._app.shortcuts.pushContext('trim-sel', [{ key: 'X', label: 'Remove trim' }]);
          }
          return;
        }

        // No trim hit — clear trim selection, start canvas selection
        if (self._selectedTrim && self._app) self._app.shortcuts.popContext('trim-sel');
        self._selectedTrim = null;
        activeCanvasDrag = { element: self, startX: clickX };
        self._selection = null;
        self._paint();
      });

      this._thumb.addEventListener('mousedown', function (e) {
        e.preventDefault();
        e.stopPropagation();
        activeThumbDrag = { element: self, startX: e.clientX, startOffset: self._scrollOffset };
      });

      this._canvas.addEventListener('mousemove', function (e) {
        if (activeCanvasDrag || activeTrimDrag) return;
        var rect = self._canvas.getBoundingClientRect();
        var x = e.clientX - rect.left;
        var hit = self._hitTestTrim(x);
        self._canvas.classList.toggle('cursor-ew', hit && hit.type === 'handle');
      });

      this._canvas.addEventListener('wheel', function (e) {
        if (self._app && self._app.state.editing) return;
        e.preventDefault();
        e.stopPropagation();
        var maxScroll = 1 - self._visibleRatio;
        if (maxScroll <= 0) return;
        self._scrollOffset = Math.max(0, Math.min(1, self._scrollOffset + (e.deltaY > 0 ? 0.05 : -0.05)));
        self._paint();
      }, { passive: false });

      // Ruler click-and-hold → play from position, release stops and restores scroll
      this._ruler.addEventListener('mousedown', function (e) {
        if (self._app && self._app.state.editing) return;
        var rect = self._ruler.getBoundingClientRect();
        var x = e.clientX - rect.left;
        var totalDur = self._getTotalDuration();
        if (totalDur <= 0) return;
        var time = self._pxToTime(x, totalDur);
        activeRulerPlay = { element: self, scrollOffset: self._scrollOffset };
        if (self._app) self._app.emit('play-from', { cardId: self.cardId, time: time });
      });

      // Scrollbar track click → center thumb on click
      this._scrollbar.addEventListener('mousedown', function (e) {
        if (e.target === self._thumb) return;
        var rect = self._scrollbar.getBoundingClientRect();
        var clickRatio = (e.clientX - rect.left) / rect.width;
        var maxScroll = 1 - self._visibleRatio;
        if (maxScroll <= 0) return;
        self._scrollOffset = Math.max(0, Math.min(1, (clickRatio - self._visibleRatio / 2) / maxScroll));
        self._paint();
      });
    }
  }

  disconnectedCallback() {
    if (this._app) this._app.off('player:position', this._onPosition);
    if (this._resizeObserver) this._resizeObserver.disconnect();
  }

  bind(app, segments) {
    if (this._app) this._app.off('player:position', this._onPosition);
    this._app = app;
    this._segments = segments;
    this._app.on('player:position', this._onPosition);
  }

  get cardId() { return this.getAttribute('card-id'); }
  get selection() { return this._selection; }
  set selection(v) { this._selection = v; this._paint(); }
  get selectedTrim() { return this._selectedTrim; }
  set selectedTrim(v) { this._selectedTrim = v; this._paint(); }

  _hitTestTrim(clickX) {
    if (!this._segments) return null;
    var totalDur = this._getTotalDuration();
    if (totalDur <= 0) return null;
    var HANDLE_PX = 8;
    var elapsed = 0;
    for (var si = 0; si < this._segments.length; si++) {
      var seg = this._segments[si];
      if (!seg.audioBuffer) continue;
      for (var ti = 0; ti < (seg.trimMarkers || []).length; ti++) {
        var tm = seg.trimMarkers[ti];
        var px1 = this._timeToPx(elapsed + tm.start, totalDur);
        var px2 = this._timeToPx(elapsed + tm.end, totalDur);
        if (clickX >= px1 && clickX <= px1 + HANDLE_PX) {
          return { type: 'handle', segIndex: si, trimIndex: ti, edge: 'start', elapsed: elapsed };
        }
        if (clickX >= px2 - HANDLE_PX && clickX <= px2) {
          return { type: 'handle', segIndex: si, trimIndex: ti, edge: 'end', elapsed: elapsed };
        }
        if (clickX > px1 + HANDLE_PX && clickX < px2 - HANDLE_PX) {
          return { type: 'select', segIndex: si, trimIndex: ti };
        }
      }
      elapsed += seg.audioBuffer.duration;
    }
    return null;
  }

  _handlePosition(data) {
    if (data.cardId === this.cardId) {
      this._playPosition = data.time;
      this._paint();
    } else if (this._playPosition >= 0) {
      this._playPosition = -1;
      this._paint();
    }
  }

  _getTotalDuration() {
    if (!this._segments) return 0;
    var total = 0;
    for (var i = 0; i < this._segments.length; i++) {
      if (this._segments[i].audioBuffer) total += this._segments[i].audioBuffer.duration;
    }
    return total;
  }

  _pxToTime(px, totalDur) {
    var visDur = totalDur * this._visibleRatio;
    var scrollTime = this._scrollOffset * (totalDur - visDur);
    return scrollTime + (px / this._canvas.width) * visDur;
  }

  _timeToPx(time, totalDur) {
    var visDur = totalDur * this._visibleRatio;
    var scrollTime = this._scrollOffset * (totalDur - visDur);
    return ((time - scrollTime) / visDur) * this._canvas.width;
  }

  _paint() {
    if (!this._segments || !this._segments.length) return;
    var canvas = this._canvas;
    var displayW = canvas.clientWidth;
    if (displayW <= 0) {
      var self = this;
      requestAnimationFrame(function () { self._paint(); });
      return;
    }
    if (canvas.width !== displayW) canvas.width = displayW;

    var ctx = this._ctx;
    var w = canvas.width;
    var h = canvas.height;

    // Gather all spectrogram frames
    var allFrames = [];
    for (var s = 0; s < this._segments.length; s++) {
      var sd = this._segments[s].spectrogramData;
      if (sd) for (var f = 0; f < sd.length; f++) allFrames.push(sd[f]);
    }
    if (!allFrames.length) { ctx.clearRect(0, 0, w, h); return; }

    var totalFrames = allFrames.length;
    this._visibleRatio = totalFrames <= w ? 1 : w / totalFrames;
    var visibleFrames = Math.ceil(totalFrames * this._visibleRatio);
    var startFrame = Math.floor(this._scrollOffset * Math.max(0, totalFrames - visibleFrames));

    // Draw with ImageData
    var imageData = ctx.createImageData(w, h);
    var px = imageData.data;

    for (var col = 0; col < w; col++) {
      var fStart = startFrame + Math.floor(col * visibleFrames / w);
      var fEnd = startFrame + Math.floor((col + 1) * visibleFrames / w);
      if (fEnd <= fStart) fEnd = fStart + 1;

      for (var row = 0; row < h; row++) {
        var binStart = Math.floor((h - 1 - row) * HALF_FFT / h);
        var binEnd = Math.floor((h - row) * HALF_FFT / h);
        if (binEnd <= binStart) binEnd = binStart + 1;

        var maxMag = 0;
        for (var fi = fStart; fi < fEnd && fi < totalFrames; fi++) {
          for (var bi = binStart; bi < binEnd && bi < HALF_FFT; bi++) {
            if (allFrames[fi][bi] > maxMag) maxMag = allFrames[fi][bi];
          }
        }

        var dB = 20 * Math.log10(maxMag + 1e-10);
        var norm = Math.max(0, Math.min(1, (dB + 60) / 60));

        var r, g, b;
        if (norm < 0.33) {
          var t = norm / 0.33;
          r = t * 180 | 0; g = t * 80 | 0; b = 0;
        } else if (norm < 0.66) {
          var t = (norm - 0.33) / 0.33;
          r = 180 + (t * 75 | 0); g = 80 + (t * 120 | 0); b = t * 30 | 0;
        } else {
          var t = (norm - 0.66) / 0.34;
          r = 255; g = 200 + (t * 55 | 0); b = 30 + (t * 225 | 0);
        }

        var idx = (row * w + col) * 4;
        px[idx] = r; px[idx + 1] = g; px[idx + 2] = b; px[idx + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);

    // Overlay trim markers
    var totalDur = this._getTotalDuration();
    if (totalDur > 0) {
      var elapsed = 0;
      for (var s = 0; s < this._segments.length; s++) {
        var seg = this._segments[s];
        if (!seg.audioBuffer) continue;
        for (var t = 0; t < (seg.trimMarkers || []).length; t++) {
          var tm = seg.trimMarkers[t];
          var px1 = this._timeToPx(elapsed + tm.start, totalDur);
          var px2 = this._timeToPx(elapsed + tm.end, totalDur);
          ctx.fillStyle = 'rgba(0,0,0,0.6)';
          ctx.fillRect(px1, 0, px2 - px1, h);
          ctx.strokeStyle = 'rgba(220,38,38,0.5)';
          ctx.lineWidth = 1;
          for (var sx = px1; sx < px2; sx += 6) {
            ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx + 3, h); ctx.stroke();
          }
          // Draw drag handles
          var handleW = 6;
          ctx.fillStyle = 'rgba(220,38,38,0.8)';
          ctx.fillRect(px1, 0, handleW, h);
          ctx.fillRect(px2 - handleW, 0, handleW, h);
          // Selected trim highlight
          if (this._selectedTrim && this._selectedTrim.segIndex === s && this._selectedTrim.trimIndex === t) {
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 2;
            ctx.strokeRect(px1 + 1, 1, px2 - px1 - 2, h - 2);
          }
        }
        elapsed += seg.audioBuffer.duration;
      }

      // Selection highlight
      if (this._selection) {
        var sp1 = this._timeToPx(this._selection.start, totalDur);
        var sp2 = this._timeToPx(this._selection.end, totalDur);
        ctx.fillStyle = 'rgba(37,99,235,0.25)';
        ctx.fillRect(sp1, 0, sp2 - sp1, h);
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sp1, 0, sp2 - sp1, h);
      }

      // Play position indicator — center-biased scrolling
      if (this._playPosition >= 0 && this._playPosition <= totalDur) {
        var visDur = totalDur * this._visibleRatio;
        var maxScroll = 1 - this._visibleRatio;

        if (maxScroll > 0) {
          // Compute scrollOffset that places playPosition at center of canvas
          var centerTime = this._playPosition;
          var idealScrollTime = centerTime - visDur / 2;
          var maxScrollTime = totalDur - visDur;
          var idealOffset = Math.max(0, Math.min(1, idealScrollTime / maxScrollTime));
          this._scrollOffset = idealOffset;
        }

        var posX = this._timeToPx(this._playPosition, totalDur);
        if (posX >= 0 && posX <= w) {
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(posX, 0);
          ctx.lineTo(posX, h);
          ctx.stroke();
        }
      }
    }

    // Update scrollbar thumb
    this._thumb.style.width = (this._visibleRatio * 100) + '%';
    this._thumb.style.left = (this._scrollOffset * (1 - this._visibleRatio) * 100) + '%';

    // Paint ruler
    this._paintRuler(totalDur);
  }

  _paintRuler(totalDur) {
    var ruler = this._ruler;
    if (!ruler) return;
    var displayW = ruler.clientWidth;
    if (displayW <= 0) return;
    if (ruler.width !== displayW) ruler.width = displayW;

    var rCtx = ruler.getContext('2d');
    var w = ruler.width;
    var h = ruler.height;
    rCtx.clearRect(0, 0, w, h);
    if (!totalDur || totalDur <= 0) return;

    var tickInterval = (this._app && this._app.state.config.ruler.tickIntervalSec) || 0.5;
    var visDur = totalDur * this._visibleRatio;
    var scrollTime = this._scrollOffset * (totalDur - visDur);
    var startTick = Math.floor(scrollTime / tickInterval) * tickInterval;

    rCtx.fillStyle = '#888';
    rCtx.strokeStyle = '#555';
    rCtx.lineWidth = 1;
    rCtx.font = '9px system-ui';
    rCtx.textAlign = 'center';

    for (var t = startTick; t <= scrollTime + visDur + tickInterval; t += tickInterval) {
      var x = ((t - scrollTime) / visDur) * w;
      if (x < -10 || x > w + 10) continue;

      var isSecond = Math.abs(t - Math.round(t)) < 0.01;
      var tickH = isSecond ? 10 : 5;

      rCtx.beginPath();
      rCtx.moveTo(x, h);
      rCtx.lineTo(x, h - tickH);
      rCtx.stroke();

      if (isSecond && Math.round(t) > 0) {
        rCtx.fillText(Math.round(t) + 's', x, h - 12);
      }
    }

    // Draw play position on ruler too
    if (this._playPosition >= 0 && this._playPosition <= totalDur) {
      var posX = this._timeToPx(this._playPosition, totalDur);
      if (posX >= 0 && posX <= w) {
        rCtx.fillStyle = '#fff';
        rCtx.beginPath();
        rCtx.moveTo(posX - 4, h);
        rCtx.lineTo(posX + 4, h);
        rCtx.lineTo(posX, h - 6);
        rCtx.fill();
      }
    }
  }

  clearPlayPosition() {
    this._playPosition = -1;
    this._paint();
  }
}

customElements.define('plosive-spectrogram', PlosiveSpectrogram);
