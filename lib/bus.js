// EventEmitter, Signal, App — foundation for plugin architecture

function EventEmitter() {
  this._listeners = {};
}

EventEmitter.prototype.on = function (event, fn) {
  if (!this._listeners[event]) this._listeners[event] = [];
  this._listeners[event].push(fn);
  return this;
};

EventEmitter.prototype.off = function (event, fn) {
  var list = this._listeners[event];
  if (!list) return this;
  this._listeners[event] = list.filter(function (f) { return f !== fn && f._once !== fn; });
  return this;
};

EventEmitter.prototype.emit = function (event) {
  var list = this._listeners[event];
  if (!list) return this;
  var args = [];
  for (var i = 1; i < arguments.length; i++) args.push(arguments[i]);
  var copy = list.slice();
  for (var i = 0; i < copy.length; i++) copy[i].apply(null, args);
  return this;
};

EventEmitter.prototype.once = function (event, fn) {
  var wrapped = function () {
    this.off(event, wrapped);
    fn.apply(null, arguments);
  }.bind(this);
  wrapped._once = fn;
  this._listeners[event] = this._listeners[event] || [];
  this._listeners[event].push(wrapped);
  return this;
};

// Fires fn when ALL sources have emitted at least once,
// then again whenever any source emits.
// sources: [{ emitter, event }, ...]
// fn receives array of latest values
EventEmitter.combineLatest = function (sources, fn) {
  var latest = new Array(sources.length);
  var has = new Array(sources.length);
  var ready = 0;
  for (var i = 0; i < has.length; i++) has[i] = false;

  function makeHandler(idx) {
    return function (val) {
      if (!has[idx]) { has[idx] = true; ready++; }
      latest[idx] = val;
      if (ready === sources.length) fn(latest.slice());
    };
  }

  var teardowns = [];
  for (var i = 0; i < sources.length; i++) {
    var handler = makeHandler(i);
    sources[i].emitter.on(sources[i].event, handler);
    teardowns.push({ emitter: sources[i].emitter, event: sources[i].event, handler: handler });
  }

  return function dispose() {
    for (var i = 0; i < teardowns.length; i++) {
      teardowns[i].emitter.off(teardowns[i].event, teardowns[i].handler);
    }
  };
};

// Signal — reactive value that emits 'change' on set
function Signal(initialValue) {
  EventEmitter.call(this);
  this._value = initialValue;
}

Signal.prototype = Object.create(EventEmitter.prototype);
Signal.prototype.constructor = Signal;

Object.defineProperty(Signal.prototype, 'value', {
  get: function () { return this._value; },
  set: function (v) {
    if (v === this._value) return;
    this._value = v;
    this.emit('change', v);
  }
});

// App — plugin host with shared state and event bus
function App() {
  EventEmitter.call(this);
  this.state = {};
  this.shortcuts = new ShortcutRegistry(this);
}

App.prototype = Object.create(EventEmitter.prototype);
App.prototype.constructor = App;

App.prototype.use = function (plugin) {
  plugin(this);
  return this;
};

// ShortcutRegistry — central keyboard shortcut management
function ShortcutRegistry(app) {
  this._app = app;
  this._base = [];
  this._contexts = {};
}

ShortcutRegistry.prototype.register = function (key, label) {
  this._base.push({ key: key, label: label });
  this._app.emit('shortcuts:update');
};

ShortcutRegistry.prototype.pushContext = function (name, items) {
  this._contexts[name] = items;
  this._app.emit('shortcuts:update');
};

ShortcutRegistry.prototype.popContext = function (name) {
  delete this._contexts[name];
  this._app.emit('shortcuts:update');
};

ShortcutRegistry.prototype.getAll = function () {
  var all = this._base.slice();
  var names = Object.keys(this._contexts);
  for (var i = 0; i < names.length; i++) {
    var items = this._contexts[names[i]];
    for (var j = 0; j < items.length; j++) all.push(items[j]);
  }
  return all;
};

window.EventEmitter = EventEmitter;
window.Signal = Signal;
window.App = App;
