import type { Locale } from '@ismou-workspace/contracts';
import type { DavService } from '../connections/server-kinds';

const sizeOf = (locale: Locale, bytes: number) => {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;
  const step = bytes < 1 ? 0 : Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 4);
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: units[step],
    unitDisplay: 'short',
    maximumFractionDigits: step > 2 ? 1 : 0,
  }).format(bytes / 1024 ** step);
};

const counted = (locale: Locale, count: number, one: string, many: string) =>
  `${new Intl.NumberFormat(locale).format(count)} ${new Intl.PluralRules(locale).select(count) === 'one' ? one : many}`;

const dayOf = (locale: Locale, date: Date) =>
  new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
  }).format(date);

export const DAV_SETTINGS_MESSAGES = {
  en: {
    title: 'Other servers',
    connectedCount: (count: number) => counted('en', count, 'connected', 'connected'),
    notConnected: 'Not connected',
    anotherServer: 'Another server',
    refused: 'Password refused',
    notResponding: 'Not responding',
    readOnly: 'Read-only access',
    list: 'Connected',
    empty: 'No server connected',
    emptyText: 'Add one to see its contacts, calendars and files with yours.',
    services: { contacts: 'contacts', calendar: 'calendars', files: 'files' } as Record<
      DavService,
      string
    >,
    toggles: { contacts: 'Contacts', calendar: 'Calendars', files: 'Files' } as Record<
      DavService,
      string
    >,
    counts: {
      contacts: (count: number) => counted('en', count, 'contact', 'contacts'),
      calendar: (count: number) => counted('en', count, 'calendar', 'calendars'),
      files: (bytes: number) => sizeOf('en', bytes),
    },
    address: 'Server address',
    username: 'User name',
    password: 'App password',
    plainPassword: 'Password',
    passwordHelp: (server: string) => `Create one in your ${server} security settings.`,
    writableField: 'Let Ismou make changes',
    writableHint: 'When off, everything is read-only',
    connect: 'Connect',
    connected: (server: string) => `${server} connected in every app`,
    errors: {
      password: 'The server refused this user name or password.',
      nothing: 'No contacts, calendars or files were found at this address.',
      silent: 'This server isn’t answering.',
      private: 'This address is on a private network. Ask an administrator to allow it.',
      tooMany: 'An account connects ten servers at most.',
      already: 'This account is already connected.',
      enterPassword: 'Enter the app password.',
    },
    refusedTitle: (server: string) => `${server} refused the password`,
    refusedText: 'Enter a new app password to see it again.',
    changePassword: 'Change the password',
    downTitle: (server: string) => `${server} isn’t responding`,
    downText: 'What it holds is hidden until it’s back. Nothing is lost.',
    retry: 'Try again',
    show: 'What to show',
    gone: (server: string) => `${server} no longer offers it.`,
    permissions: 'Permissions',
    makeChanges: 'Make changes',
    makeChangesHint: 'Turn off to only view',
    readOnlyTitle: 'Read-only access',
    readOnlyText: 'You can view everything, not change it',
    allow: 'Allow editing',
    allowTitle: (server: string) => `Let Ismou edit ${server}?`,
    allowText: (server: string) =>
      `You’ll be able to change what’s in ${server} from Ismou, not only view it. Your changes are saved there.`,
    nowWritable: 'You can now make changes',
    account: 'Account',
    since: (date: Date) => `Connected since ${dayOf('en', date)}`,
    rename: 'Rename',
    nameField: 'Name shown in your apps',
    save: 'Save',
    renamed: 'Renamed',
    passwordSaved: 'Password changed',
    remove: 'Remove',
    removeTitle: (server: string) => `Remove ${server}?`,
    removeText: (server: string) =>
      `Nothing is deleted from ${server}. What it holds will no longer appear here.`,
    removed: (server: string) => `${server} removed. Nothing was deleted from it`,
    plainFiles: 'This server can’t list recent files or search. You can still open its folders.',
    networkTitle: 'Servers on your network',
    networkNote:
      'Ismou only reaches servers on the Internet. Add the names of those on your own network that people may connect.',
    hosts: 'Server names',
    badHost: 'Use a server name such as nas.local, without https or a path.',
    allowedCount: (count: number) => `${count} allowed on your network`,
    internetOnly: 'Internet only',
  },
  fr: {
    title: 'Autres serveurs',
    connectedCount: (count: number) => counted('fr', count, 'relié', 'reliés'),
    notConnected: 'Aucun relié',
    anotherServer: 'Un autre serveur',
    refused: 'Mot de passe refusé',
    notResponding: 'Ne répond pas',
    readOnly: 'Lecture seule',
    list: 'Reliés',
    empty: 'Aucun serveur relié',
    emptyText: 'Ajoutez-en un pour voir ses contacts, agendas et fichiers avec les vôtres.',
    services: { contacts: 'contacts', calendar: 'agendas', files: 'fichiers' } as Record<
      DavService,
      string
    >,
    toggles: { contacts: 'Contacts', calendar: 'Agendas', files: 'Fichiers' } as Record<
      DavService,
      string
    >,
    counts: {
      contacts: (count: number) => counted('fr', count, 'contact', 'contacts'),
      calendar: (count: number) => counted('fr', count, 'agenda', 'agendas'),
      files: (bytes: number) => sizeOf('fr', bytes),
    },
    address: 'Adresse du serveur',
    username: 'Nom d’utilisateur',
    password: 'Mot de passe d’application',
    plainPassword: 'Mot de passe',
    passwordHelp: (server: string) => `Créez-en un dans les réglages de sécurité de ${server}.`,
    writableField: 'Autoriser Ismou à modifier',
    writableHint: 'Sinon, tout est en lecture seule',
    connect: 'Relier',
    connected: (server: string) => `${server} est relié dans toutes les applications`,
    errors: {
      password: 'Le serveur a refusé ce nom ou ce mot de passe.',
      nothing: 'Aucun contact, agenda ni fichier à cette adresse.',
      silent: 'Ce serveur ne répond pas.',
      private:
        'Cette adresse est sur un réseau privé. Demandez à un administrateur de l’autoriser.',
      tooMany: 'Un compte relie dix serveurs au plus.',
      already: 'Ce compte est déjà relié.',
      enterPassword: 'Saisissez le mot de passe d’application.',
    },
    refusedTitle: (server: string) => `${server} a refusé le mot de passe`,
    refusedText: 'Saisissez-en un nouveau pour le retrouver.',
    changePassword: 'Changer le mot de passe',
    downTitle: (server: string) => `${server} ne répond pas`,
    downText: 'Son contenu est masqué jusqu’à son retour. Rien n’est perdu.',
    retry: 'Réessayer',
    show: 'Ce qui s’affiche',
    gone: (server: string) => `${server} ne le propose plus.`,
    permissions: 'Autorisations',
    makeChanges: 'Modifier',
    makeChangesHint: 'Désactivez pour seulement consulter',
    readOnlyTitle: 'Lecture seule',
    readOnlyText: 'Vous voyez tout, sans rien modifier',
    allow: 'Autoriser les modifications',
    allowTitle: (server: string) => `Laisser Ismou modifier ${server} ?`,
    allowText: (server: string) =>
      `Vous pourrez modifier ce qui est dans ${server} depuis Ismou. Vos modifications y sont enregistrées.`,
    nowWritable: 'Vous pouvez maintenant modifier',
    account: 'Compte',
    since: (date: Date) => `Relié depuis le ${dayOf('fr', date)}`,
    rename: 'Renommer',
    nameField: 'Nom affiché dans vos applications',
    save: 'Enregistrer',
    renamed: 'Renommé',
    passwordSaved: 'Mot de passe changé',
    remove: 'Retirer',
    removeTitle: (server: string) => `Retirer ${server} ?`,
    removeText: (server: string) =>
      `Rien n’est supprimé de ${server}. Son contenu n’apparaîtra plus ici.`,
    removed: (server: string) => `${server} retiré. Rien n’y a été supprimé`,
    plainFiles:
      'Ce serveur ne sait ni lister les fichiers récents ni chercher. Vous pouvez toujours ouvrir ses dossiers.',
    networkTitle: 'Serveurs de votre réseau',
    networkNote:
      'Ismou ne joint que les serveurs d’Internet. Ajoutez les noms de ceux de votre réseau que l’on peut relier.',
    hosts: 'Noms des serveurs',
    badHost: 'Un nom de serveur comme nas.local, sans https ni chemin.',
    allowedCount: (count: number) => `${count} autorisés sur votre réseau`,
    internetOnly: 'Internet seulement',
  },
} satisfies Record<Locale, unknown>;

export type DavSettingsWords = (typeof DAV_SETTINGS_MESSAGES)['en'];
