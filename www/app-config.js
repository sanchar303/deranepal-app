// ImgBB's upload API key is a client-side key and is visible in the distributed app.
// Do not place service-account credentials or private Firebase keys in this file.
export const APP_CONFIG = Object.freeze({
  imgbbApiKey: '9d759535cf8a859b909c4aaeaecead0a',
  imgbbMaxBytes: 32 * 1024 * 1024,
  maxListingPhotos: 10,
  maxProfilePhotoBytes: 12 * 1024 * 1024,
  pushAndroidConfigured: import.meta.env.VITE_PUSH_ANDROID_CONFIGURED === "true",
  pushIOSConfigured: import.meta.env.VITE_PUSH_IOS_CONFIGURED === "true"
});
