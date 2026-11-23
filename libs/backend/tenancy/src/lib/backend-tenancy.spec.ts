import { backendTenancy } from './backend-tenancy';

describe('backendTenancy', () => {
  it('should work', () => {
    expect(backendTenancy()).toEqual('backend-tenancy');
  });
});
