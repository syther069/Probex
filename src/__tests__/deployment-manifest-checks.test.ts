import { describe, expect, it } from 'vitest';
import { manifestDifferences, roleHolderProblems } from '@/lib/deployment-manifest';

describe('manifestDifferences (register only the committed, reviewed manifest)', () => {
  const committed = { chainId: 5042, roles: { protocolAdmin: '0xAA' }, limits: { a: '1' } };

  it('finds nothing when only key order or address case differ', () => {
    expect(manifestDifferences(committed, { limits: { a: '1' }, roles: { protocolAdmin: '0xaa' }, chainId: 5042 })).toEqual([]);
  });

  it('names every path whose value changed, was added or was removed', () => {
    const fresh = { chainId: 5042, roles: { protocolAdmin: '0xBB', treasury: '0xCC' }, limits: {} };
    expect(manifestDifferences(committed, fresh).sort()).toEqual(['limits.a', 'roles.protocolAdmin', 'roles.treasury']);
  });
});

describe('roleHolderProblems (who must and must not hold each role)', () => {
  it('passes when expected holders hold their roles and no forbidden wallet holds any', () => {
    expect(roleHolderProblems([
      { role: 'DEFAULT_ADMIN_ROLE', account: '0xadmin', label: 'admin', mustHold: true, holds: true },
      { role: 'DEFAULT_ADMIN_ROLE', account: '0xdeployer', label: 'deployer', mustHold: false, holds: false },
    ])).toEqual([]);
  });

  it('reports a missing expected holder and every forbidden holder', () => {
    expect(roleHolderProblems([
      { role: 'PAUSER_ROLE', account: '0xadmin', label: 'admin', mustHold: true, holds: false },
      { role: 'DEFAULT_ADMIN_ROLE', account: '0x93c5', label: 'compromised wallet', mustHold: false, holds: true },
      { role: 'MARKET_CREATOR_ROLE', account: '0xdeployer', label: 'deployer', mustHold: false, holds: true },
    ])).toEqual([
      'admin 0xadmin does not hold PAUSER_ROLE',
      'compromised wallet 0x93c5 still holds DEFAULT_ADMIN_ROLE',
      'deployer 0xdeployer still holds MARKET_CREATOR_ROLE',
    ]);
  });
});
