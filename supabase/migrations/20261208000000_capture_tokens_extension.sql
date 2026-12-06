-- Capture tokens can also be for relay's browser extension (apps/extension), whose
-- origin is chrome-extension://<id>. See packages/server/src/capture-tokens.js.
alter table public.capture_tokens drop constraint capture_tokens_origin_check;
alter table public.capture_tokens add constraint capture_tokens_origin_check
  check (origin ~ '^https?://[^/]+$' or origin ~ '^chrome-extension://[a-p]{32}$');
