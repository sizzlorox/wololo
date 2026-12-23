/**
 * Draws the rows. A row element lives as long as its todo is shown, so focus, a half-typed
 * edit and a mouse press survive every redraw.
 */
export function createListView({ list, template, fallbackFocus }) {
  const rows = new Map();

  function createRow(id) {
    const row = template.content.firstElementChild.cloneNode(true);
    row.dataset.id = id;
    const text = part(row, 'text');
    text.id = `text-${id}`;
    part(row, 'toggle').setAttribute('aria-labelledby', text.id);
    return row;
  }

  function updateRow(row, todo, isEditing) {
    row.classList.toggle('is-done', todo.done);
    row.classList.toggle('is-editing', isEditing);
    part(row, 'toggle').checked = todo.done;
    part(row, 'text').textContent = todo.text;
    part(row, 'text').hidden = isEditing;
    part(row, 'input').hidden = !isEditing;
    setLabel(part(row, 'edit'), isEditing ? 'Save' : 'Edit', todo.text);
    setLabel(part(row, 'delete'), 'Delete', todo.text);
  }

  function render(todos, editingId) {
    const focus = rememberFocus();
    const shown = new Set(todos.map((todo) => todo.id));
    for (const [id, row] of rows) {
      if (shown.has(id)) continue;
      row.remove();
      rows.delete(id);
    }
    todos.forEach((todo, index) => {
      if (!rows.has(todo.id)) rows.set(todo.id, createRow(todo.id));
      const row = rows.get(todo.id);
      updateRow(row, todo, todo.id === editingId);
      // Moving a row would drop its focus, so only rows in the wrong place are moved.
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
    });
    restoreFocus(focus);
  }

  function rememberFocus() {
    const row = document.activeElement?.closest('.todo');
    if (!row) return null;
    const name = document.activeElement.dataset.part;
    return { row, index: [...list.children].indexOf(row), name: name === 'input' ? 'edit' : name };
  }

  /** When the focused row went away, the same control of the row that took its place gets the focus. */
  function restoreFocus(focus) {
    if (!focus || focus.row.isConnected) return;
    const neighbour = list.children[Math.min(focus.index, list.children.length - 1)];
    (neighbour ? part(neighbour, focus.name) : fallbackFocus).focus();
  }

  return {
    render,
    row: (id) => rows.get(id) ?? null,
    part: (id, name) => part(rows.get(id), name),
  };
}

/**
 * Browsers count a control behind the sticky bar as visible, so tabbing up would lose sight of
 * the focus. Mouse presses are left alone: scrolling then would make the click miss.
 */
export function keepFocusBelow(bar, list) {
  list.addEventListener('focusin', ({ target }) => {
    if (!target.matches(':focus-visible')) return;
    const hidden = bar.getBoundingClientRect().bottom - target.getBoundingClientRect().top;
    // The extra pixels leave room for the focus ring.
    if (hidden > 0) window.scrollBy(0, -hidden - 8);
  });
}

function part(row, name) {
  return row.querySelector(`[data-part="${name}"]`);
}

function setLabel(button, action, text) {
  button.setAttribute('aria-label', `${action}: ${text}`);
  button.title = action;
}
