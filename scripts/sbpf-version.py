#!/usr/bin/env python3
"""Prints the SBPF version of a Solana program; with an expected version, fails on any other.

    python3 scripts/sbpf-version.py target/deploy/bracket_oracle.so      # prints it
    python3 scripts/sbpf-version.py target/deploy/bracket_oracle.so 3    # exits 1 unless v3

The version is the ELF header's e_flags. Every build that goes on chain must be SBPF v3: devnet
refuses deploys and upgrades of v0, v1 and v2 programs (SIMD-0500, ADR 0014). Trident's runtime
still loads only v0, so the fuzzer gets a v0 build of the same commit.
"""

import sys


def sbpf_version(path: str) -> int:
    with open(path, "rb") as file:
        header = file.read(64)
    if len(header) < 64 or header[:4] != b"\x7fELF" or header[4] != 2:
        raise ValueError(f"{path} is not a 64-bit ELF file")
    return int.from_bytes(header[48:52], "little")


def main(argv: list[str]) -> int:
    if len(argv) not in (2, 3):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    path = argv[1]
    try:
        version = sbpf_version(path)
    except (OSError, ValueError) as error:
        print(f"::error::{error}")
        return 1
    print(f"{path}: SBPF v{version}")
    if len(argv) == 3 and version != int(argv[2]):
        print(f"::error::{path} is SBPF v{version}, expected v{argv[2]}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
