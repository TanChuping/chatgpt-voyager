# Rebuilding the README animations

The six scenes run the unpacked Voyager extension against an offline sample chat. Each scene opens a temporary browser profile and captures DOM states after actions. The encoder animates the camera and pointer between states. No screen recorder, ChatGPT account or model is needed.

Build the extension with `npm run build:chrome` after installing the repository dependencies. The renderer uses Python 3.12, Playwright and Pillow. Microsoft Edge is the default rendering browser. Install the Python dependencies in a separate virtual environment. To use Playwright's bundled Chromium, set `DEMO_CHANNEL=chromium` after installing its browser binary.

From the repository root, run a scene by name.

```sh
python scripts/readme-demos/render.py timeline
```

Use `folders`, `timeline`, `highlights`, `favorites`, `export` or `formula`. Each run writes one GIF under `docs/media`. Use `--capture-only` to inspect the PNG states and shot list under `.harness-tmp/readme-demos/<scene>`. Use `--encode-only` to adjust motion without rerunning browser interactions.

The fixture supplies the sidebar, conversation and composer. Its layout is based on the desktop ChatGPT interface. The extension renders its own controls. The viewport is 1440 × 810 CSS pixels with a device scale factor of two. The final GIF is 768 × 432, with motion sampled at 25 frames per second. Coordinates in a shot refer to CSS pixels. Each shot describes the camera center, zoom, pointer position, travel time and hold time. Capture a state before a click when the click would hide its target.

Review each loop at full size and at roughly 350 pixels wide before updating the gallery. Check the pointer against the actual control, the result of the action and the transition back to the first frame. Keep the two README files in the same order.
