# Camera Context

Bring your physical learning materials into [LearnHarness](https://github.com/amosblomqvist/learnharness). Photograph your notebook, desk, or whiteboard, then attach the image to your message or ask the tutor to inspect it directly.

## Use it

1. Enable Camera Context in **Settings → Community plugins** and open its settings page.
2. Select a video source for **Camera 1**. Start the live preview to see the available inputs and adjust the framing. Give the profile a descriptive name, such as *Notebook*.
3. Configure rotation, mirroring, resolution, brightness, contrast, and text sharpness. When exposed by the camera driver, you can adjust exposure, focus, and hardware sharpness as well. Take a test photograph and save the settings.
4. Open a teaching or practice session. Click the camera icon to take a photograph using the primary profile. Hold the button (or press Down Arrow while focused) to choose any configured camera. A thumbnail next to the button indicates the photos ready to attach.
5. Write your message and send it normally. Click the thumbnail to review or remove pending photos before sending. You can also send a photograph without a text message where the native input supports images.

The tutor can take a photograph through `camera_context_capture` when you explicitly ask, for example, “Take a photo of my notebook and check my working.” Named camera profiles help the tutor choose the right source. Use a vision-capable model.

## Camera profiles and archive

Start with one camera profile; add more as needed and choose a primary one. Profiles can point to the same physical camera with different adjustments or to different devices. A missing selected camera is reported instead of falling back to another device.

Optional local photo archiving is disabled by default. When enabled, manual, tutor-requested, and test photos are saved to the plugin data `photos/` directory, or to the absolute folder path you enter. Each photo has a unique timestamped filename. Deleting a pending attachment does not delete its archived copy.

The camera is active only during an explicitly started preview or photograph capture. Camera Context uses browser camera capabilities and the selected LearnHarness model. Exact exposure and focus options depend on the operating system, driver, and camera. Brightness, contrast, and text sharpness are applied in the captured image and live preview. Camera focus and good lighting remain important for legible handwriting.

## Install

Requires LearnHarness 0.9.1 or later with the Plugin API v1 features used by this package.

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
```

The browser test uses a simulated camera in Chromium/Chrome. If Chrome is installed at a nonstandard path, set the `CHROME_PATH` environment variable. Tests exercise profile persistence, archive behavior, native attachment preparation, accepted-photo cleanup, press/hold behavior, the agent capture bridge, preview, orientation, and image processing. Actual device and model-provider behavior should also be checked in LearnHarness.

The release archive contains the **contents** of `dist/` at its root. To publish through the LearnHarness community catalog, create a public GitHub repository with the `learnharness-plugin` topic, publish a stable release tagged `v0.1.0`, and attach the built `camera-context-0.1.0.zip` file.

LearnHarness currently exposes a submission interceptor and read-only session view information to plugins. Camera Context therefore displays its own pending attachment thumbnails in the session toolbar; the photographs become native image attachments in the chat when the learner submits.

## License

AGPL-3.0-only. The portable local installer is provided by the LearnHarness plugin authoring bundle and distributed under the same license.
