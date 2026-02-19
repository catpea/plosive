// <plosive-shortcuts> — context-sensitive keyboard shortcut bar

class PlosiveShortcuts extends HTMLElement {
  constructor() {
    super();
    this._app = null;
    this._onUpdate = this._render.bind(this);
  }

  connectedCallback() {
    this.style.cssText = 'display:block;position:fixed;bottom:0;left:0;right:0;' +
      'text-align:center;padding:6px 12px;font-size:12px;' +
      'background:light-dark(#f4f4f4,#1a1a1a);color:light-dark(#888,#666);' +
      'border-top:1px solid light-dark(#e5e7eb,#333);z-index:10;';
  }

  bind(app) {
    if (this._app) this._app.off('shortcuts:update', this._onUpdate);
    this._app = app;
    this._app.on('shortcuts:update', this._onUpdate);
    this._render();
  }

  _render() {
    if (!this._app) return;
    var items = this._app.shortcuts.getAll();
    var parts = [];
    for (var i = 0; i < items.length; i++) {
      parts.push('<kbd>' + items[i].key + '</kbd> ' + items[i].label);
    }
    this.innerHTML = parts.join(' &middot; ');
  }
}

customElements.define('plosive-shortcuts', PlosiveShortcuts);
