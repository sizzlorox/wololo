/** Holding Enter must act once: focus moves after an action, so a repeat would hit the next control. */
export function ignoreHeldEnter(root) {
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !event.repeat) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

/**
 * A double-click on a row control must not act twice: the first click can remove the row and
 * slide the next one under the mouse, or turn Edit into Save.
 */
export function ignoreSecondClick(list, rowSelector) {
  let firstRow = null;

  list.addEventListener('click', (event) => {
    const row = event.target.closest(rowSelector);
    if (event.detail <= 1) {
      firstRow = row;
      return;
    }
    if (row === firstRow && !event.target.closest('button')) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

/**
 * A press moves the focus to what is under it. The second press of a double-click on a control
 * must not: the first click chose the focus, and the control may have moved or gone since.
 */
export function keepFocusOnSecondPress(root) {
  const isControl = (element) => element.closest('button, [type="checkbox"]') !== null;
  let startedOnControl = false;

  root.addEventListener('mousedown', (event) => {
    if (event.detail <= 1) startedOnControl = isControl(event.target);
    else if (startedOnControl || isControl(event.target)) event.preventDefault();
  }, true);
}

/**
 * Calls `onDouble` with the matching element under the first press of a double-click. The first
 * click can end an edit and move the rows, so the second one may land on a different todo.
 */
export function onDoubleClick(root, selector, onDouble) {
  let first = null;

  root.addEventListener('mousedown', (event) => {
    if (event.detail <= 1) first = event.target.closest(selector);
  }, true);
  root.addEventListener('dblclick', () => {
    if (first?.isConnected) onDouble(first);
  });
}

/**
 * Calls `onLeave` once the user has left `getElement()`. When a mouse press causes it, this
 * waits for the release: changing the layout in between would make the click miss its target.
 */
export function watchLeaving(root, getElement, onLeave) {
  let mouseIsDown = false;

  function check() {
    // On a slow page the next press may have begun already; its own release checks again.
    if (mouseIsDown) return;
    const element = getElement();
    // Without document focus the user only switched windows; they are still in the middle of it.
    if (element && document.hasFocus() && !element.contains(document.activeElement)) onLeave();
  }
  function release() {
    mouseIsDown = false;
    setTimeout(check);
  }

  root.addEventListener('mousedown', () => { mouseIsDown = true; }, true);
  root.addEventListener('mouseup', release, true);
  root.addEventListener('dragend', release, true);
  // On macOS and Linux the menu opens on the press, and the page never hears of the release.
  root.addEventListener('contextmenu', release, true);
  root.addEventListener('focusout', () => {
    // The new element has the focus only after this event.
    setTimeout(check);
  });
}
