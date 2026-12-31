import type { SettingsCall, SettingsDefinition } from '@ismou-workspace/app-server';
import type {
  Locale,
  SettingsBlock,
  SettingsListItem,
  SettingsPage,
  SettingsStatus,
} from '@ismou-workspace/contracts';
import {
  CORE_PAGE_PATHS,
  type EnrolledApp,
  type Installation,
} from '@ismou-workspace/core-contracts';
import type { AppService } from '../../apps/app.service';
import type { MarketplaceService } from '../../marketplace/marketplace.service';
import { appMedia } from './app-words';
import { type Asking, rightsOf } from './settings-kit';

export interface AppsPageOptions {
  appService: Pick<AppService, 'list' | 'reorder'>;
  marketplaceService: Pick<
    MarketplaceService,
    'listInstallations' | 'unreachableHosts' | 'update' | 'busy'
  >;
  coreUrl: string;
}

/** How often the page reads again while apps are updating (see `backup.settings.ts`). */
const REFRESH_SECONDS = 5;

const WORDS = {
  en: {
    title: 'Apps',
    updates: (count: number) => (count === 1 ? '1 update available' : `${count} updates available`),
    updatesText: 'Each app restarts in a few seconds. Nothing updates without your approval.',
    needsNewer: (app: string) => `${app} needs a newer Ismou`,
    needsNewerText: 'Update Ismou first.',
    updateAll: 'Update all',
    updating: 'The apps are updating, each restarts in a few seconds',
    updatingStatus: 'Updating',
    updatingAll: 'Updating…',
    view: 'View',
    unreachable: (hosts: string) => `${hosts} don’t reach this server.`,
    order: 'In app switcher order',
    noApp: 'No app yet',
    version: (version: string) => `Version ${version}`,
    review: 'To review',
    update: 'Update',
    failed: "Didn't start",
  },
  fr: {
    title: 'Apps',
    updates: (count: number) => (count === 1 ? '1 mise à jour' : `${count} mises à jour`),
    updatesText:
      'Chaque app redémarre en quelques secondes. Rien ne se met à jour sans votre accord.',
    needsNewer: (app: string) => `${app} demande un Ismou plus récent`,
    needsNewerText: 'Mettez d’abord Ismou à jour.',
    updateAll: 'Tout mettre à jour',
    updating: 'Les apps se mettent à jour, chacune redémarre en quelques secondes',
    updatingStatus: 'En cours',
    updatingAll: 'Mise à jour…',
    view: 'Voir',
    unreachable: (hosts: string) => `${hosts} ne mènent pas à ce serveur.`,
    order: 'Dans l’ordre du sélecteur',
    noApp: 'Aucune app pour l’instant',
    version: (version: string) => `Version ${version}`,
    review: 'À relire',
    update: 'Mettre à jour',
    failed: 'N’a pas démarré',
  },
} satisfies Record<Locale, unknown>;

