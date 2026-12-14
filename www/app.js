/* Dera Nepal — client application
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
const REFRESH_INTERVAL_MS = 20000;

const state = {
  currentUser: null,
  listings: [],
  requests: [],
  users: [],
  notifications: [],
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

const $ = (id) => document.getElementById(id);
const isAdmin = () => Boolean(state.currentUser && state.currentUser.role === "admin");
const currentUid = () => state.currentUser?.uid || "";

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
    const request = state.requests.find((entry) => entry.id === item.entityId);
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
async function rtdbGet(path = "") {
  const cleanPath = path ? `/${path}` : "";
  const response = await fetch(`${DB_ROOT}${cleanPath}.json`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Database read failed (${response.status}).`);
  return response.json();
}

async function rtdbPut(path, value) {
  const cleanPath = path ? `/${path}` : "";
  const response = await fetch(`${DB_ROOT}${cleanPath}.json`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value)
  });
  if (!response.ok) throw new Error(`Database update failed (${response.status}).`);
  setSyncStatus(true, "Live data");
  return response.json();
}

async function rtdbPatch(path, value) {
  const response = await fetch(`${DB_ROOT}/${path}.json`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value)
  });
  if (!response.ok) throw new Error(`Database update failed (${response.status}).`);
  setSyncStatus(true, "Live data");
  return response.json();
}

async function rtdbDelete(path) {
  const response = await fetch(`${DB_ROOT}/${path}.json`, { method: "DELETE" });
  if (!response.ok) throw new Error(`Database delete failed (${response.status}).`);
  setSyncStatus(true, "Live data");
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
  localStorage.removeItem(SESSION_KEY);
  state.currentUser = null;
  state.listings = [];
  state.requests = [];
  state.users = [];
  state.notifications = [];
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
  return profile;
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

function signOut(message = "You have been signed out.") {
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
    const profile = await rtdbGet(`users/${uid}`);
    if (!profile || profile.status === "disabled") {
      signOut("Your saved session is no longer active. Please sign in again.");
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
  navigateTo("explore");
}

async function refreshData(silent = true) {
  if (!state.currentUser || state.refreshing) return;
  state.refreshing = true;
  try {
    const requests = [rtdbGet("listings"), rtdbGet("requests")];
    if (isAdmin()) requests.push(rtdbGet("users"));
    const result = await Promise.all(requests);

    state.listings = Object.values(result[0] || {}).filter(Boolean).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    state.requests = Object.values(result[1] || {}).filter(Boolean).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (isAdmin()) state.users = Object.values(result[2] || {}).filter(Boolean).map((user) => ({
      ...user,
      uid: user.uid || user.userId || "",
      role: user.role || "member",
      status: user.status || "active",
      emailKey: user.emailKey || (user.email ? emailKey(user.email) : "")
    })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    // Recheck member state periodically so an administrator can disable access.
    const latestProfile = await rtdbGet(`users/${currentUid()}`);
    if (!latestProfile || latestProfile.status === "disabled") {
      signOut("This account is no longer active.");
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
  $("listingContactPreview").textContent = `Your listing will show your name and contact number: ${name} · +977 ${user.phone || ""}`;
  renderNotifications();
}

/* -------------------- Navigation -------------------- */
function navigateTo(view) {
  if (!["explore", "activity", "host", "admin"].includes(view) || (view === "admin" && !isAdmin())) return;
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
  if (tab === "database") updateDatabaseSummary();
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
  const userOwns = item.ownerId === currentUid();
  const canManage = isAdmin() || userOwns;
  const type = item.type || "Rental space";
  const status = item.status || "Available";
  const actions = [`<button class="button button-primary button-small" data-action="view-listing" data-id="${escapeHtml(item.id)}">View details <span aria-hidden="true">→</span></button>`];
  if (canManage) {
    actions.push(`<button class="button button-outline button-small" data-action="edit-listing" data-id="${escapeHtml(item.id)}">Edit</button>`);
    actions.push(`<button class="button button-outline button-small" data-action="toggle-listing" data-id="${escapeHtml(item.id)}">${status === "Available" ? "Mark rented" : "Mark available"}</button>`);
    actions.push(`<button class="button button-danger button-small" data-action="delete-listing" data-id="${escapeHtml(item.id)}">Remove</button>`);
  }
  const statusLabel = status === "Available" ? "Available" : status;
  const facts = [item.bathKitchen, item.water, item.parking].filter((value) => value && value !== "Not specified").slice(0, 3);
  return `
    <article class="listing-card">
      <div class="listing-card-top"><span class="listing-kind">${escapeHtml(type)}</span><span class="status-pill ${getStatusClass(status)}">${escapeHtml(statusLabel)}</span></div>
      <h3>${escapeHtml(item.title || "Untitled space")}</h3>
      <p class="listing-location"><span class="location-mark">⌖</span>${escapeHtml(item.location || "Area not specified")}, ${escapeHtml(item.city || "Nepal")}</p>
      <div class="listing-facts">${facts.map((fact) => `<span class="listing-fact">${escapeHtml(fact)}</span>`).join("") || `<span class="listing-fact">Details available on request</span>`}</div>
      <div class="listing-price-row"><div class="listing-price">${npr(item.rent)}<small>/ month</small></div><span class="listing-owner">${escapeHtml(item.ownerName || "Dera member")}</span></div>
      <div class="listing-actions ${canManage ? "listing-actions-manage" : ""}">${actions.join("")}</div>
    </article>`;
}

