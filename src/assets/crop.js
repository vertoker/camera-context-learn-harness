const fullImage = { left: 0, top: 0, right: 1, bottom: 1 };
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Positions the crop over the actual contained image, excluding letterbox bars. */
export function mountCrop(stage, canvas, signal) {
  const layer = document.createElement("div");
  layer.className = "cc-crop-layer";
  const outline = document.createElement("div");
  outline.className = "cc-crop-outline";
  layer.append(outline);
  stage.append(layer);
  let selection = { ...fullImage };

  function update() {
    layer.hidden = canvas.hidden;
    if (layer.hidden) return;
    const scale = Math.min(canvas.clientWidth / canvas.width, canvas.clientHeight / canvas.height);
    layer.style.width = `${canvas.width * scale}px`;
    layer.style.height = `${canvas.height * scale}px`;
    for (const [edge, value] of Object.entries(selection)) {
      layer.style.setProperty(`--crop-${edge}`, `${value * 100}%`);
    }
  }

  const sizeObserver = new ResizeObserver(update);
  sizeObserver.observe(stage);
  const frameObserver = new MutationObserver(update);
  frameObserver.observe(canvas, { attributes: true, attributeFilter: ["hidden", "width", "height"] });
  signal.addEventListener("abort", () => { sizeObserver.disconnect(); frameObserver.disconnect(); }, { once: true });

  for (const horizontal of ["left", "right"]) {
    for (const vertical of ["top", "bottom"]) {
      const handle = document.createElement("button");
      handle.type = "button";
      handle.className = "cc-crop-handle";
      handle.dataset.corner = `${vertical}-${horizontal}`;
      handle.setAttribute("aria-label", `Crop ${vertical} ${horizontal} corner`);
      handle.style.setProperty("--handle-x", `var(--crop-${horizontal})`);
      handle.style.setProperty("--handle-y", `var(--crop-${vertical})`);
      layer.append(handle);
      let drag;

      function move(x, y, width, height) {
        const minWidth = Math.min(0.5, 32 / width);
        const minHeight = Math.min(0.5, 32 / height);
        selection[horizontal] = horizontal === "left" ?
          clamp(x, 0, Math.max(0, selection.right - minWidth)) : clamp(x, Math.min(1, selection.left + minWidth), 1);
        selection[vertical] = vertical === "top" ?
          clamp(y, 0, Math.max(0, selection.bottom - minHeight)) : clamp(y, Math.min(1, selection.top + minHeight), 1);
        update();
      }

      handle.addEventListener("pointerdown", event => {
        if (!event.isPrimary || event.button !== 0 || drag) return;
        const hit = handle.getBoundingClientRect();
        drag = {
          id: event.pointerId, x: event.clientX - hit.x - hit.width / 2, y: event.clientY - hit.y - hit.height / 2,
          startX: event.clientX, startY: event.clientY, moved: false,
        };
        handle.setPointerCapture(event.pointerId);
      }, { signal });
      function movePointer(event) {
        if (event.pointerId !== drag?.id) return;
        if (!drag.moved && event.clientX === drag.startX && event.clientY === drag.startY) return;
        drag.moved = true;
        const { x, y, width, height } = layer.getBoundingClientRect();
        if (!width || !height) return;
        move((event.clientX - drag.x - x) / width, (event.clientY - drag.y - y) / height, width, height);
      }
      handle.addEventListener("pointermove", movePointer, { signal });
      handle.addEventListener("pointerup", movePointer, { signal });
      handle.addEventListener("lostpointercapture", () => { drag = undefined; }, { signal });
      handle.addEventListener("keydown", event => {
        const step = event.shiftKey ? 0.05 : 0.01;
        const shifts = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        const shift = shifts[event.key];
        if (!shift) return;
        event.preventDefault();
        event.stopPropagation();
        const { width, height } = layer.getBoundingClientRect();
        move(selection[horizontal] + shift[0], selection[vertical] + shift[1], width, height);
      }, { signal });
    }
  }

  update();
  return {
    reset() {
      selection = { ...fullImage };
      update();
    },
    setLocked(value) { layer.inert = value; },
    get selection() {
      if (Object.keys(fullImage).some(edge => selection[edge] !== fullImage[edge])) return { ...selection };
    },
  };
}
