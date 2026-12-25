# Camera Context

> Original design, December 2026. For current features, Windows camera support, and setup screenshots, see the [README](../../../README.md).

Camera Context brings photographs of physical learning materials into LearnHarness. Its main workflow is taking a photograph, writing a message, and sending the two together. A tutor can also take a photograph when the learner explicitly asks it to look through a camera.

## Approach

Use the browser's camera and canvas APIs with LearnHarness's public Community Plugin frontend and backend contexts. This keeps camera access local and avoids a second application or external executable. A backend capture process such as FFmpeg would add installation and device-selection dependencies. The browser approach requires a connected LearnHarness window, which is available during the intended learning workflow.

## Settings

- Start with one configurable camera profile. Each profile has a name, description, physical video input, rotation in quarter turns, horizontal and vertical mirroring, and a resolution preference (automatic, 720p, 1080p, or 2160p).
- Allow additional profiles, including different configurations of the same physical camera, and select exactly one primary profile. Use the specified physical camera and report a missing device; do not silently substitute another camera.
- Display a compact live preview above the settings. Keep the viewport visible while scrolling, and use the host's native settings rows and buttons. A configured source opens when the learner views its settings; an unconfigured profile requires an explicit source selection or camera access action. Save changes automatically. Release video tracks on stopping preview, navigation, cancellation, and capture completion.
- Prioritize legibility of paper and handwriting. Expose brightness, contrast and text sharpness adjustments, plus supported physical camera exposure compensation/time/mode, focus distance/mode, and sharpness controls. Use the same settings for preview, manual photos, and agent photos; preserve neutral defaults and give unsupported hardware controls no simulated effect.
- Optional photo archiving is disabled initially. When enabled, save each manual and requested agent photograph to the plugin data `photos` directory or an explicitly configured absolute path.

## Learner workflow

In both the opening and existing session composer, add Camera to the native paperclip menu. Selecting it opens a host dialog with profiles on the left and a large live preview on the right, with the primary profile selected initially. The Attach photo button captures the chosen camera's current frame and attaches it to the originating editor without sending the message. Native thumbnail review, removal and submission behavior remain available. Retain the connection to the original composer across dialog closure and reject attachment if the originating page has changed.

LearnHarness 0.9.3 has no public attachment-menu contribution. Isolate the DOM compatibility adapter and deliver the image through the host's normal clipboard-image input. Use public UI APIs for the settings and dialog.

## Agent workflow

Contribute `camera_context_capture` to the existing prober, teacher and practice agents. A camera profile ID is optional; the default is the primary profile. The tool description includes profile names and descriptions. Instructions permit capture only in response to an explicit learner request to photograph or inspect physical materials through a camera. A capture returns native image content and a descriptive result card. The backend requests one connected frontend window to acquire the image and times out or cancels if it cannot complete. No extra inference call is needed.

## Scope and distribution

There is no cropping, automatic surveillance, OCR, capture history browser, or cloud service. The standalone plugin targets LearnHarness 0.9.3 with no external runtime dependencies. Produce a portable ZIP with manifest and frontend/backend assets at its root, plus installation and usage instructions. Real device and provider verification requires the user's configured LearnHarness and camera setup.
