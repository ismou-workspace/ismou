import type { AppManifestDeclaration } from '@ismou-workspace/contracts';

export const passManifest: AppManifestDeclaration = {
  id: 'pass',
  name: 'Pass',
  description:
    'Keep your passwords, codes and passkeys, end-to-end encrypted, and fill them in with its browser extension.',
  // Signing in needs the account (its email fills sign-ups). What Pass keeps is each account's
  // own and encrypted on the device: no entity, nothing for the other apps or the assistant.
  permissions: ['account:read'],
  types: [],
  tint: 'lilac',
  goKey: 'p',
  settings: { scopes: ['account'], place: 'apps' },
  // The browser extension is Pass's own companion on devices: the core enrolls it from this
  // declaration and updates it with the app.
  nativeClients: [
    {
      id: 'ismou-pass-browser',
      name: 'Ismou Pass',
      description:
        'Pass, Ismou\'s password manager, in Chrome and Firefox: fills in your passwords, codes and passkeys, signed in with your Ismou account.',
      permissions: ['account:read'],
      redirectUris: [
        'https://bkkhmjadciohmapinhnpochajdginfim.chromiumapp.org/oauth',
        'https://37a100d55660164522fedf379bac51a1c1d2b642.extensions.allizom.org/oauth',
      ],
    },
  ],
  // No `search`: the server never searches what it cannot read.
  commands: [
    { id: 'new-login', icon: 'plus', path: '/?new=login' },
    { id: 'generate-password', icon: 'dice-five', path: '/generator' },
    { id: 'check-passwords', icon: 'shield-check', path: '/health' },
    { id: 'lock', icon: 'lock-simple', path: '/lock' },
  ],
  messages: {
    en: {
      commands: {
        'new-login': { label: 'New login', keywords: ['add', 'account', 'password'] },
        'generate-password': {
          label: 'Generate a password',
          keywords: ['generator', 'random', 'passphrase'],
        },
        'check-passwords': {
          label: 'Check my passwords',
          keywords: ['health', 'breach', 'weak', 'reused'],
        },
        lock: { label: 'Lock Pass', keywords: ['close', 'vault'] },
      },
    },
    fr: {
      commands: {
        'new-login': { label: 'Nouvel identifiant', keywords: ['ajouter', 'compte'] },
        'generate-password': {
          label: 'Créer un mot de passe',
          keywords: ['générateur', 'aléatoire', 'phrase secrète'],
        },
        'check-passwords': {
          label: 'Vérifier mes mots de passe',
          keywords: ['santé', 'fuite', 'faible', 'réutilisé'],
        },
        lock: { label: 'Verrouiller Pass', keywords: ['fermer', 'coffre'] },
      },
    },
  },
};
