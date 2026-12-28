# Mac update channels

The public repository has three branches. The beta branch holds development source, main holds stable source, and updates holds two signed release descriptions and the current beta ZIP. The Stable description points to a versioned GitHub Release. Each Mac chooses its own channel and keeps its own local signing identity.

## Publishing a build

1. Increase CFBundleVersion in assets/native-info.plist above the highest published build on **either** channel. Set CFBundleShortVersionString to the three-part release version. A beta gets the suffix -beta.BUILD.
2. Build from the reviewed source with Node.js 24 and the tools listed in the README. Run the tests and stage the exact ZIP privately on Apple silicon. Check the synthetic interface, audio and update handoff. Keep the same ZIP through publication.
3. For Stable, first upload that ZIP as tess-voice-Mac.zip under the matching vVERSION GitHub Release. The publisher verifies the downloaded asset. For Beta the publisher puts the ZIP into the updates branch. Only a signed publish advances a channel. Pushing source alone cannot install code on a Mac.
4. Use the publishing machine with the private Ed25519 key at ~/.local/share/tess-voice-publisher/update-signing.pem. Keep it outside the repository. The public verification key is pinned in scripts/mac-update.mjs. A replacement key requires a trusted transition for existing installations.

For example, to publish a beta from a clone where origin is the public repository, run the following commands. Use stable in both commands for a Stable build.

```sh
npm run check
npm test
node --test scripts/mac-update.test.mjs scripts/mac-handoff.test.mjs scripts/footprint.test.mjs
TESS_CHANNEL=beta npm run dist:mac-trial
# After testing the exact ZIP on a Mac
node scripts/publish-mac-update.mjs beta release/tess-voice-Mac.zip origin --dry-run
node scripts/publish-mac-update.mjs beta release/tess-voice-Mac.zip origin --publish
```

The publisher uses a temporary Git index and a fast-forward push. It preserves the other channel. If publication races another update, fetch the new feed and recheck the build number.

## Installation behavior

Each check verifies the signed message, channel, version, build number and size. Preparation checks the same release again and verifies the exact ZIP length and SHA-256 before extraction. No signing secret ships with the app.

A quick update needs a ZIP of at most 3 MiB and the same component fingerprint. This permits recompiling the local native interface while reusing installed engines. A changed service, engine, dependency or model configuration requires a full local build and confirmation. A failed automatic attempt won't loop on the next launch.

The installer stages a separate bundle, checks the Mac's existing signing identity in both directions and runs isolated tests. The handoff waits for the old host to exit, checks that the installed bundle is unchanged, and keeps a rollback copy until the replacement verifies and the launch request succeeds. Local signing still requires the original login Keychain and Apple Command Line Tools.
