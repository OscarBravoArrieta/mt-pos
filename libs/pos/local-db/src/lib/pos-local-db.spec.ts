import { posLocalDb } from './pos-local-db';

describe('posLocalDb', () => {
  it('should work', () => {
    expect(posLocalDb()).toEqual('pos-local-db');
  });
});
