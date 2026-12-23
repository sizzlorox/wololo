// The fixtures' shared script: adds what is typed as a list item. Held back by the probe to imitate a slow connection.
const f = document.getElementById('f');
const n = document.getElementById('n');
const l = document.getElementById('l');
if (n.value.trim()) {
  const li = document.createElement('li');
  li.textContent = n.value.trim();
  l.append(li);
  n.value = '';
}
f.addEventListener('submit', (e) => {
  e.preventDefault();
  const v = n.value.trim();
  if (!v) return;
  const li = document.createElement('li');
  li.textContent = v;
  l.append(li);
  n.value = '';
});
