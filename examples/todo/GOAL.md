# Goal

A small todo web app that works as a static page (it will be hosted on GitHub Pages).

- Add a todo, mark it done, edit its text (double-click), delete it.
- Filter: all, active, done. Show how many are left. Clear all done ones.
- Todos survive a page reload (localStorage).
- Plain HTML, CSS and JavaScript (ES modules), no build step and no runtime dependencies: `index.html` opened from any static server is the app.
- Keyboard friendly and accessible: a labelled input, Enter adds, Escape cancels an edit, real buttons and checkboxes.
- The todo logic lives in its own module with `node --test` unit tests; the page is checked by opening it in a browser.