function emptyStateHtml(title, message, buttonText = "", action = "", icon = "⌂") {
  return `<div class="empty-state"><div class="empty-illustration" aria-hidden="true"><span class="empty-illustration-halo"></span><span class="empty-mark">${escapeHtml(icon)}</span></div><div class="empty-state-copy"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p></div>${buttonText ? `<button class="button button-primary button-small" data-action="${escapeHtml(action)}">${escapeHtml(buttonText)} <span aria-hidden="true">→</span></button>` : ""}</div>`;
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
  const filtered = state.listings.filter((item) => {
    if (state.activeType !== "ALL" && item.type !== state.activeType) return false;
    if (city !== "ALL" && item.city !== city) return false;
    if (Number(item.rent || 0) > maxBudget) return false;
    if (query) {
      const searchable = `${item.title || ""} ${item.location || ""} ${item.city || ""} ${item.type || ""} ${item.preferredTenant || ""} ${item.description || ""}`.toLowerCase();
      if (!searchable.includes(query)) return false;
    }
    return true;
  });
  $("listingCountTitle").textContent = filtered.length ? "Spaces worth a look" : "No matching spaces";
  $("listingCount").textContent = `${filtered.length} ${filtered.length === 1 ? "result" : "results"}`;
  $("listingsContainer").innerHTML = filtered.length
    ? filtered.map((item) => listingCardHtml(item)).join("")
    : emptyStateHtml("Nothing matches those filters yet", "Try another area or budget, or clear your filters to see all current listings.", "Reset filters", "clear-filters");
}

function clearFilters() {
  $("searchQuery").value = "";
  $("cityFilter").value = "ALL";
  $("budgetFilter").value = "99999999";
  state.activeType = "ALL";
  document.querySelectorAll("#typeFilters .filter-chip").forEach((button) => button.classList.toggle("active", button.dataset.type === "ALL"));
  renderExplore();
}

