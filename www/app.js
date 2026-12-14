import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Camera, CameraResultType, CameraSource } from "@capacitor/camera";
import { Geolocation } from "@capacitor/geolocation";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
import { PushNotifications } from "@capacitor/push-notifications";
import { Share } from "@capacitor/share";
import { Keyboard } from "@capacitor/keyboard";
import { APP_CONFIG } from "./app-config.js";

/* Dera Nepal 1.2.8 — reliable listing actions and keyboard-safe mobile forms
 * All marketplace records are stored below /dera-nepal in Firebase Realtime Database.
 * This version intentionally does not use Firebase Authentication, as requested.
 */

const firebaseConfig = {
  apiKey: "AIzaSyDpCAXfhldRc1nCZDWlWNRbcMFjqAh8uPc",
  authDomain: "cloud-db-studio.firebaseapp.com",
  databaseURL: "https://cloud-db-studio-default-rtdb.firebaseio.com",
  projectId: "cloud-db-studio",
  storageBucket: "cloud-db-studio.firebasestorage.app",
  messagingSenderId: "343326148662",
  appId: "1:343326148662:web:987738ccc8f9d6a8253097"
};

const DB_ROOT = `${firebaseConfig.databaseURL.replace(/\/$/, "")}/dera-nepal`;
const ADMIN_EMAIL = "koirala57111@gmail.com";
const SESSION_KEY = "dera_nepal_session_v1";
const PBKDF2_ITERATIONS = 210000;
const REFRESH_INTERVAL_MS = 45000;
const IMG_BB_API_KEY = APP_CONFIG.imgbbApiKey;
const NEARBY_CITIES = [
  "Kathmandu", "Lalitpur", "Bhaktapur", "Pokhara", "Bharatpur", "Chitwan", "Biratnagar", "Itahari", "Dharan", "Janakpur", "Birgunj", "Hetauda", "Butwal", "Bhairahawa", "Nepalgunj", "Dhangadhi", "Mahendranagar", "Tulsipur", "Ghorahi", "Gorkha", "Damak", "Birtamod", "Lahan", "Rajbiraj", "Kirtipur", "Madhyapur Thimi", "Banepa", "Dhulikhel", "Panauti", "Other"
];
const DEVICE_KEY = "dera_nepal_device_key_v1";
const NOTIFICATION_CHANNEL = "dera_updates";

const state = {
  currentUser: null,
  listings: [],
  requests: [],
  users: [],
  notifications: [],
  favorites: [],
  reports: [],
  messagesByRequest: {},
  nearbyPosition: null,
  nearbyRadius: 10,
  liveListeners: [],
  activeMessageUnsubscribe: null,
  pushListenersReady: false,
  pushDeviceKey: "",
  pendingAppUrl: "",
  pendingPhotos: [],
  editingImages: [],
  coverPhotoKey: "",
  pendingAvatar: null,
  actionLocks: new Set(),
  notificationsHydrated: false,
  initialLoadComplete: false,
  dataLoadError: false,
  activeType: "ALL",
  activeView: "explore",
  hostTab: "mylistings",
  adminTab: "overview",
  activeWorkflow: null,
  refreshing: false
};

let authMode = "signin";
let editingListingId = null;
let toastTimer = null;
let liveRefreshTimer = null;
let uploadBusy = false;
let nativeAppListenersBound = false;
let hapticsBound = false;
let exploreRenderFrame = 0;
let liveDataRenderFrame = 0;
let keyboardVisible = false;
let keyboardReportedHeight = 0;
let viewportHeightBeforeKeyboard = 0;

const $ = (id) => document.getElementById(id);
const isAdmin = () => Boolean(state.currentUser && (
  state.currentUser.role === "admin" || String(state.currentUser.email || "").trim().toLowerCase() === ADMIN_EMAIL
));
const currentUid = () => String(state.currentUser?.uid || state.currentUser?.userId || state.currentUser?.id || state.currentUser?.accountId || "");

function firstNonEmpty(...values) {
  for (const value of values) {
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return "";
}

function currentIdentityTokens() {
  const user = state.currentUser || {};
  const email = String(user.email || "").trim().toLowerCase();
  const tokens = [
    user.uid, user.userId, user.id, user.accountId, user.memberId,
    user.authUid, user.profileId, user.emailKey,
    email, email ? emailKey(email) : ""
  ].map((value) => String(value || "").trim().toLowerCase()).filter(Boolean);
  return new Set(tokens);
}

function listingOwnerReferences(listing) {
  if (!listing || typeof listing !== "object") return [];
  const refs = [];
  const add = (value) => {
    if (value && typeof value === "object") {
      add(value.uid); add(value.userId); add(value.id); add(value.accountId); add(value.memberId); add(value.email); add(value.emailKey);
    } else if (value !== undefined && value !== null && String(value).trim()) {
      refs.push(String(value).trim().toLowerCase());
    }
  };
  [
    listing.ownerId, listing.ownerUid, listing.ownerUserId, listing.userId, listing.userUid,
    listing.createdByUid, listing.createdByUserId, listing.creatorUid, listing.postedById,
    listing.postedByUid, listing.postedByUserId, listing.hostId, listing.hostUid,
    listing.landlordId, listing.landlordUid, listing.memberId,
    listing.user_id, listing.accountId, listing.createdById, listing.posterId,
    listing.ownerEmail, listing.hostEmail, listing.createdByEmail, listing.postedByEmail,
    listing.landlordEmail, listing.creatorEmail, listing.memberEmail,
    listing.ownerEmailKey, listing.hostEmailKey, listing.emailKey,
    listing.owner, listing.user, listing.host, listing.landlord, listing.profile, listing.createdBy, listing.postedBy
  ].forEach(add);
  return [...new Set(refs)];
}

function listingOwnerReference(listing) {
  return listingOwnerReferences(listing)[0] || "";
}

function listingOwnerEmail(listing) {
  return firstNonEmpty(
    listing?.ownerEmail, listing?.hostEmail, listing?.createdByEmail,
    listing?.postedByEmail, listing?.landlordEmail, listing?.creatorEmail, listing?.memberEmail,
    listing?.owner?.email, listing?.user?.email, listing?.host?.email,
    listing?.landlord?.email, listing?.profile?.email,
    (typeof listing?.createdBy === "object" ? listing.createdBy.email : ""),
    (typeof listing?.postedBy === "object" ? listing.postedBy.email : "")
  ).toLowerCase();
}

function normalisedPhoneDigits(value) {
  return String(value || "").replace(/[^0-9]/g, "").replace(/^977/, "").slice(-10);
}

function listingOwnerPhone(listing) {
  const direct = firstNonEmpty(listing?.ownerPhone, listing?.hostPhone, listing?.phone, listing?.userPhone, listing?.owner?.phone, listing?.user?.phone);
  if (direct) return normalisedPhoneDigits(direct);
  const contact = String(listing?.hostContact || listing?.contact || "");
  return normalisedPhoneDigits(contact.match(/(?:\+?977[\s-]*)?(9[6-8][0-9]{8})/)?.[1] || "");
}

function normalisedPersonName(value) {
  return String(value || "").normalize("NFKC").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ");
}

function listingOwnerName(listing) {
  const direct = firstNonEmpty(
    listing?.ownerName, listing?.hostName, listing?.createdByName,
    listing?.postedByName, listing?.landlordName, listing?.creatorName,
    listing?.owner?.name, listing?.user?.name, listing?.host?.name,
    listing?.landlord?.name, listing?.profile?.name,
    (typeof listing?.createdBy === "object" ? listing.createdBy.name : ""),
    (typeof listing?.postedBy === "object" ? listing.postedBy.name : "")
  );
  if (direct) return direct;
  const contact = String(listing?.hostContact || listing?.contact || "");
  return contact.split(/[·|,]/)[0].trim();
}

function phoneAndNameMatch(member, listing) {
  const memberPhone = normalisedPhoneDigits(member?.phone);
  const ownerPhone = listingOwnerPhone(listing);
  const memberName = normalisedPersonName(member?.name);
  const ownerName = normalisedPersonName(listingOwnerName(listing));
  return Boolean(memberPhone && memberPhone.length === 10 && memberPhone === ownerPhone && memberName && ownerName && memberName === ownerName);
}

function listingBelongsToCurrentUser(listing) {
  if (!listing || !currentUid()) return false;
  const tokens = currentIdentityTokens();
  const references = listingOwnerReferences(listing);
  if (references.some((reference) => tokens.has(reference))) return true;

  const email = String(state.currentUser?.email || "").trim().toLowerCase();
  const ownerEmail = listingOwnerEmail(listing);
  if (email && ownerEmail && email === ownerEmail) return true;

  // Legacy records occasionally have no account key. Only use phone as a
  // migration hint when the registered phone AND full display name both match.
  return phoneAndNameMatch(state.currentUser, listing);
}

function getListingOwnerId(listing) {
  if (listingBelongsToCurrentUser(listing)) return currentUid();
  // Do not return a raw email address: dots are not valid Firebase RTDB key characters.
  return listingOwnerReferences(listing).find((reference) => !reference.includes("@")) || "";
}

async function resolveListingOwnerUid(listing) {
  if (!listing) return "";
  if (listingBelongsToCurrentUser(listing)) return currentUid();
  const email = listingOwnerEmail(listing) || listingOwnerReferences(listing).find((reference) => reference.includes("@")) || "";
  if (email) {
    try {
      const indexedUid = await rtdbGet(`userIndex/${emailKey(email)}`);
      if (typeof indexedUid === "string" && indexedUid) return indexedUid;
    } catch (_) { /* Continue with legacy UID references. */ }
  }
  for (const reference of listingOwnerReferences(listing).filter((value) => !value.includes("@"))) {
    try {
      const indexedUid = await rtdbGet(`userIndex/${reference}`);
      if (typeof indexedUid === "string" && indexedUid) return indexedUid;
    } catch (_) { /* This reference may be a UID rather than an email key. */ }
    try {
      const profile = await rtdbGet(`users/${reference}`);
      if (profile) return String(profile.uid || profile.userId || reference);
    } catch (_) { /* Try another owner reference. */ }
  }
  return "";
}

function listingHasOwnerIdentity(listing) {
  return Boolean(listingOwnerReferences(listing).length || listingOwnerEmail(listing) || listingOwnerPhone(listing));
}

function canManageListing(listing) {
  return Boolean(isAdmin() || listingBelongsToCurrentUser(listing));
}

function listingOwnerFieldsForSave(existing, user, resolvedUid = "") {
  if (!existing) {
    return {
      ownerId: currentUid(),
      ownerEmail: String(user?.email || "").trim().toLowerCase(),
      ownerName: String(user?.name || "").trim(),
      ownerPhone: String(user?.phone || "").trim(),
      hostContact: `${user?.name || "Dera member"}${user?.phone ? ` · +977 ${user.phone}` : ""}`
    };
  }
  const belongsToEditor = listingBelongsToCurrentUser(existing);
  const ownerEmail = firstNonEmpty(
    existing.ownerEmail, existing.hostEmail, listingOwnerEmail(existing),
    listingOwnerReferences(existing).find((reference) => reference.includes("@")),
    belongsToEditor ? user?.email : ""
  );
  const ownerName = firstNonEmpty(existing.ownerName, existing.hostName, listingOwnerName(existing), belongsToEditor ? user?.name : "");
  const ownerPhone = firstNonEmpty(existing.ownerPhone, existing.hostPhone, listingOwnerPhone(existing), belongsToEditor ? user?.phone : "");
  const ownerId = firstNonEmpty(resolvedUid, existing.ownerId, listingOwnerReference(existing));
  const hostContact = firstNonEmpty(
    existing.hostContact,
    existing.contact,
    `${ownerName || "Dera member"}${ownerPhone ? ` · +977 ${normalisedPhoneDigits(ownerPhone)}` : ""}`
  );
  return { ownerId, ownerEmail, ownerName, ownerPhone, hostContact };
}

function orderListingImagesForCover(images, coverKey) {
  const items = Array.isArray(images) ? [...images] : [];
  if (!coverKey || !items.length) return items;
  const index = items.findIndex((photo, photoIndex) =>
    `existing:${photo?.id || photo?.url || photoIndex}` === coverKey
  );
  if (index <= 0) return items;
  return [items[index], ...items.slice(0, index), ...items.slice(index + 1)];
}

function findListingById(listingId) {
  const id = String(listingId || "");
  if (!id) return null;
  return state.listings.find((listing) => listing.id === id || listing.legacyId === id) || null;
}

function findRequestById(requestId) {
  const id = String(requestId || "");
  if (!id) return null;
  return state.requests.find((request) => request.id === id || request.legacyId === id) || null;
}

function normalizeListingRecord(record, key) {
  if (!record || typeof record !== "object") return null;
  const normalized = { ...record };
  normalized.id = String(firstNonEmpty(key, record.id, record.listingId));
  if (record.id && String(record.id) !== normalized.id) normalized.legacyId = String(record.id);
  const ownerReference = listingOwnerReference(record);
  if (ownerReference && !record.ownerId) normalized.ownerId = ownerReference;
  if (listingBelongsToCurrentUser(record)) normalized.ownerId = currentUid();
  if (!normalized.status) {
    normalized.status = record.isRented === true || record.rented === true ? "Rented" : (record.availability || record.rentalStatus || "Available");
  }
  if (String(normalized.status).toLowerCase() === "rented") normalized.status = "Rented";
  else if (String(normalized.status).toLowerCase() === "available") normalized.status = "Available";
  return normalized;
}

function normalizeRequestRecord(record, key) {
  if (!record || typeof record !== "object") return null;
  const id = String(firstNonEmpty(key, record.id, record.requestId));
  const legacyId = record.id && String(record.id) !== id ? String(record.id) : record.legacyId;
  const relatedListing = findListingById(record.listingId);
  const ownerReference = firstNonEmpty(record.listingOwnerId, record.ownerId, record.hostId, relatedListing ? getListingOwnerId(relatedListing) : "");
  const tokens = currentIdentityTokens();
  const normalizedOwnerId = ownerReference && tokens.has(ownerReference.toLowerCase()) ? currentUid() : ownerReference;
  return {
    ...record,
    id,
    ...(legacyId ? { legacyId } : {}),
    listingId: relatedListing?.id || record.listingId || "",
    listingOwnerId: normalizedOwnerId
  };
}

function recordsFromDatabaseMap(value, normalizer) {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value)
    .map(([key, record]) => normalizer(record, key))
    .filter(Boolean);
}

function randomId(prefix) {
  const id = (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID().replace(/-/g, "")
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${id}`;
}

function emailKey(email) {
  // Firebase RTDB keys cannot contain '.', '#', '$', '/', '[' or ']'.
  return btoa(unescape(encodeURIComponent(email.toLowerCase())))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function npr(value) {
  const amount = Number(value || 0);
  return `रु ${Number.isFinite(amount) ? amount.toLocaleString("en-IN") : "0"}`;
}

function formatDate(timestamp) {
  if (!timestamp) return "—";
  return new Date(Number(timestamp)).toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric"
  });
}

function listingImages(listing) {
  const raw = listing?.images ?? listing?.gallery ?? listing?.photos ?? [];
  const entries = Array.isArray(raw)
    ? raw.map((image, index) => [String(index), image])
    : raw && typeof raw === "object" ? Object.entries(raw) : [];
  return entries.map(([key, value], index) => {
    const image = typeof value === "string" ? { url: value, thumb: value } : (value && typeof value === "object" ? value : {});
    const url = firstNonEmpty(image.url, image.originalUrl, image.display_url, image.imageUrl, image.src);
    if (!url) return null;
    const thumb = firstNonEmpty(typeof image.thumb === "string" ? image.thumb : image.thumb?.url, image.thumbnailUrl, image.thumbnail?.url, image.display_url, url);
    return { ...image, id: firstNonEmpty(image.id, image.imageId, key, `image-${index}`), url, thumb };
  }).filter(Boolean);
}

function listingQuestions(listing) {
  const raw = listing?.questions ?? listing?.screeningQuestions ?? listing?.customQuestions ?? [];
  const values = Array.isArray(raw)
    ? raw
    : typeof raw === "string" ? raw.split(/\r?\n/)
      : raw && typeof raw === "object" ? Object.values(raw) : [];
  return values.map((question) => String(question || "").trim()).filter(Boolean).slice(0, 12);
}

function publicImageMetadata(photo) {
  if (!photo || typeof photo !== "object") return photo;
  const { deleteUrl, ...publicFields } = photo;
  return publicFields;
}

function imageDeleteKey(photo, index) {
  return String(photo?.id || `image-${index}`);
}

function isNative() {
  try { return Capacitor.isNativePlatform(); } catch (_) { return false; }
}

function getDeviceKey() {
  let key = localStorage.getItem(DEVICE_KEY);
  if (!key) {
    key = randomId("device");
    localStorage.setItem(DEVICE_KEY, key);
  }
  return key;
}

function haversineKm(a, b) {
  const toRad = (degrees) => degrees * Math.PI / 180;
  const dLat = toRad(Number(b.latitude) - Number(a.latitude));
  const dLng = toRad(Number(b.longitude) - Number(a.longitude));
  const lat1 = toRad(Number(a.latitude));
  const lat2 = toRad(Number(b.latitude));
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function listingDistance(listing) {
  if (!state.nearbyPosition || !Number.isFinite(Number(listing.latitude)) || !Number.isFinite(Number(listing.longitude))) return null;
  return haversineKm(state.nearbyPosition, { latitude: listing.latitude, longitude: listing.longitude });
}

function formatDistance(distance) {
  if (!Number.isFinite(distance)) return "";
  return distance < 1 ? `${Math.round(distance * 1000)} m away` : `${distance.toFixed(distance < 10 ? 1 : 0)} km away`;
}

function getBrowserOrNativePosition() {
  if (isNative()) {
    return Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("Location is not available on this device."));
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ coords: position.coords }),
      (error) => reject(new Error(error.message || "Could not get your location.")),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
    );
  });
}

function setUploadProgress(percent, title, detail) {
  const panel = $("uploadProgressPanel");
  if (!panel) return;
  panel.classList.remove("hidden");
  const safePercent = Math.max(0, Math.min(100, Math.round(percent)));
  $("uploadProgressTitle").textContent = title || "Uploading photographs";
  $("uploadProgressPercent").textContent = `${safePercent}%`;
  $("uploadProgressBar").style.width = `${safePercent}%`;
  $("uploadProgressTrack")?.setAttribute("aria-valuenow", String(safePercent));
  $("uploadProgressDetail").textContent = detail || "Preparing your photographs…";
}

function hideUploadProgress() {
  $("uploadProgressPanel")?.classList.add("hidden");
}

function createObjectUrl(file) {
  try { return URL.createObjectURL(file); } catch (_) { return ""; }
}

async function openExternalUrl(url) {
  if (!url || !/^https:\/\//i.test(url)) return;
  if (isNative()) await Browser.open({ url });
  else window.open(url, "_blank", "noopener,noreferrer");
}

function phoneIsNepali(value) {
  const clean = String(value || "").replace(/[\s-]/g, "").replace(/^\+977/, "").replace(/^977/, "");
  return /^9[6-8]\d{8}$/.test(clean);
}

function normalisePhone(value) {
  return String(value || "").replace(/[\s-]/g, "").replace(/^\+977/, "").replace(/^977/, "");
}

function showToast(message, isError = false) {
  const toast = $("toast");
  const icon = $("toastIcon");
  const messageNode = $("toastMessage");
  messageNode.textContent = String(message || "");
  toast.classList.toggle("error", Boolean(isError));
  toast.classList.toggle("success", !isError);
  toast.setAttribute("role", isError ? "alert" : "status");
  toast.setAttribute("aria-live", isError ? "assertive" : "polite");
  icon.textContent = isError ? "!" : "✓";
  toast.classList.remove("visible");
  // Restart the progress animation when a new message replaces the current one.
  void toast.offsetWidth;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3600);
}

function skeletonCards(kind = "listing", count = 3) {
  return Array.from({ length: count }, () => kind === "request"
    ? `<article class="skeleton-card skeleton-request" aria-hidden="true"><span class="skeleton-line short"></span><span class="skeleton-line medium"></span><span class="skeleton-line"></span><span class="skeleton-line long"></span><span class="skeleton-line button-line"></span></article>`
    : `<article class="skeleton-card skeleton-listing" aria-hidden="true"><span class="skeleton-line chip-line"></span><span class="skeleton-line title-line"></span><span class="skeleton-line medium"></span><div class="skeleton-pills"><i></i><i></i><i></i></div><span class="skeleton-line price-line"></span><span class="skeleton-line button-line"></span></article>`
  ).join("");
}

function renderInitialSkeletons() {
  $("listingCountTitle").textContent = "Finding available spaces";
  $("listingCount").textContent = "Loading…";
  $("listingsContainer").innerHTML = skeletonCards("listing", 6);
  $("myRequestsContainer").innerHTML = skeletonCards("request", 3);
  $("hostListingsContainer").innerHTML = skeletonCards("listing", 3);
  $("hostIncomingContainer").innerHTML = skeletonCards("request", 2);
  $("hostSummary").innerHTML = `<div class="skeleton-stat"></div><div class="skeleton-stat"></div><div class="skeleton-stat"></div>`;
  if (isAdmin()) {
    $("adminListingsContainer").innerHTML = skeletonCards("listing", 3);
    $("adminRequestsContainer").innerHTML = skeletonCards("request", 3);
    $("adminUsersContainer").innerHTML = `<div class="skeleton-table-row"></div><div class="skeleton-table-row"></div><div class="skeleton-table-row"></div>`;
  }
}

function loadErrorState() {
  return emptyStateHtml("We couldn't load your Dera data", "Check your internet connection and try again. Your account and rental records have not been changed.", "Try again", "refresh-data", "↻");
}

function notificationTime(timestamp) {
  const date = new Date(Number(timestamp || Date.now()));
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? `Today · ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : date.toLocaleDateString([], { day: "numeric", month: "short" });
}

function renderNotifications() {
  const list = $("notificationsList");
  const badge = $("notificationBadge");
  if (!list || !badge) return;
  const unread = state.notifications.filter((item) => !item.read).length;
  badge.textContent = unread > 9 ? "9+" : String(unread);
  $("notificationsButton").setAttribute("aria-label", unread ? `${unread} unread notifications` : "Notifications");
  badge.classList.toggle("hidden", unread === 0);
  $("notificationSummary").textContent = unread
    ? `${unread} unread update${unread === 1 ? "" : "s"}`
    : "You're all caught up";
  $("btnMarkNotificationsRead").disabled = unread === 0;
  list.innerHTML = state.notifications.length
    ? state.notifications.map((item) => `
      <button type="button" class="notification-item ${item.read ? "is-read" : "is-unread"}" data-action="open-notification" data-id="${escapeHtml(item.id)}">
        <span class="notification-item-mark ${escapeHtml(item.kind || "general")}" aria-hidden="true">${item.kind === "message" ? "✉" : item.kind === "request" ? "⌂" : "•"}</span>
        <span class="notification-item-copy"><strong>${escapeHtml(item.title || "Dera Nepal update")}</strong><span>${escapeHtml(item.message || "You have a new update.")}</span><small>${notificationTime(item.createdAt)}</small></span>
        ${item.read ? "" : `<span class="notification-unread-dot" aria-label="Unread"></span>`}
      </button>`).join("")
    : `<div class="notification-empty"><span class="notification-empty-icon" aria-hidden="true">✓</span><strong>You're all caught up</strong><p>Important rental updates will appear here.</p></div>`;
}

async function loadNotifications() {
  if (!currentUid()) return;
  try {
    const raw = await rtdbGet(`notifications/${currentUid()}`);
    const next = Object.values(raw || {}).filter(Boolean)
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)).slice(0, 60);
    const knownIds = new Set(state.notifications.map((item) => item.id));
    const fresh = state.notificationsHydrated ? next.find((item) => !item.read && !knownIds.has(item.id)) : null;
    state.notifications = next;
    if (fresh && !document.hidden) showToast(fresh.title || "You have a new Dera Nepal notification.");
    state.notificationsHydrated = true;
  } catch (error) {
    // Keep the last known inbox visible during a temporary notification-read failure.
    console.warn("Dera Nepal notifications:", error);
  }
  renderNotifications();
}

