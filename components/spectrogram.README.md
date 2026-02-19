# `<plosive-spectrogram>`

A self-contained web component that renders an interactive spectrogram from Web Audio API `AudioBuffer` data. Includes FFT computation, scrollable canvas, time ruler, trim marker editing, selection, and play position tracking.

## Quick Start

```html
<link rel="stylesheet" href="spectrogram.css">
<script src="spectrogram.js"></script>

<plosive-spectrogram card-id="my-card"></plosive-spectrogram>

<script>
  // Compute spectrogram data from an AudioBuffer
  var frames = computeSpectrogram(audioBuffer);

  // Bind segments to the component
  var spec = document.querySelector('plosive-spectrogram');
  spec.bind(app, [
    { audioBuffer: audioBuffer, spectrogramData: frames, trimMarkers: [] }
  ]);
  spec._paint();
</script>
```

## Dependencies

**Required:**
- A browser supporting `customElements`, `canvas`, and `ResizeObserver`
- CSS classes (see [Required CSS](#required-css) below)

**Optional:**
- An `EventEmitter`-compatible `app` object for event-driven integration (play position tracking, play-from events, shortcut context management)

## Included Utilities

The script file exposes one global function:

### `computeSpectrogram(audioBuffer)`

Runs a 256-point Radix-2 Cooley-Tukey FFT with Hann windowing and 128-sample hop size. Returns an array of `Float32Array` magnitude frames suitable for passing as `segment.spectrogramData`.

| Parameter | Type | Description |
|-----------|------|-------------|
| `audioBuffer` | `AudioBuffer` | Web Audio API AudioBuffer (mono channel 0 is used) |
| **Returns** | `Float32Array[]` | Array of magnitude frames, each with 128 bins |

## Attributes

| Attribute | Type | Description |
|-----------|------|-------------|
| `card-id` | `string` | Identifier for this spectrogram instance. Used to match incoming `player:position` events. |
| `preview` | `boolean` (presence) | When set, disables all mouse interaction (no selection, trim editing, scrolling, or ruler playback). Useful for read-only display. |

## Segment Data Format

The component expects an array of segment objects passed via `bind()`:

```js
{
  audioBuffer: AudioBuffer,       // decoded audio data
  spectrogramData: Float32Array[], // output of computeSpectrogram()
  trimMarkers: [                  // array of trimmed regions
    { start: 0.5, end: 1.2 }     // times in seconds, relative to segment start
  ]
}
```

Multiple segments are concatenated left-to-right in the spectrogram display.

## Public API

### Methods

| Method | Description |
|--------|-------------|
| `bind(app, segments)` | Connect the component to an event bus and segment data array. Subscribes to `player:position` events on the app. Call again to rebind after segments change. |
| `clearPlayPosition()` | Reset the play position indicator and repaint. |

### Properties

| Property | Type | Description |
|----------|------|-------------|
| `cardId` | `string` (read-only) | Returns the `card-id` attribute value. |
| `selection` | `{start, end}` or `null` | Current canvas selection range in seconds. Setting triggers repaint. |
| `selectedTrim` | `{segIndex, trimIndex}` or `null` | Currently selected trim marker. Setting triggers repaint. |

## Events

### Listened (via `app`)

| Event | Payload | Description |
|-------|---------|-------------|
| `player:position` | `{ cardId, time }` | Updates the play position indicator. When `cardId` matches, draws a white vertical line at `time`. When `cardId` is `null` or different, clears the indicator. |

### Emitted (via `app`)

| Event | Payload | Description |
|-------|---------|-------------|
| `play-from` | `{ cardId, time }` | Emitted on ruler click-and-hold. The host app should start playback from `time`. On mouse release, `stop-playback` is emitted and the scroll position is restored. |
| `stop-playback` | (none) | Emitted on ruler mouse release to stop the preview playback. |

### Shortcut Context (via `app.shortcuts`)

When a trim marker is clicked (selected), the component pushes a `'trim-sel'` shortcut context with `[{ key: 'X', label: 'Remove trim' }]`. It pops this context when the selection is cleared.

## Interactions

### Canvas (main spectrogram area)

- **Click + drag** — Creates a time selection (blue highlight). Read via the `selection` property.
- **Click on trim marker** — Selects the trim marker (white border highlight).
- **Drag trim handle** — Adjusts the start or end of a trim marker. Emits `saveState()` on release.
- **Mouse wheel** — Scrolls the spectrogram horizontally (when zoomed in).
- **Hover over trim handle** — Changes cursor to `ew-resize`.

### Ruler (time bar above spectrogram)

- **Click and hold** — Starts playback from the clicked time position. Scroll position is saved before playback begins.
- **Release** — Stops playback and restores the scroll position to where it was before the click. This allows repeated clicks on the same spot to re-evaluate audio.

### Scrollbar (below spectrogram)

- **Drag thumb** — Scrolls the view.
- **Click track** — Centers the thumb on the clicked position.

## Rendering

The spectrogram uses a warm color map:

| dB range | Color |
|----------|-------|
| -60 to -40 dB | Black to dark red |
| -40 to -20 dB | Dark red to orange |
| -20 to 0 dB | Orange to white-yellow |

Trim markers are rendered as dark overlays with diagonal red hatching and solid red drag handles (6px wide) on each side.

The play position indicator is a white vertical line with center-biased auto-scrolling: the view automatically scrolls to keep the play position near the center of the canvas.

## Required CSS

```css
plosive-spectrogram {
  display: block;
}

.spectrogram-ruler {
  display: block;
  width: 100%;
  height: 20px;
  cursor: pointer;
}

.spectrogram-canvas {
  display: block;
  width: 100%;
  height: 100px;
  border-radius: 4px;
  background: #111;
  cursor: crosshair;
}

.spectrogram-canvas.cursor-ew {
  cursor: ew-resize;
}

.spectrogram-scrollbar {
  position: relative;
  height: 8px;
  margin-top: 4px;
  background: #e5e7eb; /* or #333 for dark mode */
  border-radius: 4px;
  overflow: hidden;
}

.spectrogram-thumb {
  position: absolute;
  top: 0;
  height: 100%;
  background: #9ca3af; /* or #666 for dark mode */
  border-radius: 4px;
  cursor: grab;
  min-width: 20px;
}
```

## Configuration

The ruler tick interval is read from `app.state.config.ruler.tickIntervalSec` (default: `0.5` seconds). This is optional — if the app object or config is not available, the default is used.

## Standalone Usage (without App bus)

The component works without an event bus. Pass `null` as the first argument to `bind()`:

```js
var spec = document.querySelector('plosive-spectrogram');
spec.bind(null, segments);
spec._paint();
```

In this mode:
- No play position tracking (no `player:position` events)
- No ruler click-to-play (no `play-from` events emitted)
- Canvas selection and trim marker editing still work
- Scroll, zoom, and resize still work

To manually set the play position without an event bus:

```js
spec._playPosition = 1.5; // seconds
spec._paint();
```

## Browser Support

Requires:
- Custom Elements v1
- Canvas 2D context
- `ResizeObserver`
- `Float32Array`

All modern browsers (Chrome, Firefox, Safari, Edge) are supported.
