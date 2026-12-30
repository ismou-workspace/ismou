import type { SettingsDefinition } from '@ismou-workspace/app-server';
import type {
  Locale,
  SettingsAction,
  SettingsBlock,
  SettingsField,
  SettingsListItem,
  SettingsOverview,
  SettingsPage,
  SettingsValues,
} from '@ismou-workspace/contracts';
import { FieldError } from '@ismou-workspace/server-kit';
import { HTTPException } from 'hono/http-exception';
import type { DavConnection } from '../connections/dav-connection.repository';
import {
  type DavConnectionService,
  homeOf,
  MAX_CONNECTIONS,
  servicesOf,
} from '../connections/dav-connection.service';
import { cleanAddress, DiscoveryError } from '../connections/dav-discovery.service';
import { isDavFailure } from '../connections/dav-errors';
import {
  DAV_SERVICES,
  type DavService,
  SERVER_KIND_NAMES,
  SERVER_KINDS,
  type ServerKind,
  serverIconPath,
} from '../connections/server-kinds';
import { DAV_SETTINGS_MESSAGES, type DavSettingsWords } from './dav-settings.messages';

/** A count is asked for no longer than this: the page doesn't wait on a slow one. */
const COUNT_TIMEOUT_MS = 2_000;

export interface DavAccountSettingsOptions {
  connectionService: DavConnectionService;
  /** How much each service holds: contacts, calendars, the bytes of files. */
  count: Record<DavService, (connection: DavConnection) => Promise<number | undefined>>;
}

const textOf = (input: SettingsValues, id: string) => {
  const value = input[id];
  return typeof value === 'string' ? value.trim() : '';
};

const kindName = (kind: ServerKind, words: DavSettingsWords) =>
  kind === 'other' ? words.anotherServer : SERVER_KIND_NAMES[kind];