async function createNotification(uid, details) {
  if (!uid || uid === currentUid()) return;
  const notification = {
    id: randomId("ntf"),
    title: String(details.title || "Dera Nepal update").slice(0, 90),
    message: String(details.message || "You have a new update.").slice(0, 220),
    kind: details.kind || "general",
    view: details.view || "activity",
    entityType: details.entityType || "request",
    entityId: details.entityId || "",
    createdAt: Date.now(),
    read: false
  };
  try {
    await rtdbPut(`notifications/${uid}/${notification.id}`, notification);
  } catch (error) {
    // Notification delivery must never block the underlying rental action.
    console.warn("Could not save notification:", error);
  }
}

/* -------------------- Native push notifications -------------------- */
async function handleAppUrl(url) {
  if (!url) return;
  if (!currentUid()) {
    state.pendingAppUrl = url;
    return;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "deranepal:") return;
    const listingId = parsed.hostname === "listing" ? parsed.pathname.replace(/^\//, "") : "";
    if (!listingId || !currentUid()) return;
    await refreshData(true);
    navigateTo("explore");
    state.pendingAppUrl = "";
    openListingDetails(decodeURIComponent(listingId));
  } catch (error) {
    console.warn("Could not open Dera Nepal deep link:", error);
  }
}

async function shareListing(listingId) {
  const listing = findListingById(listingId);
  if (!listing) return;
  const deepLink = `deranepal://listing/${encodeURIComponent(listing.id)}`;
  const text = `${listing.title || "Rental space"}\n${npr(listing.rent)} / month\n${listing.location || "Area not specified"}, ${listing.city || "Nepal"}\n\nOpen this space in Dera Nepal: ${deepLink}`;
  await Share.share({ title: listing.title || "Dera Nepal rental space", text, url: deepLink, dialogTitle: "Share this space" });
}

async function handlePushNavigation(data = {}) {
  await refreshData(true);
  if (data.view === "host" || data.view === "activity" || data.view === "saved" || data.view === "explore" || data.view === "admin") {
    navigateTo(data.view);
  }
  if (data.entityType === "request" && data.entityId) openWorkflow(data.entityId, "Member");
  if (data.entityType === "listing" && data.entityId) openListingDetails(data.entityId);
  if (data.notificationId) await markNotificationRead(data.notificationId);
}

async function registerNativePush() {
  if (!isNative() || !currentUid() || state.pushListenersReady) return;
  const platform = Capacitor.getPlatform();
  const configured = platform === "android" ? APP_CONFIG.pushAndroidConfigured : APP_CONFIG.pushIOSConfigured;
  if (!configured) {
    console.info(`Dera Nepal push is waiting for the ${platform} Firebase client configuration.`);
    return;
  }
  const registeringUid = currentUid();
  state.pushDeviceKey = getDeviceKey();
  const registeringDeviceKey = state.pushDeviceKey;
  try {
    await PushNotifications.addListener("registration", async (token) => {
      if (currentUid() !== registeringUid) return;
      try {
        const registeredDevices = await rtdbGet(`deviceTokens/${registeringUid}`).catch(() => ({}));
        const duplicateKeys = Object.entries(registeredDevices || {})
          .filter(([key, device]) => key !== registeringDeviceKey && device?.token === token.value)
          .map(([key]) => key);
        if (duplicateKeys.length) {
          const removals = Object.fromEntries(duplicateKeys.map((key) => [key, null]));
          await rtdbPatch(`deviceTokens/${registeringUid}`, removals);
        }
        await rtdbPut(`deviceTokens/${registeringUid}/${registeringDeviceKey}`, {
          token: token.value,
          platform: Capacitor.getPlatform(),
          deviceKey: registeringDeviceKey,
          updatedAt: Date.now(),
          appVersion: "1.2.5"
        });
        setSyncStatus(true, "Push enabled");
      } catch (error) {
        console.warn("Could not save push token:", error);
      }
    });
    await PushNotifications.addListener("registrationError", (error) => {
      console.warn("Dera Nepal push registration:", error);
      showToast("Push notifications could not register on this device yet.", true);
    });
    await PushNotifications.addListener("pushNotificationReceived", async (notification) => {
      try { await Haptics.notification({ type: NotificationType.Success }); } catch (_) {}
      if (notification?.title) showToast(notification.title);
      await loadNotifications();
    });
    await PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
      const data = action?.notification?.data || {};
      void handlePushNavigation(data);
    });
    state.pushListenersReady = true;

    const permission = await PushNotifications.checkPermissions();
    const status = permission.receive === "granted" ? permission : await PushNotifications.requestPermissions();
    if (status.receive !== "granted") {
      showToast("Notifications are off. You can enable them in your phone settings.");
      return;
    }
    if (Capacitor.getPlatform() === "android") {
      await PushNotifications.createChannel({
        id: NOTIFICATION_CHANNEL,
        name: "Dera Nepal updates",
        description: "Rental requests, messages and property updates",
        importance: 4,
        vibration: true,
        lights: true
      });
    }
    await PushNotifications.register();
  } catch (error) {
    console.warn("Dera Nepal native push is not configured:", error);
    showToast("Push setup is not complete for this app build.");
  }
}

async function unregisterCurrentPushDevice() {
  if (!isNative() || !currentUid()) return;
  const key = state.pushDeviceKey || getDeviceKey();
  try { await rtdbDelete(`deviceTokens/${currentUid()}/${key}`); } catch (_) {}
  try { await PushNotifications.unregister(); } catch (_) {}
  try { await PushNotifications.removeAllListeners(); } catch (_) {}
  state.pushListenersReady = false;
  state.pushDeviceKey = "";
}

function measureCurrentViewportHeight() {
  const candidates = [
    window.visualViewport?.height,
    window.innerHeight,
    document.documentElement?.clientHeight
  ].map(Number).filter((height) => Number.isFinite(height) && height > 0);
  return candidates.length ? Math.min(...candidates) : 0;
}

function updateVisibleViewportHeight() {
  const currentHeight = measureCurrentViewportHeight();
  const active = document.activeElement;
  const editingFieldFocused = active instanceof HTMLElement && active.matches("input, select, textarea, [contenteditable='true']");

  // Keep the last keyboard-free viewport. Capacitor's `body` resize mode does
  // not change 100dvh, so on both iOS and Android the keyboard height must be
  // applied to this saved baseline exactly once. If the native WebView already
  // resized, the measured viewport is smaller and wins through Math.min().
  if (!keyboardVisible && !editingFieldFocused && currentHeight > 0) {
    viewportHeightBeforeKeyboard = currentHeight;
  }

  let visibleHeight = currentHeight;
  if (keyboardVisible && keyboardReportedHeight > 0) {
    const baseline = viewportHeightBeforeKeyboard || currentHeight;
    const keyboardAdjusted = baseline - keyboardReportedHeight;
    if (keyboardAdjusted > 220) visibleHeight = Math.min(currentHeight || keyboardAdjusted, keyboardAdjusted);
  }

  if (visibleHeight > 0) {
    document.documentElement.style.setProperty("--dera-visible-height", `${Math.round(visibleHeight)}px`);
  }
}

function scrollFocusedFieldWithinModal(target = document.activeElement) {
  const focused = target;
  if (!(focused instanceof HTMLElement) || !focused.matches("input, select, textarea, [contenteditable='true']")) return;
  const scrollPanel = focused.closest(".modal-body");
  if (!(scrollPanel instanceof HTMLElement)) return;
  const fieldRect = focused.getBoundingClientRect();
  const panelRect = scrollPanel.getBoundingClientRect();
  const inset = 18;
  if (fieldRect.bottom > panelRect.bottom - inset) {
    scrollPanel.scrollTop += fieldRect.bottom - panelRect.bottom + inset;
  } else if (fieldRect.top < panelRect.top + inset) {
    scrollPanel.scrollTop -= panelRect.top + inset - fieldRect.top;
  }
}

function bindNativeAppExperience() {
  if (!isNative() || nativeAppListenersBound) return;
  nativeAppListenersBound = true;
  // Capacitor 9 SystemBars works with Android edge-to-edge insets. CSS safe-area
  // variables are supplied by capacitor.config.json (SystemBars.insetsHandling=css).
  void SystemBars.setStyle({ style: SystemBarsStyle.Light }).catch(() => {});
  Keyboard.addListener("keyboardWillShow", ({ keyboardHeight = 0 } = {}) => {
    // viewportHeightBeforeKeyboard is maintained while the keyboard is hidden;
    // do not recapture it here because some WebViews resize just before this event.
    keyboardVisible = true;
    keyboardReportedHeight = Math.max(0, Number(keyboardHeight) || 0);
    document.body.classList.add("keyboard-open");
    updateVisibleViewportHeight();
  });
  Keyboard.addListener("keyboardDidShow", ({ keyboardHeight = 0 } = {}) => {
    keyboardVisible = true;
    if (Number(keyboardHeight) > 0) keyboardReportedHeight = Number(keyboardHeight);
    document.body.classList.add("keyboard-open");
    updateVisibleViewportHeight();
    // Wait for native keyboard animation, then scroll only the modal content.
    window.setTimeout(() => {
      updateVisibleViewportHeight();
      scrollFocusedFieldWithinModal();
    }, 180);
  });
  Keyboard.addListener("keyboardDidHide", () => {
    keyboardVisible = false;
    keyboardReportedHeight = 0;
    document.body.classList.remove("keyboard-open");
    updateVisibleViewportHeight();
  });
  App.addListener("backButton", ({ canGoBack }) => {
    const openModalNode = document.querySelector(".modal-backdrop:not(.hidden)");
    if (openModalNode) {
      closeModal(openModalNode.id);
      return;
    }
    if (!$("notificationPanel").classList.contains("hidden")) {
      closeNotificationPanel();
      return;
    }
    if (state.activeView !== "explore") {
      navigateTo("explore");
      return;
    }
    if (canGoBack) window.history.back();
    else void App.minimizeApp().catch(() => {});
  });
  App.addListener("appStateChange", ({ isActive }) => {
    if (isActive && currentUid()) refreshData(true);
  });
  App.addListener("appUrlOpen", ({ url }) => { void handleAppUrl(url); });
  void App.getLaunchUrl().then((result) => {
    if (result?.url) void handleAppUrl(result.url);
  }).catch(() => {});
}

function closeNotificationPanel() {
  const panel = $("notificationPanel");
  if (!panel) return;
  panel.classList.add("hidden");
  $("notificationsButton").setAttribute("aria-expanded", "false");
}

async function markNotificationRead(notificationId) {
  const item = state.notifications.find((notification) => notification.id === notificationId);
  if (!item || item.read) return;
  item.read = true;
  renderNotifications();
  try { await rtdbPatch(`notifications/${currentUid()}/${notificationId}`, { read: true }); }
  catch (error) { console.warn("Could not mark notification as read:", error); }
}

async function markAllNotificationsRead() {
  const unread = state.notifications.filter((item) => !item.read);
  if (!unread.length) return;
  unread.forEach((item) => { item.read = true; });
  renderNotifications();
  try {
    await Promise.all(unread.map((item) => rtdbPatch(`notifications/${currentUid()}/${item.id}`, { read: true })));
  } catch (error) {
    showToast("Some read states could not sync. Try again.", true);
  }
}

async function openNotification(notificationId) {
  const item = state.notifications.find((notification) => notification.id === notificationId);
  if (!item) return;
  await markNotificationRead(notificationId);
  closeNotificationPanel();
  const view = ["explore", "activity", "host", "admin"].includes(item.view) ? item.view : "activity";
  navigateTo(view);
  if (item.entityType === "request" && item.entityId) {
    const request = findRequestById(item.entityId);
    if (request) openWorkflow(request.id, request.seekerId === currentUid() ? "Seeker" : "Host");
  } else if (item.entityType === "listing" && item.entityId) {
    openListingDetails(item.entityId);
  }
}

function setSyncStatus(online, label) {
  const dot = $("syncDot");
  const text = $("syncLabel");
  if (!dot || !text) return;
  dot.className = `sync-dot ${online ? "online" : "offline"}`;
  text.textContent = label || (online ? "Live data" : "Connection issue");
}

/* -------------------- Realtime Database REST helpers -------------------- */
async function databaseResponseError(response, operation) {
  let detail = "";
  try {
    const body = await response.json();
    detail = typeof body?.error === "string" ? body.error : (typeof body === "string" ? body : "");
  } catch (_) { /* Firebase may return an empty or non-JSON error body. */ }
  if (response.status === 401 || response.status === 403 || /permission denied/i.test(detail)) {
    return new Error(`Firebase denied this ${operation}. Check the Realtime Database rules for /dera-nepal. The app cannot override database permissions. ${detail}`.trim());
  }
  return new Error(`${operation.charAt(0).toUpperCase()}${operation.slice(1)} failed (${response.status}). ${detail}`.trim());
}

async function rtdbGet(path = "") {
  const cleanPath = path ? `/${path}` : "";
  const response = await fetch(`${DB_ROOT}${cleanPath}.json`, { cache: "no-store" });
  if (!response.ok) throw await databaseResponseError(response, "database read");
  return response.json();
}

async function rtdbPut(path, value) {
  const cleanPath = path ? `/${path}` : "";
  const response = await fetch(`${DB_ROOT}${cleanPath}.json`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value)
  });
  if (!response.ok) throw await databaseResponseError(response, "database update");
  setSyncStatus(true, "Live data");
  return response.json();
}

async function rtdbPatch(path, value) {
  const response = await fetch(`${DB_ROOT}/${path}.json`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value)
  });
  if (!response.ok) throw await databaseResponseError(response, "database update");
  setSyncStatus(true, "Live data");
  return response.json();
}

async function rtdbDelete(path) {
  const response = await fetch(`${DB_ROOT}/${path}.json`, { method: "DELETE" });
  if (!response.ok) throw await databaseResponseError(response, "database delete");
  setSyncStatus(true, "Live data");
}

async function rtdbPatchRoot(updates) {
  if (!updates || typeof updates !== "object" || !Object.keys(updates).length) return null;
  const response = await fetch(`${DB_ROOT}.json`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates)
  });
  if (!response.ok) throw await databaseResponseError(response, "database update");
  setSyncStatus(true, "Live data");
  return response.json();
}

/* -------------------- Realtime Database streams -------------------- */
function rtdbListen(path, onChange, onError = () => {}) {
  if (typeof EventSource === "undefined") return () => {};
  const url = `${DB_ROOT}/${path}.json`;
  const source = new EventSource(url);
  const handle = (event) => {
    try {
      const payload = JSON.parse(event.data || "{}");
      onChange(event.type, payload?.data, payload?.path || "/");
    } catch (error) {
      console.warn("Dera Nepal live update could not be parsed:", error);
    }
  };
  ["put", "patch"].forEach((eventName) => source.addEventListener(eventName, handle));
  source.addEventListener("cancel", () => onError(new Error("Database stream permission was denied.")));
  source.addEventListener("auth_revoked", () => onError(new Error("Database stream authentication expired.")));
  source.onerror = () => {
    setSyncStatus(false, "Reconnecting…");
    onError(new Error("Live connection interrupted. Reconnecting…"));
  };
  return () => source.close();
}

function decodeStreamPath(path) {
  return String(path || "/").split("/").filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); } catch (_) { return part; }
  });
}

function setNestedValue(target, parts, value) {
  if (!parts.length) return value;
  let cursor = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    if (!cursor[part] || typeof cursor[part] !== "object") cursor[part] = {};
    cursor = cursor[part];
  }
  const last = parts[parts.length - 1];
  if (value === null) delete cursor[last];
  else if (value && typeof value === "object" && !Array.isArray(value) && cursor[last] && typeof cursor[last] === "object") {
    cursor[last] = { ...cursor[last], ...value };
  } else cursor[last] = value;
  return target;
}

function mergeCollectionStream(current, eventType, data, path, normalizer) {
  const records = new Map((current || []).filter(Boolean).map((record) => [String(record.id), record]));
  const parts = decodeStreamPath(path);
  const applyOne = (key, incoming, isPatch = false, nestedParts = []) => {
    if (!key) return;
    if (incoming === null && nestedParts.length === 0) {
      records.delete(String(key));
      return;
    }
    const oldRecord = records.get(String(key)) || {};
    let next;
    if (!nestedParts.length) {
      next = isPatch ? { ...oldRecord, ...(incoming || {}) } : incoming;
    } else {
      next = { ...oldRecord };
      setNestedValue(next, nestedParts, incoming);
    }
    const normalized = normalizer(next, key);
    if (normalized) records.set(String(key), normalized);
    else records.delete(String(key));
  };

  if (!parts.length) {
    if (eventType === "put") {
      records.clear();
      Object.entries(data || {}).forEach(([key, value]) => applyOne(key, value, false));
    } else if (data && typeof data === "object") {
      Object.entries(data).forEach(([key, value]) => applyOne(key, value, true));
    }
  } else {
    applyOne(parts[0], data, eventType === "patch" || parts.length > 1, parts.slice(1));
  }
  return [...records.values()].sort((a, b) => (Number(b.updatedAt || b.createdAt) || 0) - (Number(a.updatedAt || a.createdAt) || 0));
}

