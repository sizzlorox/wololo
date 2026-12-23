import { STORAGE_KEY, loadTodos, saveTodos } from './storage.js';
import { createTodoList } from './todo-list.js';
import { addTodo, clearDone, countActive, editTodo, filterTodos, removeTodo, toggleTodo } from './todos.js';

const EMPTY_TEXT = {
  all: 'Nothing to do yet. Add your first todo above.',
  active: 'No active todos.',
  done: 'No done todos.',
};

const byId = (id) => document.getElementById(id);
const newTodo = byId('new-todo');
const filterButtons = [...document.querySelectorAll('[data-filter]')];
const storage = browserStorage();

let todos = loadTodos(storage);
let filter = 'all';

const renderList = createTodoList(byId('todo-list'), byId('todo-template'), {
  toggle: (id) => change(toggleTodo(todos, id)),
  edit: (id, text) => change(editTodo(todos, id, text)),
  remove: (id) => change(removeTodo(todos, id)),
}, newTodo);

/** Merely reading window.localStorage throws when the browser blocks site data. */
function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function render() {
  const visible = filterTodos(todos, filter);
  const active = countActive(todos);
  renderList(visible);
  byId('count').textContent = `${active} left`;
  byId('empty').hidden = visible.length > 0;
  byId('empty').textContent = EMPTY_TEXT[filter];
  byId('clear-done').hidden = active === todos.length;
  for (const button of filterButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  }
}

function change(next) {
  todos = next;
  byId('save-error').hidden = saveTodos(storage, todos);
  render();
}

function setFilter(next) {
  filter = next;
  render();
}

byId('add-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const next = addTodo(todos, newTodo.value);
  if (next !== todos) {
    // a new todo is active, so the Done filter would hide it
    if (filter === 'done') filter = 'all';
    change(next);
  }
  newTodo.value = '';
  newTodo.focus();
});

for (const button of filterButtons) {
  button.addEventListener('click', () => setFilter(button.dataset.filter));
}

byId('clear-done').addEventListener('click', () => {
  change(clearDone(todos));
  newTodo.focus();
});

// focus moves to another control after Enter: a held key must not press or submit that one too
document.addEventListener('keydown', (event) => {
  if (event.repeat && event.key === 'Enter') event.preventDefault();
});

// another tab changed the todos (key is null when it cleared everything)
window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  todos = loadTodos(storage);
  render();
});

render();
