# Security policy

The program will hold user funds in USDC, so we take reports seriously.

- Report privately through GitHub: **Security → Report a vulnerability** on this repository.
  Please do not open public issues for security problems.
- Include the affected component (program, engine, verify CLI), steps to reproduce and impact.
- We aim to acknowledge reports within 72 hours and will keep you updated until a fix ships.

Scope today: everything in this repository. The program is not deployed to mainnet yet.

In place now (see [docs/program.md](docs/program.md)):

- every instruction has tests for its success path and for each check that can reject it, and
  each guard is mutation-checked: removing it makes a test fail;
- invariant fuzzing (Trident) runs random sequences of all instructions with random signers and
  checks after every step that the program accepted exactly what the rules allow, that the funds
  of every pool add up and that no token appears or vanishes;
- builds are verifiable: anyone can rebuild the deployed program from this source and compare the
  hash with the one on chain;
- the program enforces beta limits on entry fees, pool sizes and all open pools, and if a pool is
  not locked within 30 minutes of lock time or settled within 21 days of its final, anyone can
  cancel it and every player can take their entry back.

Before mainnet launch:

- two independent security reviews run, and their findings and fixes are published here;
- a bug bounty opens.

An external audit is not planned before the public launch; we will revisit it after launch.