function scheduleLiveDataRender() {
  if (liveDataRenderFrame) return;
  liveDataRenderFrame = requestAnimationFrame(() => {
    liveDataRenderFrame = 0;
    renderAll();
  });
}

function renderListingDataChanges() { scheduleLiveDataRender(); }
function renderRequestDataChanges() { scheduleLiveDataRender(); }

function stopLiveSync() {
  state.liveListeners.forEach((unsubscribe) => { try { unsubscribe(); } catch (_) {} });
  state.liveListeners = [];
  if (state.activeMessageUnsubscribe) state.activeMessageUnsubscribe();
  state.activeMessageUnsubscribe = null;
  if (liveRefreshTimer) clearTimeout(liveRefreshTimer);
  liveRefreshTimer = null;
}

function startLiveSync() {
  stopLiveSync();
  if (!currentUid() || typeof EventSource === "undefined") return;
  state.liveListeners.push(rtdbListen("listings", (type, data, path) => {
    state.listings = mergeCollectionStream(state.listings, type, data, path, normalizeListingRecord);
    renderListingDataChanges();
  }, () => {}));
  state.liveListeners.push(rtdbListen("requests", (type, data, path) => {
    state.requests = mergeCollectionStream(state.requests, type, data, path, normalizeRequestRecord);
    renderRequestDataChanges();
  }, () => {}));
  state.liveListeners.push(rtdbListen(`notifications/${currentUid()}`, () => loadNotifications(), () => {}));
  state.liveListeners.push(rtdbListen(`favorites/${currentUid()}`, (type, data, path) => {
    const favorites = new Set(state.favorites);
    const parts = decodeStreamPath(path);
    if (!parts.length && type === "put") {
      favorites.clear();
      Object.entries(data || {}).forEach(([key, value]) => { if (value) favorites.add(key); });
    } else if (!parts.length && data && typeof data === "object") {
      Object.entries(data).forEach(([key, value]) => { if (value) favorites.add(key); else favorites.delete(key); });
    } else if (parts.length) {
      if (data) favorites.add(parts[0]); else favorites.delete(parts[0]);
    }
    state.favorites = [...favorites];
    if (state.activeView === "saved") renderSaved();
    if (state.activeView === "explore") renderExplore();
  }, () => {}));
  state.liveListeners.push(rtdbListen(`users/${currentUid()}`, async (type, profile, path) => {
    if (!profile) return;
    const parts = decodeStreamPath(path);
    const nextProfile = !parts.length
      ? (type === "patch" ? { ...state.currentUser, ...profile } : profile)
      : setNestedValue({ ...state.currentUser }, parts, profile);
    if (nextProfile.status === "disabled") {
      await signOut("This account is no longer active.");
      return;
    }
    state.currentUser = { ...nextProfile, uid: nextProfile.uid || nextProfile.userId || currentUid() };
    updateAccountUI();
  }, () => {}));
}

/* -------------------- ImgBB image uploads -------------------- */
function imageToFile(blob, filename) {
  return new File([blob], filename || `dera-${Date.now()}.jpg`, { type: blob.type || "image/jpeg", lastModified: Date.now() });
}

async function optimiseImage(file, maxDimension = 2048, quality = 0.86) {
  if (!(file instanceof Blob)) throw new Error("The selected image could not be read.");
  if (file.size > APP_CONFIG.imgbbMaxBytes) throw new Error(`${file.name || "This image"} is larger than ImgBB's 32 MB upload limit.`);
  if (file.type === "image/gif" || file.size < 1400 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    if (bitmap.width <= maxDimension && bitmap.height <= maxDimension && file.size < 4 * 1024 * 1024) {
      bitmap.close?.();
      return file;
    }
    const ratio = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * ratio);
    canvas.height = Math.round(bitmap.height * ratio);
    const ctx = canvas.getContext("2d", { alpha: false });
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const compressed = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!compressed) return file;
    return imageToFile(compressed, `${(file.name || "dera-photo").replace(/\.[^.]+$/, "")}.jpg`);
  } catch (error) {
    console.warn("Image optimisation skipped:", error);
    return file;
  }
}

function uploadToImgBB(file, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    if (!IMG_BB_API_KEY) return reject(new Error("Image uploads are not configured."));
    if (!file || file.size > APP_CONFIG.imgbbMaxBytes) return reject(new Error("Image must be smaller than 32 MB."));
    const xhr = new XMLHttpRequest();
    const body = new FormData();
    body.append("image", file, file.name || `dera-${Date.now()}.jpg`);
    body.append("name", (file.name || "dera-property").replace(/\.[^.]+$/, "").slice(0, 80));
    xhr.open("POST", `https://api.imgbb.com/1/upload?key=${encodeURIComponent(IMG_BB_API_KEY)}`);
    xhr.timeout = 120000;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    xhr.onerror = () => reject(new Error("Could not reach ImgBB. Check your internet connection and try again."));
    xhr.ontimeout = () => reject(new Error("Image upload timed out. Please try again."));
    xhr.onload = () => {
      let result;
      try { result = JSON.parse(xhr.responseText || "{}"); }
      catch (_) { return reject(new Error("ImgBB returned an unreadable response.")); }
      if (xhr.status < 200 || xhr.status >= 300 || !result.success || !result.data?.url) {
        return reject(new Error(result.error?.message || `Image upload failed (${xhr.status}).`));
      }
      resolve({
        id: result.data.id,
        name: result.data.title || file.name || "Property photo",
        url: result.data.display_url || result.data.url,
        originalUrl: result.data.url,
        thumb: result.data.thumb?.url || result.data.display_url || result.data.url,
        viewerUrl: result.data.url_viewer || "",
        deleteUrl: result.data.delete_url || "",
        width: Number(result.data.width || 0),
        height: Number(result.data.height || 0),
        size: Number(result.data.size || file.size),
        uploadedAt: Date.now()
      });
    };
    xhr.send(body);
  });
}

async function uploadImageBatch(items, progressPrefix = "Uploading photographs") {
  const optimised = [];
  for (const item of items) optimised.push(await optimiseImage(item.file || item, 2048, 0.86));
  const totalBytes = optimised.reduce((sum, file) => sum + file.size, 0) || 1;
  let completedBytes = 0;
  const uploaded = [];
  for (let index = 0; index < optimised.length; index += 1) {
    const file = optimised[index];
    const result = await uploadToImgBB(file, (loaded, total) => {
      const currentTotal = total || file.size;
      const percent = ((completedBytes + Math.min(loaded, currentTotal)) / totalBytes) * 100;
      setUploadProgress(percent, progressPrefix, `Uploading photo ${index + 1} of ${optimised.length} · ${Math.round(percent)}%`);
    });
    result.localKey = items[index]?.id || "";
    uploaded.push(result);
    completedBytes += file.size;
    setUploadProgress((completedBytes / totalBytes) * 100, progressPrefix, `${index + 1} of ${optimised.length} photographs uploaded`);
  }
  setUploadProgress(100, "Upload complete", `${uploaded.length} photograph${uploaded.length === 1 ? "" : "s"} uploaded successfully`);
  return uploaded;
}

/* -------------------- Password hashing (no plaintext passwords) -------------------- */
function bytesToBase64(bytes) {
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function derivePasswordHash(password, saltBase64, iterations = PBKDF2_ITERATIONS) {
  if (!window.crypto?.subtle) {
    throw new Error("Secure password processing requires HTTPS. Open the deployed site over HTTPS and try again.");
  }
  const salt = saltBase64 ? base64ToBytes(saltBase64) : crypto.getRandomValues(new Uint8Array(16));
  const material = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, 256);
  return { salt: bytesToBase64(salt), hash: bytesToBase64(new Uint8Array(bits)), iterations };
}

function saveSession(uid) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ uid, signedInAt: Date.now() }));
}

function getSessionUid() {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    return saved?.uid || "";
  } catch {
    return "";
  }
}

function clearSession() {
  stopLiveSync();
  localStorage.removeItem(SESSION_KEY);
  state.currentUser = null;
  state.listings = [];
  state.requests = [];
  state.users = [];
  state.notifications = [];
  state.favorites = [];
  state.messagesByRequest = {};
  state.notificationsHydrated = false;
  state.initialLoadComplete = false;
  state.dataLoadError = false;
}