export function createDavAccountSettings({
  connectionService,
  count,
}: DavAccountSettingsOptions): SettingsDefinition {
  const problemOf = (connection: DavConnection, words: DavSettingsWords) => {
    if (connectionService.isRefused(connection)) {
      return { tone: 'danger' as const, label: words.refused };
    }
    return connectionService.isNotResponding(connection.id)
      ? { tone: 'warning' as const, label: words.notResponding }
      : undefined;
  };

  /** The form that connects a server of one kind. */
  function connectAction(kind: ServerKind, words: DavSettingsWords): SettingsAction {
    const text = (id: string, label: string): SettingsField => ({
      kind: 'text',
      id,
      label,
      value: '',
      required: true,
    });
    return {
      id: `connect-${kind}`,
      label: kindName(kind, words),
      form: {
        title: kindName(kind, words),
        blocks: [
          {
            block: 'section',
            fields: [
              ...(kind === 'icloud' ? [] : [text('address', words.address)]),
              text('username', words.username),
              {
                kind: 'secret',
                id: 'password',
                label: kind === 'other' ? words.plainPassword : words.password,
                set: false,
                required: true,
                ...(kind !== 'other' && { hint: words.passwordHelp(SERVER_KIND_NAMES[kind]) }),
              },
              {
                kind: 'toggle',
                id: 'writable',
                label: words.writableField,
                hint: words.writableHint,
                value: true,
              },
            ],
          },
        ],
        submit: words.connect,
      },
    };
  }

  function main(accountId: string, locale: Locale): SettingsPage {
    const words = DAV_SETTINGS_MESSAGES[locale];
    const items: SettingsListItem[] = connectionService.list(accountId).map((connection) => {
      const status =
        problemOf(connection, words) ??
        (connection.writable ? undefined : { tone: 'neutral' as const, label: words.readOnly });
      return {
        id: connection.id,
        title: connection.name,
        description: [connection.username, ...servicesOf(connection).map((s) => words.services[s])]
          .join(', ')
          .slice(0, 200),
        media: { image: serverIconPath(connection.kind) },
        to: { page: 'connection', of: connection.id },
        ...(status && { status }),
      };
    });
    return {
      title: words.title,
      blocks: [
        {
          block: 'list',
          id: 'connections',
          title: words.list,
          items,
          empty: { title: words.empty, text: words.emptyText },
          ...(items.length < MAX_CONNECTIONS && {
            actions: SERVER_KINDS.map((kind) => connectAction(kind, words)),
          }),
        },
      ],
    };
  }

  /** How much of each service, those that don't answer in time left out; `null`: it's gone. */
  async function counts(connection: DavConnection) {
    const found = await Promise.all(
      DAV_SERVICES.filter((service) => homeOf(connection, service) !== null).map(
        async (service) => {
          let timer: NodeJS.Timeout | undefined;
          const value = await Promise.race([
            count[service](connection).catch((error: unknown) =>
              isDavFailure(error, 404) ? null : undefined,
            ),
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), COUNT_TIMEOUT_MS);
            }),
          ]);
          clearTimeout(timer);
          return [service, value] as const;
        },
      ),
    );
    return new Map(found);
  }

  function setPasswordAction(words: DavSettingsWords, kind: ServerKind): SettingsAction {
    return {
      id: 'set-password',
      label: words.changePassword,
      form: {
        blocks: [
          {
            block: 'section',
            fields: [
              {
                kind: 'secret',
                id: 'password',
                label: kind === 'other' ? words.plainPassword : words.password,
                set: false,
                required: true,
                ...(kind !== 'other' && { hint: words.passwordHelp(SERVER_KIND_NAMES[kind]) }),
              },
            ],
          },
        ],
        submit: words.save,
      },
    };
  }

  async function connectionPage(
    accountId: string,
    of: string | undefined,
    locale: Locale,
  ): Promise<SettingsPage> {
    const words = DAV_SETTINGS_MESSAGES[locale];
    // The id comes from an address: checked to be this account's, each time.
    const connection = connectionService.get(accountId, of ?? '');
    const { name, writable, kind, username, connectedAt, disabledServices } = connection;
    const held = connectionService.isRefused(connection)
      ? new Map<DavService, number | null | undefined>()
      : await counts(connection);
    const refused = connectionService.isRefused(connection);
    const down = !refused && connectionService.isNotResponding(connection.id);
    const host = new URL(connection.principalUrl ?? connection.filesUrl ?? '').host;
    const toggles: SettingsField[] = DAV_SERVICES.filter(
      (service) => homeOf(connection, service) !== null,
    ).map((service) => {
      const value = held.get(service);
      return {
        kind: 'toggle',
        id: service,
        label: words.toggles[service],
        value: !disabledServices.includes(service),
        ...(typeof value === 'number' && { hint: words.counts[service](value) }),
        ...(value === null && { disabled: words.gone(name) }),
      };
    });
    const notices: SettingsBlock[] = [
      ...(refused
        ? [
            {
              block: 'notice' as const,
              tone: 'danger' as const,
              title: words.refusedTitle(name),
              text: words.refusedText,
              action: setPasswordAction(words, kind),
            },
          ]
        : []),
      ...(down
        ? [
            {
              block: 'notice' as const,
              tone: 'danger' as const,
              title: words.downTitle(name),
              text: words.downText,
              action: { id: 'retry', label: words.retry },
            },
          ]
        : []),
    ];
    return {
      title: name,
      ...(down && { refreshAfter: 30 }),
      blocks: [
        ...notices,
        { block: 'section', title: words.show, fields: toggles },
        ...(kind === 'other' && connection.filesUrl
          ? [{ block: 'text' as const, text: words.plainFiles, format: 'plain' as const }]
          : []),
        {
          block: 'section',
          title: words.permissions,
          fields: writable
            ? [
                {
                  kind: 'toggle',
                  id: 'writable',
                  label: words.makeChanges,
                  hint: words.makeChangesHint,
                  value: true,
                },
              ]
            : [
                {
                  kind: 'info',
                  id: 'read-only',
                  label: words.readOnlyTitle,
                  value: words.readOnlyText,
                },
              ],
          ...(!writable && {
            actions: [
              {
                id: 'allow-changes',
                label: words.allow,
                confirm: {
                  title: words.allowTitle(name),
                  text: words.allowText(name),
                  label: words.allow,
                },
              },
            ],
          }),
        },
        {
          block: 'section',
          title: words.account,
          fields: [
            { kind: 'info', id: 'account', label: username, value: host },
            { kind: 'info', id: 'since', label: words.since(connectedAt), value: '' },
          ],
          actions: [
            {
              id: 'rename',
              label: words.rename,
              form: {
                blocks: [
                  {
                    block: 'section',
                    fields: [
                      {
                        kind: 'text',
                        id: 'name',
                        label: words.nameField,
                        value: name,
                        required: true,
                        maxLength: 60,
                      },
                    ],
                  },
                ],
                submit: words.save,
              },
            },
            setPasswordAction(words, kind),
            {
              id: 'remove',
              label: words.remove,
              tone: 'danger',
              confirm: {
                title: words.removeTitle(name),
                text: words.removeText(name),
                label: words.remove,
              },
            },
          ],
        },
      ],
    };
  }

  function overview(accountId: string, locale: Locale): SettingsOverview {
    const words = DAV_SETTINGS_MESSAGES[locale];
    const all = connectionService.list(accountId);
    const problems = all.flatMap((connection) => problemOf(connection, words) ?? []);
    const attention = problems.find(({ tone }) => tone === 'danger') ?? problems.find(() => true);
    return {
      summary: all.length > 0 ? words.connectedCount(all.length) : words.notConnected,
      ...(attention && { attention }),
      entries: [
        ...all.map(({ id, name }) => ({
          label: name,
          page: 'connection',
          of: id,
          keywords: ['source'],
        })),
        ...SERVER_KINDS.map((kind) => ({
          label: kindName(kind, words),
          page: 'main',
          keywords: ['source-add'],
        })),
      ],
    };
  }

  /** Signs in, saying on the right field why it couldn't. */
  async function connect(
    kind: ServerKind,
    accountId: string,
    locale: Locale,
    input: SettingsValues,
  ) {
    const words = DAV_SETTINGS_MESSAGES[locale];
    const address = textOf(input, 'address');
    const where = kind === 'icloud' ? 'username' : 'address';
    if (kind !== 'icloud' && !cleanAddress(address)) {
      throw new FieldError({ address: words.errors.silent });
    }
    try {
      return await connectionService.connect(accountId, {
        kind,
        address,
        username: textOf(input, 'username'),
        password: textOf(input, 'password'),
        writable: input.writable !== false,
      });
    } catch (error) {
      if (error instanceof DiscoveryError) {
        const field = error.reason === 'password' ? 'password' : where;
        throw new FieldError({ [field]: words.errors[error.reason] });
      }
      if (error instanceof HTTPException && error.status === 409) {
        const full = connectionService.list(accountId).length >= MAX_CONNECTIONS;
        throw new HTTPException(409, {
          message: full ? words.errors.tooMany : words.errors.already,
        });
      }
      throw error;
    }
  }

  return {
    overview: ({ accountId, locale }) => overview(accountId, locale),

    pages: {
      main: { page: ({ accountId, locale }) => main(accountId, locale) },
      connection: {
        page: ({ accountId, of, locale }) => connectionPage(accountId, of, locale),
        fields: {
          ...Object.fromEntries(
            DAV_SERVICES.map((service) => [
              service,
              ({ accountId, of, value }) =>
                connectionService.setServiceEnabled(accountId, of ?? '', service, value === true),
            ]),
          ),
          writable: ({ accountId, of, value }) =>
            connectionService.setWritable(accountId, of ?? '', value === true),
        },
      },
    },

    actions: {
      ...Object.fromEntries(
        SERVER_KINDS.map((kind) => [
          `connect-${kind}`,
          async ({ accountId, locale, input }) => {
            const connection = await connect(kind, accountId, locale, input);
            return {
              goTo: { page: 'connection', of: connection.id },
              message: DAV_SETTINGS_MESSAGES[locale].connected(connection.name),
            };
          },
        ]),
      ),

      'allow-changes'({ accountId, of, locale }) {
        connectionService.setWritable(accountId, of ?? '', true);
        return { message: DAV_SETTINGS_MESSAGES[locale].nowWritable };
      },

      async retry({ accountId, of }) {
        const connection = connectionService.get(accountId, of ?? '');
        // Asking tells whether it is back.
        await connectionService
          .client(connection)
          .request(connection.principalUrl ?? connection.filesUrl ?? '', {
            method: 'PROPFIND',
            headers: { depth: '0' },
          })
          .catch(() => undefined);
        return {};
      },

      rename({ accountId, of, input, locale }) {
        connectionService.rename(accountId, of ?? '', textOf(input, 'name'));
        return { message: DAV_SETTINGS_MESSAGES[locale].renamed };
      },

      async 'set-password'({ accountId, of, input, locale }) {
        const words = DAV_SETTINGS_MESSAGES[locale];
        try {
          await connectionService.setPassword(accountId, of ?? '', textOf(input, 'password'));
        } catch (error) {
          if (isDavFailure(error, 401)) {
            throw new FieldError({ password: words.errors.password });
          }
          if (isDavFailure(error)) throw new FieldError({ password: words.errors.silent });
          throw error;
        }
        return { message: words.passwordSaved };
      },

      remove({ accountId, of, locale }) {
        const { name } = connectionService.get(accountId, of ?? '');
        connectionService.remove(accountId, of ?? '');
        return {
          message: DAV_SETTINGS_MESSAGES[locale].removed(name),
          goTo: { page: 'main' },
        };
      },
    },
  };
}
