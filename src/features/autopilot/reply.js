/** The JSON a role was told to return only: bare, or in one code fence as models
 *  often wrap it. Prose around it is refused, not scraped.
 * @param {string} reply */
export function replyJson(reply) {
  const fenced = /^\s*```[a-z]*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(reply);
  if (fenced && fenced[1].includes('```')) throw new Error('expected one JSON reply, got several fenced blocks');
  return JSON.parse(fenced ? fenced[1] : reply);
}