/* -------------------- Authentication -------------------- */
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  document.querySelectorAll("[data-auth-mode]").forEach((button) => {
    const active = button.dataset.authMode === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  $("signupFields").classList.toggle("hidden", !signup);
  $("confirmPasswordWrap").classList.toggle("hidden", !signup);
  $("authEyebrow").textContent = signup ? "GET STARTED" : "WELCOME BACK";
  $("authTitle").textContent = signup ? "Create your Dera account" : "Sign in to Dera";
  $("authDescription").textContent = signup
    ? "A few details and you can start finding or listing spaces."
    : "Pick up where you left off and find your next place.";
  $("authSubmit").innerHTML = signup ? 'Create account <span aria-hidden="true">→</span>' : 'Sign in <span aria-hidden="true">→</span>';
  $("authPassword").setAttribute("autocomplete", signup ? "new-password" : "current-password");
  $("authError").textContent = "";
}

function setAuthBusy(busy) {
  const button = $("authSubmit");
  button.disabled = busy;
  button.textContent = busy ? (authMode === "signup" ? "Creating account…" : "Signing in…") : (authMode === "signup" ? "Create account →" : "Sign in →");
}

async function createAccount(formData) {
  const name = String(formData.get("name") || "").trim();
  const phone = normalisePhone(formData.get("phone"));
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const password = String(formData.get("password") || "");
  const confirmPassword = String(formData.get("confirmPassword") || "");

  if (name.length < 2) throw new Error("Please enter your full name.");
  if (!phoneIsNepali(phone)) throw new Error("Enter a valid 10-digit Nepali mobile number starting with 96, 97 or 98.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
  if (password.length < 8) throw new Error("Your password must contain at least 8 characters.");
  if (password !== confirmPassword) throw new Error("The passwords do not match.");

  const key = emailKey(email);
  const existing = await rtdbGet(`userIndex/${key}`);
  if (existing) throw new Error("An account already exists with this email. Please sign in instead.");

  const uid = randomId("usr");
  const role = email === ADMIN_EMAIL ? "admin" : "member";
  const now = Date.now();
  const passwordRecord = await derivePasswordHash(password);
  const publicProfile = {
    uid,
    name,
    email,
    emailKey: key,
    phone,
    role,
    status: "active",
    createdAt: now,
    updatedAt: now
  };

  // Keep public profile and password verifier in separate RTDB branches.
  await rtdbPut(`users/${uid}`, publicProfile);
  try {
    await rtdbPut(`credentials/${uid}`, passwordRecord);
    await rtdbPut(`userIndex/${key}`, uid);
  } catch (error) {
    // Best-effort cleanup if account creation did not finish.
    await Promise.allSettled([rtdbDelete(`users/${uid}`), rtdbDelete(`credentials/${uid}`)]);
    throw error;
  }

  if (role === "admin") {
    await rtdbPut("meta/adminUserId", uid);
    await rtdbPut("meta/adminEmail", ADMIN_EMAIL);
  }
  return publicProfile;
}

async function signIn(formData) {
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const password = String(formData.get("password") || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter the email address used for your account.");
  if (!password) throw new Error("Enter your password.");

  const uid = await rtdbGet(`userIndex/${emailKey(email)}`);
  if (!uid || typeof uid !== "string") throw new Error("No account was found with that email address.");
  const [profile, credential] = await Promise.all([
    rtdbGet(`users/${uid}`),
    rtdbGet(`credentials/${uid}`)
  ]);
  if (!profile || !credential?.salt || !credential?.hash) throw new Error("This account is incomplete. Please contact the Dera Nepal administrator.");
  if (profile.status === "disabled") throw new Error("This account has been disabled. Please contact the administrator.");

  const calculated = await derivePasswordHash(password, credential.salt, Number(credential.iterations) || PBKDF2_ITERATIONS);
  if (calculated.hash !== credential.hash) throw new Error("The password is incorrect. Please try again.");

  // The configured admin email receives the administrator UI role on account access.
  if (email === ADMIN_EMAIL && profile.role !== "admin") {
    profile.role = "admin";
    profile.updatedAt = Date.now();
    await rtdbPatch(`users/${uid}`, { role: "admin", updatedAt: profile.updatedAt });
    await rtdbPut("meta/adminUserId", uid);
    await rtdbPut("meta/adminEmail", ADMIN_EMAIL);
  }
  return { ...profile, uid };
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  $("authError").textContent = "";
  setAuthBusy(true);
  try {
    const data = new FormData(event.currentTarget);
    const user = authMode === "signup" ? await createAccount(data) : await signIn(data);
    saveSession(user.uid);
    state.currentUser = user;
    await enterApp();
    showToast(authMode === "signup" ? "Your Dera account is ready." : "Welcome back to Dera Nepal.");
  } catch (error) {
    console.error(error);
    $("authError").textContent = error.message || "Could not complete account access. Please try again.";
  } finally {
    setAuthBusy(false);
  }
}

function showAuth() {
  $("authScreen").classList.remove("hidden");
  $("appShell").classList.add("hidden");
  setAuthMode("signin");
  $("authForm").reset();
}

async function signOut(message = "You have been signed out.") {
  await unregisterCurrentPushDevice();
  clearSession();
  closeAllModals();
  showAuth();
  setSyncStatus(false, "Signed out");
  showToast(message);
}

/* -------------------- App entry and data loading -------------------- */
async function restoreSession() {
  const uid = getSessionUid();
  if (!uid) {
    showAuth();
    return;
  }
  try {
    const loadedProfile = await rtdbGet(`users/${uid}`);
    const profile = loadedProfile ? { ...loadedProfile, uid } : null;
    if (!profile || profile.status === "disabled") {
      await signOut("Your saved session is no longer active. Please sign in again.");
      return;
    }
    state.currentUser = profile;
    await enterApp();
  } catch (error) {
    console.warn("Could not restore session:", error);
    showAuth();
    $("authError").textContent = "Could not verify your saved session. Sign in again when your connection is available.";
  }
}

async function enterApp() {
  $("authScreen").classList.add("hidden");
  $("appShell").classList.remove("hidden");
  updateAccountUI();
  document.querySelectorAll(".admin-nav").forEach((node) => node.classList.toggle("hidden", !isAdmin()));
  if (!state.initialLoadComplete) renderInitialSkeletons();
  await refreshData(false);
  startLiveSync();
  bindNativeAppExperience();
  await registerNativePush();
  navigateTo("explore");
  if (state.pendingAppUrl) void handleAppUrl(state.pendingAppUrl);
}

async function refreshData(silent = true) {
  if (!state.currentUser || state.refreshing) return;
  state.refreshing = true;
  try {
    const requests = [rtdbGet("listings"), rtdbGet("requests"), rtdbGet(`favorites/${currentUid()}`)];
    if (isAdmin()) requests.push(rtdbGet("users"), rtdbGet("reports"));
    const result = await Promise.all(requests);

    state.listings = recordsFromDatabaseMap(result[0], normalizeListingRecord)
      .sort((a, b) => (Number(b.updatedAt || b.createdAt) || 0) - (Number(a.updatedAt || a.createdAt) || 0));
    state.requests = recordsFromDatabaseMap(result[1], normalizeRequestRecord)
      .sort((a, b) => (Number(b.updatedAt || b.createdAt) || 0) - (Number(a.updatedAt || a.createdAt) || 0));
    state.favorites = Object.keys(result[2] || {}).filter((key) => Boolean(result[2][key]));
    if (isAdmin()) state.users = recordsFromDatabaseMap(result[3], (user, key) => ({
      ...user,
      uid: user.uid || user.userId || key,
      role: user.role || "member",
      status: user.status || "active",
      emailKey: user.emailKey || (user.email ? emailKey(user.email) : "")
    })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (isAdmin()) state.reports = Object.values(result[4] || {}).filter(Boolean).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    // Recheck member state periodically so an administrator can disable access.
    const latestProfileRecord = await rtdbGet(`users/${currentUid()}`);
    const latestProfile = latestProfileRecord ? { ...latestProfileRecord, uid: currentUid() } : null;
    if (!latestProfile || latestProfile.status === "disabled") {
      await signOut("This account is no longer active.");
      return;
    }
    state.currentUser = latestProfile;
    state.initialLoadComplete = true;
    state.dataLoadError = false;
    setSyncStatus(true, "Live data");
    updateAccountUI();
    await loadNotifications();
    renderAll();
    if (state.activeWorkflow && !$("modalWorkflow").classList.contains("hidden")) {
      const active = { ...state.activeWorkflow };
      const messageDraft = $("chatMsgInput")?.value || "";
      const checklistDraft = $("newPendingInput")?.value || "";
      const scrollPosition = $("workflowBody").scrollTop;
      openWorkflow(active.requestId, active.actorRole);
      if ($("chatMsgInput")) $("chatMsgInput").value = messageDraft;
      if ($("newPendingInput")) $("newPendingInput").value = checklistDraft;
      $("workflowBody").scrollTop = scrollPosition;
    }
    if (!silent) showToast("Marketplace data refreshed.");
  } catch (error) {
    console.warn("Dera Nepal sync:", error);
    setSyncStatus(false, "Connection issue");
    if (!state.initialLoadComplete) {
      state.dataLoadError = true;
      renderAll();
    }
    if (!silent) showToast(error.message || "Could not refresh the database.", true);
  } finally {
    state.refreshing = false;
  }
}

function updateAccountUI() {
  const user = state.currentUser;
  if (!user) return;
  const name = user.name || "Member";
  $("accountName").textContent = name;
  $("accountRole").textContent = isAdmin() ? "Administrator" : "Member account";
  $("accountInitial").textContent = name.trim().charAt(0).toUpperCase() || "D";
  $("menuAccountName").textContent = name;
  $("menuAccountEmail").textContent = user.email;
  $("accountNameInput").value = user.name || "";
  $("accountEmailInput").value = user.email || "";
  $("accountPhoneInput").value = user.phone || "";
  $("accountBioInput").value = user.bio || "";
  const photoUrl = user.photo?.url || user.avatarUrl || "";
  const initial = name.trim().charAt(0).toUpperCase() || "D";
  $("accountPhotoFrame").dataset.initial = initial;
  if (photoUrl) {
    $("accountInitial").innerHTML = `<img class="avatar-image" src="${escapeHtml(photoUrl)}" alt="" aria-hidden="true" />`;
    $("accountPhotoPreview").src = photoUrl;
    $("accountPhotoPreview").hidden = false;
  } else {
    $("accountInitial").textContent = initial;
    $("accountPhotoPreview").removeAttribute("src");
    $("accountPhotoPreview").hidden = true;
  }
  $("listingContactPreview").textContent = `Your listing will show your name and contact number: ${name} · +977 ${user.phone || ""}`;
  renderNotifications();
}

/* -------------------- Navigation -------------------- */
function navigateTo(view) {
  if (!["explore", "saved", "activity", "host", "admin"].includes(view) || (view === "admin" && !isAdmin())) return;
  state.activeView = view;
  document.querySelectorAll(".view").forEach((panel) => {
    const active = panel.id === `view-${view}`;
    panel.classList.toggle("active", active);
    if (active) {
      panel.classList.remove("view-entering");
      void panel.offsetWidth;
      panel.classList.add("view-entering");
    }
  });
  document.querySelectorAll("[data-view]").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  $("accountMenu").classList.add("hidden");
  $("accountMenuButton").setAttribute("aria-expanded", "false");
  closeNotificationPanel();
  renderAll();
  if (view === "saved") renderSaved();
  window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

function setHostTab(tab) {
  state.hostTab = tab;
  document.querySelectorAll(".subtab").forEach((button) => button.classList.toggle("active", button.dataset.hosttab === tab));
  $("hostListingsContainer").classList.toggle("hidden", tab !== "mylistings");
  $("hostIncomingContainer").classList.toggle("hidden", tab !== "incoming");
}

function setAdminTab(tab) {
  state.adminTab = tab;
  document.querySelectorAll(".admin-tab").forEach((button) => button.classList.toggle("active", button.dataset.adminTab === tab));
  document.querySelectorAll(".admin-pane").forEach((pane) => pane.classList.toggle("hidden", pane.id !== `adminPane${tab.charAt(0).toUpperCase()}${tab.slice(1)}`));
  renderAdminTabContent(tab);
}

/* -------------------- Listing cards and explore filters -------------------- */
function getStatusClass(status) {
  const value = String(status || "Available").toLowerCase();
  if (value.includes("rent") || value.includes("closed") || value.includes("removed")) return "status-rented";
  if (value.includes("pending") || value.includes("review")) return "status-pending";
  return "";
}

function getRequestStatusClass(status) {
  const value = String(status || "").toLowerCase();
  if (value.includes("declined") || value.includes("cancelled")) return "status-rented";
  if (value.includes("approved") || value.includes("scheduled") || value.includes("completed")) return "";
  return "status-pending";
}

function listingCardHtml(item, context = "explore") {
  const canManage = canManageListing(item);
  const type = item.type || "Rental space";
  const status = item.status || "Available";
  const images = listingImages(item);
  const cover = images[0];
  const favorite = state.favorites.includes(item.id);
  const distance = listingDistance(item);
  const actions = [`<button type="button" class="button button-primary button-small" data-action="view-listing" data-id="${escapeHtml(item.id)}">View details <span aria-hidden="true">→</span></button>`];
  if (canManage) {
    actions.push(`<button type="button" class="button button-outline button-small" data-action="edit-listing" data-id="${escapeHtml(item.id)}">Edit</button>`);
    actions.push(`<button type="button" class="button button-outline button-small" data-action="toggle-listing" data-id="${escapeHtml(item.id)}">${status === "Available" ? "Mark rented" : "Mark available"}</button>`);
    actions.push(`<button type="button" class="button button-danger button-small" data-action="delete-listing" data-id="${escapeHtml(item.id)}">Remove</button>`);
  }
  const statusLabel = status === "Available" ? "Available" : status;
  const facts = [item.bathKitchen, item.water, item.parking].filter((value) => value && value !== "Not specified").slice(0, 3);
  const photoMarkup = cover
    ? `<img class="listing-cover-image" src="${escapeHtml(cover.thumb || cover.url)}" alt="${escapeHtml(item.title || "Property photograph")}" width="640" height="400" loading="lazy" decoding="async" />`
    : `<div class="listing-photo-placeholder"><span>⌂</span><small>Photographs coming soon</small></div>`;
  return `
    <article class="listing-card">
      <button type="button" class="listing-photo-frame" data-action="view-listing" data-id="${escapeHtml(item.id)}" aria-label="View details for ${escapeHtml(item.title || "this space")}">
        ${photoMarkup}
        <span class="listing-photo-count">${images.length ? `${images.length} photo${images.length === 1 ? "" : "s"}` : "No photos"}</span>
      </button>
      <div class="listing-card-top"><span class="listing-kind">${escapeHtml(type)}</span><span class="status-pill ${getStatusClass(status)}">${escapeHtml(status === "Available" ? "Available" : statusLabel)}</span></div>
      <div class="listing-title-row"><h3><button type="button" class="listing-title-button" data-action="view-listing" data-id="${escapeHtml(item.id)}">${escapeHtml(item.title || "Untitled space")}</button></h3><button class="favorite-button ${favorite ? "is-saved" : ""}" type="button" aria-label="${favorite ? "Remove from saved" : "Save property"}" data-action="toggle-favorite" data-id="${escapeHtml(item.id)}">${favorite ? "♥" : "♡"}</button></div>
      <p class="listing-location"><span class="location-mark">⌖</span>${escapeHtml(item.location || "Area not specified")}, ${escapeHtml(item.city || "Nepal")}${distance !== null ? `<span class="listing-distance">${formatDistance(distance)}</span>` : ""}</p>
      <div class="listing-facts">${facts.map((fact) => `<span class="listing-fact">${escapeHtml(fact)}</span>`).join("") || `<span class="listing-fact">Details available on request</span>`}</div>
      <div class="listing-price-row"><div class="listing-price">${npr(item.rent)}<small>/ month</small></div>${listingHasOwnerIdentity(item) ? `<button class="listing-owner profile-link" type="button" data-action="open-listing-owner" data-id="${escapeHtml(item.id)}">${escapeHtml(item.ownerName || "Dera member")}</button>` : `<span class="listing-owner">${escapeHtml(item.ownerName || "Dera member")}</span>`}</div>
      <div class="listing-actions ${canManage ? "listing-actions-manage" : ""}">${actions.join("")}</div>
    </article>`;
}

function emptyStateHtml(title, message, buttonText = "", action = "", icon = "⌂", buttonId = "") {
  const idAttribute = buttonId ? ` id="${escapeHtml(buttonId)}"` : "";
  const actionAttribute = action ? ` data-action="${escapeHtml(action)}"` : "";
  return `<div class="empty-state"><div class="empty-illustration" aria-hidden="true"><span class="empty-illustration-halo"></span><span class="empty-mark">${escapeHtml(icon)}</span></div><div class="empty-state-copy"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p></div>${buttonText ? `<button type="button"${idAttribute}${actionAttribute} class="button button-primary button-small">${escapeHtml(buttonText)} <span aria-hidden="true">→</span></button>` : ""}</div>`;
}

function scheduleExploreRender() {
  if (exploreRenderFrame) cancelAnimationFrame(exploreRenderFrame);
  exploreRenderFrame = requestAnimationFrame(() => {
    exploreRenderFrame = 0;
    renderExplore();
  });
}

function renderExplore() {
  if (state.dataLoadError && !state.initialLoadComplete) {
    $("listingCountTitle").textContent = "Unable to load spaces";
    $("listingCount").textContent = "Offline";
    $("listingsContainer").innerHTML = loadErrorState();
    return;
  }
  const query = $("searchQuery").value.trim().toLowerCase();
  const city = $("cityFilter").value;
  const maxBudget = Number($("budgetFilter").value);
  state.nearbyRadius = Number($("nearbyRadius")?.value || state.nearbyRadius || 10);
  let filtered = state.listings.map((item) => ({ item, distance: state.nearbyPosition ? listingDistance(item) : null })).filter(({ item, distance }) => {
    if (state.activeType !== "ALL" && item.type !== state.activeType) return false;
    if (city !== "ALL" && String(item.city || "").toLowerCase() !== city.toLowerCase()) return false;
    if (Number(item.rent || 0) > maxBudget) return false;
    if (query) {
      const searchable = `${item.title || ""} ${item.location || ""} ${item.city || ""} ${item.type || ""} ${item.preferredTenant || ""} ${item.description || ""} ${item.amenities || ""}`.toLowerCase();
      if (!searchable.includes(query)) return false;
    }
    if (state.nearbyPosition && (distance === null || distance > state.nearbyRadius)) return false;
    return true;
  });
  if (state.nearbyPosition) filtered.sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
  filtered = filtered.map(({ item }) => item);
  $("listingCountTitle").textContent = state.nearbyPosition ? `Spaces within ${state.nearbyRadius} km` : (filtered.length ? "Spaces worth a look" : "No matching spaces");
  $("listingCount").textContent = `${filtered.length} ${filtered.length === 1 ? "result" : "results"}`;
  $("listingsContainer").innerHTML = filtered.length
    ? filtered.map((item) => listingCardHtml(item)).join("")
    : emptyStateHtml(
      state.nearbyPosition ? "No nearby spaces yet" : "Nothing matches those filters yet",
      state.nearbyPosition ? "Try a wider distance, or browse all of Nepal. Listings without a map location won't appear in nearby results." : "Try another area or budget, or clear your filters to see all current listings.",
      state.nearbyPosition ? "Browse all places" : "Reset filters",
      state.nearbyPosition ? "clear-nearby" : "clear-filters"
    );
}

function renderSaved() {
  const ids = new Set(state.favorites);
  const saved = state.listings.filter((listing) => ids.has(listing.id));
  $("savedCount").textContent = String(saved.length);
  $("savedListingsContainer").innerHTML = saved.length
    ? saved.map((item) => listingCardHtml(item, "saved")).join("")
    : emptyStateHtml("Your shortlist starts here", "Save a property while exploring and it will be waiting here when you're ready to compare.", "Explore spaces", "go-explore", "♡");
}

async function toggleFavorite(listingId) {
  if (!currentUid() || !listingId || state.actionLocks.has(`favorite:${listingId}`)) return;
  const key = `favorite:${listingId}`;
  state.actionLocks.add(key);
  try {
    if (state.favorites.includes(listingId)) {
      await rtdbDelete(`favorites/${currentUid()}/${listingId}`);
      state.favorites = state.favorites.filter((id) => id !== listingId);
      showToast("Removed from your saved spaces.");
    } else {
      await rtdbPut(`favorites/${currentUid()}/${listingId}`, true);
      state.favorites.push(listingId);
      showToast("Saved to your spaces.");
    }
    renderExplore();
    renderSaved();
  } catch (error) { showToast(error.message || "Could not update saved spaces.", true); }
  finally { state.actionLocks.delete(key); }
}

async function enableNearbySearch() {
  const button = $("btnNearMe");
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    const position = await getBrowserOrNativePosition();
    state.nearbyPosition = {
      latitude: Number(position.coords.latitude),
      longitude: Number(position.coords.longitude)
    };
    state.nearbyRadius = Number($("nearbyRadius").value || 10);
    $("nearbyStatus").textContent = `Showing properties near you · ${state.nearbyRadius} km`;
    button.classList.add("is-active");
    button.innerHTML = "⌖ Nearby is on";
    renderExplore();
    showToast("Nearby discovery is ready.");
  } catch (error) {
    showToast(error.message || "Could not access your location.", true);
  } finally {
    button.disabled = false;
    button.classList.remove("is-loading");
  }
}

async function captureListingLocation() {
  const button = $("btnCaptureListingLocation");
  if (button) { button.disabled = true; button.textContent = "Locating…"; }
  try {
    const position = await getBrowserOrNativePosition();
    const latitude = Number(position.coords.latitude);
    const longitude = Number(position.coords.longitude);
    // Keep a coarse public pin (~100 m) rather than publishing precise device coordinates.
    $("formNewListing").elements.latitude.value = latitude.toFixed(3);
    $("formNewListing").elements.longitude.value = longitude.toFixed(3);
    $("listingLocationStatus").textContent = `Approximate map location saved (${latitude.toFixed(3)}, ${longitude.toFixed(3)}). It will be used for nearby discovery.`;
    showToast("Approximate property location added.");
  } catch (error) {
    showToast(error.message || "Could not get location.", true);
  } finally {
    if (button) { button.disabled = false; button.textContent = "Use current location"; }
  }
}

function clearFilters() {
  state.nearbyPosition = null;
  $("nearbyStatus").textContent = "Explore places across Nepal";
  $("btnNearMe").classList.remove("is-active");
  $("btnNearMe").innerHTML = "⌖ Find near me";
  $("searchQuery").value = "";
  $("cityFilter").value = "ALL";
  $("budgetFilter").value = "99999999";
  state.activeType = "ALL";
  document.querySelectorAll("#typeFilters .filter-chip").forEach((button) => button.classList.toggle("active", button.dataset.type === "ALL"));
  renderExplore();
}

/* -------------------- Listing details and application requests -------------------- */
function openListingDetails(listingId) {
  const item = findListingById(listingId);
  if (!item) {
    showToast("This space is no longer available. Please refresh and try again.", true);
    return;
  }
  const canManage = canManageListing(item);
  const canApply = String(item.status || "Available").toLowerCase() === "available" && !canManage;
  const embeddedPhone = String(item.hostContact || "").match(/(?:\+977\s*)?(9[6-8]\d{8})/)?.[1] || "";
  const ownerPhone = normalisePhone(item.ownerPhone || item.phone || embeddedPhone);
  const contactButtons = !canManage && phoneIsNepali(ownerPhone)
    ? `<button type="button" class="button button-outline button-small" data-action="call-host" data-phone="${escapeHtml(ownerPhone)}">Call host</button><button type="button" class="button button-outline button-small" data-action="whatsapp-host" data-phone="${escapeHtml(ownerPhone)}">WhatsApp</button>`
    : "";
  const manageButtons = canManage
    ? `<button type="button" class="button button-outline button-small" data-action="edit-listing" data-id="${escapeHtml(item.id)}">Edit listing</button><button type="button" class="button button-outline button-small" data-action="toggle-listing" data-id="${escapeHtml(item.id)}">${String(item.status).toLowerCase() === "available" ? "Mark rented" : "Mark available"}</button><button type="button" class="button button-danger button-small" data-action="delete-listing" data-id="${escapeHtml(item.id)}">Remove listing</button>`
    : "";
  const questionFields = listingQuestions(item).map((question, index) => `
    <label class="form-field full-span">${escapeHtml(question)} *<input name="question_${index}" required maxlength="220" placeholder="Your answer" /></label>
  `).join("");

  $("detailTitle").textContent = item.type || "Rental space";
  $("detailBody").innerHTML = `
    <div class="detail-hero">
      <div class="detail-topline"><span class="listing-kind">${escapeHtml(item.type || "Rental space")}</span><span class="status-pill ${getStatusClass(item.status)}">${escapeHtml(item.status || "Available")}</span></div>
      <h3>${escapeHtml(item.title || "Untitled space")}</h3>
      <p><span class="location-mark">⌖</span> ${escapeHtml(item.location || "Area not specified")}, ${escapeHtml(item.city || "Nepal")}</p>
      <div class="detail-price">${npr(item.rent)}<small>per month</small></div>
    </div>
    <div class="detail-action-row"><button type="button" class="button button-outline button-small" data-action="share-listing" data-id="${escapeHtml(item.id)}">Share</button><button type="button" class="button button-outline button-small" data-action="toggle-favorite" data-id="${escapeHtml(item.id)}">${state.favorites.includes(item.id) ? "♥ Saved" : "♡ Save space"}</button>${item.latitude && item.longitude ? `<button type="button" class="button button-outline button-small" data-action="open-map" data-lat="${escapeHtml(item.latitude)}" data-lng="${escapeHtml(item.longitude)}">Open map</button>` : ""}${!canManage ? `<button type="button" class="button button-outline button-small" data-action="report-listing" data-id="${escapeHtml(item.id)}">Report listing</button>` : ""}${contactButtons}${manageButtons}</div>
    ${listingImages(item).length ? `<div class="detail-gallery">${listingImages(item).map((photo, index) => `<button type="button" class="detail-gallery-image" data-action="open-image" data-url="${escapeHtml(photo.url)}" aria-label="View photograph ${index + 1}"><img class="detail-photo-image" src="${escapeHtml(photo.thumb || photo.url)}" alt="${escapeHtml(item.title || "Property photo")} · photo ${index + 1}" width="480" height="360" loading="lazy" decoding="async" /></button>`).join("")}</div>` : `<div class="detail-gallery-empty">The host has not added property photographs yet.</div>`}
    <div class="detail-facts">
      <div class="detail-fact"><small>Security deposit</small><strong>${npr(item.deposit || 0)}</strong></div>
      <div class="detail-fact"><small>Bathroom / kitchen</small><strong>${escapeHtml(item.bathKitchen || "Not specified")}</strong></div>
      <div class="detail-fact"><small>Water supply</small><strong>${escapeHtml(item.water || "Not specified")}</strong></div>
      <div class="detail-fact"><small>Parking</small><strong>${escapeHtml(item.parking || "Not specified")}</strong></div>
      <div class="detail-fact"><small>Floor / facing</small><strong>${escapeHtml(item.floor || "Not specified")}</strong></div>
      <div class="detail-fact"><small>Utilities / internet</small><strong>${escapeHtml(item.utilities || "Not specified")}</strong></div>
      <div class="detail-fact"><small>House rules</small><strong>${escapeHtml(item.rules || "Not specified")}</strong></div>
      <div class="detail-fact"><small>Suitable for</small><strong>${escapeHtml(item.preferredTenant || "Not specified")}</strong></div>
    </div>
    <p class="detail-description">${escapeHtml(item.description || "The host has not added a description yet.")}</p>
    <div class="detail-host">Listed by ${listingHasOwnerIdentity(item) ? `<button type="button" class="profile-link" data-action="open-listing-owner" data-id="${escapeHtml(item.id)}"><strong>${escapeHtml(item.ownerName || "Dera member")}</strong></button>` : `<strong>${escapeHtml(item.ownerName || "Dera member")}</strong>`}${item.hostContact ? ` · ${escapeHtml(item.hostContact)}` : ""} · Added ${formatDate(item.createdAt)}</div>
    ${canApply ? `
      <section class="quick-message-panel" aria-labelledby="quickMessageTitle">
        <div><h3 id="quickMessageTitle">Have a question?</h3><p>Message the host directly before arranging a visit.</p></div>
        <form id="formQuickMessage" class="quick-message-form">
          <label class="sr-only" for="quickHostMessage">Message to the host</label>
          <textarea id="quickHostMessage" name="message" rows="2" maxlength="600" required placeholder="Ask about availability, facilities, house rules or anything else…"></textarea>
          <button type="submit" class="button button-primary button-small">Message host <span aria-hidden="true">→</span></button>
        </form>
      </section>
      <h3 class="modal-section-title">Request a visit or apply</h3>
      <form id="formApplyRequest" class="form-stack">
        <label class="form-field">Request type *<select name="requestType" required><option value="Physical Inspection First">Arrange a property visit</option><option value="Physical Inspection + Priority Hold">Visit and request a priority hold</option><option value="Direct Rental Application">Apply directly</option></select></label>
        <div class="form-grid-two">
          <label class="form-field">Your name<input value="${escapeHtml(state.currentUser.name)}" disabled /></label>
          <label class="form-field">Your phone<input value="+977 ${escapeHtml(state.currentUser.phone)}" disabled /></label>
        </div>
        <div class="form-grid-two">
          <label class="form-field">Who will stay? *<select name="occupants" required><option>Solo (1 Person)</option><option>Couple (2 People)</option><option>Nuclear Family</option><option>Friends / Students</option></select></label>
          <label class="form-field">Vehicle *<select name="vehicle"><option value="None">No vehicle</option><option value="1 Bike / Scooter">1 bike / scooter</option><option value="2 Bikes">2 bikes</option><option value="1 Car">1 car</option></select></label>
        </div>
        <label class="form-field">Occupation / college / workplace *<input name="occupation" required maxlength="100" placeholder="e.g. Student at ..." /></label>
        <div class="form-grid-two">
          <label class="form-field">Intended move-in date *<input type="date" name="moveInDate" required min="${new Date().toISOString().slice(0, 10)}" /></label>
          <label class="form-field">Expected stay *<select name="duration"><option>3 Months</option><option>6 Months</option><option selected>1 Year</option><option>2+ Years</option></select></label>
        </div>
        <label class="form-field">Preferred visit date and time *<input name="inspectionSlot" required maxlength="100" placeholder="e.g. Saturday morning" /></label>
        ${questionFields ? `<div class="workflow-panel"><h3>A few questions from the host</h3><div class="form-layout">${questionFields}</div></div>` : ""}
        <label class="form-field">Message to the host<textarea name="notes" rows="3" maxlength="700" placeholder="Introduce yourself or ask anything about the space."></textarea></label>
        <button class="button button-primary" type="submit">Send rental request <span aria-hidden="true">→</span></button>
      </form>
    ` : canManage ? `<div class="workflow-panel"><strong>This listing is under your control.</strong><p class="field-hint">Use the listing controls above to edit it, change availability or remove it.</p></div>` : `<div class="workflow-panel"><strong>This space is not currently accepting requests.</strong><p class="field-hint">You can still view, save, share or report this listing.</p></div>`}
  `;
  openModal("modalListingDetail");

  const quickMessageForm = $("formQuickMessage");
  if (quickMessageForm) quickMessageForm.addEventListener("submit", (event) => startPropertyConversation(event, item));
  const form = $("formApplyRequest");
  if (form) form.addEventListener("submit", (event) => submitRentalRequest(event, item));
}

async function submitRentalRequest(event, listing) {
  event.preventDefault();
  if (!state.currentUser) return;
  const lock = `rental-request:${listing.id}`;
  if (state.actionLocks.has(lock)) return;
  state.actionLocks.add(lock);
  const form = event.currentTarget;
  const submitButton = form.querySelector("button[type='submit']");
  if (submitButton) { submitButton.disabled = true; submitButton.textContent = "Sending request…"; }
  const formData = new FormData(form);
  const answers = listingQuestions(listing).map((_, index) => String(formData.get(`question_${index}`) || "").trim());
  const requestId = randomId("req");
  const now = Date.now();
  let listingOwnerUid = "";
  const request = {
    id: requestId,
    createdAt: now,
    updatedAt: now,
    listingId: listing.id,
    listingOwnerId: listingOwnerUid,
    listingTitle: listing.title || "Rental space",
    seekerId: currentUid(),
    seekerName: state.currentUser.name,
    seekerEmail: state.currentUser.email,
    seekerPhone: state.currentUser.phone,
    requestType: formData.get("requestType"),
    occupants: formData.get("occupants"),
    occupation: String(formData.get("occupation") || "").trim(),
    moveInDate: formData.get("moveInDate"),
    duration: formData.get("duration"),
    vehicle: formData.get("vehicle"),
    inspectionSlot: String(formData.get("inspectionSlot") || "").trim(),
    answers,
    notes: String(formData.get("notes") || "").trim(),
    status: "Inspection Requested",
    checklist: [
      { text: "Physical / video property inspection completed", done: false },
      { text: "Citizenship / identification checked by the parties", done: false },
      { text: "Security deposit and payment terms agreed", done: false },
      { text: "Utility meter readings recorded", done: false },
      { text: "Rental agreement and house rules signed", done: false }
    ],
    messages: [{
      sender: "Seeker", senderId: currentUid(), name: state.currentUser.name,
      text: `Requested: ${formData.get("requestType")}. Preferred visit: ${formData.get("inspectionSlot")}.`,
      createdAt: now
    }]
  };

  try {
    listingOwnerUid = await resolveListingOwnerUid(listing).catch(() => "");
    request.listingOwnerId = listingOwnerUid;
    await rtdbPut(`requests/${requestId}`, request);
    state.requests.unshift(request);
    void createNotification(listingOwnerUid, {
      title: "New rental request",
      message: `${request.seekerName} sent a request for ${request.listingTitle}.`,
      kind: "request", view: "host", entityType: "request", entityId: requestId
    });
    closeModal("modalListingDetail");
    renderAll();
    showToast("Your request has been sent to the host.");
  } catch (error) {
    showToast(error.message || "Could not send your request.", true);
    if (submitButton) { submitButton.disabled = false; submitButton.textContent = "Send rental request →"; }
  } finally {
    state.actionLocks.delete(lock);
  }
}

async function startPropertyConversation(event, listing) {
  event.preventDefault();
  if (!state.currentUser || !listing || canManageListing(listing)) return;
  const lock = `property-message:${listing.id}`;
  if (state.actionLocks.has(lock)) return;
  const form = event.currentTarget;
  const input = form.elements.message;
  const text = String(input?.value || "").trim();
  if (text.length < 2) { showToast("Write a short message before sending.", true); input?.focus(); return; }
  state.actionLocks.add(lock);
  const button = form.querySelector("button[type='submit']");
  if (button) { button.disabled = true; button.textContent = "Sending…"; }
  try {
    const listingOwnerUid = await resolveListingOwnerUid(listing);
    const requestId = randomId("req");
    const now = Date.now();
    const messageId = randomId("msg");
    const message = {
      id: messageId, requestId, sender: "Seeker", senderId: currentUid(),
      name: state.currentUser.name, text: text.slice(0, 600), createdAt: now,
      readBy: { [currentUid()]: true }
    };
    const request = {
      id: requestId, createdAt: now, updatedAt: now,
      listingId: listing.id, listingOwnerId: listingOwnerUid,
      listingTitle: listing.title || "Rental space", seekerId: currentUid(),
      seekerName: state.currentUser.name, seekerEmail: state.currentUser.email,
      seekerPhone: state.currentUser.phone, requestType: "Property question",
      occupants: "", occupation: "", moveInDate: "", duration: "",
      vehicle: "", inspectionSlot: "", answers: [], notes: "",
      status: "Message sent", checklist: [], messages: [message],
      lastMessage: text.slice(0, 120), lastMessageAt: now, lastMessageBy: currentUid()
    };
    await rtdbPatchRoot({
      [`requests/${requestId}`]: request,
      [`messages/${requestId}/${messageId}`]: message
    });
    state.messagesByRequest[requestId] = { [messageId]: message };
    state.requests.unshift(request);
    void createNotification(listingOwnerUid, {
      title: "New property message",
      message: `${request.seekerName} sent you a message about ${request.listingTitle}.`,
      kind: "message", view: "host", entityType: "request", entityId: requestId
    });
    closeModal("modalListingDetail");
    renderAll();
    openWorkflow(requestId, "Seeker");
    showToast("Your message has been sent to the host.");
  } catch (error) {
    showToast(error.message || "Could not send your message. Please try again.", true);
  } finally {
    state.actionLocks.delete(lock);
    if (button?.isConnected) { button.disabled = false; button.textContent = "Message host →"; }
  }
}

/* -------------------- My activity and host workspace -------------------- */
function requestCardHtml(request, actorRole) {
  const completed = (request.checklist || []).filter((item) => item.done).length;
  const total = (request.checklist || []).length;
  const owner = findListingById(request.listingId);
  const dateText = request.createdAt ? formatDate(request.createdAt) : "Date not available";
  return `
    <article class="request-card">
      <div class="request-card-header"><span class="listing-kind">${escapeHtml(request.requestType || "Rental enquiry")}</span><span class="status-pill ${getRequestStatusClass(request.status)}">${escapeHtml(request.status || "Pending")}</span></div>
      <h3>${escapeHtml(request.listingTitle || owner?.title || "Rental request")}</h3>
      <div class="request-meta">
        <span>Applicant: <strong>${escapeHtml(request.seekerName || "Member")}</strong></span>
        <span>Move-in: ${escapeHtml(request.moveInDate || "Not set")}</span>
        <span>Visit: ${escapeHtml(request.inspectionSlot || "Not set")}</span>
        <span>Handover: ${completed}/${total}</span>
      </div>
      <div class="request-card-footer"><small>${actorRole === "Seeker" ? "Request sent" : `Applicant phone: +977 ${escapeHtml(request.seekerPhone || "—")}`} · ${dateText}</small><div class="listing-actions"><button class="button button-outline button-small" data-action="open-workflow" data-id="${escapeHtml(request.id)}" data-role="${actorRole}">Open request <span aria-hidden="true">→</span></button>${actorRole === "Admin" ? `<button class="button button-danger button-small" data-action="delete-request" data-id="${escapeHtml(request.id)}">Delete</button>` : ""}</div></div>
    </article>`;
}

function renderRequests() {
  if (state.dataLoadError && !state.initialLoadComplete) {
    $("myRequestsContainer").innerHTML = loadErrorState();
    return;
  }
  const mine = state.requests.filter((request) => request.seekerId === currentUid());
  $("myRequestsCount").textContent = mine.length;
  $("myRequestsContainer").innerHTML = mine.length
    ? mine.map((request) => requestCardHtml(request, "Seeker")).join("")
    : emptyStateHtml("No rental requests yet", "When you enquire about a room, flat or shared space, you will be able to follow the conversation here.", "Explore spaces", "go-explore");
}

function renderHost() {
  if (state.dataLoadError && !state.initialLoadComplete) {
    $("hostSummary").innerHTML = "";
    $("hostListingsContainer").innerHTML = loadErrorState();
    $("hostIncomingContainer").innerHTML = loadErrorState();
    return;
  }
  const mine = state.listings.filter((listing) => listingBelongsToCurrentUser(listing));
  const mineIds = new Set(mine.map((listing) => listing.id));
  const incoming = state.requests.filter((request) => request.listingOwnerId === currentUid() || mineIds.has(request.listingId));
  const available = mine.filter((listing) => listing.status === "Available").length;
  $("myListingsCount").textContent = mine.length;
  $("incomingCount").textContent = incoming.length;
  $("hostSummary").innerHTML = `
    <div class="host-summary-card"><span>Your listings</span><strong>${mine.length}</strong></div>
    <div class="host-summary-card"><span>Currently available</span><strong>${available}</strong></div>
    <div class="host-summary-card"><span>New enquiries</span><strong>${incoming.length}</strong></div>`;
  $("hostListingsContainer").innerHTML = mine.length
    ? mine.map((listing) => listingCardHtml(listing, "host")).join("")
    : emptyStateHtml("You have not listed a space", "Create a listing to let people around Nepal know about a room, flatmate spot, flat or home you have available.", "List your first space", "new-listing", "⌂", "btnCreateFirstListing");
  $("hostIncomingContainer").innerHTML = incoming.length
    ? incoming.map((request) => requestCardHtml(request, "Host")).join("")
    : emptyStateHtml("No enquiries yet", "When someone requests a visit or applies for one of your spaces, the details will appear here.");
  setHostTab(state.hostTab);
}

/* -------------------- Native image selection and previews -------------------- */
function addPendingPhoto(file) {
  if (!file || !String(file.type || "").startsWith("image/")) return;
  const existingCount = state.editingImages.length + state.pendingPhotos.length;
  if (existingCount >= APP_CONFIG.maxListingPhotos) {
    showToast(`A listing can have up to ${APP_CONFIG.maxListingPhotos} photographs.`, true);
    return;
  }
  if (file.size > APP_CONFIG.imgbbMaxBytes) {
    showToast(`${file.name || "This photo"} is larger than 32 MB.`, true);
    return;
  }
  const previewUrl = createObjectUrl(file);
  state.pendingPhotos.push({ id: randomId("pending-photo"), file, previewUrl, name: file.name || "Property photo" });
  renderListingPhotoPreview();
}

function renderListingPhotoPreview() {
  const gallery = $("listingPhotoPreview");
  if (!gallery) return;
  const existing = state.editingImages.map((photo, index) => ({
    ...photo, source: "existing", index, key: `existing:${photo.id || photo.url || index}`
  }));
  const pending = state.pendingPhotos.map((photo, index) => ({
    ...photo, source: "pending", index, key: `pending:${photo.id}`
  }));
  const photos = [...existing, ...pending];
  if (!state.coverPhotoKey && photos.length) state.coverPhotoKey = photos[0].key;
  const coverIndex = photos.findIndex((photo) => photo.key === state.coverPhotoKey);
  const ordered = coverIndex > 0 ? [photos[coverIndex], ...photos.filter((_, index) => index !== coverIndex)] : photos;
  $("photoCountLabel").textContent = `${photos.length} / ${APP_CONFIG.maxListingPhotos}`;
  gallery.innerHTML = ordered.length ? ordered.map((photo, index) => `
    <div class="photo-preview-item ${index === 0 ? "is-cover" : ""}">
      <img class="photo-preview-image" src="${escapeHtml(photo.source === "existing" ? (photo.thumb || photo.url) : photo.previewUrl)}" alt="Property photograph ${index + 1}" width="480" height="360" decoding="async" />
      ${index === 0 ? `<span class="photo-cover-label">Cover photo</span>` : ""}
      <div class="photo-preview-actions">
        <button type="button" data-action="set-photo-cover" data-photo-key="${escapeHtml(photo.key)}" ${index === 0 ? "disabled" : ""}>${index === 0 ? "Cover" : "Make cover"}</button>
        <button type="button" data-action="remove-photo" data-source="${photo.source}" data-index="${photo.index}">Remove</button>
        ${photo.source === "existing" && photo.deleteUrl ? `<button type="button" data-action="delete-imgbb-photo" data-index="${photo.index}">Delete on ImgBB</button>` : ""}
      </div>
    </div>`).join("") : `<div class="photo-preview-empty"><span>▧</span><strong>No photographs selected</strong><small>Add up to 10 photos of the actual space.</small></div>`;
}

function setCoverPhoto(photoKey) {
  if (!photoKey || state.coverPhotoKey === photoKey) return;
  state.coverPhotoKey = photoKey;
  renderListingPhotoPreview();
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
}

function removeListingPhoto(source, index) {
  if (source === "pending") {
    const [removed] = state.pendingPhotos.splice(index, 1);
    if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
  } else {
    const removed = state.editingImages[index];
    state.editingImages.splice(index, 1);
    if (removed?.url) showToast("Photo removed from this listing. Use ‘Delete on ImgBB’ for remote deletion.");
  }
  const photos = [
    ...state.editingImages.map((photo, i) => ({ key: `existing:${photo.id || photo.url || i}` })),
    ...state.pendingPhotos.map((photo) => ({ key: `pending:${photo.id}` }))
  ];
  if (!photos.some((photo) => photo.key === state.coverPhotoKey)) state.coverPhotoKey = photos[0]?.key || "";
  renderListingPhotoPreview();
}

async function deleteImgBBPhoto(index) {
  const photo = state.editingImages[index];
  if (!photo?.deleteUrl) return showToast("ImgBB did not return a deletion link for this photo.", true);
  if (!window.confirm("Open ImgBB’s deletion link for this photo? This may permanently remove the remote image.")) return;
  await openExternalUrl(photo.deleteUrl);
  showToast("ImgBB deletion link opened. Confirm the deletion on ImgBB.");
}

async function chooseListingPhotos() {
  if (isNative()) {
    const result = await Camera.pickImages({ quality: 90, limit: Math.max(1, APP_CONFIG.maxListingPhotos - state.editingImages.length - state.pendingPhotos.length) });
    for (const photo of result.photos || []) {
      if (!photo.webPath) continue;
      const response = await fetch(photo.webPath);
      addPendingPhoto(imageToFile(await response.blob(), `dera-property-${Date.now()}-${state.pendingPhotos.length + 1}.jpg`));
    }
    return;
  }
  $("listingPhotosInput").click();
}

async function captureListingPhoto() {
  const photo = await Camera.getPhoto({
    quality: 90,
    allowEditing: true,
    resultType: CameraResultType.Uri,
    source: CameraSource.Camera
  });
  if (!photo.webPath) throw new Error("The camera did not return a photograph.");
  const response = await fetch(photo.webPath);
  addPendingPhoto(imageToFile(await response.blob(), `dera-camera-${Date.now()}.jpg`));
}

async function uploadPendingListingPhotos() {
  if (!state.pendingPhotos.length) return state.editingImages;
  if (uploadBusy) throw new Error("A photo upload is already in progress.");
  uploadBusy = true;
  $("listingSubmitButton").disabled = true;
  $("btnChooseListingPhotos").disabled = true;
  $("btnCaptureListingPhoto").disabled = true;
  try {
    setUploadProgress(0, "Preparing your photographs", "Optimising images for a faster upload…");
    const pendingSnapshot = [...state.pendingPhotos];
    const prepared = [];
    for (const item of pendingSnapshot) prepared.push({ item, file: await optimiseImage(item.file, 2048, 0.86) });
    const totalBytes = prepared.reduce((sum, item) => sum + item.file.size, 0) || 1;
    let completedBytes = 0;
    const selectedCoverId = state.coverPhotoKey.startsWith("pending:") ? state.coverPhotoKey.slice("pending:".length) : "";

    for (let index = 0; index < prepared.length; index += 1) {
      const { item, file } = prepared[index];
      const result = await uploadToImgBB(file, (loaded, total) => {
        const transferFraction = total > 0 ? Math.max(0, Math.min(1, loaded / total)) : 0;
        const uploadedBytes = file.size * transferFraction;
        const percent = Math.round(((completedBytes + uploadedBytes) / totalBytes) * 100);
        setUploadProgress(percent, "Uploading property photographs", `Photo ${index + 1} of ${prepared.length} · ${percent}% transferred`);
      });
      result.localKey = item.id;
      const pendingIndex = state.pendingPhotos.findIndex((candidate) => candidate.id === item.id);
      if (pendingIndex >= 0) state.pendingPhotos.splice(pendingIndex, 1);
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      if (item.id === selectedCoverId) {
        state.editingImages.unshift(result);
        state.coverPhotoKey = `existing:${result.id || result.url || 0}`;
      } else {
        state.editingImages.push(result);
        if (!state.coverPhotoKey && state.editingImages[0]) {
          state.coverPhotoKey = `existing:${state.editingImages[0].id || state.editingImages[0].url || 0}`;
        }
      }
      completedBytes += file.size;
      setUploadProgress((completedBytes / totalBytes) * 100, "Uploading property photographs", `${index + 1} of ${prepared.length} photographs uploaded`);
      renderListingPhotoPreview();
    }
    setUploadProgress(100, "Upload complete", "Your photographs are ready to be saved with this listing.");
    return state.editingImages;
  } finally {
    uploadBusy = false;
    $("btnChooseListingPhotos").disabled = false;
    $("btnCaptureListingPhoto").disabled = false;
  }
}

async function uploadAvatar(file) {
  if (!file || state.actionLocks.has("avatar-upload")) return;
  const button = $("btnSaveAccount");
  state.actionLocks.add("avatar-upload");
  button.disabled = true;
  $("btnChooseAvatar").disabled = true;
  $("btnCaptureAvatar").disabled = true;
  const panel = $("avatarUploadProgress");
  panel?.classList.remove("hidden");
  $("avatarUploadProgressTitle").textContent = "Preparing profile photo";
  $("avatarUploadProgressPercent").textContent = "0%";
  $("avatarUploadProgressBar").style.width = "0%";
  $("avatarUploadProgressDetail").textContent = "Optimising the image for a faster upload…";
  try {
    const optimised = await optimiseImage(file, 1024, 0.84);
    if (optimised.size > APP_CONFIG.maxProfilePhotoBytes) throw new Error("Profile photos must be smaller than 12 MB after optimisation.");
    const result = await uploadToImgBB(optimised, (loaded, total) => {
      const fraction = total > 0 ? Math.max(0, Math.min(1, loaded / total)) : 0;
      const percent = Math.round(fraction * 100);
      $("avatarUploadProgressTitle").textContent = "Uploading profile photo";
      $("avatarUploadProgressPercent").textContent = `${percent}%`;
      $("avatarUploadProgressBar").style.width = `${percent}%`;
      $("avatarUploadProgressTrack")?.setAttribute("aria-valuenow", String(percent));
      $("avatarUploadProgressDetail").textContent = "Uploading to ImgBB. Please keep Dera Nepal open until it finishes.";
    });
    state.pendingAvatar = result;
    $("accountPhotoPreview").src = result.url;
    $("accountPhotoPreview").hidden = false;
    $("avatarUploadProgressTitle").textContent = "Upload complete";
    $("avatarUploadProgressPercent").textContent = "100%";
    $("avatarUploadProgressBar").style.width = "100%";
    $("avatarUploadProgressTrack")?.setAttribute("aria-valuenow", "100");
    $("avatarUploadProgressDetail").textContent = "Uploaded to ImgBB. Save your profile to apply this photo.";
    showToast("Profile photo uploaded. Save your profile to apply it.");
  } catch (error) {
    panel?.classList.add("hidden");
    showToast(error.message || "Could not upload the profile photo.", true);
  } finally {
    state.actionLocks.delete("avatar-upload");
    button.disabled = false;
    $("btnChooseAvatar").disabled = state.actionLocks.has("avatar-picker");
    $("btnCaptureAvatar").disabled = false;
  }
}

/* -------------------- Listing create/edit and host controls -------------------- */
async function openListingForm(listingId = null) {
  if (!state.currentUser) {
    showToast("Please sign in again to manage your spaces.", true);
    return;
  }
  if (state.actionLocks.has("listing-form-open")) return;
  state.actionLocks.add("listing-form-open");
  try {
    editingListingId = listingId;
    const form = $("formNewListing");
    form.reset();
    state.pendingPhotos.forEach((photo) => photo.previewUrl && URL.revokeObjectURL(photo.previewUrl));
    state.pendingPhotos = [];
    const listing = listingId ? findListingById(listingId) : null;
    if (listingId && !listing) {
      showToast("This listing is no longer available. Refresh your spaces and try again.", true);
      return;
    }
    if (listing && !canManageListing(listing)) {
      showToast("You do not have permission to edit this listing.", true);
      return;
    }
    editingListingId = listing?.id || null;

    // Render the editor immediately from the listing snapshot. Private ImgBB
    // deletion metadata is optional and must never hold the entire form hostage
    // when the database is slow or the member is offline.
    state.editingImages = listing ? listingImages(listing).map((photo) => ({ ...photo })) : [];
    state.coverPhotoKey = state.editingImages[0]
      ? `existing:${state.editingImages[0].id || state.editingImages[0].url || 0}`
      : "";

    if (listing) {
      Object.entries({
        title: listing.title, type: listing.type, city: listing.city, location: listing.location,
        latitude: listing.latitude ?? "", longitude: listing.longitude ?? "",
        rent: listing.rent, deposit: listing.deposit, floor: listing.floor, bathKitchen: listing.bathKitchen,
        water: listing.water, parking: listing.parking, utilities: listing.utilities, rules: listing.rules,
        preferredTenant: listing.preferredTenant, questions: listingQuestions(listing).join("\n"), description: listing.description
      }).forEach(([key, value]) => { if (form.elements[key]) form.elements[key].value = value ?? ""; });
    } else {
      form.elements.city.value = "Kathmandu";
    }
    $("listingLocationStatus").textContent = listing?.latitude && listing?.longitude
      ? `Approximate map location saved (${listing.latitude}, ${listing.longitude}).`
      : "Add an approximate map location to help people find spaces nearby.";
    renderListingPhotoPreview();
    hideUploadProgress();
    $("listingFormTitle").textContent = listing ? "Edit listing" : "List a space";
    $("listingSubmitButton").innerHTML = listing ? "Save changes <span aria-hidden='true'>→</span>" : "Publish listing <span aria-hidden='true'>→</span>";
    $("listingContactPreview").textContent = `Your listing will show your name and contact number: ${state.currentUser.name} · +977 ${state.currentUser.phone}`;
    openModal("modalNewListing");
    if (listing) void hydrateListingImageDeleteLinks(listing);
  } finally {
    state.actionLocks.delete("listing-form-open");
  }
}

async function hydrateListingImageDeleteLinks(listing) {
  const editingId = String(listing?.id || "");
  if (!editingId) return;
  try {
    const ownerUid = await resolveListingOwnerUid(listing);
    if (!ownerUid) return;
    const privateDeleteLinks = await rtdbGet(`imageDeleteLinks/${ownerUid}/${editingId}`);
    if (editingListingId !== editingId || $("modalNewListing")?.classList.contains("hidden")) return;
    state.editingImages = state.editingImages.map((photo, index) => ({
      ...photo,
      // Deletion URLs stay in the owner's private record, never on the public listing.
      deleteUrl: privateDeleteLinks?.[imageDeleteKey(photo, index)] || photo.deleteUrl || ""
    }));
    renderListingPhotoPreview();
  } catch (error) {
    console.warn("Could not load ImgBB deletion links for this listing:", error);
  }
}

async function submitListingForm(event) {
  event.preventDefault();
  if (!state.currentUser) return;
  const form = event.currentTarget;
  const fd = new FormData(form);
  const existing = editingListingId ? findListingById(editingListingId) : null;
  if (editingListingId && !existing) {
    showToast("This listing could not be found. Close the form and refresh My spaces.", true);
    return;
  }
  if (existing && !canManageListing(existing)) {
    showToast("You do not have permission to change this listing.", true);
    return;
  }

  const button = $("listingSubmitButton");
  if (state.actionLocks.has("listing-save") || button.dataset.processing === "true" || uploadBusy) return;
  state.actionLocks.add("listing-save");
  button.dataset.processing = "true";
  button.disabled = true;
  button.textContent = state.pendingPhotos.length ? "Uploading photos…" : "Saving…";

  try {
    const questions = String(fd.get("questions") || "").split("\n").map((question) => question.trim()).filter(Boolean).slice(0, 12);
    const id = existing?.id || randomId("lst");
    const resolvedExistingOwner = existing ? await resolveListingOwnerUid(existing).catch(() => "") : currentUid();
    const ownerFields = listingOwnerFieldsForSave(existing, state.currentUser, resolvedExistingOwner);
    const payload = {
      id,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
      ...ownerFields,
      title: String(fd.get("title") || "").trim(),
      type: fd.get("type"),
      city: fd.get("city"),
      location: String(fd.get("location") || "").trim(),
      latitude: fd.get("latitude") ? Number(fd.get("latitude")) : null,
      longitude: fd.get("longitude") ? Number(fd.get("longitude")) : null,
      images: state.editingImages.map(publicImageMetadata),
      rent: Number(fd.get("rent")),
      deposit: Number(fd.get("deposit") || 0),
      floor: String(fd.get("floor") || "").trim() || "Not specified",
      bathKitchen: fd.get("bathKitchen"),
      water: fd.get("water"),
      parking: fd.get("parking"),
      utilities: String(fd.get("utilities") || "").trim() || "Not specified",
      rules: String(fd.get("rules") || "").trim() || "Not specified",
      preferredTenant: String(fd.get("preferredTenant") || "").trim() || "Not specified",
      status: existing?.status || "Available",
      questions,
      description: String(fd.get("description") || "").trim()
    };

    const readyImages = await uploadPendingListingPhotos();
    state.editingImages = orderListingImagesForCover(readyImages, state.coverPhotoKey);
    payload.images = state.editingImages.map(publicImageMetadata);
    payload.updatedAt = Date.now();
    await rtdbPut(`listings/${id}`, payload);
    const deleteLinks = Object.fromEntries(state.editingImages
      .map((photo, index) => [imageDeleteKey(photo, index), photo.deleteUrl])
      .filter(([, deleteUrl]) => Boolean(deleteUrl)));
    const canStorePrivateImageLinks = Boolean(payload.ownerId && /^[A-Za-z0-9_-]+$/.test(payload.ownerId));
    if (canStorePrivateImageLinks && Object.keys(deleteLinks).length) {
      await rtdbPut(`imageDeleteLinks/${payload.ownerId}/${id}`, deleteLinks);
    } else if (canStorePrivateImageLinks) {
      await rtdbDelete(`imageDeleteLinks/${payload.ownerId}/${id}`).catch(() => {});
    }

    const index = state.listings.findIndex((item) => item.id === id || item.legacyId === id);
    if (index >= 0) state.listings[index] = normalizeListingRecord(payload, id);
    else state.listings.unshift(normalizeListingRecord(payload, id));
    editingListingId = null;
    closeModal("modalNewListing");
    renderAll();
    showToast(existing ? "Listing updated." : "Your space is now listed.");
  } catch (error) {
    showToast(error.message || "Could not save this listing.", true);
  } finally {
    hideUploadProgress();
    state.actionLocks.delete("listing-save");
    button.disabled = false;
    button.dataset.processing = "false";
    button.innerHTML = existing ? "Save changes →" : "Publish listing →";
  }
}

async function toggleListingStatus(listingId) {
  const listing = findListingById(listingId);
  const canonicalId = listing?.id || String(listingId || "");
  const lock = `listing-status:${canonicalId}`;
  if (!listing) {
    showToast("We could not find this property. Refresh My Spaces and try again.", true);
    return;
  }
  if (!canManageListing(listing)) {
    showToast("Only the listing owner or administrator can change this space.", true);
    return;
  }
  if (state.actionLocks.has(lock)) return;
  state.actionLocks.add(lock);
  const nextStatus = String(listing.status || "Available").toLowerCase() === "available" ? "Rented" : "Available";
  try {
    await rtdbPatch(`listings/${canonicalId}`, { status: nextStatus, updatedAt: Date.now() });
    listing.status = nextStatus;
    listing.updatedAt = Date.now();
    renderAll();
    if (!$("modalListingDetail")?.classList.contains("hidden")) openListingDetails(canonicalId);
    showToast(nextStatus === "Rented" ? "This space is now marked as rented." : "This space is available again.");
  } catch (error) { showToast(error.message || "Could not update listing.", true); }
  finally { state.actionLocks.delete(lock); }
}

function confirmInApp({ title = "Are you sure?", message = "This action cannot be undone.", confirmLabel = "Continue", danger = false } = {}) {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "action-confirm-backdrop";
    backdrop.setAttribute("role", "presentation");
    const dialog = document.createElement("section");
    dialog.className = "action-confirm-dialog";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "actionConfirmTitle");
    dialog.setAttribute("aria-describedby", "actionConfirmMessage");
    const heading = document.createElement("h2");
    heading.id = "actionConfirmTitle";
    heading.textContent = title;
    const copy = document.createElement("p");
    copy.id = "actionConfirmMessage";
    copy.textContent = message;
    const actions = document.createElement("div");
    actions.className = "action-confirm-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button button-outline";
    cancel.textContent = "Cancel";
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = `button ${danger ? "button-danger" : "button-primary"}`;
    confirm.textContent = confirmLabel;
    actions.append(cancel, confirm);
    dialog.append(heading, copy, actions);
    backdrop.append(dialog);
    document.body.append(backdrop);
    document.body.classList.add("confirm-open");
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      backdrop.remove();
      if (!document.querySelector(".action-confirm-backdrop")) document.body.classList.remove("confirm-open");
      document.removeEventListener("keydown", onKeyDown, true);
      resolve(value);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") { event.preventDefault(); finish(false); }
      if (event.key === "Enter" && document.activeElement === confirm) { event.preventDefault(); finish(true); }
    };
    cancel.addEventListener("click", () => finish(false));
    confirm.addEventListener("click", () => finish(true));
    backdrop.addEventListener("click", (event) => { if (event.target === backdrop) finish(false); });
    document.addEventListener("keydown", onKeyDown, true);
    requestAnimationFrame(() => cancel.focus());
  });
}

