# Camera Context 0.2.0 UI revision

> Historical UI plan. See the [showcase](../../../README.md#showcase) for the current interface.

- [x] Replace custom control styles with the host's native settings row and button APIs, using Activity Heatmap and Drawing Pad as references.
- [x] Move the live preview to the top of settings, keep it in view when scrolling, group profile, camera, and archive controls vertically, and autosave edits.
- [x] Replace quick capture and the toolbar draft with a Camera item in the paperclip menu and a native modal for live preview and selecting a profile.
- [x] Deliver the captured frame into the original host editor through its native image attachment flow.
- [x] Verify the updated workflow using a simulated camera, and repeat the native settings, autosave, attachment menu, modal, and draft-image checks against an isolated LearnHarness 0.9.3 server.
- [x] Rebuild the release ZIP, validate it against the LearnHarness archive and manifest contracts, and update the local installation.
