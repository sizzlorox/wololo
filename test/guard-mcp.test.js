import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mcpMentions } from '../src/features/guard/tools.js';

test('a quoted MCP name leaves following prose out of the server list', () => {
  assert.deepEqual(mcpMentions('Use the `Figma` MCP server alongside the Linear MCP server.'), ['figma', 'linear']);
  assert.deepEqual(mcpMentions('Use the `Atlas` MCP server during checkout.'), ['atlas']);
  assert.deepEqual(mcpMentions('Use the `Figma` MCP server with the Linear MCP server.'), ['figma', 'linear']);
});

test('an independent MCP server label can still name During', () => {
  assert.deepEqual(mcpMentions('Use MCP server During for checkout.'), ['during']);
  assert.deepEqual(mcpMentions('Use the `Atlas` MCP server during checkout and MCP server During.'), ['atlas', 'during']);
});

test('MCP server named introduces a quoted identifier', () => {
  assert.deepEqual(mcpMentions('Use the MCP server named `atlas-maps` for route previews.'), ['atlas-maps']);
});

test('MCP server named preserves first mention order and normalizes case', () => {
  assert.deepEqual(mcpMentions('Use the MCP server named `Atlas.Maps` and the Figma MCP for mockups.'), ['atlas.maps', 'figma']);
});

test('named stays literal without a complete quoted identifier on the same line', () => {
  for (const suffix of ['', ' atlas-maps', ' `atlas-maps', ' `atlas maps`', '\n`atlas-maps`']) {
    assert.deepEqual(mcpMentions('Use the MCP server named' + suffix), ['named']);
  }
  assert.deepEqual(mcpMentions('Use the MCP server `named` for route previews.'), ['named']);
  assert.deepEqual(mcpMentions('Use the MCP server `atlas-maps` for route previews.'), ['atlas-maps']);
});

test('quoted server names accept any case of the standalone MCP acronym', () => {
  for (const acronym of ['mcp', 'McP', 'MCP']) {
    assert.deepEqual(mcpMentions('Use the `Harbor.Geo-v3` ' + acronym + ' for port maps.'), ['harbor.geo-v3']);
  }
  assert.deepEqual(mcpMentions('Use mcp server `Harbor.Geo-v3` for port maps.'), ['harbor.geo-v3']);
  assert.deepEqual(mcpMentions('Use the `Harbor.Geo-v3` mcpClient for port maps.'), []);
  assert.deepEqual(mcpMentions('Use the local mcp for port maps.'), []);
  assert.deepEqual(mcpMentions('Check available mcp tools.'), []);
});

test('possessive suffixes belong outside the MCP server name', () => {
  for (const suffix of ["'s", '’s']) {
    assert.deepEqual(mcpMentions(`Use Northstar${suffix} MCP for route planning.`), ['northstar']);
    assert.deepEqual(mcpMentions("`Northstar.Geo-v2`" + suffix + ' MCP'), ['northstar.geo-v2']);
  }
});

test('possessive and ordinary MCP mentions share ordering and deduplication', () => {
  assert.deepEqual(mcpMentions("Use the Atlas MCP and Northstar's MCP for maps."), ['atlas', 'northstar']);
  assert.deepEqual(mcpMentions("Use Northstar's MCP and the Northstar MCP for maps."), ['northstar']);
});

test('ordinary MCP names survive unrelated possessives and single-letter names remain valid', () => {
  assert.deepEqual(mcpMentions('Use Northstar MCP for route planning.'), ['northstar']);
  assert.deepEqual(mcpMentions("Use the team's Atlas MCP for maps."), ['atlas']);
  assert.deepEqual(mcpMentions('Use the `s` MCP for routing.'), ['s']);
  assert.deepEqual(mcpMentions('Use s MCP for routing.'), ['s']);
});

test('quoted MCP names retain leading digits before MCP', () => {
  assert.deepEqual(mcpMentions('Use the `21st-dev` MCP for component design'), ['21st-dev']);
});

test('quoted MCP names retain leading digits after the server label', () => {
  assert.deepEqual(mcpMentions('Use MCP server `21st-dev` for component design'), ['21st-dev']);
  assert.deepEqual(mcpMentions('Use MCP server: `21st-dev`'), ['21st-dev']);
});

test('MCP names still allow internal digits and ignore unquoted quantities', () => {
  assert.deepEqual(mcpMentions('Use the `studio21-dev` MCP for component design'), ['studio21-dev']);
  assert.deepEqual(mcpMentions('Use the 3 MCP servers for component design'), []);
  assert.deepEqual(mcpMentions('Use MCP server `21st-dev'), []);
});
