# SPEED ARROW RIDER Android
Native Kotlin application for the existing rider accounts.
Firebase project: jazbelx-speed-arrow. Package: com.jazbelx.speedarrow.rider.
Supabase project: vznwhugakgeqxruhjldn.
Open this directory in Android Studio with JDK 17 and Android SDK 36.
The app uses the existing Supabase login, assignment Edge Functions, FCM token endpoint and rider-location endpoint. Enter only the public anon key. Never embed service_role or Firebase service-account private keys.
Rider availability is server validated. Location foreground service sends updates while connected; force-stop, revoked permissions, or OS restrictions can stop tracking.
This is an initial client requiring a real Android build and end-to-end test before rollout. No GitHub Actions workflow is included.
