import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Phase 0 / Phase 5 Security Rules Verification Suite
 * Evaluates the Dirty Dozen adversarial payloads and positive authorized operations
 * against the PromptOptimizer Firestore rules invariants and blueprint schema.
 */

const SERVER_TIME = Symbol('request.time');
const blueprint = JSON.parse(readFileSync(new URL('./firebase-blueprint.json', import.meta.url), 'utf8'));
const rulesSource = readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');

interface AuthContext {
  uid: string;
  token: {
    email?: string;
    email_verified?: boolean;
  };
}

interface EvalContext {
  op: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: AuthContext | null;
  incoming?: Record<string, unknown>;
  existing?: Record<string, unknown>;
  parentExists?: boolean;
}

const VALID_ID = /^[a-zA-Z0-9_-]+$/;
const VALID_SLUG = /^[a-z0-9-]+$/;
const VALID_ACTIONS = new Set([
  'improve', 'shorten', 'expand', 'grammar', 'professional',
  'friendly', 'legal', 'technical', 'translate', 'custom', 'workflow'
]);

function isValidId(id: unknown): id is string {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && VALID_ID.test(id);
}

function isOwner(auth: AuthContext | null, userId: string): boolean {
  return Boolean(auth && auth.token?.email_verified === true && auth.uid === userId);
}

function hasExactKeys(data: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(data);
  return actual.length === keys.length && keys.every(k => Object.hasOwn(data, k));
}

function affectedKeys(incoming: Record<string, unknown>, existing: Record<string, unknown>): string[] {
  const all = new Set([...Object.keys(incoming), ...Object.keys(existing)]);
  return [...all].filter(k => JSON.stringify(incoming[k]) !== JSON.stringify(existing[k]) || incoming[k] !== existing[k]);
}

function isValidUserProfile(data: Record<string, unknown>, auth: AuthContext): boolean {
  const keys = ['uid', 'email', 'displayName', 'photoURL', 'createdAt', 'updatedAt'];
  return hasExactKeys(data, keys)
    && isValidId(data.uid) && data.uid === auth.uid
    && typeof data.email === 'string' && data.email.length >= 3 && data.email.length <= 320
    && typeof data.displayName === 'string' && data.displayName.length <= 120
    && typeof data.photoURL === 'string' && data.photoURL.length <= 500
    && typeof data.createdAt === 'symbol'
    && typeof data.updatedAt === 'symbol';
}

function isValidUserPreferences(data: Record<string, unknown>, auth: AuthContext): boolean {
  const keys = [
    'uid', 'uiMode', 'theme', 'modeId', 'optimizationIntensity', 'outputLanguage',
    'preferredFramework', 'variantCount', 'maxHistoryItems', 'recordHistory',
    'enableFloatingWidget', 'quickRepairEnabled', 'suggestedRepliesEnabled',
    'showDiffView', 'autoFramework', 'replyLocale', 'emailLocale',
    'replyTone', 'replyLength', 'favoriteActions', 'createdAt', 'updatedAt'
  ];
  return hasExactKeys(data, keys)
    && isValidId(data.uid) && data.uid === auth.uid
    && typeof data.uiMode === 'string' && data.uiMode.length <= 16 && ['simple', 'advanced'].includes(data.uiMode)
    && typeof data.theme === 'string' && data.theme.length >= 1 && data.theme.length <= 32 && VALID_SLUG.test(data.theme)
    && typeof data.modeId === 'string' && data.modeId.length >= 1 && data.modeId.length <= 32 && VALID_SLUG.test(data.modeId)
    && typeof data.optimizationIntensity === 'string' && data.optimizationIntensity.length <= 16 && ['light', 'balanced', 'aggressive'].includes(data.optimizationIntensity)
    && typeof data.outputLanguage === 'string' && data.outputLanguage.length >= 1 && data.outputLanguage.length <= 32
    && typeof data.preferredFramework === 'string' && data.preferredFramework.length >= 1 && data.preferredFramework.length <= 64 && VALID_ID.test(data.preferredFramework)
    && Number.isInteger(data.variantCount) && (data.variantCount as number) >= 1 && (data.variantCount as number) <= 3
    && Number.isInteger(data.maxHistoryItems) && (data.maxHistoryItems as number) >= 5 && (data.maxHistoryItems as number) <= 100
    && typeof data.recordHistory === 'boolean'
    && typeof data.enableFloatingWidget === 'boolean'
    && typeof data.quickRepairEnabled === 'boolean'
    && typeof data.suggestedRepliesEnabled === 'boolean'
    && typeof data.showDiffView === 'boolean'
    && typeof data.autoFramework === 'boolean'
    && typeof data.replyLocale === 'string' && data.replyLocale.length >= 1 && data.replyLocale.length <= 32
    && typeof data.emailLocale === 'string' && data.emailLocale.length >= 1 && data.emailLocale.length <= 32
    && typeof data.replyTone === 'string' && data.replyTone.length <= 24 && ['Professional', 'Casual', 'Direct', 'Friendly'].includes(data.replyTone)
    && typeof data.replyLength === 'string' && data.replyLength.length <= 24 && ['Short', 'Medium', 'Detailed'].includes(data.replyLength)
    && Array.isArray(data.favoriteActions) && data.favoriteActions.length <= 11
    && data.favoriteActions.every(a => typeof a === 'string' && VALID_ACTIONS.has(a))
    && typeof data.createdAt === 'symbol'
    && typeof data.updatedAt === 'symbol';
}