async function deleteListing(listingId) {
  const listing = findListingById(listingId);
  const canonicalId = listing?.id || String(listingId || "");
  const lock = `listing-delete:${canonicalId}`;
  if (!listing) {
    showToast("We could not find this property. Refresh My Spaces and try again.", true);
    return;
  }
  if (!canManageListing(listing)) {
    showToast("Only the listing owner or administrator can remove this space.", true);
    return;
  }
  if (state.actionLocks.has(lock)) return;
  const confirmed = await confirmInApp({
    title: "Remove this property?",
    message: `“${listing.title || "This listing"}” will be removed from Dera Nepal. This cannot be undone.`,
    confirmLabel: "Remove property",
    danger: true
  });
  if (!confirmed) return;
  state.actionLocks.add(lock);
  try {
    const imageOwnerUid = await resolveListingOwnerUid(listing).catch(() => "");
    await rtdbDelete(`listings/${canonicalId}`);
    if (imageOwnerUid) await rtdbDelete(`imageDeleteLinks/${imageOwnerUid}/${canonicalId}`).catch(() => {});
    state.listings = state.listings.filter((item) => item.id !== canonicalId);
    renderAll();
    if (!$("modalListingDetail").classList.contains("hidden")) closeModal("modalListingDetail");
    showToast("Listing removed from Dera Nepal.");
  } catch (error) { showToast(error.message || "Could not remove listing.", true); }
  finally { state.actionLocks.delete(lock); }
}

