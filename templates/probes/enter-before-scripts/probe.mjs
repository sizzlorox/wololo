// Scripts held back 3 s (a slow connection): text typed and submitted with Enter before they arrive must not be lost.
export default async function probe(t) {
  await t.open();
  if (!(await t.input())) return { skip: 'no text box on the page' };
  await t.reload({ holdScriptsMs: 3000 });
  const box = await t.input();
  if (!box) {
    await t.stopHolding();
    return { skip: 'the text box only appears once the scripts run' };
  }
  const text = 'typed while loading';
  await t.focus(box);
  await t.type(text);
  await t.press('Enter');
  await t.sleep(4500);
  await t.stopHolding();
  const kept = await t.ev(`document.body.innerText.includes(${JSON.stringify(text)}) || [...document.querySelectorAll('input, textarea')].some((e) => e.value.includes(${JSON.stringify(text)}))`);
  return kept ? { ok: true } : { ok: false, detail: 'text typed and submitted with Enter before the scripts loaded was lost (the form submitted natively and reloaded the page)' };
}
