import { describe, expect, it } from 'vitest';
import { migrationTarget } from '../../scripts/migration-target.mjs';

const env = {
  DATABASE_URL: 'postgres://live',
  DATABASE_URL_TESTNET: '',
  DATABASE_URL_MAINNET: 'postgres://mainnet',
  DATABASE_URL_ACCOUNTS: 'postgres://accounts',
};

describe('migrationTarget', () => {
  it('defaults to testnet, which is the live database (decision 7)', () => {
    expect(migrationTarget([], env)).toEqual({ label: 'testnet', envName: 'DATABASE_URL', url: 'postgres://live' });
  });

  it('prefers DATABASE_URL_TESTNET for testnet when set', () => {
    expect(migrationTarget(['--network', 'testnet'], { ...env, DATABASE_URL_TESTNET: 'postgres://t' })).toEqual({
      label: 'testnet',
      envName: 'DATABASE_URL_TESTNET',
      url: 'postgres://t',
    });
  });

  it('reads only DATABASE_URL_MAINNET for mainnet', () => {
    expect(migrationTarget(['--network', 'mainnet'], env)).toEqual({
      label: 'mainnet',
      envName: 'DATABASE_URL_MAINNET',
      url: 'postgres://mainnet',
    });
    expect(() => migrationTarget(['--network', 'mainnet'], { DATABASE_URL: 'postgres://live' })).toThrow(
      'DATABASE_URL_MAINNET is not set',
    );
  });

  it('reads only DATABASE_URL_ACCOUNTS for --accounts', () => {
    expect(migrationTarget(['--accounts'], env)).toEqual({
      label: 'accounts',
      envName: 'DATABASE_URL_ACCOUNTS',
      url: 'postgres://accounts',
    });
    expect(() => migrationTarget(['--accounts'], { DATABASE_URL: 'postgres://live' })).toThrow(
      'DATABASE_URL_ACCOUNTS is not set',
    );
  });

  it('refuses an unknown network or two targets at once', () => {
    expect(() => migrationTarget(['--network', 'devnet'], env)).toThrow('--network must be testnet or mainnet');
    expect(() => migrationTarget(['--network'], env)).toThrow('--network must be testnet or mainnet');
    expect(() => migrationTarget(['--network', 'mainnet', '--accounts'], env)).toThrow('choose one target');
  });
});