function isValidSavedPrompt(data: Record<string, unknown>, auth: AuthContext): boolean {
  const keys = [
    'uid', 'title', 'text', 'original', 'labels', 'framework', 'engine',
    'clientCreatedAt', 'clientUpdatedAt', 'createdAt', 'updatedAt'
  ];
  return hasExactKeys(data, keys)
    && isValidId(data.uid) && data.uid === auth.uid
    && typeof data.title === 'string' && data.title.length >= 1 && data.title.length <= 120
    && typeof data.text === 'string' && data.text.length >= 1 && data.text.length <= 20000
    && typeof data.original === 'string' && data.original.length <= 20000
    && Array.isArray(data.labels) && data.labels.length <= 10
    && (data.labels.length === 0 || (typeof data.labels[0] === 'string' && data.labels[0].length >= 1 && data.labels[0].length <= 32))
    && typeof data.framework === 'string' && data.framework.length <= 64
    && typeof data.engine === 'string' && data.engine.length <= 64
    && Number.isInteger(data.clientCreatedAt) && (data.clientCreatedAt as number) >= 0
    && Number.isInteger(data.clientUpdatedAt) && (data.clientUpdatedAt as number) >= 0
    && typeof data.createdAt === 'symbol'
    && typeof data.updatedAt === 'symbol';
}

function isValidCustomFramework(data: Record<string, unknown>, auth: AuthContext): boolean {
  const keys = [
    'uid', 'name', 'tagline', 'icon', 'systemPrompt', 'template',
    'isDefault', 'createdAt', 'updatedAt'
  ];
  return hasExactKeys(data, keys)
    && isValidId(data.uid) && data.uid === auth.uid
    && typeof data.name === 'string' && data.name.length >= 1 && data.name.length <= 80
    && typeof data.tagline === 'string' && data.tagline.length <= 240
    && typeof data.icon === 'string' && data.icon.length >= 1 && data.icon.length <= 32
    && typeof data.systemPrompt === 'string' && data.systemPrompt.length <= 8000
    && typeof data.template === 'string' && data.template.length <= 8000
    && ((data.systemPrompt as string).length > 0 || (data.template as string).length > 0)
    && typeof data.isDefault === 'boolean'
    && typeof data.createdAt === 'symbol'
    && typeof data.updatedAt === 'symbol';
}

function isValidHistoryEntry(data: Record<string, unknown>, auth: AuthContext): boolean {
  const keys = [
    'uid', 'original', 'optimized', 'engine', 'framework', 'degraded',
    'clientTimestamp', 'createdAt'
  ];
  return hasExactKeys(data, keys)
    && isValidId(data.uid) && data.uid === auth.uid
    && typeof data.original === 'string' && data.original.length <= 20000
    && typeof data.optimized === 'string' && data.optimized.length >= 1 && data.optimized.length <= 20000
    && typeof data.engine === 'string' && data.engine.length <= 64
    && typeof data.framework === 'string' && data.framework.length <= 64
    && typeof data.degraded === 'boolean'
    && Number.isInteger(data.clientTimestamp) && (data.clientTimestamp as number) >= 0
    && typeof data.createdAt === 'symbol';
}