/* -------------------- Listing details and application requests -------------------- */
function openListingDetails(listingId) {
  const item = state.listings.find((listing) => listing.id === listingId);
  if (!item) return;
  const isOwner = item.ownerId === currentUid();
  const canApply = item.status === "Available" && !isOwner;
  const questionFields = (item.questions || []).map((question, index) => `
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
    <div class="detail-host">Listed by <strong>${escapeHtml(item.ownerName || "Dera member")}</strong>${item.hostContact ? ` · ${escapeHtml(item.hostContact)}` : ""} · Added ${formatDate(item.createdAt)}</div>
    ${canApply ? `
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
    ` : isOwner ? `<div class="workflow-panel"><strong>This is your listing.</strong><p class="field-hint">You can manage it from My spaces.</p></div>` : `<div class="workflow-panel"><strong>This space is not currently accepting requests.</strong><p class="field-hint">You can still view the listing details.</p></div>`}
  `;
  openModal("modalListingDetail");

  const form = $("formApplyRequest");
  if (form) form.addEventListener("submit", (event) => submitRentalRequest(event, item));
}

async function submitRentalRequest(event, listing) {
  event.preventDefault();
  if (!state.currentUser) return;
  const form = event.currentTarget;
  const formData = new FormData(form);
  const answers = (listing.questions || []).map((_, index) => String(formData.get(`question_${index}`) || "").trim());
  const requestId = randomId("req");
  const now = Date.now();
  const request = {
    id: requestId,
    createdAt: now,
    updatedAt: now,
    listingId: listing.id,
    listingOwnerId: listing.ownerId || "",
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

  const submitButton = form.querySelector("button[type='submit']");
  submitButton.disabled = true;
  submitButton.textContent = "Sending request…";
  try {
    await rtdbPut(`requests/${requestId}`, request);
    state.requests.unshift(request);
    void createNotification(listing.ownerId, {
      title: "New rental request",
      message: `${request.seekerName} sent a request for ${request.listingTitle}.`,
      kind: "request", view: "host", entityType: "request", entityId: requestId
    });
    closeModal("modalListingDetail");
    renderAll();
    showToast("Your request has been sent to the host.");
  } catch (error) {
    showToast(error.message || "Could not send your request.", true);
    submitButton.disabled = false;
    submitButton.textContent = "Send rental request →";
  }
}

/* -------------------- My activity and host workspace -------------------- */
function requestCardHtml(request, actorRole) {
  const completed = (request.checklist || []).filter((item) => item.done).length;
  const total = (request.checklist || []).length;
  const owner = state.listings.find((listing) => listing.id === request.listingId);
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
  const mine = state.listings.filter((listing) => listing.ownerId === currentUid());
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
    : emptyStateHtml("You have not listed a space", "Create a listing to let people around Nepal know about a room, flatmate spot, flat or home you have available.", "List your first space", "new-listing");
  $("hostIncomingContainer").innerHTML = incoming.length
    ? incoming.map((request) => requestCardHtml(request, "Host")).join("")
    : emptyStateHtml("No enquiries yet", "When someone requests a visit or applies for one of your spaces, the details will appear here.");
  setHostTab(state.hostTab);
}

/* -------------------- Listing create/edit and host controls -------------------- */
function openListingForm(listingId = null) {
  if (!state.currentUser) return;
  editingListingId = listingId;
  const form = $("formNewListing");
  form.reset();
  const listing = listingId ? state.listings.find((item) => item.id === listingId) : null;
  if (listing && !(isAdmin() || listing.ownerId === currentUid())) {
    showToast("You do not have permission to edit this listing.", true);
    return;
  }
  if (listing) {
    Object.entries({
      title: listing.title, type: listing.type, city: listing.city, location: listing.location,
      rent: listing.rent, deposit: listing.deposit, floor: listing.floor, bathKitchen: listing.bathKitchen,
      water: listing.water, parking: listing.parking, utilities: listing.utilities, rules: listing.rules,
      preferredTenant: listing.preferredTenant, questions: (listing.questions || []).join("\n"), description: listing.description
    }).forEach(([key, value]) => { if (form.elements[key]) form.elements[key].value = value ?? ""; });
  } else {
    form.elements.city.value = "Kathmandu";
  }
  $("listingFormTitle").textContent = listing ? "Edit listing" : "List a space";
  $("listingSubmitButton").innerHTML = listing ? "Save changes <span aria-hidden='true'>→</span>" : "Publish listing <span aria-hidden='true'>→</span>";
  $("listingContactPreview").textContent = `Your listing will show your name and contact number: ${state.currentUser.name} · +977 ${state.currentUser.phone}`;
  openModal("modalNewListing");
}

async function submitListingForm(event) {
  event.preventDefault();
  if (!state.currentUser) return;
  const form = event.currentTarget;
  const fd = new FormData(form);
  const existing = editingListingId ? state.listings.find((item) => item.id === editingListingId) : null;
  const questions = String(fd.get("questions") || "").split("\n").map((question) => question.trim()).filter(Boolean).slice(0, 12);
  const id = existing?.id || randomId("lst");
  const payload = {
    id,
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now(),
    ownerId: existing?.ownerId || currentUid(),
    ownerName: existing ? (existing.ownerName || "") : state.currentUser.name,
    ownerPhone: existing ? (existing.ownerPhone || "") : state.currentUser.phone,
    title: String(fd.get("title") || "").trim(),
    type: fd.get("type"),
    city: fd.get("city"),
    location: String(fd.get("location") || "").trim(),
    rent: Number(fd.get("rent")),
    deposit: Number(fd.get("deposit") || 0),
    floor: String(fd.get("floor") || "").trim() || "Not specified",
    bathKitchen: fd.get("bathKitchen"),
    water: fd.get("water"),
    parking: fd.get("parking"),
    utilities: String(fd.get("utilities") || "").trim() || "Not specified",
    rules: String(fd.get("rules") || "").trim() || "Not specified",
    preferredTenant: String(fd.get("preferredTenant") || "").trim() || "Not specified",
    hostContact: existing
      ? (existing.hostContact || `${existing.ownerName || "Dera member"}${existing.ownerPhone ? ` · +977 ${existing.ownerPhone}` : ""}`)
      : `${state.currentUser.name} · +977 ${state.currentUser.phone}`,
    status: existing?.status || "Available",
    questions,
    description: String(fd.get("description") || "").trim()
  };

  const button = $("listingSubmitButton");
  button.disabled = true;
  button.textContent = "Saving…";
  try {
    await rtdbPut(`listings/${id}`, payload);
    const index = state.listings.findIndex((item) => item.id === id);
    if (index >= 0) state.listings[index] = payload;
    else state.listings.unshift(payload);
    closeModal("modalNewListing");
    renderAll();
    showToast(existing ? "Listing updated." : "Your space is now listed.");
  } catch (error) {
    showToast(error.message || "Could not save this listing.", true);
  } finally {
    button.disabled = false;
    button.innerHTML = existing ? "Save changes →" : "Publish listing →";
  }
}

async function toggleListingStatus(listingId) {
  const listing = state.listings.find((item) => item.id === listingId);
  if (!listing || !(isAdmin() || listing.ownerId === currentUid())) return;
  const nextStatus = listing.status === "Available" ? "Rented" : "Available";
  try {
    await rtdbPatch(`listings/${listingId}`, { status: nextStatus, updatedAt: Date.now() });
    listing.status = nextStatus;
    renderAll();
    showToast(`Listing marked ${nextStatus.toLowerCase()}.`);
  } catch (error) { showToast(error.message || "Could not update listing.", true); }
}

async function deleteListing(listingId) {
  const listing = state.listings.find((item) => item.id === listingId);
  if (!listing || !(isAdmin() || listing.ownerId === currentUid())) return;
  if (!window.confirm(`Remove “${listing.title || "this listing"}” from Dera Nepal?`)) return;
  try {
    await rtdbDelete(`listings/${listingId}`);
    state.listings = state.listings.filter((item) => item.id !== listingId);
    renderAll();
    showToast("Listing removed.");
  } catch (error) { showToast(error.message || "Could not remove listing.", true); }
}

/* -------------------- Rental request workflow -------------------- */
function openWorkflow(requestId, actorRole) {
  const request = state.requests.find((item) => item.id === requestId);
  if (!request) return;
  const listing = state.listings.find((item) => item.id === request.listingId);
  const hostAccess = listing?.ownerId === currentUid() || request.listingOwnerId === currentUid();
  const seekerAccess = request.seekerId === currentUid();
  if (!(isAdmin() || hostAccess || seekerAccess)) {
    showToast("You do not have access to this request.", true);
    return;
  }
  const role = isAdmin() ? "Admin" : (actorRole === "Host" && hostAccess ? "Host" : (hostAccess ? "Host" : "Seeker"));
  state.activeWorkflow = { requestId, actorRole: role };
  $("workflowTitle").textContent = role === "Admin" ? "Administrator review" : (role === "Host" ? "Host workspace" : "Your rental request");

  const answers = (listing?.questions || []).map((question, index) => `
    <div class="question-answer"><small>${escapeHtml(question)}</small><strong>${escapeHtml((request.answers || [])[index] || "No answer supplied")}</strong></div>
  `).join("");
  const checklist = (request.checklist || []).map((item, index) => `
    <label class="checklist-row"><input type="checkbox" data-action="toggle-checklist" data-id="${escapeHtml(request.id)}" data-index="${index}" ${item.done ? "checked" : ""} ${role === "Seeker" ? "disabled" : ""} /><span>${escapeHtml(item.text)}</span></label>
  `).join("");
  const messages = (request.messages || []).map((message) => `
    <div class="message-bubble ${message.senderId === currentUid() ? "own" : ""}"><span class="message-meta">${escapeHtml(message.name || message.sender || "Member")} · ${message.createdAt ? formatDate(message.createdAt) : escapeHtml(message.time || "")}</span>${escapeHtml(message.text || "")}</div>
  `).join("");
  const adminActions = (role === "Host" || role === "Admin") ? `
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
      ${(role === "Host" || role === "Admin") ? `<div class="message-compose"><input id="newPendingInput" maxlength="120" placeholder="Add a handover item" /><button class="button button-outline" data-action="add-checklist" data-id="${escapeHtml(request.id)}">Add item</button></div>` : ""}
    </div>
    <div class="workflow-panel"><h3>Conversation</h3><div class="message-thread" id="messageThread">${messages || `<p class="field-hint">No messages yet. Send a note to start the conversation.</p>`}</div>
      <div class="message-compose"><input id="chatMsgInput" maxlength="600" placeholder="Write a message…" /><button class="button button-primary" data-action="send-message" data-id="${escapeHtml(request.id)}">Send</button></div>
    </div>
  `;
  openModal("modalWorkflow");
  const thread = $("messageThread");
  if (thread) thread.scrollTop = thread.scrollHeight;
}

async function patchRequest(requestId, changes) {
  const request = state.requests.find((item) => item.id === requestId);
  if (!request) return;
  const payload = { ...changes, updatedAt: Date.now() };
  await rtdbPatch(`requests/${requestId}`, payload);
  Object.assign(request, payload);
}

async function updateRequestStatus(requestId, status) {
  const request = state.requests.find((item) => item.id === requestId);
  if (!request) return;
  const listing = state.listings.find((item) => item.id === request.listingId);
  if (!(isAdmin() || listing?.ownerId === currentUid() || request.listingOwnerId === currentUid())) return;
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
}

async function approveAndRent(requestId) {
  const request = state.requests.find((item) => item.id === requestId);
  if (!request) return;
  const listing = state.listings.find((item) => item.id === request.listingId);
  if (!(isAdmin() || listing?.ownerId === currentUid())) return;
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
    }
    renderAll();
    openWorkflow(requestId, isAdmin() ? "Admin" : "Host");
    showToast("Application approved and listing marked rented.");
  } catch (error) { showToast(error.message || "Could not approve this request.", true); }
}

