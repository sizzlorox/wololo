import { createTodoRow } from './todo-row.js';

/** Controls that keep their place when focus moves to a neighbouring row. */
const ROW_CONTROLS = ['input[type=checkbox]', '.edit', '.delete'];

/**
 * Keeps the rows on the page in step with the todos. Rows are reused, so focus and an edit in
 * progress survive a render.
 * @param {HTMLElement} list
 * @param {HTMLTemplateElement} template
 * @param {Parameters<typeof createTodoRow>[2]} actions
 * @param {HTMLElement} focusFallback gets focus when the focused row was the last one
 */
export function createTodoList(list, template, actions, focusFallback) {
  const rows = new Map();

  return function render(todos) {
    const focused = document.activeElement;
    const focusedIndex = [...list.children].findIndex((element) => element.contains(focused));

    const shown = new Set(todos.map((todo) => todo.id));
    for (const [id, row] of rows) {
      if (shown.has(id)) continue;
      rows.delete(id);
      row.remove();
    }
    todos.forEach((todo, index) => {
      if (!rows.has(todo.id)) rows.set(todo.id, createTodoRow(template, todo.id, actions));
      const row = rows.get(todo.id);
      row.update(todo);
      if (list.children[index] !== row.element) list.insertBefore(row.element, list.children[index] ?? null);
    });

    if (focusedIndex === -1 || list.contains(focused)) return;
    const neighbour = list.children[Math.min(focusedIndex, list.children.length - 1)];
    const control = ROW_CONTROLS.find((selector) => focused.matches(selector)) ?? ROW_CONTROLS[0];
    (neighbour?.querySelector(control) ?? focusFallback).focus();
  };
}
