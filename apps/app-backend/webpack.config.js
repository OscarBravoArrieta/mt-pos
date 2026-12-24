const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { join } = require('path');

module.exports = {
  output: {
    path: join(__dirname, '../../dist/apps/app-backend'),
    clean: true,
    ...(process.env.NODE_ENV !== 'production' && {
      devtoolModuleFilenameTemplate: '[absolute-resource-path]',
    }),
  },
  plugins: [
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/main.ts',
      // Jobs del plano de control: migraciones por oleadas y alta de tenants
      // (libs/backend/tenancy, docs/arquitectura.md §5).
      additionalEntryPoints: [
        { entryName: 'migrate-tenants', entryPath: './src/migrate-tenants.ts' },
        {
          entryName: 'provision-tenant',
          entryPath: './src/provision-tenant.ts',
        },
        // Código de emparejamiento de una caja (autenticación del dispositivo).
        { entryName: 'pair-device', entryPath: './src/pair-device.ts' },
        // Invitación de una persona a app-admin (enlace de activación).
        { entryName: 'invite-user', entryPath: './src/invite-user.ts' },
        { entryName: 'set-pin', entryPath: './src/set-pin.ts' },
        // Revocar una caja y suspender o reactivar un comercio.
        { entryName: 'revoke-device', entryPath: './src/revoke-device.ts' },
        {
          entryName: 'set-tenant-status',
          entryPath: './src/set-tenant-status.ts',
        },
        // Desbloquear una caja marcada como base vieja (soporte).
        {
          entryName: 'clear-stale-base',
          entryPath: './src/clear-stale-base.ts',
        },
        // Conciliar StockBalance con la suma de movimientos.
        {
          entryName: 'reconcile-stock',
          entryPath: './src/reconcile-stock.ts',
        },
        // Compactar la bitácora de syncPull.
        {
          entryName: 'compact-change-log',
          entryPath: './src/compact-change-log.ts',
        },
      ],
      tsConfig: './tsconfig.app.json',
      assets: ['./src/assets'],
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: true,
      sourceMap: true,
    }),
  ],
};
