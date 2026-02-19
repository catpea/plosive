// <plosive-preview> — live recording visualization (spectrogram or waveform)
// Non-interactive. Shows real-time audio from AnalyserNode during recording.
// Attribute: mode="spectrogram" | mode="waveform"

class PlosivePreview extends HTMLElement {
  constructor() {
    super();
    this._canvas = null;
    this._ctx = null;
    this._analyser = null;
    this._animFrame = null;
    this._running = false;
    this._mode = 'waveform'; // default
    this._spectrogramCol = 0; // current write column for scrolling spectrogram
    this._imageData = null;
  }

  connectedCallback() {
    if (this._canvas) return;
    this._canvas = document.createElement('canvas');
    this._canvas.className = 'preview-canvas';
    this._canvas.height = 80;
    this.appendChild(this._canvas);
    this._ctx = this._canvas.getContext('2d');
  }

  get mode() { return this._mode; }
  set mode(v) {
    this._mode = v === 'spectrogram' ? 'spectrogram' : 'waveform';
    this._spectrogramCol = 0;
    this._imageData = null;
  }

  start(analyser) {
    if (this._running) this.stop();
    this._analyser = analyser;
    this._running = true;
    this._spectrogramCol = 0;
    this._imageData = null;

    // Sync canvas width to display
    var displayW = this._canvas.clientWidth;
    if (displayW > 0 && this._canvas.width !== displayW) {
      this._canvas.width = displayW;
    }

    var self = this;
    function tick() {
      if (!self._running) return;
      self._draw();
      self._animFrame = requestAnimationFrame(tick);
    }
    tick();
  }

  stop() {
    this._running = false;
    if (this._animFrame) {
      cancelAnimationFrame(this._animFrame);
      this._animFrame = null;
    }
    this._analyser = null;
  }

  _draw() {
    if (!this._analyser || !this._ctx) return;
    var canvas = this._canvas;
    var displayW = canvas.clientWidth;
    if (displayW <= 0) return;
    if (canvas.width !== displayW) {
      canvas.width = displayW;
      this._imageData = null;
      this._spectrogramCol = 0;
    }

    if (this._mode === 'spectrogram') {
      this._drawSpectrogram();
    } else {
      this._drawWaveform();
    }
  }

  _drawWaveform() {
    var analyser = this._analyser;
    var ctx = this._ctx;
    var w = this._canvas.width;
    var h = this._canvas.height;
    var bufLen = analyser.fftSize;
    var data = new Float32Array(bufLen);
    analyser.getFloatTimeDomainData(data);

    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, w, h);

    // Draw waveform
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    var sliceW = w / bufLen;
    for (var i = 0; i < bufLen; i++) {
      var y = (1 - data[i]) * h / 2;
      if (i === 0) ctx.moveTo(0, y);
      else ctx.lineTo(i * sliceW, y);
    }
    ctx.stroke();

    // RMS bar at right edge
    var sum = 0;
    for (var i = 0; i < bufLen; i++) sum += data[i] * data[i];
    var rms = Math.sqrt(sum / bufLen);
    var barH = Math.min(h, rms * h * 5);
    ctx.fillStyle = rms > 0.1 ? '#ef4444' : rms > 0.02 ? '#facc15' : '#4ade80';
    ctx.fillRect(w - 6, h - barH, 4, barH);
  }

  _drawSpectrogram() {
    var analyser = this._analyser;
    var ctx = this._ctx;
    var w = this._canvas.width;
    var h = this._canvas.height;
    var freqBins = analyser.frequencyBinCount;
    var freqData = new Uint8Array(freqBins);
    analyser.getByteFrequencyData(freqData);

    // Initialize imageData on first call or resize
    if (!this._imageData || this._imageData.width !== w || this._imageData.height !== h) {
      this._imageData = ctx.createImageData(w, h);
      // Fill black
      var px = this._imageData.data;
      for (var i = 3; i < px.length; i += 4) px[i] = 255;
      this._spectrogramCol = 0;
    }

    var px = this._imageData.data;
    var col = this._spectrogramCol;

    // Shift all columns left by 1 when we've filled the canvas
    if (col >= w) {
      // Shift pixels left by 1 column
      for (var row = 0; row < h; row++) {
        var rowOffset = row * w * 4;
        for (var x = 0; x < (w - 1) * 4; x++) {
          px[rowOffset + x] = px[rowOffset + x + 4];
        }
      }
      col = w - 1;
    }

    // Write new column
    for (var row = 0; row < h; row++) {
      var bin = Math.floor((h - 1 - row) * freqBins / h);
      var val = freqData[bin]; // 0-255

      var norm = val / 255;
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

    this._spectrogramCol = col + 1;
    ctx.putImageData(this._imageData, 0, 0);

    // Draw write-head line
    var lineX = Math.min(col, w - 1);
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(lineX, 0);
    ctx.lineTo(lineX, h);
    ctx.stroke();
  }
}

customElements.define('plosive-preview', PlosivePreview);
