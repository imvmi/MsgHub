import type { D1Migration } from 'cloudflare:test';
declare global {
  namespace Cloudflare {
    interface Env {
      ADMIN_PASSWORD: string;
      ADMIN_TOTP_SECRET: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
