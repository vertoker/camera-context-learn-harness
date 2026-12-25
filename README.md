# Camera Context

Show your [LearnHarness](https://github.com/amosblomqvist/learnharness) tutor what’s on your desk. Frame a notebook page, a sketch, or a whiteboard in the live preview and attach just the part you want to discuss.

[Install](#install) · [Quick start](#quick-start) · [Showcase](#showcase) · [Photo archive](#photo-archive) · [Changelog](CHANGELOG.md)

<p align="center">
  <img src="docs/showcase/live-crop.png" width="640" alt="Attach from camera dialog showing a notebook at 3840 × 2160, with four green crop handles around the upper half of the right page.">
  <br><sub>Drag the corners around the work you want to share, then click <b>Attach photo</b>.</sub>
</p>

## Install

Requires **LearnHarness 0.9.3 or later**. Open **Settings → Community plugins**. Install **Camera Context** from **Browse** if it’s listed there, or download the built ZIP from [GitHub Releases](https://github.com/vertoker/camera-context-learn-harness/releases).

For a manual install, find the plugins directory shown on that page and extract the ZIP there so that `camera-context/dist/manifest.json` is directly under the plugins directory. From a source checkout, you can build and install with:

```sh
npm run install:local -- "<plugins-directory>"
```

Refresh the plugin list and enable **Camera Context**. Restart LearnHarness after replacing an already loaded version. Keep the sibling `camera-context/data/` directory to preserve your profiles and any photos in the default archive folder.

## Quick start

1. **Set up a camera.** In **Settings → Camera Context**, edit **Camera 1** or choose **Add profile**. Select a **System camera** and **Resolution**, name the profile (for example, *Notebook*), and choose **Make default** if it should open first. Use **Camera Settings** to adjust the live image; changes save automatically.
2. **Open Camera from a draft.** In a new or existing learning session, open the paperclip menu and select **Camera**. You can switch profiles in the dialog or expand the live preview with **Full screen**.
3. **Frame and attach.** The crop handles start at the four image corners. Drag two opposite corners inward to keep just the area you need; the shaded area is excluded. **Attach photo** adds it to the message draft. You can review, remove, or add more photos before sending. To hide the handles, turn off **General settings → Crop camera photos**.

You can also ask a tutor using a vision-capable model: “Take a photo from my Notebook camera and check my working.” The tutor takes a photo on request through `camera_context_capture`. Profile names and descriptions help it pick the right camera.

## Showcase

This example uses a `Table` profile with an **Osmo Pocket 3** looking down at a notebook. LearnHarness shows the live source at **3840 × 2160**.

<table>
  <thead>
    <tr>
      <th>Set up the profile</th>
      <th>Open Camera from the draft</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center"><img src="docs/showcase/camera-settings.png" width="600" alt="Camera Context settings with Osmo Pocket 3 selected, a 4K live preview, and rotation, mirroring, brightness, contrast, and text sharpness controls."></td>
      <td align="center"><img src="docs/showcase/attachment-menu.png" width="153" alt="The paperclip menu with Files, Folder, and Camera."></td>
    </tr>
  </tbody>
</table>

<details>
<summary>See the desk setup behind these screenshots</summary>

<p align="center">
  <img src="docs/showcase/osmo-desk-setup.jpg" width="440" alt="An Osmo Pocket 3 on a desk mount aimed at an open notebook, with Camera Context showing the preview on the monitor above.">
</p>

</details>

## Camera profiles

- **One setup per task.** Profiles can use separate cameras or share a camera with different rotation, mirroring, and image adjustments. Brightness, contrast, and text sharpness affect both the preview and the photo. Exposure and focus controls depend on the camera and driver.
- **Windows cameras.** When `ffmpeg.exe` is on `PATH`, Camera Context uses DirectShow and can list physical cameras and virtual inputs such as OBS Virtual Camera. Start the virtual camera in OBS before selecting it. Use the reload icon beside **System camera** after connecting a device. **Auto** tries native 4K first when available, at up to 30 FPS. On DirectShow, adjust hardware exposure or focus through the camera driver.
- **Browser camera access.** When DirectShow isn’t available, the plugin uses the browser camera API. If sources aren’t visible, use **Enable camera access**. Reselect a camera if a saved source stops resolving. If you’re switching an existing browser profile to DirectShow, select its Windows source once.
- **Optional preload.** **General settings → Preload camera from attachment menu** starts the default camera as soon as you open the paperclip menu. **Camera** reuses that stream. If you dismiss the menu or leave it open for ten seconds without choosing **Camera**, the preload is released. Preloading is off by default.

## Photo archive

Turn on **General settings → Save photos locally** to keep copies of manual and tutor-requested captures. Any crop applied in the capture dialog is included in the saved photo. Archiving is off by default.

- **Photo folder:** use the folder icon in LearnHarness Desktop, enter an absolute path, or leave it empty to save to `camera-context/data/photos/`.
- **Photo format:** **PNG** is the default; choose **JPEG** for smaller files.
- **File name pattern:** the default `screenshot_{n}` produces `screenshot_1.png`, `screenshot_2.png`, and so on. The file extension is added automatically.

| Field | Inserts |
| --- | --- |
| `{date}` | Local date, e.g. `2026-12-26` |
| `{time}` | Local time, e.g. `01-25-11` |
| `{datetime}` | Local date and time, e.g. `2026-12-26_01-25-11` |
| `{name}` | Camera profile name, e.g. `Table` |
| `{n}` or `{n:03}` | Photo number, e.g. `7` or `007` |

For example, `{name}_{date}_{n:03}` can produce `Table_2026-12-26_007.png`.

## Development

The plugin has no runtime npm dependencies. Node 22 or later is recommended for the development scripts.

```sh
npm run build
npm test
npm run test:browser
npm run test:host
```

The browser and host tests use a simulated camera by default. Set `CHROME_PATH` if Chrome is installed at a nonstandard path. The host test uses the installed LearnHarness standalone server (or the directory set in `LEARNHARNESS_SERVER`) with an isolated profile. It exercises camera settings, the paperclip menu, cropping in both preview modes, native draft attachments, and PNG archiving. To use a connected Windows camera instead, set `CC_USE_WINDOWS_CAMERAS=1`, `CC_WINDOWS_CAMERA_LABEL` to its system label, and optionally `CC_EXPECT_CAMERA_DIMENSIONS` (for example, `3840 x 2160`).

The release ZIP contains the **contents** of `dist/` at its root, including this README, the changelog, and the showcase images. To publish through the LearnHarness community catalog, use a public GitHub repository with the `learnharness-plugin` topic, publish a stable release tagged with the manifest version, and attach the built `camera-context-<version>.zip`.

LearnHarness 0.9.3 does not expose a public paperclip-menu contribution. A compatibility adapter adds the **Camera** item and passes the photo to the original composer through its native clipboard-image input. The settings controls and capture dialog use the public plugin UI API.

## License

AGPL-3.0-only. The portable local installer is provided by the LearnHarness plugin authoring bundle and distributed under the same license.
