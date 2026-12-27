/** The JSON a role was told to return only: bare, or in one code fence. Models
 *  wrap it in a fence and often add a line of prose around that; one fenced
 *  block is unambiguous, so it is taken. Several blocks, or prose with no
 *  fence, are refused rather than guessed at.
 * @param {string} reply */
export function replyJson(reply) {
  const blocks = [...reply.matchAll(/```[a-z]*\r?\n([\s\S]*?)\r?\n\s*```/gi)];
  if (blocks.length > 1) throw new Error('expected one JSON reply, got several fenced blocks');
  return JSON.parse(blocks.length ? blocks[0][1] : reply);
}
