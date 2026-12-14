import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const appPath = new URL('../www/app.js', import.meta.url);
const source = fs.readFileSync(appPath, 'utf8');

function extractFunction(name) {
  const markers = [`function ${name}(`, `async function ${name}(`];
  const starts = markers.map((marker) => source.indexOf(marker)).filter((index) => index >= 0);
  const start = starts.length ? Math.min(...starts) : -1;
  assert.notEqual(start, -1, `function ${name} exists`);
  const open = source.indexOf('{', start);
  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = open; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];
    if (lineComment) { if (char === '\n') lineComment = false; continue; }
    if (blockComment) { if (char === '*' && next === '/') { blockComment = false; i += 1; } continue; }
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (char === quote) quote = '';
      continue;
    }
    if (char === '/' && next === '/') { lineComment = true; i += 1; continue; }
    if (char === '/' && next === '*') { blockComment = true; i += 1; continue; }
    if (char === '"' || char === "'" || char === '`') { quote = char; continue; }
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Could not extract function ${name}`);
}

function makeDomainContext(user) {
  const sandbox = {
    state: { currentUser: user, listings: [] },
    ADMIN_EMAIL: 'koirala57111@gmail.com',
    btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
    unescape,
    encodeURIComponent,
    currentUid: () => String(sandbox.state.currentUser?.uid || sandbox.state.currentUser?.userId || sandbox.state.currentUser?.id || sandbox.state.currentUser?.accountId || ''),
    isAdmin: () => Boolean(sandbox.state.currentUser && (sandbox.state.currentUser.role === 'admin' || String(sandbox.state.currentUser.email || '').trim().toLowerCase() === 'koirala57111@gmail.com'))
  };
  const names = [
    'firstNonEmpty', 'emailKey', 'currentIdentityTokens', 'listingOwnerReferences', 'listingImages', 'listingQuestions',
    'listingOwnerReference', 'listingOwnerEmail', 'normalisedPhoneDigits',
    'listingOwnerPhone', 'normalisedPersonName', 'listingOwnerName',
    'phoneAndNameMatch', 'listingBelongsToCurrentUser', 'getListingOwnerId',
    'canManageListing', 'listingOwnerFieldsForSave', 'orderListingImagesForCover',
    'findListingById', 'normalizeListingRecord'
  ];
  const definitions = names.map(extractFunction).join('\n');
  vm.createContext(sandbox);
  new vm.Script(definitions).runInContext(sandbox);
  return sandbox;
}

test('My Spaces empty-state CTA is handled by the shared capture-phase action router', () => {
  assert.match(source, /"List your first space",\s*"new-listing"/);
  assert.match(source, /case "new-listing":\s*await openListingForm\(\)/);
  assert.match(source, /document\.addEventListener\("click", dispatchDataActionClick, \{ capture: true \}\)/);
  assert.match(source, /listing-form-open/);
  assert.doesNotMatch(source, /firstSpaceButton\.addEventListener\("click"/);
});



test('capture-phase action dispatcher executes dynamic listing actions once and releases the lock', async () => {
  const definition = extractFunction('dispatchDataActionClick');
  let calls = 0;
  let finishAction;
  class FakeElement {
    constructor(button = null) { this.button = button; }
    closest(selector) { return selector === '[data-action]' ? this.button : null; }
  }
  class FakeButton extends FakeElement {
    constructor() {
      super(null);
      this.dataset = { action: 'view-listing', id: 'listing-123' };
      this.tagName = 'BUTTON';
      this.nodeType = 1;
      this.disabled = false;
      this.connected = true;
      this.attributes = {};
      this.classList = { add() {}, remove() {} };
    }
    matches(selector) { return selector === '[data-action]'; }
    getAttribute(name) { return this.attributes[name] ?? null; }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    get isConnected() { return this.connected; }
  }
  const button = new FakeButton();
  const target = new FakeElement(button);
  target.nodeType = 1;
  target.parentElement = button;
  const sandbox = {
    Element: FakeElement,
    HTMLButtonElement: FakeButton,
    state: { actionLocks: new Set() },
    handleAction: (payload) => {
      calls += 1;
      assert.deepEqual({ ...payload }, { action: 'view-listing', id: 'listing-123' });
      return new Promise((resolve) => { finishAction = resolve; });
    },
    showToast() {},
    console
  };
  vm.createContext(sandbox);
  new vm.Script(`${definition}; dispatchDataActionClick`).runInContext(sandbox);
  const dispatch = sandbox.dispatchDataActionClick;
  let prevented = false;
  const event = { target, composedPath() { return [button, target]; }, preventDefault() { prevented = true; }, stopPropagation() {} };
  dispatch(event);
  assert.equal(prevented, true);
  assert.equal(button.disabled, true);
  assert.equal(calls, 1);
  dispatch(event);
  assert.equal(calls, 1, 'repeated taps while the action is running are ignored');
  finishAction();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(button.disabled, false);
  assert.equal(button.dataset.processing, 'false');
  assert.equal(sandbox.state.actionLocks.size, 0);
});

test('listing form stays scrollable when the keyboard opens using one measured height', () => {
  const css = fs.readFileSync(new URL('../www/style.css', import.meta.url), 'utf8');
  assert.match(source, /function measureCurrentViewportHeight\(\)/);
  assert.match(source, /function updateVisibleViewportHeight\(\)/);
  assert.match(source, /keyboardAdjusted = baseline - keyboardReportedHeight/);
  assert.match(source, /function scrollFocusedFieldWithinModal\(/);
  assert.match(source, /scrollPanel\.scrollTop/);
  assert.match(css, /body\.keyboard-open \.modal-dialog[\s\S]*?height: var\(--dera-visible-height, 100dvh\)/);
  assert.doesNotMatch(css, /keyboard-open \.modal-dialog \{ max-height: calc\(100dvh - var\(--keyboard-height/);
  assert.match(css, /#formNewListing[\s\S]*?min-height: 0/);
  assert.match(css, /\.modal-body[\s\S]*?min-height: 0/);
});

test('destructive listing removal uses the in-app confirmation rather than a WebView confirm dialog', () => {
  const deletion = extractFunction('deleteListing');
  assert.match(source, /function confirmInApp\(/);
  assert.match(deletion, /await confirmInApp\(/);
  assert.doesNotMatch(deletion, /window\.confirm\(/);
});

test('phone contact actions use the snapshotted action data', () => {
  assert.match(source, /case "call-host": \{[\s\S]*?normalisePhone\(data\.phone\)/);
  assert.match(source, /case "whatsapp-host": \{[\s\S]*?normalisePhone\(data\.phone\)/);
});

test('owner identity recognises current UID, legacy aliases and account email', () => {
  const sandbox = makeDomainContext({ uid: 'usr-current', email: 'member@example.com', name: 'A Member', phone: '9812345678' });
  assert.equal(sandbox.listingBelongsToCurrentUser({ ownerId: 'usr-current' }), true);
  assert.equal(sandbox.listingBelongsToCurrentUser({ ownerUid: 'usr-current' }), true);
  assert.equal(sandbox.listingBelongsToCurrentUser({ ownerEmail: 'MEMBER@example.com' }), true);
  assert.equal(sandbox.getListingOwnerId({ ownerEmail: 'member@example.com' }), 'usr-current');
});

test('legacy phone-only identity requires the matching full name too', () => {
  const sandbox = makeDomainContext({ uid: 'usr-current', email: 'member@example.com', name: 'A Member', phone: '+977 9812345678' });
  assert.equal(sandbox.listingBelongsToCurrentUser({ ownerPhone: '9812345678', ownerName: 'A Member' }), true);
  assert.equal(sandbox.listingBelongsToCurrentUser({ ownerPhone: '9812345678', ownerName: 'Someone Else' }), false);
});

test('unrelated properties are not manageable by members; admin remains able to manage', () => {
  const otherListing = { ownerId: 'usr-other', ownerEmail: 'other@example.com', ownerName: 'Other Person', ownerPhone: '9811111111' };
  const member = makeDomainContext({ uid: 'usr-current', email: 'member@example.com', name: 'A Member', phone: '9812345678', role: 'member' });
  assert.equal(member.canManageListing(otherListing), false);
  const admin = makeDomainContext({ uid: 'usr-admin', email: 'koirala57111@gmail.com', name: 'Admin', role: 'member' });
  assert.equal(admin.canManageListing(otherListing), true);
});

test('database key is canonical and embedded ID remains available for legacy references', () => {
  const sandbox = makeDomainContext({ uid: 'usr-current', email: 'member@example.com', name: 'A Member', phone: '9812345678' });
  const normalized = sandbox.normalizeListingRecord({ id: 'old-listing-id', ownerEmail: 'member@example.com', title: 'Room' }, 'firebase-key');
  assert.equal(normalized.id, 'firebase-key');
  assert.equal(normalized.legacyId, 'old-listing-id');
  assert.equal(normalized.ownerId, 'usr-current');
});

test('listing cards and detail screens expose expected member and owner actions', () => {
  for (const action of ['view-listing', 'edit-listing', 'toggle-listing', 'delete-listing', 'toggle-favorite', 'share-listing', 'report-listing', 'open-listing-owner']) {
    assert.ok(source.includes(`data-action="${action}"`), `expected ${action} interaction`);
  }
  assert.match(source, /id="formQuickMessage"/);
  assert.match(source, /startPropertyConversation\(event, item\)/);
  assert.match(source, /resolveListingOwnerUid\(listing\)/);
});

test('RTDB-driven renders are batched instead of rebuilding the UI for every stream event', () => {
  assert.match(source, /function scheduleLiveDataRender\(\)/);
  assert.match(source, /requestAnimationFrame\(\(\) => \{\s*liveDataRenderFrame = 0;\s*renderAll\(\);/);
  assert.match(source, /if \(typeof EventSource === "undefined"\) \{/);
});


test('direct host conversations are created with an atomic request and message write', () => {
  assert.match(source, /async function rtdbPatchRoot\(updates\)/);
  assert.match(source, /await rtdbPatchRoot\(\{[\s\S]*?\[`requests\/\$\{requestId\}`\]: request,[\s\S]*?\[`messages\/\$\{requestId\}\/\$\{messageId\}`\]: message/);
  assert.match(source, /state\.messagesByRequest\[requestId\] = \{ \[messageId\]: message \}/);
});


test('admin editing an older listing does not replace the original owner with the admin profile', () => {
  const admin = makeDomainContext({ uid: 'usr-admin', email: 'koirala57111@gmail.com', name: 'Admin User', phone: '9812345678', role: 'admin' });
  const legacyListing = { ownerEmail: 'landlord@example.com', ownerName: 'Original Landlord', ownerPhone: '9800000000', hostContact: 'Original Landlord · +977 9800000000' };
  const fields = admin.listingOwnerFieldsForSave(legacyListing, admin.state.currentUser, '');
  assert.equal(fields.ownerEmail, 'landlord@example.com');
  assert.equal(fields.ownerName, 'Original Landlord');
  assert.equal(fields.ownerPhone, '9800000000');
  assert.equal(fields.hostContact, 'Original Landlord · +977 9800000000');
  assert.notEqual(fields.ownerEmail, admin.state.currentUser.email);
});

test('selected cover photo is saved as the first gallery image', () => {
  const admin = makeDomainContext({ uid: 'usr-owner', email: 'owner@example.com', name: 'Owner', phone: '9812345678' });
  const images = [
    { id: 'img-one', url: 'https://images.example/one.jpg' },
    { id: 'img-two', url: 'https://images.example/two.jpg' },
    { id: 'img-three', url: 'https://images.example/three.jpg' }
  ];
  const sorted = admin.orderListingImagesForCover(images, 'existing:img-three');
  assert.deepEqual(Array.from(sorted, (photo) => photo.id), ['img-three', 'img-one', 'img-two']);
});

test('older owner field aliases are recognised without phone-only ownership', () => {
  const member = makeDomainContext({ uid: 'usr-current', email: 'member@example.com', name: 'A Member', phone: '9812345678' });
  assert.equal(member.listingBelongsToCurrentUser({ landlordUid: 'usr-current' }), true);
  assert.equal(member.listingBelongsToCurrentUser({ postedByEmail: 'member@example.com' }), true);
  assert.equal(member.listingBelongsToCurrentUser({ ownerPhone: '9812345678' }), false);
});


test('listing action router dispatches details, edit, status and remove by saved ID', async () => {
  const definition = extractFunction('handleAction');
  const calls = [];
  const sandbox = {
    openListingDetails: (id) => calls.push(['view', id]),
    openListingForm: async (id) => calls.push(['edit', id]),
    toggleListingStatus: async (id) => calls.push(['status', id]),
    deleteListing: async (id) => calls.push(['remove', id]),
    console,
    showToast() {}
  };
  vm.createContext(sandbox);
  new vm.Script(`${definition}; handleAction`).runInContext(sandbox);
  await sandbox.handleAction({ action: 'view-listing', id: 'listing-42' });
  await sandbox.handleAction({ action: 'edit-listing', id: 'listing-42' });
  await sandbox.handleAction({ action: 'toggle-listing', id: 'listing-42' });
  await sandbox.handleAction({ action: 'delete-listing', id: 'listing-42' });
  assert.deepEqual(calls, [
    ['view', 'listing-42'], ['edit', 'listing-42'],
    ['status', 'listing-42'], ['remove', 'listing-42']
  ]);
});

test('delegated action routing uses document capture and composed event paths', () => {
  assert.match(source, /document\.addEventListener\("click", dispatchDataActionClick, \{ capture: true \}\)/);
  assert.match(source, /event\.composedPath\(\)/);
  assert.match(source, /event\.stopPropagation\(\)/);
  assert.match(source, /That action could not be opened/);
});

test('editing an existing listing opens immediately before optional private image metadata loads', () => {
  const form = extractFunction('openListingForm');
  const hydrate = extractFunction('hydrateListingImageDeleteLinks');
  assert.ok(form.indexOf('openModal("modalNewListing")') < form.indexOf('void hydrateListingImageDeleteLinks(listing)'));
  assert.match(hydrate, /Could not load ImgBB deletion links/);
});


test('legacy listing questions and image galleries accept arrays, keyed objects and text', () => {
  const sandbox = makeDomainContext({ uid: 'owner-1', email: 'owner@example.com', name: 'Owner' });
  assert.deepEqual(Array.from(sandbox.listingQuestions({ questions: 'How many people?\nWhen will you move?' })), ['How many people?', 'When will you move?']);
  assert.deepEqual(Array.from(sandbox.listingQuestions({ questions: { q1: 'Occupation?', q2: 'Move-in date?' } })), ['Occupation?', 'Move-in date?']);
  const photos = sandbox.listingImages({ images: { first: { imageUrl: 'https://img.example/a.jpg', thumb: { url: 'https://img.example/a-small.jpg' } }, second: 'https://img.example/b.jpg' } });
  assert.equal(photos.length, 2);
  assert.equal(photos[0].thumb, 'https://img.example/a-small.jpg');
  assert.equal(photos[1].url, 'https://img.example/b.jpg');
});

test('keyboard sheet height subtracts the keyboard once when Capacitor body resize leaves viewport units unchanged', () => {
  const measure = extractFunction('measureCurrentViewportHeight');
  const update = extractFunction('updateVisibleViewportHeight');
  const styleValues = {};
  const sandbox = {
    window: { innerHeight: 820, visualViewport: { height: 820 } },
    document: { activeElement: null, documentElement: { clientHeight: 820, style: { setProperty: (key, value) => { styleValues[key] = value; } } } },
    HTMLElement: class HTMLElement {}
  };
  vm.createContext(sandbox);
  new vm.Script(`let keyboardVisible = false; let keyboardReportedHeight = 0; let viewportHeightBeforeKeyboard = 0; ${measure}; ${update}; globalThis.setKeyboard = (visible, height) => { keyboardVisible = visible; keyboardReportedHeight = height; }; updateVisibleViewportHeight`).runInContext(sandbox);
  const refresh = sandbox.updateVisibleViewportHeight;
  refresh();
  assert.equal(styleValues['--dera-visible-height'], '820px');
  sandbox.setKeyboard(true, 310);
  refresh();
  assert.equal(styleValues['--dera-visible-height'], '510px');
  sandbox.window.innerHeight = 500;
  sandbox.window.visualViewport.height = 500;
  sandbox.document.documentElement.clientHeight = 500;
  refresh();
  assert.equal(styleValues['--dera-visible-height'], '500px', 'already-resized native view wins instead of subtracting twice');
});


test('native Android and iOS app versions match the source release', () => {
  const android = fs.readFileSync(new URL('../native-scripts/configure-android.py', import.meta.url), 'utf8');
  const ios = fs.readFileSync(new URL('../native-scripts/configure-ios.sh', import.meta.url), 'utf8');
  assert.match(android, /versionCode 128/);
  assert.match(android, /versionName "1\.2\.8"/);
  assert.match(ios, /CFBundleShortVersionString": "1\.2\.8"/);
  assert.match(ios, /CFBundleVersion": "128"/);
});
