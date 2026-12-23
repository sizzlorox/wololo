/**
 * The todo list as plain data: every function takes a list and returns a new one.
 * @typedef {{ id: string, text: string, done: boolean }} Todo
 */

const MATCHES = {
  all: () => true,
  active: (todo) => !todo.done,
  done: (todo) => todo.done,
};

export const FILTERS = Object.keys(MATCHES);

const INVISIBLE = /^[\s\p{Default_Ignorable_Code_Point}]*$/u;

/** Trimmed text; empty when nothing in it can be seen, like a pasted zero-width space. */
export function cleanText(text) {
  return INVISIBLE.test(text) ? '' : text.trim();
}

export function addTodo(todos, text, id) {
  const trimmed = cleanText(text);
  return trimmed ? [...todos, { id, text: trimmed, done: false }] : todos;
}

/** Blank text keeps the old text: deleting is what the delete button is for. */
export function renameTodo(todos, id, text) {
  const trimmed = cleanText(text);
  return trimmed ? todos.map((todo) => (todo.id === id ? { ...todo, text: trimmed } : todo)) : todos;
}

export function setDone(todos, id, done) {
  return todos.map((todo) => (todo.id === id ? { ...todo, done } : todo));
}

export function removeTodo(todos, id) {
  return todos.filter((todo) => todo.id !== id);
}

/** Only clears what was done in `seen`, the list the user looked at: more may be done by now. */
export function clearDone(todos, seen) {
  const ids = new Set(filterTodos(seen, 'done').map((todo) => todo.id));
  return todos.filter((todo) => !todo.done || !ids.has(todo.id));
}

export function countActive(todos) {
  return filterTodos(todos, 'active').length;
}

export function filterTodos(todos, filter) {
  return todos.filter(MATCHES[filter]);
}

/** Reads saved JSON; anything that is not a usable todo is dropped rather than breaking the page. */
export function parseTodos(raw) {
  const seen = new Set();
  return parseArray(raw).flatMap((entry) => {
    if (typeof entry?.id !== 'string' || typeof entry.text !== 'string') return [];
    if (!cleanText(entry.text) || seen.has(entry.id)) return [];
    seen.add(entry.id);
    return [{ id: entry.id, text: entry.text, done: entry.done === true }];
  });
}

function parseArray(raw) {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