/* -------------------- Member profiles and community safety -------------------- */
function listingBelongsToMember(listing, member) {
  if (!listing || !member) return false;
  const memberTokens = new Set([
    member.uid, member.userId, member.id, member.accountId, member.memberId,
    member.email, member.emailKey, member.email ? emailKey(member.email) : ""
  ].map((value) => String(value || "").trim().toLowerCase()).filter(Boolean));
  if (listingOwnerReferences(listing).some((reference) => memberTokens.has(reference))) return true;
  const memberEmail = String(member.email || "").trim().toLowerCase();
  if (memberEmail && listingOwnerEmail(listing) === memberEmail) return true;
  return phoneAndNameMatch(member, listing);
}

async function openListingOwnerProfile(listingId) {
  const listing = findListingById(listingId);
  if (!listing) return showToast("This property is no longer available.", true);
  if (listingBelongsToCurrentUser(listing)) return openPublicProfile(currentUid());
  const references = listingOwnerReferences(listing).filter((reference) => reference && !reference.includes("@"));
  for (const reference of references) {
    try {
      const profile = await rtdbGet(`users/${reference}`);
      if (profile) return openPublicProfile(profile.uid || profile.userId || reference, profile);
    } catch (_) { /* Try the remaining legacy owner identifiers. */ }
  }
  const email = listingOwnerEmail(listing) || listingOwnerReferences(listing).find((reference) => reference.includes("@")) || "";
  if (email) {
    try {
      const uid = await rtdbGet(`userIndex/${emailKey(email)}`);
      if (uid) return openPublicProfile(uid);
    } catch (_) { /* Fall through to the unavailable profile state. */ }
  }
  showToast("The host profile is not available for this older listing.", true);
}

