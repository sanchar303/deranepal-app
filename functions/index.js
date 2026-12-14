"use strict";

const functions = require("firebase-functions/v1");
const admin = require("firebase-admin");

const PROJECT_ID = "cloud-db-studio";
const DATABASE_URL = "https://cloud-db-studio-default-rtdb.firebaseio.com";
const DATABASE_ROOT = "dera-nepal";
const CHANNEL_ID = "dera_updates";

if (!admin.apps.length) {
  admin.initializeApp({
    projectId: PROJECT_ID,
    databaseURL: DATABASE_URL
  });
}

function asString(value, maxLength, fallback = "") {
  return String(value ?? fallback).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, maxLength);
}

function isDeadTokenError(code) {
  return code === "messaging/registration-token-not-registered" ||
    code === "messaging/invalid-registration-token";
}

/**
 * Every new notification created at
 * /dera-nepal/notifications/{uid}/{notificationId}
 * is fanned out to the recipient's registered Android/iOS devices.
 *
 * This is deliberately server-side: FCM server credentials never ship in the app.
 */
exports.deliverDeraNepalPush = functions
  .region("us-central1")
  .database
  .ref("/dera-nepal/notifications/{uid}/{notificationId}")
  .onCreate(async (snapshot, context) => {
    const notification = snapshot.val() || {};
    const uid = asString(context.params.uid, 180);
    const notificationId = asString(context.params.notificationId, 180);
    if (!uid || !notificationId || notification.pushDisabled === true) return null;

    const devicesRef = admin.database().ref(`${DATABASE_ROOT}/deviceTokens/${uid}`);
    const devicesSnapshot = await devicesRef.once("value");
    const devices = devicesSnapshot.val() || {};
    const targets = Object.entries(devices)
      .map(([deviceKey, device]) => ({ deviceKey, token: asString(device?.token, 4096), platform: asString(device?.platform, 12) }))
      .filter((device) => device.token);

    const statusRef = admin.database().ref(`${DATABASE_ROOT}/pushDeliveryStatus/${uid}/${notificationId}`);
    if (!targets.length) {
      await statusRef.set({ status: "no_devices", sent: 0, failed: 0, updatedAt: Date.now() });
      return null;
    }

    const title = asString(notification.title, 90, "Dera Nepal update");
    const body = asString(notification.message, 220, "You have a new rental update.");
    const data = {
      notificationId,
      kind: asString(notification.kind, 32, "general"),
      view: asString(notification.view, 32, "activity"),
      entityType: asString(notification.entityType, 32, ""),
      entityId: asString(notification.entityId, 180, "")
    };

    let sent = 0;
    let failed = 0;
    const deadDevices = [];

    // FCM multicast accepts at most 500 registration tokens per call.
    for (let offset = 0; offset < targets.length; offset += 500) {
      const batch = targets.slice(offset, offset + 500);
      const message = {
        tokens: batch.map((target) => target.token),
        notification: { title, body },
        data,
        android: {
          priority: "high",
          notification: {
            channelId: CHANNEL_ID,
            sound: "default",
            defaultVibrateTimings: true
          }
        },
        apns: {
          headers: { "apns-priority": "10" },
          payload: { aps: { sound: "default", "thread-id": "dera-nepal-updates" } }
        }
      };

      const response = await admin.messaging().sendEachForMulticast(message);
      sent += response.successCount;
      failed += response.failureCount;
      response.responses.forEach((result, index) => {
        if (!result.success && isDeadTokenError(result.error?.code)) {
          deadDevices.push(batch[index].deviceKey);
        }
      });
    }

    if (deadDevices.length) {
      const cleanup = {};
      deadDevices.forEach((deviceKey) => { cleanup[deviceKey] = null; });
      await devicesRef.update(cleanup);
    }

    await statusRef.set({
      status: failed === 0 ? "sent" : (sent > 0 ? "partial" : "failed"),
      sent,
      failed,
      removedInvalidTokens: deadDevices.length,
      updatedAt: Date.now()
    });
    return null;
  });
