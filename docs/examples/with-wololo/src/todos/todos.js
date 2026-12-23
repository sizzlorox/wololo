/**
 * The todo list as plain data: every function takes a list and returns a new one.
 * @typedef {{ id: number, text: string, done: boolean }} Todo
 * @typedef {'all' | 'active' | 'done'} Filter
 */

const FILTERS = {
  all: () => true,
  active: (todo) => !todo.done,
  done: (todo) => todo.done,
};

/** Blank text adds nothing. */
export function addTodo(todos, text) {
  const trimmed = text.trim();
  if (!trimmed) return todos;
  const id = Math.max(0, ...todos.map((todo) => todo.id)) + 1;
  return [...todos, { id, text: trimmed, done: false }];
}

export function toggleTodo(todos, id) {
  return todos.map((todo) => (todo.id === id ? { ...todo, done: !todo.done } : todo));
}

/** Blank text keeps the original: deleting is its own action. */
export function editTodo(todos, id, text) {
  const trimmed = text.trim();
  if (!trimmed) return todos;
  return todos.map((todo) => (todo.id === id ? { ...todo, text: trimmed } : todo));
}

export function removeTodo(todos, id) {
  return todos.filter((todo) => todo.id !== id);
}

export function clearDone(todos) {
  return filterTodos(todos, 'active');
}

/** @param {Todo[]} todos @param {Filter} filter */
export function filterTodos(todos, filter) {
  return todos.filter(FILTERS[filter]);
}

export function countActive(todos) {
  return filterTodos(todos, 'active').length;
}
