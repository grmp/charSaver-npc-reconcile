import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
function rule(selector) {
    const start = css.indexOf(selector + ' {');
    assert.notEqual(start, -1, 'Missing CSS rule: ' + selector);
    return css.slice(start, css.indexOf('}', start));
}

test('form labels and controls keep bounded flex rows without vertical one-character labels', () => {
    assert.match(rule('#npc-reconcile-panel .nr-field span'), /flex:1 1 40%/);
    assert.match(rule('#npc-reconcile-panel .nr-field span'), /overflow-wrap:normal/);
    const controls = rule('#npc-reconcile-panel .nr-field :is(input:not([type=checkbox]),select)');
    assert.match(controls, /width:56%/);
    assert.match(controls, /flex:0 1 56%/);
    assert.match(controls, /min-width:0/);
});

test('standalone lorebook and profile selects retain full width', () => {
    assert.match(rule('#npc-reconcile-panel select'), /width:100%/);
});
