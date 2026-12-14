# Optional native Firebase client files

The mobile build works without these files, but real FCM device-token registration requires the matching platform configuration file from the existing Firebase project `cloud-db-studio`.

- Android: `native-config/android/google-services.json`
- iOS: `native-config/ios/GoogleService-Info.plist`

Register both native apps in Firebase with the exact identifier `np.com.deranepal.app`, download each platform's own configuration file, and place it at the corresponding path above. These are client configuration files, not service-account credentials. The GitHub Actions workflow copies them automatically; **no GitHub Secrets are used**.

For real iOS push delivery, a paid Apple Developer account, APNs authentication key uploaded to the Firebase iOS app, Push Notifications capability, and an Apple-signed build/provisioning profile are required.

The trusted sender lives in `functions/` and is deployed once with `npm run deploy:push`. Cloud Functions deployment requires the Firebase Blaze plan. Never put Firebase Admin service-account credentials, APNs private keys, signing certificates or provisioning profiles in this directory or in the app.
