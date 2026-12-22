import baseConfig, {
  agnosticPlatformConfig,
  posAsyncSafetyConfig,
} from '../../../eslint.config.mjs';

export default [
  ...baseConfig,
  ...agnosticPlatformConfig,
  ...posAsyncSafetyConfig(import.meta.dirname),
];