async function toggleChecklist(requestId, index) {
  const request = state.requests.find((item) => item.id === requestId);
  if (!request) return;
  const listing = state.listings.find((item) => item.id === request.listingId);
  if (!(isAdmin() || listing?.ownerId === currentUid() || request.listingOwnerId === currentUid())) return;
  const checklist = [...(request.checklist || [])];
  if (!checklist[index]) return;
  checklist[index] = { ...checklist[index], done: !checklist[index].done };
  try {
    await patchRequest(requestId, { checklist });
    openWorkflow(requestId, isAdmin() ? "Admin" : "Host");
  } catch (error) { showToast(error.message || "Could not update checklist.", true); }
}

async function addChecklistItem(requestId) {
  const request = state.requests.find((item) => item.id === requestId);
  const input = $("newPendingInput");
  const text = input?.value.trim();
  if (!request || !text) return;
  const listing = state.listings.find((item) => item.id === request.listingId);
  if (!(isAdmin() || listing?.ownerId === currentUid() || request.listingOwnerId === currentUid())) return;
  try {
    const checklist = [...(request.checklist || []), { text, done: false }];
    await patchRequest(requestId, { checklist });
    openWorkflow(requestId, isAdmin() ? "Admin" : "Host");
    showToast("Checklist item added.");
  } catch (error) { showToast(error.message || "Could not add checklist item.", true); }
}

