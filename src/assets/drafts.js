/** Pending photos follow a session and are removed only at acknowledged submission. */
export function createDrafts(onChange) {
  const sessions = new Map();
  let nextId = 0;
  const list = sessionId => sessions.get(sessionId) ?? [];
  function remove(sessionId, ids) {
    const remaining = list(sessionId).filter(photo => !ids.has(photo.id));
    if (remaining.length) sessions.set(sessionId, remaining);
    else sessions.delete(sessionId);
    onChange(sessionId);
  }
  return {
    list,
    add(sessionId, image, profileName) {
      sessions.set(sessionId, [...list(sessionId), { id: ++nextId, image, profileName }]);
      onChange(sessionId);
    },
    remove(sessionId, id) { remove(sessionId, new Set([id])); },
    clear() { sessions.clear(); },
    interceptor: {
      id: "pending-photographs",
      hasPendingInput: target => list(target.sessionId).length > 0,
      intercept(input, context) {
        const photos = list(context.sessionId);
        if (!photos.length) return;
        const images = photos.map(photo => photo.image);
        let output;
        switch (input.type) {
          case "text":
          case "thinking":
            output = { ...input, content: { ...input.content, images: [...input.content.images, ...images] } };
            break;
          case "answer":
            output = { ...input, answer: { ...input.answer, images: [...input.answer.images, ...images] } };
            break;
          case "plugin-question-answer":
            output = { ...input, answerImages: [...input.answerImages, ...images] };
            break;
          case "plugin-problem-submission":
            output = { ...input, submissionImages: [...input.submissionImages, ...images] };
            break;
          default: return;
        }
        const ids = new Set(photos.map(photo => photo.id));
        context.onAccepted(() => remove(context.sessionId, ids));
        return output;
      },
    },
  };
}

/** A held press opens the menu without triggering the subsequent native click. */
export function bindCaptureButton(button, capture, choose, signal, holdMs = 450) {
  let timer;
  let suppressClick = false;
  const cancel = () => { clearTimeout(timer); timer = undefined; };
  button.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    cancel();
    suppressClick = false;
    timer = setTimeout(() => { timer = undefined; suppressClick = true; choose(); }, holdMs);
  }, { signal });
  for (const event of ["pointerup", "pointercancel", "pointerleave", "blur"]) button.addEventListener(event, cancel, { signal });
  button.addEventListener("click", () => {
    cancel();
    if (suppressClick) { suppressClick = false; return; }
    capture();
  }, { signal });
  button.addEventListener("keydown", event => {
    if (event.key === "ArrowDown") { event.preventDefault(); cancel(); suppressClick = false; choose(); }
    else if (event.key === "Enter" || event.key === " ") suppressClick = false;
  }, { signal });
  button.addEventListener("contextmenu", event => { event.preventDefault(); cancel(); suppressClick = true; choose(); }, { signal });
  signal.addEventListener("abort", cancel, { once: true });
}