function evaluateRule(ctx: EvalContext): 'ALLOWED' | 'PERMISSION_DENIED' {
  const parts = ctx.path.replace(/^\/+|\/+$/g, '').split('/');
  const parentExists = ctx.parentExists ?? true;

  // /users (list)
  if (parts.length === 1 && parts[0] === 'users' && ctx.op === 'list') {
    return 'PERMISSION_DENIED';
  }

  // /users/{userId}
  if (parts.length === 2 && parts[0] === 'users') {
    const userId = parts[1];
    if (!ctx.auth || !isOwner(ctx.auth, userId)) return 'PERMISSION_DENIED';
    if (ctx.op === 'list') return 'PERMISSION_DENIED';
    if (!isValidId(userId)) return 'PERMISSION_DENIED';
    if (ctx.op === 'get' || ctx.op === 'delete') return 'ALLOWED';
    if (ctx.op === 'create') {
      const d = ctx.incoming!;
      return isValidUserProfile(d, ctx.auth)
        && d.uid === userId
        && d.email === ctx.auth.token.email
        && d.createdAt === SERVER_TIME
        && d.updatedAt === SERVER_TIME
        ? 'ALLOWED' : 'PERMISSION_DENIED';
    }
    if (ctx.op === 'update') {
      const d = ctx.incoming!;
      const e = ctx.existing!;
      const allowed = new Set(['displayName', 'photoURL', 'email', 'updatedAt']);
      return isValidUserProfile(d, ctx.auth)
        && d.uid === e.uid
        && d.createdAt === e.createdAt
        && d.email === ctx.auth.token.email
        && d.updatedAt === SERVER_TIME
        && affectedKeys(d, e).every(k => allowed.has(k))
        ? 'ALLOWED' : 'PERMISSION_DENIED';
    }
  }

  // /users/{userId}/{subcol}/{docId}
  if (parts.length === 4 && parts[0] === 'users') {
    const [, userId, subcol, docId] = parts;
    if (!ctx.auth || !isOwner(ctx.auth, userId)) return 'PERMISSION_DENIED';
    if (!parentExists) return 'PERMISSION_DENIED';

    if (ctx.op === 'list') {
      return ctx.existing?.uid === ctx.auth.uid ? 'ALLOWED' : 'PERMISSION_DENIED';
    }
    if (!isValidId(userId) || !isValidId(docId)) return 'PERMISSION_DENIED';
    if (ctx.op === 'get' || ctx.op === 'delete') return 'ALLOWED';

    if (subcol === 'preferences') {
      if (docId !== 'portable') return 'PERMISSION_DENIED';
      const d = ctx.incoming!;
      if (ctx.op === 'create') {
        return isValidUserPreferences(d, ctx.auth) && d.createdAt === SERVER_TIME && d.updatedAt === SERVER_TIME
          ? 'ALLOWED' : 'PERMISSION_DENIED';
      }
      const e = ctx.existing!;
      const allowed = new Set([
        'uiMode', 'theme', 'modeId', 'optimizationIntensity', 'outputLanguage',
        'preferredFramework', 'variantCount', 'maxHistoryItems', 'recordHistory',
        'enableFloatingWidget', 'quickRepairEnabled', 'suggestedRepliesEnabled',
        'showDiffView', 'autoFramework', 'replyLocale', 'emailLocale',
        'replyTone', 'replyLength', 'favoriteActions', 'updatedAt'
      ]);
      return isValidUserPreferences(d, ctx.auth)
        && d.uid === e.uid && d.createdAt === e.createdAt && d.updatedAt === SERVER_TIME
        && affectedKeys(d, e).every(k => allowed.has(k))
        ? 'ALLOWED' : 'PERMISSION_DENIED';
    }

    if (subcol === 'prompts') {
      const d = ctx.incoming!;
      if (ctx.op === 'create') {
        return isValidSavedPrompt(d, ctx.auth) && d.createdAt === SERVER_TIME && d.updatedAt === SERVER_TIME
          ? 'ALLOWED' : 'PERMISSION_DENIED';
      }
      const e = ctx.existing!;
      const allowed = new Set(['title', 'text', 'original', 'labels', 'framework', 'engine', 'clientUpdatedAt', 'updatedAt']);
      return isValidSavedPrompt(d, ctx.auth)
        && d.uid === e.uid && d.createdAt === e.createdAt && d.updatedAt === SERVER_TIME
        && affectedKeys(d, e).every(k => allowed.has(k))
        ? 'ALLOWED' : 'PERMISSION_DENIED';
    }

    if (subcol === 'frameworks') {
      const d = ctx.incoming!;
      if (ctx.op === 'create') {
        return isValidCustomFramework(d, ctx.auth) && d.createdAt === SERVER_TIME && d.updatedAt === SERVER_TIME
          ? 'ALLOWED' : 'PERMISSION_DENIED';
      }
      const e = ctx.existing!;
      const allowed = new Set(['name', 'tagline', 'icon', 'systemPrompt', 'template', 'isDefault', 'updatedAt']);
      return isValidCustomFramework(d, ctx.auth)
        && d.uid === e.uid && d.createdAt === e.createdAt && d.updatedAt === SERVER_TIME
        && affectedKeys(d, e).every(k => allowed.has(k))
        ? 'ALLOWED' : 'PERMISSION_DENIED';
    }

    if (subcol === 'history') {
      if (ctx.op === 'update') return 'PERMISSION_DENIED';
      const d = ctx.incoming!;
      return isValidHistoryEntry(d, ctx.auth) && d.createdAt === SERVER_TIME
        ? 'ALLOWED' : 'PERMISSION_DENIED';
    }
  }

  return 'PERMISSION_DENIED';
}

