/** Named after the project: every GitHub Pages site of one account shares the same localStorage. */
export const STORAGE_KEY = 'wololo-todo-example.todos';

function isTodo(value) {
  return Number.isSafeInteger(value?.id)
    && typeof value.text === 'string'
    && value.text.trim() !== ''
    && typeof value.done === 'boolean';
}

/** Stored data can be missing, unreadable or edited by hand: keep the valid todos, drop the rest. */
export function loadTodos(storage) {
  try {
    const stored = JSON.parse(storage.getItem(STORAGE_KEY));
    if (!Array.isArray(stored)) return [];
    const ids = new Set();
    return stored.filter((todo) => isTodo(todo) && !ids.has(todo.id) && ids.add(todo.id));
  } catch {
    return [];
  }
}

/** False when the browser refused to store the todos (blocked or full). */
export function saveTodos(storage, todos) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(todos));
    return true;
  } catch {
    return false;
  }
}
