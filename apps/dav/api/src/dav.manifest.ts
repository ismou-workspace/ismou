import { calendarType, eventType } from '@ismou-workspace/calendar-contracts';
import { contactType } from '@ismou-workspace/contacts-contracts';
import { APP_PROTOCOL_PATHS, type AppManifestDeclaration } from '@ismou-workspace/contracts';
import { driveItemType } from '@ismou-workspace/drive-contracts';
import {
  MAIL_INVITATION_ACTIONS,
  MAIL_INVITATION_KINDS,
  MAIL_INVITATION_TYPE_ID,
  mailInvitationType,
} from '@ismou-workspace/mail-contracts';
import { serverIconPath } from './modules/connections/server-kinds';

/** How the apps show the bridge, where it provides them. */
const presentation = { name: 'Other servers', icon: serverIconPath('other') };

const { look, accept, tentative, decline } = MAIL_INVITATION_ACTIONS;

export const davManifest: AppManifestDeclaration = {
  id: 'dav',
  name: 'Other servers',
  description:
    'Contacts, calendars and files of Nextcloud, iCloud and other servers, shown with yours.',
  // A source, set up in Settings: it has no page to open.
  listed: false,
  settings: { scopes: ['account', 'administration'], place: 'sources' },
  // Signing in needs the account; the rest is what the bridge provides. It never shares.
  permissions: [
    'account:read',
    'contacts.contact:read',
    'contacts.contact:write',
    'calendar.calendar:read',
    'calendar.calendar:write',
    'calendar.event:read',
    'calendar.event:write',
    'drive.item:read',
    'drive.item:write',
    // An invitation received by email is answered on its server.
    'mail.invitation:read',
    'mail.invitation:respond',
  ],
  types: [contactType, calendarType, eventType, driveItemType, mailInvitationType],
  kinds: {
    [MAIL_INVITATION_TYPE_ID]: MAIL_INVITATION_KINDS.map((kind) => ({
      kind,
      icon: APP_PROTOCOL_PATHS.icon,
    })),
  },
  handles: {
    [MAIL_INVITATION_TYPE_ID]: Object.fromEntries(
      [look, accept, tentative, decline].map((action) => [action, [...MAIL_INVITATION_KINDS]]),
    ),
  },
  providers: {
    'contacts.contact': presentation,
    'calendar.calendar': presentation,
    'calendar.event': presentation,
    'drive.item': presentation,
  },
};
