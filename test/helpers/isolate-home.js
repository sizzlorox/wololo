// Loaded before every test file (npm test --import): wololo's own folder in the user's home (global learned
// skills, probes and what they found, companions) points at a throwaway one, so no test reads or writes the
// machine's. A test that needs its own sets WOLOLO_HOME again.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.WOLOLO_HOME = mkdtempSync(join(tmpdir(), 'wololo-test-home-'));
