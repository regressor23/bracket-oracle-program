// scripts/sbpf-version.py guards every build CI makes: the deployed build must be SBPF v3 (devnet
// refuses v0–v2, ADR 0014) and the fuzzer's build v0 (all Trident's runtime loads).

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = new URL('../scripts/sbpf-version.py', import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), 'sbpf-'));

/** A 64-bit little-endian ELF header whose e_flags hold the SBPF version. */
function elf(version: number) {
  const header = Buffer.alloc(64);
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
  header.writeUInt32LE(version, 48);
  const path = join(dir, `v${version}.so`);
  writeFileSync(path, header);
  return path;
}

const run = (...args: string[]) => spawnSync('python3', [script, ...args], { encoding: 'utf8' });

describe('sbpf-version.py', () => {
  it('prints the version', () => {
    const result = run(elf(3));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('SBPF v3');
  });

  it('passes the version that is expected', () => {
    expect(run(elf(3), '3').status).toBe(0);
    expect(run(elf(0), '0').status).toBe(0);
  });

  it('fails a v0 build where v3 is expected, and the other way round', () => {
    const v0 = run(elf(0), '3');
    expect(v0.status).toBe(1);
    expect(v0.stdout).toContain('is SBPF v0, expected v3');
    expect(run(elf(3), '0').status).toBe(1);
    expect(run(elf(2), '3').status).toBe(1);
  });

  it('fails a file that is not an ELF', () => {
    const path = join(dir, 'not-elf.so');
    writeFileSync(path, Buffer.alloc(64, 1));
    const result = run(path, '3');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('is not a 64-bit ELF file');
  });

  it('fails a file that is too short or missing', () => {
    const path = join(dir, 'short.so');
    writeFileSync(path, Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    expect(run(path, '3').status).toBe(1);
    expect(run(join(dir, 'missing.so'), '3').status).toBe(1);
  });
});
