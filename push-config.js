// Push notification settings.
// PUSH_URL: the address of the push server (the Cloudflare Worker in worker/).
// While it is empty, the Notify switch is off and disabled.
export const PUSH_URL = "https://pomodoro-push.nrb-digital-tools.workers.dev";
// The public VAPID key. It must match VAPID_PUBLIC_KEY in worker/wrangler.toml.
// (Public: safe to share. The private key is only a GitHub and Cloudflare secret.)
export const VAPID_PUBLIC_KEY = "BCURLpZ_uAiivKzXU8-VDtWJaXbFNXi0xAVDIh8YBUhcbAKRbBuWYa1VD-V8Akbz8tLmDXdY9JtmrimR1CQ5uQ4";
