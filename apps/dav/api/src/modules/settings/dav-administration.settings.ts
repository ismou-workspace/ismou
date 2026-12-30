import type { SettingsDefinition } from '@ismou-workspace/app-server';
import { FieldError } from '@ismou-workspace/server-kit';
import type { DavConnectionRepository } from '../connections/dav-connection.repository';
import { DAV_SETTINGS_MESSAGES } from './dav-settings.messages';

const MAX_HOSTS = 20;

/** A server name as a URL writes it; `undefined` for anything more than a name. */
function hostOf(value: string): string | undefined {
  const text = value.trim().toLowerCase();
  if (!text || /[\s/\\@?#]/.test(text)) return undefined;
  try {
    const url = new URL(`https://${text}`);
    return url.port === '' && url.pathname === '/' ? url.hostname : undefined;
  } catch {
    return undefined;
  }
}

/** The servers of the administrator's own network people may connect. */
export function createDavAdministrationSettings({
  connections,
}: {
  connections: Pick<DavConnectionRepository, 'allowedHosts' | 'setAllowedHosts'>;
}): SettingsDefinition {
  return {
    overview({ locale }) {
      const words = DAV_SETTINGS_MESSAGES[locale];
      const count = connections.allowedHosts().length;
      return {
        summary: count > 0 ? words.allowedCount(count) : words.internetOnly,
        entries: [{ label: words.networkTitle, page: 'main', field: 'hosts' }],
      };
    },

    pages: {
      main: {
        page({ locale }) {
          const words = DAV_SETTINGS_MESSAGES[locale];
          return {
            title: words.title,
            blocks: [
              {
                block: 'section',
                title: words.networkTitle,
                note: words.networkNote,
                fields: [
                  {
                    kind: 'texts',
                    id: 'hosts',
                    label: words.hosts,
                    format: 'host',
                    max: MAX_HOSTS,
                    value: connections.allowedHosts(),
                  },
                ],
              },
            ],
          };
        },
        fields: {
          hosts({ accountId, locale, value }) {
            const hosts = (value as string[]).map((host) => hostOf(host));
            if (hosts.some((host) => host === undefined) || hosts.length > MAX_HOSTS) {
              throw new FieldError({ hosts: DAV_SETTINGS_MESSAGES[locale].badHost });
            }
            connections.setAllowedHosts(hosts as string[], accountId);
          },
        },
      },
    },
  };
}