async function sendWorkflowMessage(requestId) {
  const request = state.requests.find((item) => item.id === requestId);
  const input = $("chatMsgInput");
  const text = input?.value.trim();
  if (!request || !text) return;
  const allowed = isAdmin() || request.seekerId === currentUid() || request.listingOwnerId === currentUid() || state.listings.some((listing) => listing.id === request.listingId && listing.ownerId === currentUid());
  if (!allowed) return;
  try {
    const messages = [...(request.messages || []), {
      sender: isAdmin() ? "Admin" : (request.seekerId === currentUid() ? "Seeker" : "Host"),
      senderId: currentUid(), name: state.currentUser.name, text, createdAt: Date.now()
    }];
    await patchRequest(requestId, { messages });
    const recipientUid = request.seekerId === currentUid() ? request.listingOwnerId : request.seekerId;
    void createNotification(recipientUid, {
      title: "New message about a rental",
      message: `${state.currentUser.name}: ${text}`,
      kind: "message", view: request.seekerId === currentUid() ? "host" : "activity",
      entityType: "request", entityId: requestId
    });
    openWorkflow(requestId, isAdmin() ? "Admin" : (request.seekerId === currentUid() ? "Seeker" : "Host"));
  } catch (error) { showToast(error.message || "Could not send message.", true); }
}

