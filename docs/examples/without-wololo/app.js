import {
  addTodo, toggleTodo, editTodo, deleteTodo, clearDone,
  filterTodos, countLeft, serialize, parse,
} from './todos.js';

// Namespaced: every project on a github.io account shares one localStorage.
const STORAGE_KEY = 'todo-app.todos';

const EMPTY_MESSAGES = {
  all: 'Nothing here yet. Add your first todo above.',
  active: 'Nothing left to do.',
  done: 'Nothing done yet.',
};

const $ = (selector) => document.querySelector(selector);
const newInput = $('#new-todo');
const list = $('#list');
const empty = $('#empty');
const clearButton = $('#clear-done');
const filterButtons = document.querySelectorAll('[data-filter]');

let todos = load();
let filter = 'all';
let editingId = null;

// Rows are reused between renders. Saving an edit on blur re-renders in the
// middle of a click, and replacing the clicked button would swallow that click.
const rows = new Map();

function load() {
  try {
    return parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    return []; // storage blocked; the first save reports it
  }
}

function update(next) {
  todos = next;
  let error = '';
  try {
    localStorage.setItem(STORAGE_KEY, serialize(todos));
  } catch {
    error = 'Your browser is not letting this page save, so changes will be lost on reload.';
  }
  $('#storage-error').textContent = error;
  render();
}

function createRow(id) {
  const row = $('#item-template').content.firstElementChild.cloneNode(true);
  const part = (name) => row.querySelector(`.${name}`);
  const [toggle, text, input, edit, remove] =
    ['toggle', 'text', 'edit-input', 'edit', 'delete'].map(part);

  text.id = `todo-${id}`;
  edit.id = `edit-${id}`;
  remove.id = `delete-${id}`;
  toggle.setAttribute('aria-labelledby', text.id);
  edit.setAttribute('aria-labelledby', `${edit.id} ${text.id}`);
  remove.setAttribute('aria-labelledby', `${remove.id} ${text.id}`);

  const startEdit = () => {
    editingId = id;
    input.value = text.textContent;
    render();
    input.focus();
    input.select();
  };
  const finishEdit = (save) => {
    if (editingId !== id) return; // hiding the input fires blur again
    editingId = null;
    if (save) update(editTodo(todos, id, input.value));
    else render();
  };

  toggle.addEventListener('change', () => update(toggleTodo(todos, id)));
  text.addEventListener('dblclick', startEdit);
  edit.addEventListener('click', startEdit);
  remove.addEventListener('click', () => update(deleteTodo(todos, id)));
  input.addEventListener('blur', () => finishEdit(true));
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return; // Enter/Escape belong to the IME
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    finishEdit(event.key === 'Enter');
    edit.focus();
  });

  return { row, toggle, text, input, edit };
}

function render() {
  const visible = filterTodos(todos, filter);
  const visibleIds = new Set(visible.map((todo) => todo.id));

  const focused = document.activeElement;
  const focusedIndex = [...list.children].findIndex((row) => row.contains(focused));

  for (const [id, { row }] of rows) {
    if (visibleIds.has(id)) continue;
    rows.delete(id);
    if (editingId === id) editingId = null;
    row.remove();
  }

  visible.forEach((todo, index) => {
    if (!rows.has(todo.id)) rows.set(todo.id, createRow(todo.id));
    const { row, toggle, text, input, edit } = rows.get(todo.id);
    const editing = todo.id === editingId;
    row.classList.toggle('done', todo.done);
    toggle.checked = todo.done;
    text.textContent = todo.text;
    text.hidden = editing;
    input.hidden = !editing;
    edit.hidden = editing;
    if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
  });

  const left = countLeft(todos);
  $('#count').textContent = `${left} ${left === 1 ? 'item' : 'items'} left`;
  empty.hidden = visible.length > 0;
  empty.textContent = EMPTY_MESSAGES[filter];
  clearButton.hidden = left === todos.length;
  for (const button of filterButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  }

  // Keep keyboard users in place when the row they were on goes away.
  if (focusedIndex >= 0 && !focused.isConnected) {
    const neighbour = list.children[Math.min(focusedIndex, list.children.length - 1)];
    (neighbour?.querySelector('.toggle') ?? newInput).focus();
  }
}

$('#add-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const next = addTodo(todos, newInput.value);
  newInput.value = '';
  newInput.focus();
  if (next === todos) return;
  if (filter === 'done') filter = 'all'; // otherwise the new todo would be invisible
  update(next);
});

for (const button of filterButtons) {
  button.addEventListener('click', () => {
    filter = button.dataset.filter;
    render();
  });
}

clearButton.addEventListener('click', () => {
  update(clearDone(todos));
  newInput.focus();
});

// Follow changes made in other tabs, so tabs don't overwrite each other.
window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  todos = load();
  render();
});

render();