/** The apps in the switcher's order. */
export function appsPage(
  { appService, marketplaceService, coreUrl }: AppsPageOptions,
  asking: Asking,
) {
  const { id: myId } = asking.current.account;
  const rights = rightsOf(asking, 'admin:apps:read', 'admin:apps:write');

  /** Whether an installation is mid-deploy: downloaded, started, restarted. */
  const isUpdating = (installation: Installation | undefined) =>
    installation?.state === 'installing' || installation?.state === 'starting';

  function statusOf(
    app: EnrolledApp,
    installation: Installation | undefined,
    locale: Locale,
  ): SettingsStatus | undefined {
    const words = WORDS[locale];
    if (installation?.state === 'failed') return { tone: 'danger', label: words.failed };
    if (isUpdating(installation)) return { tone: 'info', label: words.updatingStatus };
    if (app.pendingUpdate) return { tone: 'warning', label: words.review };
    if (installation?.update) return { tone: 'info', label: words.update };
    return undefined;
  }

  /** An address as people read it: `home.example/apps/mail`. */
  const addressOf = (url: string) => {
    const { host, pathname } = new URL(url);
    return `${host}${pathname === '/' ? '' : pathname.replace(/\/$/, '')}`;
  };

  function appItem(
    app: EnrolledApp,
    installation: Installation | undefined,
    locale: Locale,
  ): SettingsListItem {
    const status = statusOf(app, installation, locale);
    return {
      id: app.id,
      title: app.name,
      description: installation
        ? `${installation.version}, ${addressOf(app.url)}`
        : addressOf(app.url),
      media: appMedia(app, coreUrl),
      ...(status && { status }),
      to: { page: 'app', of: app.id },
    };
  }

  function unenrolledItem(installation: Installation, locale: Locale): SettingsListItem {
    const words = WORDS[locale];
    const status =
      installation.state === 'failed'
        ? { tone: 'danger' as const, label: words.failed }
        : isUpdating(installation)
          ? { tone: 'info' as const, label: words.updatingStatus }
          : undefined;
    return {
      id: installation.appId,
      title: installation.name,
      description: installation.version,
      media: { icon: 'squares-four' },
      ...(status && { status }),
      to: { page: 'app', of: installation.appId },
    };
  }

  async function page({ locale }: SettingsCall): Promise<SettingsPage> {
    rights.requireRead();
    const words = WORDS[locale];
    const installations = new Map(
      (await marketplaceService.listInstallations()).map((each) => [each.appId, each]),
    );
    const apps = appService.list();
    // Installed, but never enrolled (it didn't start): listed all the same, to be managed.
    const unenrolled = [...installations.values()].filter(
      ({ appId }) => !apps.some(({ id }) => id === appId),
    );
    const updates = [...installations.values()].filter(
      ({ update }) => update?.compatibility === 'compatible',
    ).length;
    const updating = [...installations.values()].some(isUpdating) || marketplaceService.busy();
    const unreachable = await marketplaceService.unreachableHosts();
    const notices: SettingsBlock[] = [
      ...(unreachable.length
        ? [
            {
              block: 'notice' as const,
              tone: 'warning' as const,
              title: words.unreachable(
                new Intl.ListFormat(locale, { type: 'conjunction' }).format(unreachable),
              ),
            },
          ]
        : []),
      ...(updates
        ? [
            {
              block: 'notice' as const,
              tone: 'info' as const,
              title: words.updates(updates),
              text: words.updatesText,
              ...(rights.writes && {
                action: {
                  id: 'update-all',
                  label: updating ? words.updatingAll : words.updateAll,
                  ...(updating && { disabled: words.updatingAll }),
                },
              }),
            },
          ]
        : []),
      ...[...installations.values()]
        .filter(({ update }) => update && update.compatibility !== 'compatible')
        .map(({ name }) => ({
          block: 'notice' as const,
          tone: 'warning' as const,
          title: words.needsNewer(name),
          text: words.needsNewerText,
          action: { id: 'view-ismou', label: words.view, to: { path: CORE_PAGE_PATHS.adminIsmou } },
        })),
    ];
    return {
      title: words.title,
      ...(updating && { refreshAfter: REFRESH_SECONDS }),
      blocks: [
        ...notices,
        {
          block: 'list',
          id: 'apps',
          title: words.order,
          items: [
            ...apps.map((app) => appItem(app, installations.get(app.id), locale)),
            ...unenrolled.map((each) => unenrolledItem(each, locale)),
          ],
          empty: { title: words.noApp },
          ...(rights.writes && { reorder: true as const }),
        },
      ],
    };
  }

  return {
    entries(locale: Locale) {
      return [
        { label: WORDS[locale].title, page: 'apps' },
        ...appService.list().map(({ id, name }) => ({ label: name, page: 'app', of: id })),
      ];
    },

    page: {
      page,
      /** The order of the switcher: every enrolled app, once. Apps not enrolled keep their place. */
      orders: {
        apps: ({ items }) => {
          rights.requireWrite();
          const enrolled = new Set(appService.list().map(({ id }) => id));
          appService.reorder(
            items.filter((id) => enrolled.has(id)),
            myId,
          );
        },
      },
    } satisfies SettingsDefinition['pages'][string],

    actions: {
      'update-all': async ({ locale }) => {
        rights.requireWrite();
        const installations = await marketplaceService.listInstallations();
        for (const { appId, update } of installations) {
          if (update?.compatibility === 'compatible') await marketplaceService.update(appId, myId);
        }
        return { message: WORDS[locale].updating };
      },
    } satisfies SettingsDefinition['actions'],
  };
}