async function deleteRequest(requestId) {
  if (!isAdmin()) return;
  const request = state.requests.find((item) => item.id === requestId);
  if (!request || !window.confirm("Permanently delete this rental request and its conversation?")) return;
  try {
    await rtdbDelete(`requests/${requestId}`);
    state.requests = state.requests.filter((item) => item.id !== requestId);
    closeModal("modalWorkflow");
    renderAll();
    showToast("Rental request deleted.");
  } catch (error) { showToast(error.message || "Could not delete request.", true); }
}

/* -------------------- Admin dashboard and member controls -------------------- */
function renderAdmin() {
  if (!isAdmin()) return;
  if (state.dataLoadError && !state.initialLoadComplete) {
    $("adminListingsContainer").innerHTML = loadErrorState();
    $("adminRequestsContainer").innerHTML = loadErrorState();
    $("adminUsersContainer").innerHTML = loadErrorState();
    return;
  }
  const available = state.listings.filter((listing) => listing.status === "Available").length;
  $("adminStatListings").textContent = state.listings.length;
  $("adminStatRequests").textContent = state.requests.length;
  $("adminStatUsers").textContent = state.users.length;
  $("adminStatAvailable").textContent = available;
  $("adminListingsCount").textContent = state.listings.length;
  $("adminRequestsCount").textContent = state.requests.length;
  $("adminUsersCount").textContent = state.users.length;
  $("adminListingsContainer").innerHTML = state.listings.length
    ? state.listings.map((listing) => listingCardHtml(listing, "admin")).join("")
    : emptyStateHtml("No listings yet", "Rental posts will appear here when members list a space.");
  $("adminRequestsContainer").innerHTML = state.requests.length
    ? state.requests.map((request) => requestCardHtml(request, "Admin")).join("")
    : emptyStateHtml("No requests yet", "Rental applications and visit requests will appear here.");
  renderAdminUsers();
  renderRecentActivity();
  setAdminTab(state.adminTab);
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
  const name = $("accountNameInput").value.trim();
  const phone = normalisePhone($("accountPhoneInput").value);
  if (name.length < 2) return showToast("Please enter your full name.", true);
  if (!phoneIsNepali(phone)) return showToast("Enter a valid 10-digit Nepali mobile number.", true);
  try {
    await rtdbPatch(`users/${currentUid()}`, { name, phone, updatedAt: Date.now() });
    state.currentUser.name = name;
    state.currentUser.phone = phone;
    // Keep the displayed contact details current on the member's own listings.
    const owned = state.listings.filter((listing) => listing.ownerId === currentUid());
    await Promise.all(owned.map((listing) => rtdbPatch(`listings/${listing.id}`, {
      ownerName: name, ownerPhone: phone, hostContact: `${name} · +977 ${phone}`, updatedAt: Date.now()
    })));
    owned.forEach((listing) => { listing.ownerName = name; listing.ownerPhone = phone; listing.hostContact = `${name} · +977 ${phone}`; });
    updateAccountUI();
    closeModal("modalAccount");
    renderAll();
    showToast("Account details updated.");
  } catch (error) { showToast(error.message || "Could not update account details.", true); }
}

