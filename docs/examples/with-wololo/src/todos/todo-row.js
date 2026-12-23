/**
 * One todo on the page: shows it, and turns clicks and keys into actions.
 * @param {HTMLTemplateElement} template
 * @param {number} id
 * @param {{ toggle(id: number): void, edit(id: number, text: string): void, remove(id: number): void }} actions
 */
export function createTodoRow(template, id, actions) {
  const element = template.content.firstElementChild.cloneNode(true);
  const checkbox = element.querySelector('input[type=checkbox]');
  const text = element.querySelector('.todo-text');
  const editInput = element.querySelector('.edit-input');
  const editButton = element.querySelector('.edit');
  const deleteButton = element.querySelector('.delete');
  let editing = false;

  text.id = `todo-text-${id}`;
  checkbox.setAttribute('aria-labelledby', text.id);

  function setEditing(value) {
    editing = value;
    editInput.hidden = !value;
    for (const control of [text, editButton, deleteButton]) control.hidden = value;
  }

  function startEdit() {
    editInput.value = text.textContent;
    setEditing(true);
    editInput.focus();
  }

  /** Hiding the input blurs it, so editing ends first: the blur must not save again. */
  function finishEdit(save) {
    if (!editing) return;
    setEditing(false);
    if (save) actions.edit(id, editInput.value);
  }

  /**
   * Long text makes the row taller when the input goes away. While the mouse is pressed that would
   * move the pressed control from under the pointer and lose the click, so wait for the release.
   */
  function finishEditOnBlur() {
    const pressed = document.querySelector(':active') !== null;
    if (pressed) window.addEventListener('mouseup', () => finishEdit(true), { capture: true, once: true });
    else finishEdit(true);
  }

  checkbox.addEventListener('change',() => actions.toggle(id));
  text.addEventListener('dblclick', startEdit);
  editButton.addEventListener('click', startEdit);
  deleteButton.addEventListener('click', () => actions.remove(id));
  editInput.addEventListener('blur', finishEditOnBlur);
  editInput.addEventListener('keydown', (event) => {
    // while composing (Japanese, Chinese…), Enter and Escape belong to the input method
    if (event.isComposing || event.repeat || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    finishEdit(event.key === 'Enter');
    editButton.focus();
  });

  return {
    element,
    update(todo) {
      element.classList.toggle('done', todo.done);
      checkbox.checked = todo.done;
      text.textContent = todo.text;
      editInput.setAttribute('aria-label', `Edit text of ${todo.text}`);
      editButton.setAttribute('aria-label', `Edit ${todo.text}`);
      deleteButton.setAttribute('aria-label', `Delete ${todo.text}`);
    },
    remove() {
      editing = false;
      element.remove();
    },
  };
}
