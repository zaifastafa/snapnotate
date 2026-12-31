<div align="center">
  <img src="docs/screenshots/banner.png" alt="Snapnotate" width="100%">

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0d9488.svg" alt="MIT License"></a>
    <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-0d9488?logo=googlechrome&logoColor=white" alt="Chrome MV3">
    <img src="https://img.shields.io/badge/captures-stay%20local-0d9488" alt="Captures stay local">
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
      <p>Scroll-and-stitch the whole document at native resolution. Fixed headers and sticky banners show up once at the top instead of repeating down the page. Web apps that scroll an inner panel (dashboards, mail, chat) get that panel stitched in full. The toolbar badge counts up while it works. Switching tabs stops the capture, and very long pages end after 100 screens.</p>
      <code>Alt</code> + <code>Shift</code> + <code>F</code>
    </td>
  </tr>
</table>

## The annotation toolkit

Tools sit in a rail on the left. A bar at the bottom shows only the settings for the tool you're holding, so the pen shows color and stroke, and text shows color and size.

| Key | Tool | What you do with it |
| :-: | --- | --- |
| <code>P</code> <code>H</code> | Pen and highlighter | Freehand strokes for circling and underlining. Highlighter lays semi-transparent ink so what's underneath still reads. |
| <code>L</code> <code>A</code> | Line and arrow | One drag. Hold <code>Shift</code> to snap to 45 degree angles. |
| <code>R</code> <code>O</code> | Rectangle and ellipse | Outline or filled, toggled with <code>F</code>. Hold <code>Shift</code> for a perfect square or circle. |
| <code>T</code> | Text | Click to type in place. The box grows as you write. Click existing text to edit it. |
| <code>B</code> | Redact | Cover emails, names and tokens with a solid box. Pixelate and blur are there for looks: both can sometimes be reversed, so keep secrets under Solid. |
| <code>C</code> | Crop | Drag a frame, then move it or pull its edges. <code>Enter</code> applies it. Undo brings the original capture back. |
| <code>V</code> | Select | Click any annotation to move it, recolor it or resize its stroke. Arrow keys nudge, <code>Delete</code> removes, double-click edits text. |

The mouse wheel scrolls, so long full-page captures are easy to move around. <code>Ctrl</code> + scroll zooms under the cursor, and <code>Space</code> + drag pans. <code>Ctrl</code> + <code>Z</code> walks back through everything, including crops and clears. Press <code>?</code> in the editor for the full list of shortcuts.

The editor follows your system's light or dark theme. If you open it without a capture, paste or drop any image to mark it up.

## A typical run

1. Pin Snapnotate to the toolbar
2. Hit <code>Alt</code> + <code>Shift</code> + <code>S</code> and drag a region (or click the icon and pick full page)
3. The editor opens in a fresh tab with your capture loaded at full resolution
4. Mark it up: an arrow, a solid box over the email address, a quick note in red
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
| Thinner or thicker | <code>[</code> / <code>]</code>, or <code>Alt</code> + scroll |
| Zoom canvas | <code>Ctrl</code> + scroll |
| Fit to window / actual size | <code>Ctrl</code> + <code>0</code> / <code>Ctrl</code> + <code>1</code> |
| Pan | <code>Space</code> + drag |
| Undo / redo | <code>Ctrl</code> + <code>Z</code> / <code>Ctrl</code> + <code>Shift</code> + <code>Z</code> |
| Copy image | <code>Ctrl</code> + <code>C</code> |
| Download PNG | <code>Ctrl</code> + <code>S</code> |
| Commit text | <code>Enter</code> (<code>Shift</code> + <code>Enter</code> for a new line) |
| Cancel crop, text or selection | <code>Esc</code> |

You can rebind the two capture shortcuts from the popup's "Change shortcuts" link. The popup always shows whatever you set.

## Privacy

Snapnotate runs entirely inside Chrome. Captures land in IndexedDB on your own machine and get deleted as soon as you download, copy or discard them, or close the editor tab. Reloading the editor keeps the capture. If you allow Snapnotate in incognito, those captures stay in the incognito session. There's no telemetry and no upload.

## License

[MIT](LICENSE).

---

<div align="center">
  Built by
  <a href="https://www.synhex.solutions">
    <img src="icons/synhex-logo.svg" width="150" align="middle" alt="synhex.solutions">
  </a>
</div>
