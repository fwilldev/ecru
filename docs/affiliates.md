# Partner links

Some sign-up links in Ecru are partner links: if you create an account through one, the provider may pay
Ecru's maintainer a commission or credits. It costs you nothing extra and helps pay for development.

## Where they appear

- In the app: in the provider settings, the text provider settings and the first-run onboarding. Never next
  to generated images or videos. A note at the bottom of Settings › About discloses them.
- In the project's README, marked with an asterisk.

Current partners: CometAPI, NanoGPT, Novita AI, RunPod and WaveSpeedAI.

## What they do and don't influence

- Providers with a partner link carry the **Recommended** badge and come first in the provider lists.
- Prices, the order of models and the "cheapest" marker never depend on them.
- Ecru does no tracking of its own. The provider's link opens in your browser, and that is all.
- You can always sign up on a provider's own site instead; Ecru works the same with any key.

## For developers and forks

- The ids live only in `config/affiliates.yaml` (and in the README's links) and are filled into
  `{{affiliate_id}}` of a package's `signup.url` when the package sets `affiliate: true`. Without an id,
  the plain sign-up link is used: the `ref` parameter and the partner link's `utm_*` tags are dropped.
- Forks replace the ids with their own or delete them.
- `recommend_in: [media]` or `[text]` next to an id limits where the Recommended badge shows (default:
  both). The link itself is unaffected.
