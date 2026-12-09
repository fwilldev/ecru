# How do I add a provider or API key, and where are keys stored?

Open Settings › Providers. Each provider card has a key field; paste the key and press Save. Providers you have no account with show a sign-up link. Text models for the prompt AI have their own keys under Text providers on the same page.

Keys never reach the window or the router's config files. The Rust core keeps them in the operating system's keychain, or in a private file (readable only by you) when no keychain is available, and hands them to the router as environment variables.