/* -------------------- Modal and action routing -------------------- */
function openModal(id) {
  $(id)?.classList.remove("hidden");
  document.body.classList.add("modal-open");
}

function closeModal(id) {
  $(id)?.classList.add("hidden");
  if (!["modalListingDetail", "modalNewListing", "modalWorkflow", "modalAccount"].some((modalId) => !$(modalId).classList.contains("hidden"))) {
    document.body.classList.remove("modal-open");
  }
  if (id === "modalWorkflow") state.activeWorkflow = null;
}

function closeAllModals() {
  ["modalListingDetail", "modalNewListing", "modalWorkflow", "modalAccount"].forEach((id) => $(id).classList.add("hidden"));
  document.body.classList.remove("modal-open");
  state.activeWorkflow = null;
}

async function handleAction(button) {
  const { action, id, role, status, index } = button.dataset;
  switch (action) {
    case "view-listing": openListingDetails(id); break;
    case "edit-listing": openListingForm(id); break;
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
    case "new-listing": openListingForm(); break;
    case "refresh-data":
      state.dataLoadError = false;
      renderInitialSkeletons();
      await refreshData(false);
      break;
    case "open-notification": await openNotification(id); break;
  }
}

/* -------------------- Event wiring -------------------- */
function bindHapticFeedback() {
  // Android Chrome/WebView supports the Vibration API on devices that allow haptics.
  // Unsupported browsers (including iOS browsers) simply keep the visual press feedback.
  if (typeof navigator.vibrate !== "function") return;

  document.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" || event.button !== 0) return;
    const origin = event.target instanceof Element ? event.target : event.target?.parentElement;
    const target = origin?.closest("button, a[href], [role=\"button\"], select, input[type=\"checkbox\"]");
    if (!target || target.disabled || target.getAttribute("aria-disabled") === "true") return;
    try { navigator.vibrate(8); } catch (_) { /* Haptics are an optional enhancement. */ }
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
  ["searchQuery", "cityFilter", "budgetFilter"].forEach((id) => {
    $(id).addEventListener("input", renderExplore);
    $(id).addEventListener("change", renderExplore);
  });
  $("btnClearFilters").addEventListener("click", clearFilters);
  $("btnExploreList").addEventListener("click", () => { navigateTo("host"); openListingForm(); });
  $("btnOpenNewListing").addEventListener("click", () => openListingForm());
  $("formNewListing").addEventListener("submit", submitListingForm);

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
    updateAccountUI(); openModal("modalAccount");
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

  document.addEventListener("click", async (event) => {
    const actionButton = event.target.closest("[data-action]");
    if (actionButton) {
      if (actionButton.tagName === "INPUT" && actionButton.type === "checkbox") {
        await handleAction(actionButton);
      } else {
        event.preventDefault();
        await handleAction(actionButton);
      }
      return;
    }
    if (!event.target.closest(".account-menu-wrap")) {
      $("accountMenu").classList.add("hidden");
      $("accountMenuButton").setAttribute("aria-expanded", "false");
    }
    if (!event.target.closest(".notification-wrap")) closeNotificationPanel();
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
  renderExplore();
  renderRequests();
  renderHost();
  if (isAdmin()) renderAdmin();
}

/* -------------------- Start -------------------- */
$("yearNow").textContent = new Date().getFullYear();
bindEvents();
restoreSession();
setInterval(() => {
  if (state.currentUser && !document.hidden) refreshData(true);
}, REFRESH_INTERVAL_MS);
