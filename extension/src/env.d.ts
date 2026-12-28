// Ambient typing augmentation for esbuild compile-time define (`process.env.DEV_HOT_RELOAD`).
export {};
declare global {
  namespace NodeJS {
    interface ProcessEnv {
      DEV_HOT_RELOAD?: string;
    }
  }
}
