import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortlist, locationOk, stripHtml } from './lib.js';

const profile = { target_titles: ['Backend Engineer'], skills: ['Node.js', 'PostgreSQL'] };
const now = Date.parse('2026-12-16');
const j = (o) => ({ title: 'Backend Engineer', company: 'A', url: 'u', location: '', remote: true, date: '2026-12-10', description: 'node.js postgresql', ...o });

test('location: remote-worldwide or matching country only', () => {
  assert.ok(locationOk(j({ location: 'Worldwide' }), 'Bangladesh'));
  assert.ok(locationOk(j({ location: 'Dhaka, Bangladesh', remote: false }), 'Bangladesh'));
  assert.ok(!locationOk(j({ location: 'USA' }), 'Bangladesh'));
  assert.ok(!locationOk(j({ location: '', remote: false }), 'Bangladesh'));
});

test('shortlist drops dupes, old jobs and zero matches, ranks by keywords', () => {
  const out = shortlist([
    j({ company: 'Best' }),
    j({ company: 'Best' }), // duplicate
    j({ company: 'Old', date: '2026-01-01' }),
    j({ company: 'Weak', title: 'Engineer', description: 'node.js' }),
    j({ company: 'None', title: 'Chef', description: 'cooking' }),
  ], profile, { country: 'Bangladesh', now });
  assert.deepEqual(out.map((x) => x.company), ['Best', 'Weak']);
});

test('stripHtml', () => assert.equal(stripHtml('<p>a &amp; <b>b</b></p>'), 'a & b'));