async function openPublicProfile(uid, knownProfile = null) {
  if (!uid) return;
  try {
    const cached = state.users.find((member) => member.uid === uid);
    const profile = knownProfile || cached || await rtdbGet(`users/${uid}`);
    if (!profile) throw new Error("This member profile is no longer available.");
    const spaces = state.listings.filter((listing) => listingBelongsToMember(listing, profile) && String(listing.status || "Available").toLowerCase() === "available");
    const avatar = profile.photo?.url || profile.avatarUrl || "";
    $("publicProfileTitle").textContent = profile.name || "Dera member";
    $("publicProfileBody").innerHTML = `
      <div class="public-profile-card">
        ${avatar ? `<img class="public-profile-avatar" src="${escapeHtml(avatar)}" alt="${escapeHtml(profile.name || "Member")}" width="164" height="164" loading="lazy" decoding="async" />` : `<div class="public-profile-avatar profile-avatar-placeholder">${escapeHtml((profile.name || "D").charAt(0).toUpperCase())}</div>`}
        <h3>${escapeHtml(profile.name || "Dera member")}</h3>
        <span class="profile-member-since">Member since ${formatDate(profile.createdAt)}</span>
        ${profile.bio ? `<p>${escapeHtml(profile.bio)}</p>` : `<p>This member hasn't added an introduction yet.</p>`}
        <div class="public-profile-stats"><div><strong>${spaces.length}</strong><small>Available spaces</small></div><div><strong>${spaces.length ? "Active" : "Member"}</strong><small>Marketplace status</small></div></div>
      </div>
      <div class="public-profile-listings"><h3>Available spaces</h3>${spaces.length ? spaces.map((listing) => listingCardHtml(listing)).join("") : `<p class="field-hint">No available listings from this member right now.</p>`}</div>`;
    openModal("modalPublicProfile");
  } catch (error) { showToast(error.message || "Could not open this profile.", true); }
}

async function reportListing(listingId) {
  const listing = findListingById(listingId);
  if (!listing || !currentUid()) return;
  const reason = window.prompt("Why are you reporting this listing? (e.g. misleading, duplicate, unavailable, inappropriate)");
  if (!reason || !reason.trim()) return;
  const reportId = randomId("rpt");
  const report = {
    id: reportId,
    type: "listing",
    entityId: listingId,
    listingTitle: listing.title || "Rental space",
    ownerId: getListingOwnerId(listing),
    reporterId: currentUid(),
    reporterName: state.currentUser.name,
    reason: reason.trim().slice(0, 300),
    status: "Open",
    createdAt: Date.now()
  };
  try {
    await rtdbPut(`reports/${reportId}`, report);
    showToast("Thank you. Your report has been sent to the Dera Nepal team.");
  } catch (error) { showToast(error.message || "Could not submit the report.", true); }
}

async function updateReport(reportId, status) {
  if (!isAdmin()) return;
  const report = state.reports.find((item) => item.id === reportId);
  if (!report) return;
  try {
    await rtdbPatch(`reports/${reportId}`, { status, reviewedBy: currentUid(), reviewedAt: Date.now() });
    report.status = status;
    renderAdmin();
    showToast(`Report marked ${status.toLowerCase()}.`);
  } catch (error) { showToast(error.message || "Could not update report.", true); }
}

function renderAdminReports() {
  $("adminReportsCount").textContent = String(state.reports.length);
  $("adminReportsContainer").innerHTML = state.reports.length ? state.reports.map((report) => `
    <article class="request-card report-card">
      <div class="request-card-header"><div><span class="listing-kind">${escapeHtml(report.type || "Report")}</span><h3>${escapeHtml(report.listingTitle || "Member report")}</h3></div><span class="status-pill ${report.status === "Open" ? "status-pending" : ""}">${escapeHtml(report.status || "Open")}</span></div>
      <p>${escapeHtml(report.reason || "No reason supplied")}</p>
      <small class="field-hint">Reported by ${escapeHtml(report.reporterName || "Member")} · ${formatDate(report.createdAt)}</small>
      <div class="request-card-footer"><button class="button button-outline button-small" data-action="view-listing" data-id="${escapeHtml(report.entityId || "")}">View listing</button><button class="button button-primary button-small" data-action="resolve-report" data-id="${escapeHtml(report.id)}">Resolve</button></div>
    </article>`).join("") : emptyStateHtml("No reports to review", "Reports submitted by members will appear here.");
}

/* -------------------- Live one-to-one rental conversations -------------------- */
function combinedMessages(request) {
  const legacy = Array.isArray(request?.messages) ? request.messages : [];
  const live = Object.values(state.messagesByRequest[request?.id] || {});
  const merged = new Map();
  [...legacy, ...live].forEach((message, index) => {
    const id = message.id || `legacy-${message.createdAt || index}-${message.senderId || "member"}`;
    merged.set(id, { ...message, id });
  });
  return [...merged.values()].sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
}

function renderMessageThread(request, shouldScroll = false) {
  const thread = $("messageThread");
  if (!thread || !request) return;
  const oldScroll = thread.scrollTop;
  const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
  const messages = combinedMessages(request);
  thread.innerHTML = messages.length ? messages.map((message) => {
    const own = message.senderId === currentUid();
    const seen = own && message.readBy && message.readBy[request.seekerId === currentUid() ? request.listingOwnerId : request.seekerId];
    return `<div class="message-bubble ${own ? "own" : ""}"><span class="message-meta">${escapeHtml(message.name || message.sender || "Member")} · ${new Date(Number(message.createdAt || Date.now())).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span><span class="message-text">${escapeHtml(message.text || "")}</span>${own ? `<small class="message-receipt">${seen ? "Seen" : "Sent"}</small>` : ""}</div>`;
  }).join("") : `<p class="field-hint">No messages yet. Send a note to start the conversation.</p>`;
  if (shouldScroll || nearBottom) thread.scrollTop = thread.scrollHeight;
  else thread.scrollTop = oldScroll;
}

async function markConversationRead(request) {
  const recipient = currentUid();
  const incoming = combinedMessages(request).filter((message) => message.senderId !== recipient && message.id && !message.id.startsWith("legacy-") && !message.readBy?.[recipient]);
  await Promise.all(incoming.map((message) => rtdbPut(`messages/${request.id}/${message.id}/readBy/${recipient}`, true).catch(() => {})));
}

async function startConversationSync(requestId) {
  if (state.activeMessageUnsubscribe) state.activeMessageUnsubscribe();
  state.activeMessageUnsubscribe = null;
  try {
    const messages = await rtdbGet(`messages/${requestId}`);
    state.messagesByRequest[requestId] = messages || {};
    const request = findRequestById(requestId);
    renderMessageThread(request, true);
    if (request) void markConversationRead(request);
  } catch (error) {
    console.warn("Could not load the live conversation:", error);
  }
  state.activeMessageUnsubscribe = rtdbListen(`messages/${requestId}`, (_type, data) => {
    state.messagesByRequest[requestId] = data || {};
    const request = findRequestById(requestId);
    renderMessageThread(request);
    if (request && !$("modalWorkflow").classList.contains("hidden")) void markConversationRead(request);
  }, () => {});
}

/* -------------------- Rental request workflow -------------------- */
function openWorkflow(requestId, actorRole) {
  const request = findRequestById(requestId);
  if (!request) { showToast("This rental request is no longer available.", true); return; }
  requestId = request.id;
  const listing = findListingById(request.listingId);
  const hostAccess = (listing && canManageListing(listing)) || request.listingOwnerId === currentUid();
  const seekerAccess = request.seekerId === currentUid();
  if (!(isAdmin() || hostAccess || seekerAccess)) {
    showToast("You do not have access to this request.", true);
    return;
  }
  const role = isAdmin() ? "Admin" : (actorRole === "Host" && hostAccess ? "Host" : (hostAccess ? "Host" : "Seeker"));
  state.activeWorkflow = { requestId, actorRole: role };
  $("workflowTitle").textContent = role === "Admin" ? "Administrator review" : (role === "Host" ? "Host workspace" : "Your rental request");

  const answers = listingQuestions(listing).map((question, index) => `
    <div class="question-answer"><small>${escapeHtml(question)}</small><strong>${escapeHtml((request.answers || [])[index] || "No answer supplied")}</strong></div>
  `).join("");
  const checklist = (request.checklist || []).map((item, index) => `
    <label class="checklist-row"><input type="checkbox" data-action="toggle-checklist" data-id="${escapeHtml(request.id)}" data-index="${index}" ${item.done ? "checked" : ""} ${role === "Seeker" ? "disabled" : ""} /><span>${escapeHtml(item.text)}</span></label>
  `).join("");
  const messages = combinedMessages(request).map((message) => `
    <div class="message-bubble ${message.senderId === currentUid() ? "own" : ""}"><span class="message-meta">${escapeHtml(message.name || message.sender || "Member")} · ${formatDate(message.createdAt)}</span><span class="message-text">${escapeHtml(message.text || "")}</span></div>
  `).join("");
  const isQuestionOnly = request.requestType === "Property question";
  const adminActions = (role === "Host" || role === "Admin") && !isQuestionOnly ? `
    <div class="workflow-actions">
      <button class="button button-soft button-small" data-action="request-status" data-id="${escapeHtml(request.id)}" data-status="Inspection Scheduled">Schedule visit</button>
      <button class="button button-outline button-small" data-action="request-status" data-id="${escapeHtml(request.id)}" data-status="Pending Verification">Request verification</button>
      <button class="button button-primary button-small" data-action="approve-and-rent" data-id="${escapeHtml(request.id)}">Approve & mark rented</button>
      <button class="button button-danger button-small" data-action="request-status" data-id="${escapeHtml(request.id)}" data-status="Declined">Decline</button>
    </div>` : "";

  $("workflowBody").innerHTML = `
    <div class="workflow-panel"><div class="request-card-header"><h3>Applicant details</h3><span class="status-pill ${getRequestStatusClass(request.status)}">${escapeHtml(request.status || "Pending")}</span></div>
      <div class="dossier-grid">
        <div class="dossier-item"><small>Full name</small><strong>${escapeHtml(request.seekerName)}</strong></div>
        <div class="dossier-item"><small>Phone number</small><strong>+977 ${escapeHtml(request.seekerPhone || "—")}</strong></div>
        <div class="dossier-item"><small>Email address</small><strong>${escapeHtml(request.seekerEmail || "—")}</strong></div>
        <div class="dossier-item"><small>Occupants</small><strong>${escapeHtml(request.occupants || "—")}</strong></div>
        <div class="dossier-item"><small>Occupation</small><strong>${escapeHtml(request.occupation || "—")}</strong></div>
        <div class="dossier-item"><small>Vehicle</small><strong>${escapeHtml(request.vehicle || "—")}</strong></div>
        <div class="dossier-item"><small>Move-in date</small><strong>${escapeHtml(request.moveInDate || "—")}</strong></div>
        <div class="dossier-item"><small>Expected stay</small><strong>${escapeHtml(request.duration || "—")}</strong></div>
        <div class="dossier-item"><small>Preferred visit</small><strong>${escapeHtml(request.inspectionSlot || "—")}</strong></div>
        <div class="dossier-item"><small>Listing</small><strong>${escapeHtml(request.listingTitle || listing?.title || "—")}</strong></div>
      </div>
      ${request.notes ? `<p class="detail-description" style="margin-top:12px"><strong>Applicant's note:</strong> ${escapeHtml(request.notes)}</p>` : ""}
      ${answers ? `<h3 class="modal-section-title">Host questions</h3>${answers}` : ""}
      ${adminActions}
    </div>
    <div class="workflow-panel"><h3>Handover checklist</h3>${checklist || `<p class="field-hint">No checklist items yet.</p>`}
      ${(role === "Host" || role === "Admin") && !isQuestionOnly ? `<div class="message-compose"><input id="newPendingInput" maxlength="120" placeholder="Add a handover item" /><button class="button button-outline" data-action="add-checklist" data-id="${escapeHtml(request.id)}">Add item</button></div>` : ""}
    </div>
    <div class="workflow-panel"><h3>Conversation</h3><div class="message-thread" id="messageThread">${messages || `<p class="field-hint">No messages yet. Send a note to start the conversation.</p>`}</div>
      <div class="message-compose"><input id="chatMsgInput" maxlength="600" placeholder="Write a message…" /><button class="button button-primary" data-action="send-message" data-id="${escapeHtml(request.id)}">Send</button></div>
    </div>
  `;
  openModal("modalWorkflow");
  const thread = $("messageThread");
  if (thread) thread.scrollTop = thread.scrollHeight;
  void startConversationSync(requestId);
}

async function patchRequest(requestId, changes) {
  const request = findRequestById(requestId);
  if (!request) throw new Error("This rental request could not be found. Refresh and try again.");
  const canonicalId = request.id;
  const payload = { ...changes, updatedAt: Date.now() };
  await rtdbPatch(`requests/${canonicalId}`, payload);
  Object.assign(request, payload);
}

async function updateRequestStatus(requestId, status) {
  const request = findRequestById(requestId);
  if (!request) return;
  const lock = `request-status:${request.id}`;
  if (state.actionLocks.has(lock)) return;
  const listing = findListingById(request.listingId);
  if (!(canManageListing(listing) || request.listingOwnerId === currentUid() || isAdmin())) return;
  state.actionLocks.add(lock);
  const messages = [...(request.messages || []), {
    sender: isAdmin() ? "Admin" : "Host", senderId: currentUid(), name: state.currentUser.name,
    text: `Request status changed to ${status}.`, createdAt: Date.now()
  }];
  try {
    await patchRequest(requestId, { status, messages });
    void createNotification(request.seekerId, {
      title: "Rental request updated",
      message: `The status of ${request.listingTitle || "your request"} is now ${status}.`,
      kind: "request", view: "activity", entityType: "request", entityId: requestId
    });
    renderAll();
    openWorkflow(requestId, isAdmin() ? "Admin" : "Host");
    showToast(`Request updated: ${status}.`);
  } catch (error) { showToast(error.message || "Could not update request.", true); }
  finally { state.actionLocks.delete(lock); }
}

async function approveAndRent(requestId) {
  const request = findRequestById(requestId);
  if (!request) return;
  const lock = `request-approve:${request.id}`;
  if (state.actionLocks.has(lock)) return;
  const listing = findListingById(request.listingId);
  if (!(canManageListing(listing) || isAdmin())) return;
  state.actionLocks.add(lock);
  try {
    const messages = [...(request.messages || []), {
      sender: isAdmin() ? "Admin" : "Host", senderId: currentUid(), name: state.currentUser.name,
      text: "The rental application has been approved and the space has been marked as rented.", createdAt: Date.now()
    }];
    await patchRequest(requestId, { status: "Approved & Rented", messages });
    void createNotification(request.seekerId, {
      title: "Your rental application was approved",
      message: `${request.listingTitle || "Your requested space"} has been approved.`,
      kind: "request", view: "activity", entityType: "request", entityId: requestId
    });
    if (listing) {
      await rtdbPatch(`listings/${listing.id}`, { status: "Rented", updatedAt: Date.now() });
      listing.status = "Rented";
      listing.updatedAt = Date.now();
    }
    renderAll();
    openWorkflow(requestId, isAdmin() ? "Admin" : "Host");
    showToast("Application approved and listing marked rented.");
  } catch (error) { showToast(error.message || "Could not approve this request.", true); }
  finally { state.actionLocks.delete(lock); }
}

async function toggleChecklist(requestId, index) {
  const request = findRequestById(requestId);
  if (!request) return;
  const listing = findListingById(request.listingId);
  if (!(canManageListing(listing) || request.listingOwnerId === currentUid())) return;
  const checklist = [...(request.checklist || [])];
  if (!checklist[index]) return;
  checklist[index] = { ...checklist[index], done: !checklist[index].done };
  try {
    await patchRequest(requestId, { checklist });
    openWorkflow(requestId, isAdmin() ? "Admin" : "Host");
  } catch (error) { showToast(error.message || "Could not update checklist.", true); }
}

async function addChecklistItem(requestId) {
  const request = findRequestById(requestId);
  const input = $("newPendingInput");
  const text = input?.value.trim();
  if (!request || !text) return;
  const listing = findListingById(request.listingId);
  if (!(canManageListing(listing) || request.listingOwnerId === currentUid())) return;
  try {
    const checklist = [...(request.checklist || []), { text, done: false }];
    await patchRequest(requestId, { checklist });
    openWorkflow(requestId, isAdmin() ? "Admin" : "Host");
    showToast("Checklist item added.");
  } catch (error) { showToast(error.message || "Could not add checklist item.", true); }
}

async function sendWorkflowMessage(requestId) {
  const request = findRequestById(requestId);
  const input = $("chatMsgInput");
  const button = document.querySelector(`[data-action="send-message"][data-id="${CSS.escape(requestId)}"]`);
  const text = input?.value.trim();
  if (!request || !text || state.actionLocks.has(`message:${requestId}`)) return;
  const allowed = isAdmin() || request.seekerId === currentUid() || request.listingOwnerId === currentUid() || Boolean(findListingById(request.listingId) && canManageListing(findListingById(request.listingId)));
  if (!allowed) return;
  const lock = `message:${requestId}`;
  state.actionLocks.add(lock);
  if (input) input.disabled = true;
  if (button) { button.disabled = true; button.textContent = "Sending…"; }
  try {
    const messageId = randomId("msg");
    const message = {
      id: messageId,
      requestId,
      sender: isAdmin() ? "Admin" : (request.seekerId === currentUid() ? "Seeker" : "Host"),
      senderId: currentUid(),
      name: state.currentUser.name,
      text: text.slice(0, 600),
      createdAt: Date.now(),
      readBy: { [currentUid()]: true }
    };
    await rtdbPut(`messages/${requestId}/${messageId}`, message);
    input.value = "";
    const listing = findListingById(request.listingId);
    const recipientUid = request.seekerId === currentUid()
      ? (request.listingOwnerId || await resolveListingOwnerUid(listing))
      : request.seekerId;
    if (request.seekerId === currentUid() && recipientUid && !request.listingOwnerId) request.listingOwnerId = recipientUid;
    await rtdbPatch(`requests/${requestId}`, { lastMessage: text.slice(0, 120), lastMessageAt: message.createdAt, lastMessageBy: currentUid(), updatedAt: message.createdAt, ...(request.listingOwnerId ? { listingOwnerId: request.listingOwnerId } : {}) });
    request.lastMessage = text.slice(0, 120);
    request.lastMessageAt = message.createdAt;
    request.updatedAt = message.createdAt;
    void createNotification(recipientUid, {
      title: "New message about a rental",
      message: `${state.currentUser.name}: ${text.slice(0, 160)}`,
      kind: "message", view: request.seekerId === currentUid() ? "host" : "activity",
      entityType: "request", entityId: requestId
    });
    if (!state.messagesByRequest[requestId]) state.messagesByRequest[requestId] = {};
    state.messagesByRequest[requestId][messageId] = message;
    renderMessageThread(request, true);
    showToast("Message sent.");
  } catch (error) { showToast(error.message || "Could not send message.", true); }
  finally {
    state.actionLocks.delete(lock);
    if (input) input.disabled = false;
    if (button?.isConnected) { button.disabled = false; button.textContent = "Send"; }
    input?.focus();
  }
}

async function deleteRequest(requestId) {
  if (!isAdmin()) return;
  const request = findRequestById(requestId);
  if (!request || !window.confirm("Permanently delete this rental request and its conversation?")) return;
  const canonicalId = request.id;
  try {
    await Promise.all([rtdbDelete(`requests/${canonicalId}`), rtdbDelete(`messages/${canonicalId}`)]);
    state.requests = state.requests.filter((item) => item.id !== canonicalId);
    closeModal("modalWorkflow");
    renderAll();
    showToast("Rental request deleted.");
  } catch (error) { showToast(error.message || "Could not delete request.", true); }
}

async function sendAdminAnnouncement() {
  if (!isAdmin() || state.actionLocks.has("admin-announcement")) return;
  const title = $("adminAnnouncementTitle").value.trim().slice(0, 90);
  const message = $("adminAnnouncementMessage").value.trim().slice(0, 220);
  if (title.length < 3 || message.length < 5) return showToast("Add a clear title and message before sending.", true);
  const button = $("btnSendAdminAnnouncement");
  state.actionLocks.add("admin-announcement");
  button.disabled = true;
  button.textContent = "Sending announcement…";
  try {
    const recipients = state.users.filter((user) => user.uid && user.uid !== currentUid() && user.status !== "disabled");
    if (!recipients.length) throw new Error("There are no other active members to notify yet.");
    let sent = 0;
    for (let offset = 0; offset < recipients.length; offset += 15) {
      const batch = recipients.slice(offset, offset + 15);
      await Promise.all(batch.map((user) => {
        const notification = {
          id: randomId("ntf"), title, message, kind: "announcement",
          view: "explore", entityType: "announcement", entityId: "",
          createdAt: Date.now(), read: false
        };
        return rtdbPut(`notifications/${user.uid}/${notification.id}`, notification);
      }));
      sent += batch.length;
      const percent = Math.round((sent / recipients.length) * 100);
      button.textContent = `Sending… ${percent}%`;
    }
    $("adminAnnouncementTitle").value = "";
    $("adminAnnouncementMessage").value = "";
    showToast(`Announcement added to ${sent} member inbox${sent === 1 ? "" : "es"}. Android/iOS push is sent when native FCM is configured.`);
  } catch (error) {
    showToast(error.message || "Could not send the announcement.", true);
  } finally {
    state.actionLocks.delete("admin-announcement");
    button.disabled = false;
    button.textContent = "Send announcement";
  }
}

/* -------------------- Admin dashboard and member controls -------------------- */
function renderAdmin() {
  if (!isAdmin()) return;
  if (state.dataLoadError && !state.initialLoadComplete) {
    const activeContainer = {
      listings: "adminListingsContainer",
      requests: "adminRequestsContainer",
      users: "adminUsersContainer",
      reports: "adminReportsContainer"
    }[state.adminTab];
    if (activeContainer) $(activeContainer).innerHTML = loadErrorState();
    return;
  }
  const available = state.listings.filter((listing) => String(listing.status || "Available").toLowerCase() === "available").length;
  $("adminStatListings").textContent = state.listings.length;
  $("adminStatRequests").textContent = state.requests.length;
  $("adminStatUsers").textContent = state.users.length;
  $("adminStatAvailable").textContent = available;
  $("adminListingsCount").textContent = state.listings.length;
  $("adminRequestsCount").textContent = state.requests.length;
  $("adminUsersCount").textContent = state.users.length;
  renderAdminTabContent(state.adminTab);
}

function renderAdminTabContent(tab) {
  if (!isAdmin() || (state.dataLoadError && !state.initialLoadComplete)) return;
  if (tab === "overview") renderRecentActivity();
  if (tab === "listings") {
    $("adminListingsContainer").innerHTML = state.listings.length
      ? state.listings.map((listing) => listingCardHtml(listing, "admin")).join("")
      : emptyStateHtml("No listings yet", "Rental posts will appear here when members list a space.");
  }
  if (tab === "requests") {
    $("adminRequestsContainer").innerHTML = state.requests.length
      ? state.requests.map((request) => requestCardHtml(request, "Admin")).join("")
      : emptyStateHtml("No requests yet", "Rental applications and visit requests will appear here.");
  }
  if (tab === "users") renderAdminUsers();
  if (tab === "reports") renderAdminReports();
  if (tab === "database") void updateDatabaseSummary();
}

function renderAdminUsers() {
  const users = state.users;
  if (!users.length) {
    $("adminUsersContainer").innerHTML = emptyStateHtml("No members found", "New Dera Nepal accounts will appear here.");
    return;
  }
  $("adminUsersContainer").innerHTML = `
    <table class="member-table"><thead><tr><th>Member</th><th>Phone</th><th>Role</th><th>Access</th><th>Joined</th><th>Actions</th></tr></thead><tbody>
      ${users.map((user) => {
        const self = user.uid === currentUid();
        const protectedAdmin = user.email === ADMIN_EMAIL;
        const manageable = Boolean(user.uid && user.email);
        return `<tr>
          <td><div class="member-name"><span class="avatar">${escapeHtml((user.name || "M").charAt(0).toUpperCase())}</span><span><strong>${escapeHtml(user.name || "Member")}${self ? " (you)" : ""}</strong><small>${escapeHtml(user.email || "—")}</small></span></div></td>
          <td>+977 ${escapeHtml(user.phone || "—")}</td>
          <td><span class="listing-kind">${user.role === "admin" ? "Administrator" : "Member"}</span></td>
          <td><span class="status-pill ${user.status === "disabled" ? "status-disabled" : ""}">${user.status === "disabled" ? "Disabled" : "Active"}</span></td>
          <td>${formatDate(user.createdAt)}</td>
          <td><div class="member-actions">
            ${manageable && !self ? `<button class="button button-outline" data-action="toggle-user-status" data-id="${escapeHtml(user.uid)}">${user.status === "disabled" ? "Enable" : "Disable"}</button>` : ""}
            ${manageable && !self && !protectedAdmin ? `<button class="button button-outline" data-action="toggle-user-role" data-id="${escapeHtml(user.uid)}">${user.role === "admin" ? "Remove admin" : "Make admin"}</button>` : ""}
            ${manageable && !self && !protectedAdmin ? `<button class="button button-danger" data-action="delete-user" data-id="${escapeHtml(user.uid)}">Delete</button>` : ""}
          </div></td>
        </tr>`;
      }).join("")}
    </tbody></table>`;
}

function renderRecentActivity() {
  const entries = [
    ...state.listings.map((item) => ({ time: item.createdAt || 0, title: "New listing", description: item.title || "Untitled space" })),
    ...state.requests.map((item) => ({ time: item.createdAt || 0, title: "Rental request", description: `${item.seekerName || "A member"} · ${item.listingTitle || "Rental space"}` })),
    ...state.users.map((item) => ({ time: item.createdAt || 0, title: "New member", description: item.name || item.email || "Account created" }))
  ].sort((a, b) => b.time - a.time).slice(0, 6);
  $("adminRecentActivity").innerHTML = entries.length
    ? entries.map((entry) => `<div class="activity-row"><span class="activity-dot"></span><span><strong>${escapeHtml(entry.title)}</strong><small>${escapeHtml(entry.description)} · ${formatDate(entry.time)}</small></span></div>`).join("")
    : `<p class="field-hint">No activity to show yet.</p>`;
}

async function toggleUserStatus(uid) {
  if (!isAdmin() || uid === currentUid()) return;
  const user = state.users.find((member) => member.uid === uid);
  if (!user) return;
  const next = user.status === "disabled" ? "active" : "disabled";
  if (user.email === ADMIN_EMAIL && next === "disabled") {
    showToast("The primary administrator account is protected.", true);
    return;
  }
  try {
    await rtdbPatch(`users/${uid}`, { status: next, updatedAt: Date.now() });
    user.status = next;
    renderAdmin();
    showToast(next === "disabled" ? "Member access disabled." : "Member access restored.");
  } catch (error) { showToast(error.message || "Could not update member access.", true); }
}

async function toggleUserRole(uid) {
  if (!isAdmin() || uid === currentUid()) return;
  const user = state.users.find((member) => member.uid === uid);
  if (!user || user.email === ADMIN_EMAIL) return;
  const next = user.role === "admin" ? "member" : "admin";
  const confirmation = next === "admin"
    ? `Give administrator access to ${user.name || user.email}?`
    : `Remove administrator access from ${user.name || user.email}?`;
  if (!window.confirm(confirmation)) return;
  try {
    await rtdbPatch(`users/${uid}`, { role: next, updatedAt: Date.now() });
    user.role = next;
    renderAdmin();
    showToast(next === "admin" ? "Administrator role granted." : "Administrator role removed.");
  } catch (error) { showToast(error.message || "Could not update member role.", true); }
}

async function deleteUser(uid) {
  if (!isAdmin() || uid === currentUid()) return;
  const user = state.users.find((member) => member.uid === uid);
  if (!user || user.email === ADMIN_EMAIL) return;
  if (!window.confirm(`Permanently delete the account for ${user.name || user.email}? Existing rental records will be retained.`)) return;
  try {
    await Promise.all([
      rtdbDelete(`users/${uid}`),
      rtdbDelete(`credentials/${uid}`),
      rtdbDelete(`userIndex/${user.emailKey || emailKey(user.email)}`)
    ]);
    state.users = state.users.filter((member) => member.uid !== uid);
    renderAdmin();
    showToast("Member account deleted. Existing rental records were retained.");
  } catch (error) { showToast(error.message || "Could not delete member account.", true); }
}

async function updateDatabaseSummary() {
  if (!isAdmin()) return;
  $("databaseContents").innerHTML = `<div class="database-node"><strong>Loading database…</strong><small>Reading /dera-nepal</small></div>`;
  try {
    const root = await rtdbGet("");
    const sections = [
      ["users", "Member profile records", Object.keys(root?.users || {}).length],
      ["userIndex", "Email lookup records", Object.keys(root?.userIndex || {}).length],
      ["credentials", "Password verifier records", Object.keys(root?.credentials || {}).length],
      ["listings", "Rental listing records", Object.keys(root?.listings || {}).length],
      ["requests", "Rental request records", Object.keys(root?.requests || {}).length],
      ["messages", "Live conversation messages", Object.values(root?.messages || {}).reduce((n, value) => n + Object.keys(value || {}).length, 0)],
      ["favorites", "Saved property records", Object.values(root?.favorites || {}).reduce((n, value) => n + Object.keys(value || {}).length, 0)],
      ["notifications", "Member notifications", Object.values(root?.notifications || {}).reduce((n, value) => n + Object.keys(value || {}).length, 0)],
      ["reports", "Community safety reports", Object.keys(root?.reports || {}).length],
      ["deviceTokens", "Registered push devices", Object.values(root?.deviceTokens || {}).reduce((n, value) => n + Object.keys(value || {}).length, 0)],
      ["meta", "Application settings", Object.keys(root?.meta || {}).length]
    ];
    $("databaseContents").innerHTML = sections.map(([name, description, count]) => `<div class="database-node"><strong>/${name} <span style="float:right;color:var(--green)">${count}</span></strong><small>${description}</small></div>`).join("");
  } catch (error) {
    $("databaseContents").innerHTML = `<div class="database-node"><strong>Could not read database summary</strong><small>${escapeHtml(error.message)}</small></div>`;
  }
}

async function exportDatabase() {
  if (!isAdmin()) return;
  try {
    showToast("Preparing database backup…");
    const data = await rtdbGet("");
    const blob = new Blob([JSON.stringify(data || {}, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `dera-nepal-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast("Database backup downloaded. Keep it private.");
  } catch (error) { showToast(error.message || "Could not create database backup.", true); }
}

async function restoreDatabaseFile(file) {
  if (!isAdmin() || !file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The selected file is not a valid Dera Nepal database backup.");
    if (!window.confirm("Restore this file to /dera-nepal? This replaces every current record in the folder.")) return;
    await rtdbPut("", parsed);
    showToast("Database backup restored.");
    await refreshData(true);
    updateDatabaseSummary();
  } catch (error) { showToast(error.message || "Could not restore backup.", true); }
  finally { $("restoreDatabaseFile").value = ""; }
}

/* -------------------- Account profile -------------------- */
async function saveAccountDetails() {
  const button = $("btnSaveAccount");
  if (button.disabled || state.actionLocks.has("profile-save")) return;
  state.actionLocks.add("profile-save");
  button.disabled = true;
  button.textContent = "Saving profile…";
  const name = $("accountNameInput").value.trim();
  const phone = normalisePhone($("accountPhoneInput").value);
  const bio = $("accountBioInput").value.trim().slice(0, 280);
  if (name.length < 2) {
    state.actionLocks.delete("profile-save"); button.disabled = false; button.textContent = "Save profile";
    return showToast("Please enter your full name.", true);
  }
  if (!phoneIsNepali(phone)) {
    state.actionLocks.delete("profile-save"); button.disabled = false; button.textContent = "Save profile";
    return showToast("Enter a valid 10-digit Nepali mobile number.", true);
  }
  try {
    const patch = { name, phone, bio, updatedAt: Date.now() };
    if (state.pendingAvatar) {
      patch.photo = publicImageMetadata(state.pendingAvatar);
      if (state.pendingAvatar.deleteUrl) {
        await rtdbPut(`imageDeleteLinks/${currentUid()}/profile`, { deleteUrl: state.pendingAvatar.deleteUrl, imageId: state.pendingAvatar.id || "" });
      }
    }
    await rtdbPatch(`users/${currentUid()}`, patch);
    Object.assign(state.currentUser, patch);
    const owned = state.listings.filter((listing) => listingBelongsToCurrentUser(listing));
    await Promise.all(owned.map((listing) => rtdbPatch(`listings/${listing.id}`, {
      ownerName: name, ownerPhone: phone, updatedAt: Date.now()
    })));
    owned.forEach((listing) => { listing.ownerName = name; listing.ownerPhone = phone; });
    state.pendingAvatar = null;
    updateAccountUI();
    closeModal("modalAccount");
    renderAll();
    showToast("Your profile has been updated.");
  } catch (error) { showToast(error.message || "Could not update your profile.", true); }
  finally { state.actionLocks.delete("profile-save"); button.disabled = false; button.textContent = "Save profile"; }
}

function openImageViewer(url) {
  if (!url || !/^https:\/\//i.test(url)) return;
  $("imageViewerPhoto").src = url;
  openModal("modalImageViewer");
}

/* -------------------- Modal and action routing -------------------- */
function openModal(id) {
  const modal = $(id);
  if (!modal) {
    showToast("This screen is unavailable in the current app version. Please update Dera Nepal.", true);
    return;
  }
  modal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  requestAnimationFrame(() => {
    updateVisibleViewportHeight();
    const firstField = modal.querySelector("input:not([type='hidden']):not([disabled]), select:not([disabled]), textarea:not([disabled])");
    if (firstField && document.body.classList.contains("keyboard-open")) scrollFocusedFieldWithinModal(firstField);
  });
}

function closeModal(id) {
  $(id)?.classList.add("hidden");
  if (!["modalListingDetail", "modalNewListing", "modalWorkflow", "modalAccount", "modalPublicProfile", "modalImageViewer"].some((modalId) => !$(modalId).classList.contains("hidden"))) {
    document.body.classList.remove("modal-open");
  }
  if (id === "modalWorkflow") {
    state.activeWorkflow = null;
    if (state.activeMessageUnsubscribe) state.activeMessageUnsubscribe();
    state.activeMessageUnsubscribe = null;
  }
}

function closeAllModals() {
  ["modalListingDetail", "modalNewListing", "modalWorkflow", "modalAccount", "modalPublicProfile", "modalImageViewer"].forEach((id) => $(id).classList.add("hidden"));
  document.body.classList.remove("modal-open");
  state.activeWorkflow = null;
  if (state.activeMessageUnsubscribe) state.activeMessageUnsubscribe();
  state.activeMessageUnsubscribe = null;
}

async function handleAction(actionSource) {
  const data = actionSource?.dataset || actionSource || {};
  const { action, id, role, status, index, source, photoKey, lat, lng, url } = data;
  switch (action) {
    case "view-listing": openListingDetails(id); break;
    case "edit-listing": await openListingForm(id); break;
    case "toggle-listing": await toggleListingStatus(id); break;
    case "delete-listing": await deleteListing(id); break;
    case "open-workflow": openWorkflow(id, role); break;
    case "request-status": await updateRequestStatus(id, status); break;
    case "approve-and-rent": await approveAndRent(id); break;
    case "toggle-checklist": await toggleChecklist(id, Number(index)); break;
    case "add-checklist": await addChecklistItem(id); break;
    case "send-message": await sendWorkflowMessage(id); break;
    case "delete-request": await deleteRequest(id); break;
    case "toggle-user-status": await toggleUserStatus(id); break;
    case "toggle-user-role": await toggleUserRole(id); break;
    case "delete-user": await deleteUser(id); break;
    case "clear-filters": clearFilters(); break;
    case "go-explore": navigateTo("explore"); break;
    case "new-listing": await openListingForm(); break;
    case "refresh-data":
      state.dataLoadError = false;
      renderInitialSkeletons();
      await refreshData(false);
      break;
    case "open-notification": await openNotification(id); break;
    case "toggle-favorite": await toggleFavorite(id); break;
    case "open-profile": await openPublicProfile(id); break;
    case "open-listing-owner": await openListingOwnerProfile(id); break;
    case "report-listing": await reportListing(id); break;
    case "resolve-report": await updateReport(id, "Resolved"); break;
    case "clear-nearby": clearFilters(); break;
    case "set-photo-cover": setCoverPhoto(photoKey); break;
    case "remove-photo": removeListingPhoto(source, Number(index)); break;
    case "delete-imgbb-photo": await deleteImgBBPhoto(Number(index)); break;
    case "open-image": openImageViewer(url); break;
    case "open-map": await openExternalUrl(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`); break;
    case "share-listing": await shareListing(id); break;
    case "call-host": {
      const phone = normalisePhone(data.phone);
      if (phoneIsNepali(phone)) window.location.href = `tel:+977${phone}`;
      break;
    }
    case "whatsapp-host": {
      const phone = normalisePhone(data.phone);
      if (phoneIsNepali(phone)) await openExternalUrl(`https://wa.me/977${phone}`);
      break;
    }
    case "send-admin-announcement": await sendAdminAnnouncement(); break;
    default:
      console.warn("Unknown Dera Nepal action:", action);
      showToast("This action is not available in this build. Please update the app.", true);
  }
}

function dispatchDataActionClick(event) {
  try {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    const fromPath = path.find((node) => node?.nodeType === 1 && node.matches?.("[data-action]"));
    const target = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
    const actionButton = fromPath || target?.closest?.("[data-action]");
    if (!actionButton) return;

    const actionData = { ...actionButton.dataset };
    const action = actionData.action || "unknown";
    const id = actionData.id || actionData.index || actionData.photoKey || "";
    const lockKey = `ui-action:${action}:${id}`;
    event.preventDefault();
    event.stopPropagation();

    const isButton = String(actionButton.tagName || "").toLowerCase() === "button";
    if (actionButton.disabled || actionButton.getAttribute("aria-disabled") === "true" || state.actionLocks.has(lockKey)) return;

    // Snapshot before any disable/render operation; this remains valid even if
    // the active card or modal is replaced during the asynchronous operation.
    state.actionLocks.add(lockKey);
    const wasDisabled = isButton ? actionButton.disabled : false;
    if (isButton) actionButton.disabled = true;
    if (actionButton.dataset) actionButton.dataset.processing = "true";
    actionButton.setAttribute("aria-busy", "true");
    actionButton.classList?.add("is-processing");

    void (async () => {
      try {
        await handleAction(actionData);
      } catch (error) {
        console.error("Dera Nepal action failed:", action, error);
        showToast(error?.message || `Could not complete ${action.replaceAll("-", " ")}. Please try again.`, true);
      } finally {
        state.actionLocks.delete(lockKey);
        if (actionButton.isConnected) {
          if (actionButton.dataset) actionButton.dataset.processing = "false";
          actionButton.removeAttribute("aria-busy");
          actionButton.classList?.remove("is-processing");
          if (isButton && !wasDisabled) actionButton.disabled = false;
        }
      }
    })();
  } catch (error) {
    console.error("Dera Nepal could not route a tap:", error);
    showToast("That action could not be opened. Please try again.", true);
  }
}

/* -------------------- Event wiring -------------------- */
function bindHapticFeedback() {
  if (hapticsBound) return;
  hapticsBound = true;
  document.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" || event.button !== 0) return;
    const origin = event.target instanceof Element ? event.target : event.target?.parentElement;
    const target = origin?.closest("button, a[href], [role='button'], select, input[type=checkbox]");
    if (!target || target.disabled || target.getAttribute("aria-disabled") === "true") return;
    if (isNative()) {
      void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
    } else if (typeof navigator.vibrate === "function") {
      try { navigator.vibrate(7); } catch (_) { /* Optional browser haptics. */ }
    }
  }, { capture: true, passive: true });
}

