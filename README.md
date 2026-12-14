# Dera Nepal

Dera Nepal is a rental marketplace for people looking for rooms, flatmates, flats, houses and commercial spaces in Nepal. Members can create an account, publish a rental listing, receive enquiries, submit rental requests and keep the conversation and handover checklist in one place.

## What is included

- Email and password account creation and sign-in.
- Nepali mobile number required at registration and checked against a 10-digit mobile format.
- Marketplace search by keyword, city, property type and monthly budget.
- Listing creation, editing, availability changes and removal.
- Rental enquiries with applicant details, host questions, messages and handover checklist.
- Member workspace for personal listings and incoming enquiries.
- Administrator workspace for all listings, requests and members.
- Member access controls, role management, account removal and full database backup/restore.
- Responsive web interface suitable for desktop and mobile screens.
- Capacitor configuration and the existing GitHub Actions workflow for mobile builds.

## Firebase Realtime Database

The app uses the Firebase Realtime Database REST API and stores its records under one root:

```text
/dera-nepal
```

The app uses these child paths:

| Path | Purpose |
| --- | --- |
| `/dera-nepal/users` | Member profile and role records |
| `/dera-nepal/credentials` | Salted PBKDF2 password verifiers; never stores a plaintext password |
| `/dera-nepal/userIndex` | Email-to-user-ID lookup records |
| `/dera-nepal/listings` | Rental spaces and listing details |
| `/dera-nepal/requests` | Rental enquiries, applications, messages and checklists |
| `/dera-nepal/meta` | Small application settings, including the configured administrator account ID |

The Firebase project configuration is in `www/app.js`. The database URL currently points to the project that was already configured in the uploaded project.

## Administrator account

The configured administrator email is:

```text
koirala57111@gmail.com
```

Create the first account using this exact email address. The app assigns the `admin` role to that email and reveals the Admin section after sign-in. The Admin workspace includes controls for all listings, rental requests and member profiles, plus database backup and restore.

**Important:** this project follows the requested no-Firebase-Authentication approach. An email address entered during registration is not verified. Anyone who registers the configured administrator email before the intended owner could claim that account. Register the administrator account in a private/staged deployment before making the site public.

## Deployment

1. Confirm the Firebase Realtime Database URL and project configuration in `www/app.js`.
2. Deploy the contents of the `www` directory to your static web host, or use the repository's existing Capacitor/GitHub Actions workflow for mobile builds.
3. Open the deployed site over HTTPS. Web Crypto password hashing requires a secure context; `localhost` is also treated as secure for local development.
4. Create the administrator account using `koirala57111@gmail.com` before inviting other members.
5. Sign in, open the Admin section and confirm the database summary and marketplace controls are available.

No Firebase Authentication SDK or Firebase Storage is used by this build. Listing details, member profile data, password verifiers, rental requests and application settings are all written within `/dera-nepal` in Realtime Database.

## Security limitation — read before public launch

This is a browser-only account system, not a replacement for server-side authentication. PBKDF2 password verifiers are stored instead of plaintext passwords, but **without Firebase Authentication or a trusted backend, Realtime Database Security Rules cannot securely identify the signed-in member or enforce the app's role checks**. The role and ownership checks in the interface can be bypassed by someone who directly calls the Realtime Database REST API if the database rules permit unauthenticated reads/writes. Email ownership is also not verified.

Consequently, this build is suitable for a controlled demonstration or private pilot only until database access is protected by a trusted authentication/backend layer. Do not store identity documents, payment details or other highly sensitive tenant information in this version. Do not make the database publicly readable/writable for production use. A secure public launch requires Firebase Authentication (or a trusted server that authenticates every request and applies authorization before accessing RTDB).

## Local preview

The app is static. Serve the `www` directory over localhost rather than opening `index.html` directly, so browser security APIs and relative paths behave as expected.

For example, with Python installed:

```bash
cd www
python -m http.server 8080
```

Then open `http://localhost:8080`.

## Mobile builds

The repository retains the Capacitor configuration and `.github/workflows/build-mobile.yml`. The GitHub Actions workflow builds an Android debug APK and an unsigned iOS archive when run in GitHub Actions. An unsigned iOS archive is not ready for App Store distribution; iOS signing and provisioning are separate release steps.
