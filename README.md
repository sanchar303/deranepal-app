# Dera Nepal

**A mobile-first rental marketplace for Nepal.** Dera Nepal is packaged as Android and iOS applications using Capacitor 9. The application interface is bundled locally into each app; this repository does not deploy a public website.

## Product experience

- Custom email/password accounts with Nepali mobile-number validation.
- Administrator account bootstrap for `koirala57111@gmail.com`.
- Rental listings for rooms, flatmates, flats, houses and commercial spaces.
- Nepal-wide city/district discovery, budget and category filters, and GPS-based nearby search.
- ImgBB-powered property galleries and profile photographs with image optimisation, progress feedback and cover selection.
- Saved properties, share links, map links and listing reports.
- Rental applications and direct property questions to hosts.
- Member/landlord profiles and live conversations.
- Owner controls for edit, available/rented status and removal; administrator management controls.
- In-app notifications and optional native Firebase Cloud Messaging delivery.
- Native camera/photo selection, geolocation, share sheet, haptics, keyboard handling, safe areas and Android back navigation.

## Latest release: v1.2.8

This maintenance release makes dynamic listing actions reliable and fixes the mobile listing form keyboard behaviour:

- Replaced the old bubble-phase delegated action route with a single capture-phase dispatcher that snapshots data before disabling or rerendering controls.
- Uses global action locks to prevent repeated taps while an action is running.
- Uses an in-app confirmation sheet for property removal instead of relying on native browser confirm dialogs.
- Keeps the listing editor at a stable sheet height when the mobile keyboard opens, and scrolls only the form content rather than the whole WebView.
- Keeps dynamic action buttons explicitly `type=button` so they never accidentally submit a surrounding form.
- Displays a clear error when a listing cannot be found or the database denies an action.



- Fixed the My Spaces empty-state action and guarded it against duplicate form opening.
- Improved ownership matching for legacy listing records, including older UID, account, email and landlord/creator aliases. Phone matching is accepted only when the full registered name also matches.
- Ensured existing listings can be edited, marked rented/available and removed by their owner or the administrator. Other users cannot manage another member's listing through the UI.
- Added direct host conversations, listing details, save, share, report, contact and map actions for other members' properties.
- Kept admin edits of older records from replacing the original host's public identity with the administrator's details.
- Ensured selected cover photographs are actually saved as the first gallery image.
- Batched realtime UI refreshes to animation frames and avoided redundant polling while RTDB event streams are available.
- Added regression tests for the empty-state action, ownership matching, admin edits, cover selection, property actions and live update batching.

## Mobile builds

The project uses Capacitor 9. The app identifier and iOS bundle identifier are `np.com.deranepal.app`. GitHub Actions generates Android and iOS native projects from the source and applies the scripts in `native-scripts/` every time.

Pushes to `main`/`master` and manual workflow dispatch produce:

- Android debug APK artifact: `DeraNepal-Android-v1.2.8-debug`.
- Unsigned iOS `.app` archive artifact: `DeraNepal-iOS-v1.2.8-unsigned-app`. This is for build validation, not an installable signed IPA or App Store release.

The Android workflow uses Gradle dependency caching and retries Maven Central HTTP 429 rate-limit failures. The iOS workflow generates a Swift Package Manager project and uses the Capacitor 9-compatible Xcode toolchain.

### Local development

Use Node.js 24 or newer as declared in `package.json`.

```bash
npm install
npm test
npm run build
npx cap add android
npx cap sync android
# On macOS, for iOS:
npx cap add ios --packagemanager SPM
npx cap sync ios
```

## Firebase and data storage

The existing Firebase project is `cloud-db-studio`. All marketplace records are rooted at `/dera-nepal` in Firebase Realtime Database.

Core data branches include:

```text
/dera-nepal
  users/
  credentials/
  userIndex/
  listings/
  requests/
  messages/
  favorites/
  notifications/
  deviceTokens/
  pushDeliveryStatus/
  imageDeleteLinks/
  reports/
  meta/
```

The app retains the requested custom email/password login. Passwords are processed with PBKDF2, not stored as plaintext. The client-side session is not Firebase Authentication, however, and the current role/ownership checks in JavaScript are not a security boundary. A public launch requires a trusted server-side authentication/authorization layer and restrictive RTDB rules. Without this, a technically capable user may bypass client-side controls through direct database requests.

## Real Android/iOS push notifications

The FCM sender is implemented in `functions/index.js`. It watches newly created records at `/dera-nepal/notifications/{userId}/{notificationId}`, looks up device tokens under `/dera-nepal/deviceTokens/{userId}`, and stores delivery results under `/dera-nepal/pushDeliveryStatus/`.

For native token registration, the repository can consume these optional Firebase client configuration files:

- Android: `native-config/android/google-services.json`
- iOS: `native-config/ios/GoogleService-Info.plist`

They must come from Firebase Console registrations for the exact identifier `np.com.deranepal.app`. The build copies them automatically when present; no GitHub Secrets are required. Without them, the native apps still build, but FCM token registration is disabled for that platform. Production iOS push additionally requires an Apple Developer account, Push Notifications entitlement, APNs key configured in Firebase and a signed app with a matching provisioning profile.

Deploy the trusted sender from the repository root after selecting/authorising the Firebase project:

```bash
npm run deploy:push
```

Firebase Cloud Functions deployment requires the Blaze plan. Firebase Cloud Messaging itself has no-cost usage, but Cloud Functions and related Google Cloud resources may incur charges. Set a budget alert before enabling billing.

## Image management

Property and profile images are uploaded to ImgBB. Public image URLs and dimensions are kept with the listing/profile data; ImgBB deletion links are kept separately under `/dera-nepal/imageDeleteLinks/`. Uploads display progress and prevent repeated submissions while an action is processing.

ImgBB's documented API returns a per-image deletion URL; it does not provide a documented image-library listing/edit endpoint. Removing a photo from a Dera Nepal listing does not itself guarantee remote deletion at ImgBB. The app offers the returned deletion link where available.

**API key note:** an ImgBB API key bundled into a mobile app can be extracted. Treat it as public, monitor usage and rotate it if abused. Never bundle Firebase service-account credentials, APNs signing keys or other server secrets in the app.

## Repository layout

```text
www/                    Locally bundled application UI and logic
native-scripts/         Repeatable Android/iOS native configuration
native-config/          Optional Firebase client configuration files
functions/              Trusted FCM notification sender
.github/workflows/      Android and iOS build automation
tests/                  Listing and interaction regression tests
```

## Verification notes

The repository includes Node's built-in test suite:

```bash
npm test
```

The tests cover important source-level interaction and ownership cases. They do not replace a real Firebase rules test, a cloud CI build, or physical-device tests on Android and iOS.


## v1.2.8 interaction and keyboard repair

- Routes `data-action` taps through a document-level capture handler that supports composed event paths and reports failures visibly.
- Prevents duplicate taps while an action is processing.
- Opens existing listing editors immediately; optional private ImgBB deletion metadata loads in the background.
- Sizes the listing sheet from a saved keyboard-free viewport and subtracts the native keyboard height exactly once for Capacitor body-resize mode.
- Keeps only the form content scrollable while the sheet header stays in place.


Additional v1.2.8 compatibility: listing photo and screening-question fields now accept both arrays and older keyed-object/string formats, so a legacy listing cannot break the details or edit screens when those optional fields use an older shape.
