import { BN } from '@anchor-lang/core';
import { address, generateKeyPairSigner, type Address, type KeyPairSigner } from '@solana/kit';
import { PublicKey } from '@solana/web3.js';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  Chain,
  errorCode,
  events,
  idl,
  key,
  methods,
  PROGRAM_ID,
  TOKEN_2022,
  USDC,
  type Sent,
} from './support/chain.js';
import { feeVaultAddress } from './support/program.js';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';

// Stage 3, task 1: the config, its roles and limits, `update_config` and `pause`.

interface Roles {
  admin: PublicKey;
  settler: PublicKey;
  operator: PublicKey;
  treasury: PublicKey;
}

interface ConfigAccount extends Roles {
  usdcMint: PublicKey;
  maxEntryAmount: BN;
  maxPoolAmount: BN;
  maxOpenAmount: BN;
  openAmount: BN;
  maxRakeBps: number;
  paused: boolean;
  bump: number;
}

const [configKey, configBump] = PublicKey.findProgramAddressSync(
  [Buffer.from('config')],
  new PublicKey(PROGRAM_ID),
);
const CONFIG = address(configKey.toBase58());

// Anchor's own error code when an account belongs to another program.
const ANCHOR_ACCOUNT_OWNED_BY_WRONG_PROGRAM = 3007;

const launchLimits = {
  maxEntryAmount: 25n * USDC,
  maxPoolAmount: 5_000n * USDC,
  maxOpenAmount: 20_000n * USDC,
  maxRakeBps: 1_000,
};

const bn = (value: bigint) => new BN(value.toString());

type Limits = typeof launchLimits;

function limitsArg(limits: Limits) {
  return {
    maxEntryAmount: bn(limits.maxEntryAmount),
    maxPoolAmount: bn(limits.maxPoolAmount),
    maxOpenAmount: bn(limits.maxOpenAmount),
    maxRakeBps: limits.maxRakeBps,
  };
}

function expectCode(sent: Sent, name: string) {
  expect(sent.ok, sent.logs.join('\n')).toBe(false);
  expect(sent.code).toBe(errorCode(name));
}

function expectOk(sent: Sent) {
  expect(sent.ok, sent.logs.join('\n')).toBe(true);
}