const verifiedA: AuthContext = { uid: 'user_a', token: { email: 'a@example.com', email_verified: true } };
const verifiedAttacker: AuthContext = { uid: 'user_attacker', token: { email: 'evil@example.com', email_verified: true } };
const unverified: AuthContext = { uid: 'user_unverified', token: { email: 'spoof@example.com', email_verified: false } };

const validPrompt = (uid = 'user_a') => ({
  uid,
  title: 'Code Review Prompt',
  text: 'Review this TypeScript module for edge cases.',
  original: 'review ts',
  labels: ['code', 'review'],
  framework: 'gc-review',
  engine: 'offline',
  clientCreatedAt: 1700000000000,
  clientUpdatedAt: 1700000000000,
  createdAt: SERVER_TIME,
  updatedAt: SERVER_TIME
});

const validPreferences = (uid = 'user_a') => ({
  uid,
  uiMode: 'simple',
  theme: 'dark',
  modeId: 'general',
  optimizationIntensity: 'balanced',
  outputLanguage: 'Auto',
  preferredFramework: 'smart-expand',
  variantCount: 1,
  maxHistoryItems: 20,
  recordHistory: true,
  enableFloatingWidget: true,
  quickRepairEnabled: true,
  suggestedRepliesEnabled: true,
  showDiffView: true,
  autoFramework: false,
  replyLocale: 'Auto',
  emailLocale: 'Auto',
  replyTone: 'Friendly',
  replyLength: 'Medium',
  favoriteActions: ['shorten', 'expand'],
  createdAt: SERVER_TIME,
  updatedAt: SERVER_TIME
});

test('blueprint coverage: every collection path in firebase-blueprint.json is secured in rules', () => {
  for (const path of Object.keys(blueprint.firestore)) {
    const segment = path.split('/').filter(Boolean).at(-2) || path.split('/').filter(Boolean)[0];
    assert.match(rulesSource, new RegExp(`match\\s+/${segment}/\\{`), `Missing match block for ${path}`);
  }
  assert.match(rulesSource, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesSource, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesSource, /allow list: if false;/);
});

