// Hebrew typed into the page's text box and submitted must be shown back right to left.
export default async function probe(t) {
  await t.open();
  const box = await t.input();
  if (!box) return { skip: 'no text box on the page' };
  const text = 'שלום עולם';
  await t.focus(box);
  await t.type(text);
  await t.press('Enter');
  const shown = await t.ev(`(() => {
    const all = [...document.body.querySelectorAll('*')].filter((e) => e.childElementCount === 0 && e.offsetParent !== null && e.textContent.includes(${JSON.stringify(text)}));
    return all.length ? all.map((e) => e.matches(':dir(rtl)')) : null;
  })()`);
  if (!shown) return { skip: 'the page did not show the submitted text back' };
  return shown.every(Boolean) ? { ok: true } : { ok: false, detail: 'Hebrew text the page shows back is laid out left to right' };
}
