# ChatGPT (subscription)

Package: `providers/chatgpt/` (`provider.yaml` with `auth.type: oauth`, `llm.yaml` with `api: openai-responses`). Text only, for the prompt AI: OpenAI's plan route rejects the image-generation tool. Source: "Sign in with ChatGPT" for open-source apps, https://developers.openai.com/siwc/token-sharing-open-source (read 2026-12-08). Not yet run against the real service (needs a browser login): the package is marked `untested`.

## Flow (all in `src-tauri/src/oauth.rs`)

```
Settings / onboarding: "Continue with ChatGPT"
  → core: discovery (auth.openai.com/.well-known/openid-configuration), loopback listener on 127.0.0.1:<random>,
    state + nonce + PKCE (S256), persisted ext_agent_host_id (urn:uuid, settings key oauth.hostId)
  → system browser: /api/accounts/authorize  (client_id=dynamic_agent_client + agent_name_hint on the first
    sign-in; the issued client_id + id_token_hint + login_hint afterwards)
  → redirect to http://127.0.0.1:<port>/auth/callback  → state check, issued client_id kept
  → POST /api/accounts/oauth/token (code + verifier + resource) → tokens
  → ID token: RS256 against the JWKS, iss, aud (+azp), exp, iat, nonce, sub; scope chatgpt.tokens.use.direct checked
  → record {client_id, subject, email, tokens} in the key store (keychain), entry `oauth.chatgpt`
Request: POST api.openai.com/v1/responses (Bearer, store:false, stream:true, instructions + input[])
  → token refreshed 2 min before expiry and once on a 401 (serialized, the rotating refresh token replaced)
Sign out: revocation_endpoint (retried), tokens cleared, client_id and host id kept
```

## Rules the code follows

- `store: false`, `stream: true`, `instructions` instead of system messages, no `temperature`, `max_output_tokens`, `metadata`, `user`, `previous_response_id`. Images go as `input_image` data URLs (vision for Describe); no tools are sent.
- Success only after `response.completed`; `response.failed` / `incomplete` / a cut stream are errors. Plan error codes (`subscription_sharing_*`) get recovery text; usage limits point to Manage usage.
- Models: `GET /v1/models` with the sign-in token, `models[]` with `visibility: list`, `slug` + `display_name`.
- Tokens only in the key store under a private name (not listed in Settings, not passed to the router, not settable from the frontend); every issued token is registered for log redaction.
- Declined consent, a missing `chatgpt.tokens.use.direct`, a different account on re-sign-in, a callback for another registration, and a dead refresh token (`invalid_grant` and the other terminal codes) each have a message and keep or clear the right state.

## UI

Settings › Prompt AI › Use your subscription and the onboarding prompt-AI step show "Use your ChatGPT plan", the **Continue with ChatGPT** button, the signed-in account, "Using ChatGPT plan" with a **Manage usage** link (`https://chatgpt.com/settings/usage`), and Sign out. No OpenAI logo is shipped.
