import {
  ignoreHeldEnter, ignoreSecondClick, keepFocusOnSecondPress, onDoubleClick, watchLeaving,
} from './input-guards.js';
import { createListView, keepFocusBelow } from './list-view.js';
import { createDraft, createStore, STORAGE_KEY } from './store.js';
import {
  addTodo, cleanText, clearDone, countActive, FILTERS, filterTodos, removeTodo, renameTodo, setDone,
} from './todos.js';

const EMPTY_MESSAGES = {
  all: 'Nothing to do yet. Add your first todo above.',
  active: 'Nothing left to do.',
  done: 'Nothing done yet.',
};

const byId = (id) => document.getElementById(id);
const newTodo = byId('new-todo');
const list = byId('todos');
const clearButton = byId('clear-done');
const filterButtons = [...document.querySelectorAll('[data-filter]')];

const store = createStore(() => window.localStorage);
const draft = createDraft(() => window.sessionStorage);
const view = createListView({ list, template: byId('todo-template'), fallbackFocus: newTodo });
let filter = readFilter();
let editingId = null;

/** The filter lives in the address, so a reload or a bookmark keeps it. */
function readFilter() {
  const name = location.hash.replace(/^#\/?/, '');
  return FILTERS.includes(name) ? name : 'all';
}

function setFilter(name) {
  filter = name;
  history.replaceState(history.state, '', `#/${name}`);
}

function render() {
  const { todos } = store;
  if (!todos.some((todo) => todo.id === editingId)) editingId = null;
  const matching = new Set(filterTodos(todos, filter));
  // A todo being edited stays, even when another tab makes it stop matching the filter.
  const shown = todos.filter((todo) => matching.has(todo) || todo.id === editingId);
  view.render(shown, editingId);

  const left = countActive(todos);
  byId('count').textContent = `${left} ${left === 1 ? 'item' : 'items'} left`;
  byId('empty').textContent = EMPTY_MESSAGES[filter];
  byId('empty').hidden = shown.length > 0;
  byId('save-warning').hidden = !store.saveFailed;
  for (const button of filterButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  }
  const clearHadFocus = document.activeElement === clearButton;
  clearButton.hidden = left === todos.length;
  if (clearHadFocus && clearButton.hidden) newTodo.focus();
  saveDraft();
}

/** Saved at every change, not when the page closes: phones close a tab without telling the page. */
function saveDraft() {
  const edit = editingId && { id: editingId, text: typedText(editingId) };
  draft.save({ text: newTodo.value, edit });
}

/** Chrome works out `dir="auto"` again when the user types, but not when a script sets the text. */
function setText(input, text) {
  input.value = text;
  input.removeAttribute('dir');
  input.dir = 'auto';
}

/** Undefined while untouched: saving that would undo a rename made in another tab since it was opened. */
function typedText(id) {
  const { value, defaultValue } = view.part(id, 'input');
  return value === defaultValue ? undefined : value;
}

/** Every change goes through here, so an open edit is always saved before something else happens. */
function change(update) {
  saveEdit();
  store.update(update);
  render();
}

/** `typed` is what an interrupted edit had in it. */
function startEdit(id, typed) {
  saveEdit();
  editingId = id;
  render();
  if (!editingId) return;
  const input = view.part(id, 'input');
  input.defaultValue = store.todos.find((todo) => todo.id === id).text;
  setText(input, typed ?? input.defaultValue);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  saveDraft();
}

function saveEdit() {
  if (!editingId) return;
  const id = editingId;
  const typed = typedText(id);
  editingId = null;
  if (typed !== undefined) store.update((todos) => renameTodo(todos, id, typed));
  render();
}

/** Ends the edit from the keyboard or the Save button: focus goes back to where editing started. */
function finishEdit({ save }) {
  const id = editingId;
  if (save) saveEdit();
  editingId = null;
  render();
  if (view.row(id)) view.part(id, 'edit').focus();
}

keepFocusBelow(document.querySelector('.controls'), list);
ignoreHeldEnter(document);
ignoreSecondClick(list, '.todo');
keepFocusOnSecondPress(document);
watchLeaving(document, () => editingId && view.row(editingId), saveEdit);

byId('add-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  // A new todo is never done: show it instead of seeming to lose it.
  const text = newTodo.value;
  if (filter === 'done' && cleanText(text)) setFilter('all');
  setText(newTodo, '');
  change((todos) => addTodo(todos, text, id));
  newTodo.focus();
  view.row(id)?.scrollIntoView({ block: 'nearest' });
});

list.addEventListener('click', (event) => {
  const id = event.target.closest('.todo')?.dataset.id;
  const action = event.target.closest('[data-part]')?.dataset.part;
  if (action === 'toggle') {
    const { checked } = event.target;
    change((todos) => setDone(todos, id, checked));
  } else if (action === 'delete') {
    change((todos) => removeTodo(todos, id));
  } else if (action === 'edit') {
    if (id === editingId) finishEdit({ save: true });
    else startEdit(id);
  }
});

onDoubleClick(document, '[data-part="text"]', (text) => startEdit(text.closest('.todo').dataset.id));

list.addEventListener('keydown', (event) => {
  // While composing (Japanese, Chinese…), Enter and Escape belong to the input method.
  // Safari no longer says so for the Enter that accepts the word, but gives it key code 229.
  if (!editingId || event.isComposing || event.keyCode === 229) return;
  const isSave = event.key === 'Enter' && event.target.dataset.part === 'input';
  if (!isSave && event.key !== 'Escape') return;
  // Without this the key press would go on to click the button that gets the focus.
  event.preventDefault();
  finishEdit({ save: isSave });
});

for (const button of filterButtons) {
  button.addEventListener('click', () => {
    saveEdit();
    setFilter(button.dataset.filter);
    render();
  });
}
clearButton.addEventListener('click', () => {
  const seen = store.todos;
  change((todos) => clearDone(todos, seen));
});

window.addEventListener('hashchange', () => {
  saveEdit();
  filter = readFilter();
  render();
});
window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  store.reload();
  render();
});
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  store.reload();
  render();
});
window.addEventListener('pagehide', saveEdit);
document.addEventListener('input', saveDraft);

const halfTyped = draft.read();
// On a slow connection the user may be typing already: add to that, and leave the field alone if we can.
if (halfTyped.text) setText(newTodo, halfTyped.text + newTodo.value);
render();
if (halfTyped.edit) resumeEdit(halfTyped.edit);

/** Someone already in the new todo field has left the edit: save it, and do not take the focus. */
function resumeEdit({ id, text }) {
  if (document.activeElement !== newTodo) startEdit(id, text);
  else if (text !== undefined) change((todos) => renameTodo(todos, id, text));
}