function bindEvents() {
  bindHapticFeedback();
  document.querySelectorAll("[data-auth-mode]").forEach((button) => button.addEventListener("click", () => setAuthMode(button.dataset.authMode)));
  $("authForm").addEventListener("submit", handleAuthSubmit);
  document.querySelectorAll("[data-toggle-password]").forEach((button) => button.addEventListener("click", () => {
    const input = $(button.dataset.togglePassword);
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    button.textContent = show ? "Hide" : "Show";
    button.setAttribute("aria-label", show ? "Hide password" : "Show password");
  }));

  document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => navigateTo(button.dataset.view)));
  document.querySelectorAll("[data-hosttab]").forEach((button) => button.addEventListener("click", () => setHostTab(button.dataset.hosttab)));
  document.querySelectorAll("[data-admin-tab]").forEach((button) => button.addEventListener("click", () => setAdminTab(button.dataset.adminTab)));
  document.querySelectorAll("[data-admin-jump]").forEach((button) => button.addEventListener("click", () => setAdminTab(button.dataset.adminJump)));

  document.querySelectorAll("#typeFilters .filter-chip").forEach((button) => button.addEventListener("click", () => {
    state.activeType = button.dataset.type;
    document.querySelectorAll("#typeFilters .filter-chip").forEach((chip) => chip.classList.toggle("active", chip === button));
    renderExplore();
  }));
  $("searchQuery").addEventListener("input", scheduleExploreRender);
  ["cityFilter", "budgetFilter"].forEach((id) => $(id).addEventListener("change", renderExplore));
  $("nearbyRadius").addEventListener("change", () => {
    state.nearbyRadius = Number($("nearbyRadius").value || 10);
    if (state.nearbyPosition) {
      $("nearbyStatus").textContent = `Showing properties near you · ${state.nearbyRadius} km`;
      renderExplore();
    }
  });
  $("btnNearMe").addEventListener("click", () => enableNearbySearch());
  $("btnClearFilters").addEventListener("click", clearFilters);
  $("btnExploreList").addEventListener("click", () => { navigateTo("host"); void openListingForm(); });
  $("btnOpenNewListing").addEventListener("click", () => { void openListingForm(); });
  $("btnCaptureListingLocation").addEventListener("click", () => captureListingLocation());
  $("formNewListing").addEventListener("submit", submitListingForm);
  $("btnChooseListingPhotos").addEventListener("click", async () => {
    if (uploadBusy || state.actionLocks.has("listing-photo-picker")) return;
    state.actionLocks.add("listing-photo-picker");
    $("btnChooseListingPhotos").disabled = true;
    try { await chooseListingPhotos(); }
    catch (error) { showToast(error.message || "Could not open your photo library.", true); }
    finally { state.actionLocks.delete("listing-photo-picker"); $("btnChooseListingPhotos").disabled = uploadBusy; }
  });
  $("btnCaptureListingPhoto").addEventListener("click", async () => {
    if (uploadBusy || state.actionLocks.has("listing-camera")) return;
    state.actionLocks.add("listing-camera");
    $("btnCaptureListingPhoto").disabled = true;
    try { await captureListingPhoto(); }
    catch (error) { showToast(error.message || "Could not open the camera.", true); }
    finally { state.actionLocks.delete("listing-camera"); $("btnCaptureListingPhoto").disabled = uploadBusy; }
  });
  $("listingPhotosInput").addEventListener("change", (event) => {
    Array.from(event.target.files || []).forEach(addPendingPhoto);
    event.target.value = "";
  });
  $("btnChooseAvatar").addEventListener("click", () => {
    if (state.actionLocks.has("avatar-picker") || state.actionLocks.has("avatar-upload")) return;
    state.actionLocks.add("avatar-picker");
    $("btnChooseAvatar").disabled = true;
    $("avatarPhotoInput").click();
  });
  $("btnCaptureAvatar").addEventListener("click", async () => {
    if (state.actionLocks.has("avatar-camera")) return;
    state.actionLocks.add("avatar-camera");
    $("btnCaptureAvatar").disabled = true;
    try {
      const photo = await Camera.getPhoto({ quality: 88, allowEditing: true, resultType: CameraResultType.Uri, source: CameraSource.Camera });
      if (!photo.webPath) throw new Error("The camera did not return a photograph.");
      const response = await fetch(photo.webPath);
      await uploadAvatar(imageToFile(await response.blob(), `dera-avatar-${Date.now()}.jpg`));
    } catch (error) { showToast(error.message || "Could not open the camera.", true); }
    finally { state.actionLocks.delete("avatar-camera"); $("btnCaptureAvatar").disabled = false; }
  });
  const unlockAvatarPicker = () => {
    state.actionLocks.delete("avatar-picker");
    $("btnChooseAvatar").disabled = state.actionLocks.has("avatar-upload");
  };
  $("avatarPhotoInput").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    unlockAvatarPicker();
    await uploadAvatar(file);
  });
  $("avatarPhotoInput").addEventListener("cancel", unlockAvatarPicker);
  window.addEventListener("focus", () => {
    if (state.actionLocks.has("avatar-picker")) setTimeout(unlockAvatarPicker, 250);
  });

  $("notificationsButton").addEventListener("click", () => {
    const willOpen = $("notificationPanel").classList.contains("hidden");
    $("accountMenu").classList.add("hidden");
    $("accountMenuButton").setAttribute("aria-expanded", "false");
    $("notificationPanel").classList.toggle("hidden", !willOpen);
    $("notificationsButton").setAttribute("aria-expanded", String(willOpen));
  });
  $("btnMarkNotificationsRead").addEventListener("click", markAllNotificationsRead);

  $("accountMenuButton").addEventListener("click", () => {
    closeNotificationPanel();
    const willOpen = $("accountMenu").classList.contains("hidden");
    $("accountMenu").classList.toggle("hidden", !willOpen);
    $("accountMenuButton").setAttribute("aria-expanded", String(willOpen));
  });
  $("btnEditAccount").addEventListener("click", () => {
    $("accountMenu").classList.add("hidden");
    $("accountMenuButton").setAttribute("aria-expanded", "false");
    state.pendingAvatar = null;
    $("avatarUploadProgress")?.classList.add("hidden");
    updateAccountUI(); openModal("modalAccount");
  });
  $("btnViewMyProfile").addEventListener("click", () => {
    $("accountMenu").classList.add("hidden");
    $("accountMenuButton").setAttribute("aria-expanded", "false");
    void openPublicProfile(currentUid());
  });
  $("btnSignOut").addEventListener("click", () => signOut());
  $("btnSaveAccount").addEventListener("click", saveAccountDetails);

  $("btnExportDatabase").addEventListener("click", exportDatabase);
  $("btnExportDatabase2").addEventListener("click", exportDatabase);
  $("btnRefreshAdminData").addEventListener("click", () => { refreshData(false); updateDatabaseSummary(); });
  $("btnChooseDatabaseRestore").addEventListener("click", () => $("restoreDatabaseFile").click());
  $("restoreDatabaseFile").addEventListener("change", (event) => restoreDatabaseFile(event.target.files?.[0]));

  document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => closeModal(button.dataset.close)));
  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) closeModal(backdrop.id);
  }));

  // Capture-phase delegation survives inner component handlers and handles
  // dynamically rendered listing cards, detail sheets and empty states.
  document.addEventListener("click", dispatchDataActionClick, { capture: true });
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    if (!target?.closest?.(".account-menu-wrap")) {
      $("accountMenu").classList.add("hidden");
      $("accountMenuButton").setAttribute("aria-expanded", "false");
    }
    if (!target?.closest?.(".notification-wrap")) closeNotificationPanel();
  });

  updateVisibleViewportHeight();
  window.addEventListener("resize", updateVisibleViewportHeight, { passive: true });
  window.visualViewport?.addEventListener("resize", updateVisibleViewportHeight, { passive: true });
  window.visualViewport?.addEventListener("scroll", updateVisibleViewportHeight, { passive: true });
  document.addEventListener("focusin", (event) => {
    if (document.body.classList.contains("keyboard-open")) {
      requestAnimationFrame(() => scrollFocusedFieldWithinModal(event.target));
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { closeAllModals(); closeNotificationPanel(); }
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.currentUser) refreshData(true);
  });
}

function renderAll() {
  if (!state.currentUser) return;
  switch (state.activeView) {
    case "explore": renderExplore(); break;
    case "saved": renderSaved(); break;
    case "activity": renderRequests(); break;
    case "host": renderHost(); break;
    case "admin": if (isAdmin()) renderAdmin(); break;
    default: renderExplore();
  }
}

/* -------------------- Start -------------------- */
$("yearNow").textContent = new Date().getFullYear();
bindEvents();
restoreSession();
if (typeof EventSource === "undefined") {
  setInterval(() => {
    if (state.currentUser && !document.hidden) refreshData(true);
  }, Math.max(180000, REFRESH_INTERVAL_MS * 4));
}
