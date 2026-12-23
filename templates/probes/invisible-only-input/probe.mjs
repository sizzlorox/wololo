// Submitting text made only of invisible characters must not add an item that looks empty.
export default async function probe(t) {
  await t.open();
  const box = await t.input();
  if (!box) return { skip: 'no text box on the page' };
  const before = await t.items();
  await t.focus(box);
  await t.type('\u200B\u200B\u2060');
  await t.press('Enter');
  const after = await t.items();
  return after.length <= before.length ? { ok: true } : { ok: false, detail: `submitting only zero-width characters added an item (${before.length} items before, ${after.length} after)` };
}
