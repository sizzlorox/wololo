/** The JSON a role was told to return only: bare, or in a code fence. Models
 *  wrap it in a fence and often add prose, or quote code in other fences, around
 *  that; the one fenced block that parses as JSON is unambiguous, so it is taken.
 *  Several JSON blocks, or prose with no fence, are refused rather than guessed at.
 * @param {string} reply */
export function replyJson(reply) {
  const blocks = [...reply.matchAll(/```[a-z]*\r?\n([\s\S]*?)\r?\n\s*```/gi)].map(m => m[1]);
  if (!blocks.length) return JSON.parse(reply);
  const parsed = blocks.flatMap(b => { try { return [JSON.parse(b)]; } catch { return []; } });
  if (parsed.length > 1) throw new Error('expected one JSON reply, got several fenced JSON blocks');
  if (!parsed.length) throw new Error(`expected one JSON reply, but none of ${blocks.length} fenced block(s) parse as JSON`);
  return parsed[0];
}
