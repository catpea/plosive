// <plosive-config> — configuration modal overlay

class PlosiveConfig extends HTMLElement {
  constructor() {
    super();
    this._app = null;
    this._visible = false;
  }

  connectedCallback() {
    this.className = 'config-overlay';
    this.hidden = true;
    this.innerHTML =
      '<div class="config-panel">' +
        '<h2>Settings</h2>' +
        '<div class="config-group">' +
          '<label>Recording Preview</label>' +
          '<div class="config-options">' +
            '<button data-mode="waveform" class="config-opt active">Waveform</button>' +
            '<button data-mode="spectrogram" class="config-opt">Spectrogram</button>' +
          '</div>' +
        '</div>' +
        '<div class="config-footer">' +
          '<button class="config-close">Close</button>' +
          '<span class="config-hint"><kbd>Esc</kbd> or <kbd>,</kbd> to close</span>' +
        '</div>' +
      '</div>';

    var self = this;

    // Backdrop click closes
    this.addEventListener('click', function (e) {
      if (e.target === self) self.hide();
    });

    // Close button
    this.querySelector('.config-close').addEventListener('click', function () {
      self.hide();
    });

    // Mode buttons
    var opts = this.querySelectorAll('.config-opt');
    for (var i = 0; i < opts.length; i++) {
      opts[i].addEventListener('click', function (e) {
        var mode = e.target.getAttribute('data-mode');
        for (var j = 0; j < opts.length; j++) opts[j].classList.remove('active');
        e.target.classList.add('active');
        if (self._app) {
          self._app.state.previewMode = mode;
          self._app.emit('config:change', { previewMode: mode });
        }
      });
    }
  }

  bind(app) {
    this._app = app;
    // Sync initial state
    var mode = app.state.previewMode || 'waveform';
    var opts = this.querySelectorAll('.config-opt');
    for (var i = 0; i < opts.length; i++) {
      opts[i].classList.toggle('active', opts[i].getAttribute('data-mode') === mode);
    }
  }

  show() {
    this._visible = true;
    this.hidden = false;
    this._prevFocus = document.activeElement;
    this._trapFocus();
    // Focus first button inside panel
    var first = this.querySelector('.config-panel button');
    if (first) first.focus();
  }

  hide() {
    this._visible = false;
    this.hidden = true;
    this._releaseFocus();
    if (this._prevFocus) { this._prevFocus.focus(); this._prevFocus = null; }
  }

  _trapFocus() {
    var panel = this.querySelector('.config-panel');
    var self = this;
    this._focusHandler = function (e) {
      if (e.key !== 'Tab') return;
      var focusable = panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (!focusable.length) return;
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first) { e.preventDefault(); last.focus(); }
      } else {
        if (document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', this._focusHandler);
  }

  _releaseFocus() {
    if (this._focusHandler) {
      document.removeEventListener('keydown', this._focusHandler);
      this._focusHandler = null;
    }
  }

  toggle() {
    if (this._visible) this.hide();
    else this.show();
  }

  get isVisible() { return this._visible; }
}

customElements.define('plosive-config', PlosiveConfig);
