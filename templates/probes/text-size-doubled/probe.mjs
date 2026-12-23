// A phone, 320px wide, with the browser's text size doubled: the page must not scroll sideways.
export default async function probe(t) {
  await t.viewport(320, 700);
  await t.open();
  await t.textScale(2);
  const over = await t.overflowX();
  return over <= 1 ? { ok: true } : { ok: false, detail: `the page scrolls ${over}px sideways at 320px wide with doubled text` };
}
