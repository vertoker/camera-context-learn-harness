/**
 * LearnHarness 0.9.3 has no public attachment-menu contribution. Keep the
 * compatibility adapter limited to the native paperclip menu and image paste.
 */
const TRIGGER = 'button[data-testid="attach-files"]';
const MENU = '[data-testid="attachment-popup"][role="menu"]';
const ITEM = '[data-camera-context-menu-item]';
const COMPOSER = '[data-testid="composer"]';
const EDITOR = '[role="textbox"][contenteditable="true"]';

export function installCameraMenu({ signal, onMenuOpen, onMenuClose, onOpen, document: doc = document }) {
  let origin;
  let item;

  function clear() {
    if (origin) onMenuClose(origin);
    item?.remove();
    item = undefined;
    origin = undefined;
  }

  function remember(event) {
    const anchor = event.target instanceof Element ? event.target.closest(TRIGGER) : null;
    if (!anchor || anchor === origin?.anchor || anchor.getAttribute("aria-disabled") === "true") return;
    const composer = anchor.closest(COMPOSER);
    if (!composer?.closest("[data-attachment-composer]")) return;
    const editor = composer.querySelector(EDITOR);
    if (!editor) return;
    clear();
    origin = { anchor, composer, editor };
  }

  function scan() {
    if (signal.aborted || !origin) return;
    if (!origin.anchor.isConnected || origin.anchor.getAttribute("aria-expanded") !== "true") {
      clear();
      return;
    }
    const menu = doc.querySelector(MENU);
    if (item && !menu?.contains(item)) { clear(); return; }
    if (!menu || menu.querySelector(ITEM)) return;
    const example = menu.querySelector('button[role="menuitem"]');
    if (!example) return;
    const source = origin;
    item = doc.createElement("button");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.setAttribute("data-camera-context-menu-item", "");
    item.className = example.className;
    item.textContent = "Camera";
    item.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      if (source.anchor.getAttribute("aria-expanded") === "true") source.anchor.click();
      if (!signal.aborted) onOpen(source);
    }, { signal });
    menu.append(item);
    onMenuOpen(source);
  }

  doc.addEventListener("click", remember, { capture: true, signal });
  const observer = new MutationObserver(scan);
  observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-expanded", "role"] });
  const dispose = () => { observer.disconnect(); clear(); };
  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

export function composerAvailable(origin) {
  const { composer, editor } = origin;
  return composer.isConnected && editor.isConnected && composer.contains(editor) &&
    !composer.closest("[inert]") && editor.getClientRects().length > 0;
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Deliver through LearnHarness's normal clipboard-image input, without changing the OS clipboard. */
export async function attachPhotograph(origin, image, signal) {
  if (signal.aborted || !composerAvailable(origin)) throw new Error("The original message editor is no longer available.");
  const { composer, editor } = origin;
  const existing = composer.querySelectorAll('[data-testid="pending-images"] li').length;
  const bytes = Uint8Array.from(atob(image.data), character => character.charCodeAt(0));
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], `camera-context-${Date.now()}.jpg`, { type: "image/jpeg" }));
  editor.focus();
  editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  for (let attempt = 0; attempt < 20; attempt++) {
    if (signal.aborted || !composerAvailable(origin)) break;
    if (composer.querySelectorAll('[data-testid="pending-images"] li').length > existing) return;
    await pause(25);
  }
  throw new Error("LearnHarness could not attach the photograph to this message. Check the image notice in the composer.");
}

export async function waitForPaperclipClose(origin, signal) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (signal.aborted || !composerAvailable(origin)) return false;
    if (origin.anchor.getAttribute("aria-expanded") !== "true" && !origin.composer.ownerDocument.querySelector(MENU)) return true;
    await pause(25);
  }
  return false;
}
