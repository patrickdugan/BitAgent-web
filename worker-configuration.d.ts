interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    ASSETS: Fetcher;
  }
}
