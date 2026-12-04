# macOS signing and notarization: one-time setup

`scripts/release-dev` signs, notarizes and staples macOS builds as soon as `~/.ecru-secrets/signing.env` exists. Until then it builds **unsigned** (ad-hoc signed), warns loudly and marks the build "unsigned" on the index page. Nothing here goes into the repo.

## 1. Developer ID Application certificate

Needs the Account Holder role in the Apple Developer Program.

Either create it on the Mac mini (Xcode › Settings › Accounts › your team › Manage Certificates › `+` › **Developer ID Application**), or import an existing one exported as `.p12`:

```sh
security import ~/Downloads/developer-id.p12 -k ~/Library/Keychains/login.keychain-db -T /usr/bin/codesign
# Lets codesign use the key without a GUI prompt (needed when building over SSH):
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "<login password>" ~/Library/Keychains/login.keychain-db
rm ~/Downloads/developer-id.p12
```

Check it is there:

```sh
security find-identity -v -p codesigning
# 1) ABCDEF… "Developer ID Application: <Name> (<TEAMID>)"
```

When building over SSH the login keychain may be locked: `security unlock-keychain ~/Library/Keychains/login.keychain-db` first.

## 2. App Store Connect API key (notarization)

1. App Store Connect › Users and Access › Integrations › App Store Connect API › Team Keys › `+`, role **Developer**.
2. Download `AuthKey_<KEYID>.p8` (only possible once) and note the **Key ID** and the **Issuer ID** shown above the key list.
3. Move it out of Downloads:

```sh
mv ~/Downloads/AuthKey_<KEYID>.p8 ~/.ecru-secrets/
chmod 600 ~/.ecru-secrets/AuthKey_<KEYID>.p8
```

## 3. `~/.ecru-secrets/signing.env`

```sh
cat > ~/.ecru-secrets/signing.env <<'EOF'
APPLE_SIGNING_IDENTITY="Developer ID Application: <Name> (<TEAMID>)"
APPLE_API_KEY=<KEYID>
APPLE_API_KEY_PATH=/Users/<you>/.ecru-secrets/AuthKey_<KEYID>.p8
APPLE_API_ISSUER=<issuer uuid>
EOF
chmod 600 ~/.ecru-secrets/signing.env
```

All four values are required; `release-dev` refuses to run with a partial file.

## 4. Verify

```sh
source ~/.ecru-secrets/signing.env
xcrun notarytool history --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER"
```

An empty history (no error) means the key works. The next `scripts/release-dev` run then:

- lets `tauri build` sign the app (hardened runtime, sidecar included) and notarize and staple it,
- builds the DMG with `hdiutil`, signs it, notarizes it with `notarytool --wait` and staples it,
- runs `xcrun stapler validate` on the DMG and on the app inside the update archive, plus `spctl --assess`,
- and only publishes if all of that passed.

## Windows

No code signing during the test phase (SmartScreen: "More info" › "Run anyway"). A certificate is needed for the public release (Phase 11).