describe('config', () => {
  let chain: Chain;
  let mint: Address;
  let admin: KeyPairSigner;
  let settler: KeyPairSigner;
  let operator: KeyPairSigner;
  let roles: Roles;

  beforeEach(async () => {
    chain = await Chain.start();
    mint = await chain.createMint(6);
    admin = await chain.signer();
    settler = await chain.signer();
    operator = await chain.signer();
    // The treasury is the admin's vault (stage 3 decision 4).
    roles = {
      admin: key(admin),
      settler: key(settler),
      operator: key(operator),
      treasury: key(admin),
    };
  });

  async function initialize(
    options: {
      by?: KeyPairSigner;
      roles?: Roles;
      limits?: Limits;
      mint?: Address;
      programData?: Address;
    } = {},
  ) {
    const by = options.by ?? chain.deployer;
    const ix = await methods('initializeConfig')(
      options.roles ?? roles,
      limitsArg(options.limits ?? launchLimits),
    )
      .accountsStrict({
        config: configKey,
        usdcMint: key(options.mint ?? mint),
        deployer: key(by),
        program: new PublicKey(PROGRAM_ID),
        programData: key(options.programData ?? (await chain.programDataAddress())),
        feeVault: key(feeVaultAddress(options.mint ?? mint)),
        tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
        systemProgram: PublicKey.default,
      })
      .instruction();
    return chain.send([ix], [by]);
  }

  async function update(changes: Record<string, unknown>, by: KeyPairSigner = admin) {
    const full = {
      settler: null,
      operator: null,
      treasury: null,
      maxEntryAmount: null,
      maxPoolAmount: null,
      maxOpenAmount: null,
      maxRakeBps: null,
      paused: null,
      ...changes,
    };
    const ix = await methods('updateConfig')(full)
      .accountsStrict({ config: configKey, admin: key(by) })
      .instruction();
    return chain.send([ix], [by]);
  }

  async function pause(by: KeyPairSigner = settler) {
    const ix = await methods('pause')()
      .accountsStrict({ config: configKey, settler: key(by) })
      .instruction();
    return chain.send([ix], [by]);
  }

  const config = () => chain.fetch<ConfigAccount>('config', CONFIG);

  describe('initialize_config', () => {
    it('records roles, the mint and the limits, unpaused, and says so in an event', async () => {
      const sent = await initialize();
      expectOk(sent);

      const state = config();
      expect(state).not.toBeNull();
      expect(state!.owner).toBe(PROGRAM_ID);
      expect(state!.size).toBe(8 + 5 * 32 + 4 * 8 + 2 + 1 + 1 + 64);
      expect(state!.admin.equals(roles.admin)).toBe(true);
      expect(state!.settler.equals(roles.settler)).toBe(true);
      expect(state!.operator.equals(roles.operator)).toBe(true);
      expect(state!.treasury.equals(roles.treasury)).toBe(true);
      expect(state!.usdcMint.toBase58()).toBe(mint);
      expect(state!.maxEntryAmount.toString()).toBe('25000000');
      expect(state!.maxPoolAmount.toString()).toBe('5000000000');
      expect(state!.maxOpenAmount.toString()).toBe('20000000000');
      expect(state!.openAmount.toString()).toBe('0');
      expect(state!.maxRakeBps).toBe(1_000);
      expect(state!.paused).toBe(false);
      expect(state!.bump).toBe(configBump);

      // The rake vault comes with the config, owned by the config PDA.
      const feeVault = chain.token(feeVaultAddress(mint));
      expect(feeVault.programAddress).toBe(TOKEN_PROGRAM_ADDRESS);
      expect(feeVault.owner).toBe(CONFIG);
      expect(feeVault.mint).toBe(mint);
      expect(feeVault.amount).toBe(0n);

      const [event] = events(sent);
      expect(event?.name).toBe('configInitialized');
      expect((event?.data['usdcMint'] as PublicKey).toBase58()).toBe(mint);
    });

    it('can be called only once', async () => {
      expectOk(await initialize());
      const second = await initialize({ roles: { ...roles, settler: key(operator) } });
      expect(second.ok).toBe(false);
      expect(config()!.settler.equals(roles.settler)).toBe(true);
    });

    it('refuses anyone but the upgrade authority', async () => {
      expectCode(await initialize({ by: admin }), 'NotUpgradeAuthority');
      expect(config()).toBeNull();
    });

    it('refuses everyone once the program is immutable', async () => {
      chain.setUpgradeAuthority(null);
      expectCode(await initialize(), 'NotUpgradeAuthority');
    });

    it('refuses program data of another program, even with the signer as its authority', async () => {
      // A copy of the real program data at another address: owned by the loader, same authority.
      const real = chain.svm.getAccount(await chain.programDataAddress());
      if (!real.exists) throw new Error('The program data account is missing');
      const forged = (await generateKeyPairSigner()).address;
      chain.svm.setAccount({ ...real, address: forged });

      // The program account names its own program data, so the forged copy is refused first.
      expectCode(await initialize({ programData: forged }), 'NotUpgradeAuthority');
      expect(config()).toBeNull();
    });

    it('refuses a mint without 6 decimals', async () => {
      expectCode(await initialize({ mint: await chain.createMint(9) }), 'MintDecimals');
    });

    it('refuses a Token-2022 mint', async () => {
      const sent = await initialize({ mint: await chain.createMint(6, TOKEN_2022) });
      expect(sent.ok).toBe(false);
      expect(sent.code).toBe(ANCHOR_ACCOUNT_OWNED_BY_WRONG_PROGRAM);
      expect(config()).toBeNull();
    });

    it('refuses a missing role and an operator that holds another role', async () => {
      expectCode(
        await initialize({ roles: { ...roles, settler: PublicKey.default } }),
        'MissingRole',
      );
      for (const other of [roles.admin, roles.settler, roles.treasury]) {
        expectCode(
          await initialize({ roles: { ...roles, operator: other } }),
          'OperatorSharesRole',
        );
      }
    });

    it('refuses limits out of order and rake above 100%', async () => {
      expectCode(
        await initialize({ limits: { ...launchLimits, maxEntryAmount: 0n } }),
        'InvalidLimits',
      );
      expectCode(
        await initialize({ limits: { ...launchLimits, maxPoolAmount: 30_000n * USDC } }),
        'InvalidLimits',
      );
      expectCode(
        await initialize({ limits: { ...launchLimits, maxRakeBps: 10_001 } }),
        'InvalidRake',
      );
    });
  });

  describe('update_config', () => {
    beforeEach(async () => {
      expectOk(await initialize());
    });

    it('lets the admin change roles and limits', async () => {
      const newSettler = await chain.signer();
      const sent = await update({ settler: key(newSettler), maxPoolAmount: bn(2_500n * USDC) });
      expectOk(sent);

      const state = config()!;
      expect(state.settler.equals(key(newSettler))).toBe(true);
      expect(state.maxPoolAmount.toString()).toBe('2500000000');
      expect(state.maxEntryAmount.toString()).toBe('25000000');
      expect(state.operator.equals(roles.operator)).toBe(true);

      const [event] = events(sent);
      expect(event?.name).toBe('configUpdated');
      expect((event?.data['settler'] as PublicKey).equals(key(newSettler))).toBe(true);
    });

    it('refuses everyone but the admin', async () => {
      for (const by of [settler, operator, chain.deployer]) {
        expectCode(await update({ maxRakeBps: 500 }, by), 'NotAdmin');
      }
      expect(config()!.maxRakeBps).toBe(1_000);
    });

    it('refuses an update that changes nothing', async () => {
      expectCode(await update({}), 'EmptyConfigUpdate');
    });

    it('checks the config after the update as a whole', async () => {
      expectCode(await update({ operator: roles.admin }), 'OperatorSharesRole');
      expectCode(await update({ maxEntryAmount: bn(6_000n * USDC) }), 'InvalidLimits');
      expectCode(await update({ maxRakeBps: 10_001 }), 'InvalidRake');
    });

    it('cannot change the admin or the mint', () => {
      const update = idl.types?.find((type) => type.name === 'ConfigUpdate');
      const fields =
        update && update.type.kind === 'struct'
          ? (update.type.fields ?? []).map((field) =>
              typeof field === 'object' && 'name' in field ? field.name : '',
            )
          : [];
      expect(fields).toEqual([
        'settler',
        'operator',
        'treasury',
        'max_entry_amount',
        'max_pool_amount',
        'max_open_amount',
        'max_rake_bps',
        'max_creator_share_bps',
        'paused',
      ]);
    });
  });

  describe('pause', () => {
    beforeEach(async () => {
      expectOk(await initialize());
    });

    it('lets the settler pause at once and records when', async () => {
      chain.setTime(1_765_000_000n);
      const sent = await pause();
      expectOk(sent);
      expect(config()!.paused).toBe(true);

      const [event] = events(sent);
      expect(event?.name).toBe('paused');
      expect((event?.data['unixTimestamp'] as BN).toString()).toBe('1765000000');
    });

    it('does not fail when the program is already paused', async () => {
      expectOk(await pause());
      expectOk(await pause());
      expect(config()!.paused).toBe(true);
    });

    it('refuses everyone but the settler', async () => {
      for (const by of [admin, operator, chain.deployer]) {
        expectCode(await pause(by), 'NotSettler');
      }
      expect(config()!.paused).toBe(false);
    });

    it('is lifted only by the admin', async () => {
      expectOk(await pause());
      expectCode(await update({ paused: false }, settler), 'NotAdmin');
      expect(config()!.paused).toBe(true);
      expectOk(await update({ paused: false }));
      expect(config()!.paused).toBe(false);
    });
  });
});
