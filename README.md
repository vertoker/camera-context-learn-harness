# Camera Context

Bring your physical learning materials into [LearnHarness](https://github.com/amosblomqvist/learnharness). Photograph your notebook, desk, or whiteboard, then attach the image to your message or ask the tutor to inspect it directly.

## Use it

1. Enable Camera Context in **Settings → Community plugins** and open its settings page.
2. Select a video source for **Camera 1**. If the browser needs permission to enumerate cameras, click **Enable camera access**. Give the profile a descriptive name, such as *Notebook*.
3. Use the live preview above the settings to configure rotation, mirroring, resolution, brightness, contrast, and text sharpness. When exposed by the camera driver, exposure, focus, and hardware sharpness controls also appear. Changes are saved automatically.
4. Open the paperclip menu in a new or existing learning session and select **Camera**. Choose a camera in the dialog and check the live preview.
5. Click **Attach photo** to add the photograph to the native message draft. Write your message and send it normally, or remove the photograph using the native attachment controls. You can attach multiple photographs.

The tutor can take a photograph through `camera_context_capture` when you explicitly ask, for example, “Take a photo of my notebook and check my working.” Named camera profiles help the tutor choose the right source. Use a vision-capable model.

## Camera profiles and archive

Start with one camera profile; add more as needed and choose a primary one. Profiles can point to the same physical camera with different adjustments or to different devices. A missing selected camera is reported instead of falling back to another device.

Optional local photo archiving is disabled by default. When enabled, learner and tutor-requested photographs are saved to the plugin data `photos/` directory, or to the absolute folder path you enter. Each photo has a unique timestamped filename. Deleting a pending attachment does not delete its archived copy.

The selected camera is active during the settings preview, the open capture dialog, or a requested agent photograph. Closing a preview or dialog releases the camera. Camera Context uses browser camera capabilities and the selected LearnHarness model. Exact exposure and focus options depend on the operating system, driver, and camera. Brightness, contrast, and text sharpness are applied in the captured image and live preview. Camera focus and good lighting remain important for legible handwriting.

## Install

Requires LearnHarness 0.9.3 or later.

Download the built ZIP from a release or install from a checkout. For development, locate the plugins directory in **Settings → Community plugins**, then run:

```sh
npm run install:local -- "<plugins-directory>"
```

The app's installed package layout is `plugins/camera-context/dist/manifest.json`. Refresh Community plugins, enable Camera Context, and restart LearnHarness after replacing already loaded code. Persistent settings and archived photos are kept in the plugin's sibling `data/` directory.

## Development

The plugin has no runtime npm dependencies. Node 22 or later is recommended for the development scripts.

```sh
npm run build
npm test
npm run test:browser
npm run test:host
```

The browser and host tests use a simulated camera in Chromium/Chrome. If Chrome is installed at a nonstandard path, set `CHROME_PATH`. The optional host integration test uses the installed LearnHarness 0.9.3 standalone server (set `LEARNHARNESS_SERVER` to its server directory if necessary) with an isolated temporary learning profile. It verifies the actual native settings and Camera menu, live capture dialog, and image attachment. No real device or model provider is used by these tests.

The release archive contains the **contents** of `dist/` at its root. To publish through the LearnHarness community catalog, create a public GitHub repository with the `learnharness-plugin` topic, publish a stable release tagged `v0.2.0`, and attach the built `camera-context-0.2.0.zip` file.

LearnHarness 0.9.3 does not expose a public paperclip-menu contribution. An isolated compatibility adapter adds Camera to that menu and attaches a photograph through the native clipboard-image input. The settings controls and capture dialog use the public plugin UI API. Photos are sent only when the learner submits the original message.

## License

AGPL-3.0-only. The portable local installer is provided by the LearnHarness plugin authoring bundle and distributed under the same license.
