interface ImportMetaEnv {
  readonly MODE: string;
  readonly BASE_URL: string;
  readonly VITE_FIREBASE_API_KEY?: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN?: string;
  readonly VITE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_FIREBASE_STORAGE_BUCKET?: string;
  readonly VITE_FIREBASE_APP_ID?: string;
  /** Owner's Hermes server on the tailnet, e.g. https://host.tailnet.ts.net. Fixed at build time. */
  readonly VITE_HERMES_CHAT_ORIGIN?: string;
}
interface ImportMeta { readonly env: ImportMetaEnv; }
