import { parseTodos } from './todos.js';

/** Named after the app: every GitHub Pages project of one user shares the same localStorage. */
export const STORAGE_KEY = 'wololo-todo-v2.todos';

const DRAFT_KEY = 'wololo-todo-v2.draft';

/**
 * Keeps what is half-typed: the new todo's text and the open edit, `{ id, text }` or null.
 * An edit without `text` is open but untouched. Pass sessionStorage: each tab has its own draft.
 */
export function createDraft(getStorage) {
  return {
    read() {
      try {
        const { text = '', edit = null } = JSON.parse(getStorage().getItem(DRAFT_KEY)) ?? {};
        return { text, edit };
      } catch {
        return { text: '', edit: null };
      }
    },
    save({ text, edit }) {
      try {
        getStorage().setItem(DRAFT_KEY, JSON.stringify({ text, edit }));
      } catch {
        // Saving is blocked: the page already says so, and a draft is not worth a second warning.
      }
    },
  };
}

/**
 * Keeps the todos and saves each change. `getStorage` is a function because merely
 * reading `window.localStorage` throws when the browser blocks it.
 */
export function createStore(getStorage) {
  let saved = [];
  let todos = [];
  let saveFailed = false;
  /** Changes that could not be saved yet. They are made again on whatever other tabs save. */
  let unsaved = [];

  function reload() {
    try {
      saved = parseTodos(getStorage().getItem(STORAGE_KEY));
    } catch {
      saveFailed = true;
    }
    todos = unsaved.reduce((list, change) => change(list), saved);
  }

  /**
   * Reads first, so a change made in another tab is built upon and not overwritten. `change`
   * may run more than once, so it must depend on nothing but the list it gets.
   */
  function update(change) {
    unsaved.push(change);
    reload();
    try {
      getStorage().setItem(STORAGE_KEY, JSON.stringify(todos));
      saved = todos;
      unsaved = [];
      saveFailed = false;
    } catch {
      saveFailed = true;
    }
  }

  reload();
  return {
    get todos() { return todos; },
    get saveFailed() { return saveFailed; },
    reload,
    update,
  };
}