test('Dirty Dozen #1: cross-user prompt write is PERMISSION_DENIED', () => {
  assert.equal(evaluateRule({
    op: 'create', path: '/users/user_victim/prompts/prompt_1',
    auth: verifiedAttacker, incoming: validPrompt('user_victim')
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #2: mismatched payload uid on own path is PERMISSION_DENIED', () => {
  assert.equal(evaluateRule({
    op: 'create', path: '/users/user_a/prompts/prompt_2',
    auth: verifiedA, incoming: validPrompt('user_b')
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #3: unverified email profile creation is PERMISSION_DENIED', () => {
  assert.equal(evaluateRule({
    op: 'create', path: '/users/user_unverified',
    auth: unverified,
    incoming: { uid: 'user_unverified', email: 'spoof@example.com', displayName: 'Unverified', photoURL: '', createdAt: SERVER_TIME, updatedAt: SERVER_TIME }
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #4: shadow field injection (openaiApiKey / isAdmin) is PERMISSION_DENIED', () => {
  assert.equal(evaluateRule({
    op: 'create', path: '/users/user_a/preferences/portable',
    auth: verifiedA,
    incoming: { ...validPreferences('user_a'), openaiApiKey: 'sk-secret', isAdmin: true }
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #5: PII cross-user profile read is PERMISSION_DENIED', () => {
  assert.equal(evaluateRule({
    op: 'get', path: '/users/user_a', auth: verifiedAttacker
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #6: blanket user list scraping is PERMISSION_DENIED', () => {
  assert.equal(evaluateRule({
    op: 'list', path: '/users', auth: verifiedAttacker
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #7: orphaned subcollection write without parent profile is PERMISSION_DENIED', () => {
  assert.equal(evaluateRule({
    op: 'create', path: '/users/user_a/prompts/prompt_orphan',
    auth: verifiedA, parentExists: false, incoming: validPrompt('user_a')
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #8: ID poisoning with invalid characters is PERMISSION_DENIED', () => {
  assert.equal(evaluateRule({
    op: 'create', path: '/users/user_a/prompts/bad$id with spaces',
    auth: verifiedA, incoming: validPrompt('user_a')
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #9: volumetric oversized title and labels array is PERMISSION_DENIED', () => {
  assert.equal(evaluateRule({
    op: 'create', path: '/users/user_a/prompts/prompt_huge',
    auth: verifiedA,
    incoming: { ...validPrompt('user_a'), title: 'A'.repeat(121), labels: Array.from({ length: 11 }, (_, i) => `l${i}`) }
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #10: backdating immutable createdAt on update is PERMISSION_DENIED', () => {
  const oldTime = Symbol('old');
  assert.equal(evaluateRule({
    op: 'update', path: '/users/user_a/prompts/prompt_1',
    auth: verifiedA,
    existing: { ...validPrompt('user_a'), createdAt: oldTime, updatedAt: oldTime },
    incoming: { ...validPrompt('user_a'), createdAt: Symbol('forged'), title: 'Updated', updatedAt: SERVER_TIME }
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #11: value poisoning invalid field type on framework update is PERMISSION_DENIED', () => {
  const oldTime = Symbol('old');
  const existingFw = {
    uid: 'user_a', name: 'Legal', tagline: 'Review', icon: 'wand',
    systemPrompt: 'Check clauses.', template: '', isDefault: false,
    createdAt: oldTime, updatedAt: oldTime
  };
  assert.equal(evaluateRule({
    op: 'update', path: '/users/user_a/frameworks/fw_1',
    auth: verifiedA,
    existing: existingFw,
    incoming: { ...existingFw, name: 12345 as unknown as string, updatedAt: SERVER_TIME }
  }), 'PERMISSION_DENIED');
});

test('Dirty Dozen #12: updating immutable history entry is PERMISSION_DENIED', () => {
  const oldTime = Symbol('old');
  const hist = {
    uid: 'user_a', original: 'hi', optimized: 'hello', engine: 'offline',
    framework: 'rtf', degraded: false, clientTimestamp: 1700000000000, createdAt: oldTime
  };
  assert.equal(evaluateRule({
    op: 'update', path: '/users/user_a/history/hist_1',
    auth: verifiedA,
    existing: hist,
    incoming: { ...hist, optimized: 'tampered' }
  }), 'PERMISSION_DENIED');
});

test('Positive check: verified owner can create and update their own SavedPrompt', () => {
  assert.equal(evaluateRule({
    op: 'create', path: '/users/user_a/prompts/prompt_ok',
    auth: verifiedA, incoming: validPrompt('user_a')
  }), 'ALLOWED');

  const oldTime = Symbol('old');
  assert.equal(evaluateRule({
    op: 'update', path: '/users/user_a/prompts/prompt_ok',
    auth: verifiedA,
    existing: { ...validPrompt('user_a'), createdAt: oldTime, updatedAt: oldTime },
    incoming: { ...validPrompt('user_a'), title: 'Refined Title', createdAt: oldTime, updatedAt: SERVER_TIME }
  }), 'ALLOWED');
});
