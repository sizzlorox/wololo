import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measurement, observe } from '../src/features/verify/measurements.js';

test('the empty TUI project has a stable name across independent probe runs', async () => {
  const spec = measurement({id:'project',source:'README.md:1',finding:'name',hypothesis:'show project',
    probe:{view:'tui config'}, cases:[
      {input:'project = "example"',expected:'present'}, {input:'wololo-view-',expected:'absent'}, {input:'ignore',expected:'present'},
    ]});
  for (let i = 0; i < 2; i++) assert.equal((await observe(process.cwd(), [spec]))[0].hits, 3);
});

test('text probes observe registered help and an empty TUI alongside existing measurements', async () => {
  const spec = {id:'options',source:'README.md:1',finding:'help',hypothesis:'show options',
    probe:{view:'help task add'}, cases:[
      {input:'--group',expected:'present'}, {input:'--json',expected:'present'}, {input:'--unknown',expected:'absent'},
    ]};
  const results = await observe(process.cwd(), [
    measurement(spec),
    measurement({...spec,id:'guard',probe:undefined,cases:[{input:'visual Add UI',expected:'visual'},{input:'mcp hello',expected:'none'}]}),
    measurement({...spec,id:'tab',probe:{view:'tui hillclimb'},cases:[
      {input:'Hillclimb',expected:'present'}, {input:'--unknown',expected:'absent'}, {input:'No reports yet',expected:'present'},
    ]}),
  ]);
  assert.deepEqual(results.map(r => r.hits), [3,2,3]);
  await assert.rejects(observe(process.cwd(), [measurement({...spec,probe:{view:'help task add --force'}})]), /probe failed/);
});
