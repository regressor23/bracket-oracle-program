import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { idl } from './support/chain.js';

// docs/program.md must describe the program that was just built: every instruction, every error
// with its code and message, every event. A change to the program that is not documented fails here.

const docs = readFileSync(new URL('../docs/program.md', import.meta.url), 'utf8');
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

describe('docs/program.md', () => {
  it('has a section for every instruction', () => {
    const headings = [...docs.matchAll(/^### `(\w+)\(/gm)].map((match) => match[1]);
    const instructions = idl.instructions.map((ix) => ix.name);
    expect([...headings].sort()).toEqual([...instructions].sort());
  });

  it('lists every error with its code and message', () => {
    const rows = new Set(
      docs
        .split('\n')
        .filter((line) => /^\| \d{4} \|/.test(line))
        .map((line) => squash(line)),
    );
    for (const error of idl.errors ?? []) {
      expect(rows).toContain(squash(`| ${error.code} | \`${error.name}\` | ${error.msg} |`));
    }
    expect(rows.size).toBe(idl.errors?.length);
  });

  it('names every event', () => {
    const section = docs.slice(docs.indexOf('## Events'), docs.indexOf('## Verifying'));
    for (const event of idl.events ?? []) {
      expect(section).toContain(`\`${event.name}\``);
    }
  });
});
