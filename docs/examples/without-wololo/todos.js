// Pure todo logic: no DOM, no storage. Every function returns a new list.
// A todo is { id: number, text: string, done: boolean }.

export function addTodo(todos, text) {
  const trimmed = text.trim();
  if (!trimmed) return todos;
  const id = todos.reduce((max, todo) => Math.max(max, todo.id), 0) + 1;
  return [...todos, { id, text: trimmed, done: false }];
}

export function toggleTodo(todos, id) {
  return todos.map((todo) => (todo.id === id ? { ...todo, done: !todo.done } : todo));
}

/** Blank text is ignored, so an edit can never lose a todo. */
export function editTodo(todos, id, text) {
  const trimmed = text.trim();
  if (!trimmed) return todos;
  return todos.map((todo) => (todo.id === id ? { ...todo, text: trimmed } : todo));
}

export function deleteTodo(todos, id) {
  return todos.filter((todo) => todo.id !== id);
}

export function clearDone(todos) {
  return todos.filter((todo) => !todo.done);
}

export function filterTodos(todos, filter) {
  if (filter === 'active') return todos.filter((todo) => !todo.done);
  if (filter === 'done') return todos.filter((todo) => todo.done);
  return todos;
}

export function countLeft(todos) {
  return filterTodos(todos, 'active').length;
}

export function serialize(todos) {
  return JSON.stringify(todos);
}

/** Reads stored JSON, dropping anything that isn't a valid, uniquely identified todo. */
export function parse(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const seen = new Set();
  return data
    .filter((item) => {
      const valid =
        Number.isSafeInteger(item?.id) &&
        typeof item.text === 'string' &&
        item.text.trim() !== '' &&
        typeof item.done === 'boolean' &&
        !seen.has(item.id);
      if (valid) seen.add(item.id);
      return valid;
    })
    .map(({ id, text, done }) => ({ id, text, done }));
}
