import baseConfig, { posAsyncSafetyConfig } from '../../../eslint.config.mjs';

export default [...baseConfig, ...posAsyncSafetyConfig(import.meta.dirname)];
