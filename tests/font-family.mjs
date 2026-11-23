// Canvas font shorthand: family names that are not CSS identifiers must be quoted, or the
// browser drops the whole font and icons draw as empty boxes.
import assert from 'node:assert/strict';
import { cssFontFamily as f } from '../src/engine/fontFamily.js';

assert.equal(f('Font Awesome 5 Free'), '"Font Awesome 5 Free"');
assert.equal(f('Font Awesome 5 Free, sans-serif'), '"Font Awesome 5 Free", sans-serif');
assert.equal(f('"Font Awesome 5 Free"'), '"Font Awesome 5 Free"');
assert.equal(f('Muli'), 'Muli');
assert.equal(f('Helvetica Neue, Arial, sans-serif'), 'Helvetica Neue, Arial, sans-serif');
assert.equal(f('Material Icons'), 'Material Icons');
assert.equal(f(undefined), 'sans-serif');
console.log('font-family: ok');
