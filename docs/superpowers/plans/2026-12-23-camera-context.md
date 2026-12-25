# Camera Context Implementation Plan

> Initial 0.1.0 plan. For installation and the current workflow, see the [README](../../../README.md).

**Goal** — Let the learner and the existing LearnHarness agents capture physical materials and use the photographs as native chat images.

**Architecture** — The browser owns camera access and transformation. The backend owns configuration, optional archival storage and a cancellable request/response bridge for native agent tools. A frontend submission interceptor delivers manual photographs on existing host acceptance boundaries.

**Tech stack** — JavaScript ES modules, CommonJS backend, browser MediaDevices and Canvas APIs, Node built-ins, LearnHarness Plugin API v1.

**Spec** — [Camera Context design](../specs/2026-12-23-camera-context-design.md).

## Tasks

- [x] Create manifest (`camera-context`, `0.1.0`, minimum app `0.9.1`), Node build and portable local installation commands.
- [x] Implement `src/backend.cjs` with validated persistent camera profiles, optional photo archival and `camera_context_capture`; verify default selection, named profiles, native image result and cancellation. The request expires after 25 seconds if no frontend completes it.
- [x] Implement `src/assets/camera.js` for camera enumeration, exact device selection, live preview, rotation, mirroring, exposure/focus/sharpness capability detection, brightness/contrast, high-quality JPEG capture and track cleanup. Check with fake Chromium webcam and cancellation.
- [x] Implement `src/assets/settings.js` for profile management, preview, test photo, archive toggle and folder path. Only explicit actions activate video; persist only saved changes.
- [x] Implement `src/assets/drafts.js` and `src/main.js` for manual capture, hold menu, pending thumbnail removal, agent capture bridge, native image attachment on submission and result card. Test captured revision removal, session isolation and native image channels.
- [x] Build `dist/`, run tests and syntax checks, verify the release archive and document installation/workflows. Leave the separate project ready for the user's GitHub repository.

## Verification

- 10 Node tests passed.
- Chromium with a simulated 1280 × 720 webcam passed the preview, rotation, manual capture, profile selection, attachment submission and agent capture workflow.
- The exact release ZIP passed LearnHarness 0.9.1's archive and manifest validators, was extracted and installed into a disposable plugin directory, and its backend activated successfully.
- Physical camera, actual LearnHarness window and live model-provider testing remain for the configured desk setup.
