import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const appPath = new URL('../www/app.js', import.meta.url);
const source = fs.readFileSync(appPath, 'utf8');

function extractFunction(name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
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
    'firstNonEmpty', 'emailKey', 'currentIdentityTokens', 'listingOwnerReferences',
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

test('My Spaces empty-state CTA has a direct and delegated create-listing route', () => {
  assert.match(source, /"List your first space",\s*"new-listing"/);
  assert.match(source, /case "new-listing":\s*await openListingForm\(\)/);
  assert.match(source, /firstSpaceButton\.addEventListener\("click"/);
  assert.match(source, /listing-form-open/);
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
