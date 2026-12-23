# Camera Context

Camera Context brings photographs of physical learning materials into LearnHarness. Its main workflow is taking a photograph, writing a message, and sending the two together. A tutor can also take a photograph when the learner explicitly asks it to look through a camera.

## Approach

Use the browser's camera and canvas APIs with LearnHarness's public Community Plugin frontend and backend contexts. This keeps camera access local and avoids a second application or external executable. A backend capture process such as FFmpeg would add installation and device-selection dependencies. The browser approach requires a connected LearnHarness window, which is available during the intended learning workflow.

## Settings

- Start with one configurable camera profile. Each profile has a name, description, physical video input, rotation in quarter turns, horizontal and vertical mirroring, and a resolution preference (automatic, 720p, 1080p, or 2160p).
- Allow additional profiles, including different configurations of the same physical camera, and select exactly one primary profile. Use the specified physical camera and report a missing device; do not silently substitute another camera.
- Provide live preview on demand and a test photograph. Opening settings by itself does not activate a camera. Release video tracks on stopping preview, navigation, cancellation, and capture completion.
- Prioritize legibility of paper and handwriting. Expose brightness, contrast and text sharpness adjustments, plus supported physical camera exposure compensation/time/mode, focus distance/mode, and sharpness controls. Use the same settings for preview, manual photos, and agent photos; preserve neutral defaults and give unsupported hardware controls no simulated effect.
- Optional photo archiving is disabled initially. When enabled, save each completed capture, including test, manual, and requested agent photographs, to the plugin data `photos` directory or an explicitly configured absolute path.

## Learner workflow

In teaching and practice sessions, a compact camera control in the top bar captures from the primary profile on click. Holding the control opens a menu of configured camera profiles and selecting one takes one photo. The threshold is 450 ms. Keyboard users can open the same menu with ArrowDown.

Show pending thumbnails and allow removing individual photos. The public plugin API has no native composer attachment setter, so the control owns the temporary thumbnails and uses the public submission interceptor to add native image content when the learner sends. Retain the photos until the host acknowledges the submission. Capture does not send a message by itself. Photos are associated with their originating session, and multiple photographs can be queued.

## Agent workflow

Contribute `camera_context_capture` to the existing prober, teacher and practice agents. A camera profile ID is optional; the default is the primary profile. The tool description includes profile names and descriptions. Instructions permit capture only in response to an explicit learner request to photograph or inspect physical materials through a camera. A capture returns native image content and a descriptive result card. The backend requests one connected frontend window to acquire the image and times out or cancels if it cannot complete. No extra inference call is needed.

## Scope and distribution

There is no cropping, automatic surveillance, OCR, capture history browser, or cloud service. The standalone plugin targets the public API present in LearnHarness 0.9.1, with no external runtime dependencies. Produce a portable ZIP with manifest and frontend/backend assets at its root, plus installation and usage instructions. Real device and provider verification requires the user's configured LearnHarness and camera setup.
