# iris-mobile

The Iris app for the Solana Seeker: Expo SDK 58 and React Native 0.88, built and tested for Android.
It talks to [`iris-desk`](../iris-desk/README.md).

## The demo

A fresh install opens into a labelled demo that needs no wallet, funds or network:

- **Position:** pick a price move on the synthetic position.
- **Context:** apply a past daily SOL move and see the next scheduled event.
- **Sources:** see where each number came from and what is unknown.

The demo's position, history and calendar are synthetic and labelled so. The full list of limits is
in [docs/LIMITATIONS.md](../docs/LIMITATIONS.md).

## Tests

Install `iris-desk` **first**. Several contract tests here import `iris-desk` source, which needs that
package's dependencies.

```sh
(cd ../iris-desk && npm ci)
npm ci
npm test
npm run typecheck
```

## Android build

Install JDK 17 and the Android SDK, then:

```sh
npx expo prebuild --platform android --no-install
cd android
./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a,x86_64
```

`android/` is generated: never hand-edit it or commit it. Signing credentials belong to the owner and
are not part of this repository. Never ship a private key, and do not treat a prototype signing key
as a store key.
