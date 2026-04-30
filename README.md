<div align="center">
  <img src="docs/screenshots/banner.png" alt="Snapnotate" width="100%">

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2dd4bf.svg" alt="MIT License"></a>
    <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-2dd4bf?logo=googlechrome&logoColor=white" alt="Chrome MV3">
    <img src="https://img.shields.io/badge/captures-stay%20local-2dd4bf" alt="Captures stay local">
  </p>
</div>

<br>

A Chrome extension for taking screenshots and marking them up without leaving the browser. No upload step, no account, no cloud round-trip. You hit a shortcut, drag a region, drop a few arrows on it, and ship.

## Three ways to capture

<table>
  <tr>
    <td align="center" width="33%">
      <h3>Region</h3>
      <p>Drag a box anywhere on the page. The selection clamps to the image edges so you can drag past the corner without losing pixels.</p>
      <code>Alt</code> + <code>Shift</code> + <code>S</code>
    </td>
    <td align="center" width="33%">
      <h3>Visible</h3>
      <p>One click, current viewport. The fastest path when what you need is already on screen.</p>
    </td>
    <td align="center" width="33%">
      <h3>Full page</h3>
      <p>Scroll-and-stitch the whole document at native resolution. Fixed headers and sticky banners get hidden during capture so they don't repeat.</p>
      <code>Alt</code> + <code>Shift</code> + <code>F</code>
    </td>
  </tr>
</table>

## The annotation toolkit

| | Tool | What you do with it |
| :-: | --- | --- |
| ✎ | Pen and highlighter | Freehand strokes for circling and underlining. Highlighter lays semi-transparent ink so what's underneath still reads. |
| ⟶ | Line, arrow, rectangle, ellipse | Straight shapes with one drag. Hold and pull to size. |
| T | Text | Click to drop an inline editor at the spot. Type and the box grows with your text. Scroll to size the font live so you can see it land at the right scale. |
| ▒ | Blur | Cover sensitive areas. The strength slider is its own setting, so a heavy blur on a face doesn't change your stroke widths. |
| ⌗ | Crop | Drag a frame, fine-tune, then commit from a floating bar at the bottom. Undo brings the original capture back. |
| ↖ | Select | Move text annotations after they're placed. Hover and the cursor switches to grab. |

The wheel is your size dial. Whatever tool you're holding, scrolling resizes it. <code>Ctrl</code> + scroll zooms the canvas under the cursor instead. <code>Ctrl</code> + <code>Z</code> walks back through everything, including the crop step.

## A typical run

1. Pin Snapnotate to the toolbar
2. Hit <code>Alt</code> + <code>Shift</code> + <code>S</code> and drag a region (or click the icon and pick full page)
3. The editor opens in a fresh tab with your capture loaded at full resolution
4. Mark it up: an arrow, a blur over the email address, a quick note in red
5. <code>Ctrl</code> + <code>S</code> to download a PNG, or click Copy to drop it on your clipboard

## Install

**From source, today:**

1. Grab the latest zip from [Releases](../../releases) (or clone this repo)
2. Open `chrome://extensions`
3. Turn on Developer mode in the top right
4. Click Load unpacked and pick the folder

**Chrome Web Store:** soon.

## Keyboard shortcuts at a glance

| | |
| --- | :-- |
| Capture region | <code>Alt</code> + <code>Shift</code> + <code>S</code> |
| Capture full page | <code>Alt</code> + <code>Shift</code> + <code>F</code> |
| Resize active tool | scroll |
| Zoom canvas | <code>Ctrl</code> + scroll |
| Reset zoom | <code>Ctrl</code> + <code>0</code> |
| Undo / redo | <code>Ctrl</code> + <code>Z</code> / <code>Ctrl</code> + <code>Y</code> |
| Save PNG | <code>Ctrl</code> + <code>S</code> |
| Cancel crop or text | <code>Esc</code> |
| Commit text | <code>Enter</code> |

## Privacy

Snapnotate runs entirely inside Chrome. Captures land in IndexedDB on your own machine and stay there until you save or copy them. There's no telemetry and no upload.

## License

[MIT](LICENSE).

---

<div align="center">
  Built by
  <a href="https://www.synhex.solutions">
    <img src="icons/synhex-wordmark.png" width="160" alt="synhex.solutions">
  </a>
</div>
