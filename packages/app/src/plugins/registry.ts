import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { i18n } from "@/i18n/i18next";
import type { AudioEngine } from "@/audio";
import { useMemo, useSyncExternalStore } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { assertPluginCompatibility } from "@getpaseo/protocol/plugin-requirements";
import { resolveAppVersion } from "@/utils/app-version";
import { createPluginClientRuntime } from "./client-runtime";
import {
  createMutableServerChannel,
  createServerPaseoApi,
  createServerPluginInvoke,
  type MutableServerChannel,
  type ServerChannel,
} from "./server-channel";
import { createPluginSubscribe } from "./subscriptions";
import { runPluginClientBundle } from "./evaluate";
import { pluginExecutionApprovals } from "./execution-approval";
import type { EmbeddedBuiltinPlugin } from "./builtin-plugin-types";
import type { InstalledPlugin } from "./types";

type CatalogPlugin = Awaited<ReturnType<DaemonClient["getPluginCatalog"]>>[number];
export type PreparedCatalogPlugin = CatalogPlugin;
export type PluginCatalogStatus = "loading" | "ready" | "error";
type PluginInstallSource = "catalog" | "embedded";

export class PluginRegistry {
  private readonly byHost = new Map<string, InstalledPlugin[]>();
  private readonly embeddedByHost = new Map<string, InstalledPlugin[]>();
  private readonly listeners = new Set<() => void>();
  private snapshot: InstalledPlugin[] = [];
  private readonly disposed = new WeakSet<InstalledPlugin>();
  private readonly evaluationErrors = new Map<string, string>();
  private readonly catalogStatuses = new Map<string, PluginCatalogStatus>();
  /** Server-anchored transport per host; outlives DaemonClient disconnects and swaps. */
  private readonly channels = new Map<string, ServerChannel>();
  private readonly directChannels = new Map<string, MutableServerChannel>();

  constructor(
    private readonly dependencies: {
      localeSource: import("@getpaseo/plugin/client/host").PluginLocaleSource;
      version: string | null;
      createRuntime: typeof createPluginClientRuntime;
      /**
       * Checks whether `(serverId, pluginId)` is approved to evaluate client code.
       * Required so no caller can omit the gate; pass `null` only in unit tests that
       * exercise unrelated registry mechanics.
       */
      isExecutionApproved: ((serverId: string, pluginId: string) => boolean) | null;
    },
  ) {}

  isCompatible(entry: Pick<CatalogPlugin, "id" | "requirements">): boolean {
    try {
      assertPluginCompatibility({ ...entry, version: this.dependencies.version, runtime: "app" });
      return true;
    } catch {
      return false;
    }
  }

  private isAllowed(serverId: string, plugin: Pick<PreparedCatalogPlugin, "id">): boolean {
    return (
      this.dependencies.isExecutionApproved === null ||
      this.dependencies.isExecutionApproved(serverId, plugin.id)
    );
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): InstalledPlugin[] => this.snapshot;

  getEvaluationError(serverId: string, pluginId: string): string | undefined {
    return (
      this.evaluationErrors.get(this.errorKey(serverId, "catalog", pluginId)) ??
      this.evaluationErrors.get(this.errorKey(serverId, "embedded", pluginId))
    );
  }

  getCatalogStatus(serverId: string): PluginCatalogStatus {
    return this.catalogStatuses.get(serverId) ?? "loading";
  }

  setCatalogStatus(serverId: string, status: PluginCatalogStatus): void {
    if (this.catalogStatuses.get(serverId) === status) return;
    this.catalogStatuses.set(serverId, status);
    for (const listener of this.listeners) listener();
  }

  private resolveHostChannel(
    serverId: string,
    options: { client?: DaemonClient; channel?: ServerChannel },
  ): ServerChannel {
    if (options.channel) {
      const existingDirect = this.directChannels.get(serverId);
      if (existingDirect) {
        existingDirect.dispose();
        this.directChannels.delete(serverId);
      }
      this.channels.set(serverId, options.channel);
      return options.channel;
    }
    let direct = this.directChannels.get(serverId);
    if (!direct) {
      direct = createMutableServerChannel(serverId, options.client ?? null);
      this.directChannels.set(serverId, direct);
      this.channels.set(serverId, direct);
    } else if (options.client !== undefined) {
      direct.setClient(options.client);
    }
    return direct;
  }

  installCatalog(
    serverId: string,
    catalog: PreparedCatalogPlugin[],
    options: {
      replacePluginId?: string;
      client?: DaemonClient;
      channel?: ServerChannel;
      audio: Pick<AudioEngine, "play">;
    },
  ): boolean {
    return this.installEntries(serverId, catalog, options, "catalog");
  }

  /** Loads app-packaged client code independently from the host's installable plugin catalog. */
  installEmbeddedPlugins(
    serverId: string,
    plugins: readonly EmbeddedBuiltinPlugin[],
    options: { client?: DaemonClient; channel?: ServerChannel; audio: Pick<AudioEngine, "play"> },
  ): boolean {
    return this.installEntries(serverId, plugins, options, "embedded");
  }

  private installEntries(
    serverId: string,
    entries: readonly PreparedCatalogPlugin[],
    options: {
      replacePluginId?: string;
      client?: DaemonClient;
      channel?: ServerChannel;
      audio: Pick<AudioEngine, "play">;
    },
    source: PluginInstallSource,
  ): boolean {
    const store = source === "embedded" ? this.embeddedByHost : this.byHost;
    const channel = this.resolveHostChannel(serverId, options);
    const previousTarget = store.get(serverId) ?? [];
    if (
      entries.length === 0 &&
      previousTarget.length === 0 &&
      !this.hasSourceErrors(serverId, source)
    ) {
      return false;
    }
    const previousErrors = this.hostEvaluationErrors(serverId);
    const previousTimelineBundles = this.hostTimelineBundles(serverId);
    const preserved = this.preserveEntries({
      serverId,
      entries,
      previous: previousTarget,
      options,
      source,
    });
    const removed = previousTarget.filter((plugin) => !preserved.includes(plugin));
    if (removed.length > 0) {
      store.set(serverId, preserved);
      for (const plugin of removed) this.dispose(plugin);
    }
    const installed = entries.flatMap((entry) =>
      this.installPlugin({
        serverId,
        entry,
        preserved,
        channel,
        audio: options.audio,
        source,
      }),
    );
    const configuredIds = new Set(entries.map((entry) => entry.id));
    this.clearSourceErrors(serverId, source, configuredIds);
    store.set(serverId, installed);
    const unchanged =
      installed.length === previousTarget.length &&
      installed.every((plugin, index) => plugin === previousTarget[index]) &&
      this.hostEvaluationErrors(serverId) === previousErrors;
    if (!unchanged) this.publish();
    const installedTimelineBundles = this.hostTimelineBundles(serverId);
    return (
      previousTimelineBundles.length !== installedTimelineBundles.length ||
      previousTimelineBundles.some((bundle, index) => bundle !== installedTimelineBundles[index])
    );
  }

  private hasSourceErrors(serverId: string, source: PluginInstallSource): boolean {
    const prefix = `${serverId}/${source}/`;
    return [...this.evaluationErrors.keys()].some((key) => key.startsWith(prefix));
  }

  private clearSourceErrors(
    serverId: string,
    source: PluginInstallSource,
    retainedIds?: ReadonlySet<string>,
  ): void {
    const prefix = `${serverId}/${source}/`;
    for (const key of this.evaluationErrors.keys()) {
      const pluginId = key.slice(prefix.length);
      if (key.startsWith(prefix) && (!retainedIds || !retainedIds.has(pluginId))) {
        this.evaluationErrors.delete(key);
      }
    }
  }

  private preserveEntries({
    serverId,
    entries,
    previous,
    options,
    source,
  }: {
    serverId: string;
    entries: readonly PreparedCatalogPlugin[];
    previous: InstalledPlugin[];
    options: { replacePluginId?: string };
    source: PluginInstallSource;
  }): InstalledPlugin[] {
    return entries.flatMap((entry) => {
      if (source === "catalog" && !this.isAllowed(serverId, entry)) return [];
      const existing = previous.find(
        (plugin) =>
          plugin.id !== options.replacePluginId &&
          plugin.id === entry.id &&
          plugin.clientBundle === entry.clientBundle &&
          plugin.requirements?.paseo === entry.requirements?.paseo &&
          plugin.requirements?.app === entry.requirements?.app,
      );
      return existing ? [existing] : [];
    });
  }

  private errorKey(serverId: string, source: PluginInstallSource, pluginId: string): string {
    return `${serverId}/${source}/${pluginId}`;
  }

  private hostTimelineBundles(serverId: string): string[] {
    return [...(this.embeddedByHost.get(serverId) ?? []), ...(this.byHost.get(serverId) ?? [])]
      .filter((plugin) => plugin.timelineTransformers.length > 0)
      .map((plugin) => `${plugin.id}\0${plugin.clientBundle}`);
  }

  /** Disposes any active installations for `serverId` that are no longer approved (e.g. blocked offline). */
  pruneDisallowed(serverId: string): void {
    const previous = this.byHost.get(serverId);
    if (!previous || previous.length === 0) return;
    const kept = previous.filter((plugin) => this.isAllowed(serverId, plugin));
    const removed = previous.filter((plugin) => !this.isAllowed(serverId, plugin));
    if (removed.length === 0) return;
    for (const plugin of removed) {
      this.evaluationErrors.delete(this.errorKey(serverId, "catalog", plugin.id));
    }
    this.byHost.set(serverId, kept);
    this.publish();
    for (const plugin of removed) this.dispose(plugin);
  }

  removeHost(serverId: string): void {
    const hadCatalog = this.catalogStatuses.delete(serverId);
    const installed = [
      ...(this.byHost.get(serverId) ?? []),
      ...(this.embeddedByHost.get(serverId) ?? []),
    ];
    this.directChannels.get(serverId)?.dispose();
    this.directChannels.delete(serverId);
    const hadChannel = this.channels.delete(serverId);
    let hadErrors = false;
    for (const key of this.evaluationErrors.keys()) {
      if (key.startsWith(`${serverId}/`)) {
        this.evaluationErrors.delete(key);
        hadErrors = true;
      }
    }
    this.byHost.delete(serverId);
    this.embeddedByHost.delete(serverId);
    for (const plugin of installed) this.dispose(plugin);
    if (installed.length > 0 || hadCatalog || hadChannel || hadErrors) {
      this.publish();
    }
  }

  // Keep the closures for one installation out of the scope that holds the previous catalog.
  private installPlugin({
    serverId,
    entry,
    preserved,
    channel,
    audio,
    source,
  }: {
    serverId: string;
    entry: PreparedCatalogPlugin;
    preserved: InstalledPlugin[];
    channel: ServerChannel;
    audio: Pick<AudioEngine, "play">;
    source: PluginInstallSource;
  }): InstalledPlugin[] {
    const key = this.errorKey(serverId, source, entry.id);
    let installation: InstalledPlugin | undefined;
    try {
      if (!entry.clientBundle) return [];
      assertPluginCompatibility({ ...entry, version: this.dependencies.version, runtime: "app" });
      if (source === "catalog" && !this.isAllowed(serverId, entry)) {
        this.evaluationErrors.delete(key);
        return [];
      }
      const existing = preserved.find(
        (plugin) => plugin.id === entry.id && plugin.clientBundle === entry.clientBundle,
      );
      if (existing) {
        this.evaluationErrors.delete(key);
        return [existing];
      }
      const lifetime = new AbortController();
      installation = {
        lifetime,
        locale: this.dependencies.localeSource.getLocale(),
        i18n: new PluginTranslationRuntime(this.dependencies.localeSource),
        paseo: createServerPaseoApi({ channel, signal: lifetime.signal }),
        invoke: createServerPluginInvoke({
          channel,
          pluginId: entry.id,
          lifetime: lifetime.signal,
        }),
        subscribe: createPluginSubscribe({
          channel,
          pluginId: entry.id,
          lifetime: lifetime.signal,
        }),
        id: entry.id,
        ...(source === "embedded" ? { embeddedBuiltin: true as const } : {}),
        serverId,
        clientBundle: entry.clientBundle,
        requirements: entry.requirements,
        queryClient: new QueryClient(),
        cleanup: () => undefined,
        surfaces: [],
        settingsScreens: [],
        sidebarViews: [],
        sidebarItems: { header: [], footer: [] },
        legacySidebarItems: [],
        workspaceRowBadgeItems: [],
        filePanels: [],
        composerItems: [],
        composerPillItems: [],
        newWorkspaceItems: [],
        workspacePanels: [],
        actions: [],
        keybindings: [],
        commandCenterItems: [],
        clientSlashCommands: [],
        attachmentSources: [],
        themes: [],
        chatFooterItems: [],
        timelineTransformers: [],
        timelineRenderers: [],
        notificationOpenHandlers: [],
      };
      const unsubscribeTranslations = installation.i18n.subscribe(() => this.publish());
      installation.lifetime.signal.addEventListener("abort", unsubscribeTranslations, {
        once: true,
      });
      const runtime = this.dependencies.createRuntime(installation, audio);
      const evaluated = runPluginClientBundle(
        { serverId, pluginId: entry.id },
        entry.clientBundle,
        runtime,
        () => this.publish(),
      );
      Object.assign(installation, evaluated);
      const paseo = installation.paseo;
      installation.cleanup = async () => {
        const results = await Promise.allSettled([paseo.dispose(), evaluated.cleanup()]);
        const failures = results.filter((result) => result.status === "rejected");
        if (failures.length)
          throw new AggregateError(
            failures.map((result) => result.reason),
            "Plugin cleanup failed",
          );
      };
      this.evaluationErrors.delete(key);
      return [installation];
    } catch (error) {
      installation?.lifetime.abort();
      installation?.i18n.dispose();
      void installation?.paseo
        .dispose()
        .catch((failure) => console.warn(`[Plugins] API cleanup failed for ${key}`, failure));
      this.evaluationErrors.set(key, error instanceof Error ? error.message : String(error));
      console.warn(`[Plugins] Failed to evaluate ${serverId}/${entry.id}`, error);
      return [];
    }
  }

  private hostEvaluationErrors(serverId: string): string {
    const prefix = `${serverId}/`;
    return JSON.stringify(
      [...this.evaluationErrors].filter(([key]) => key.startsWith(prefix)).sort(),
    );
  }

  private dispose(plugin: InstalledPlugin): void {
    if (this.disposed.has(plugin)) return;
    this.disposed.add(plugin);
    plugin.lifetime.abort();
    plugin.i18n.dispose();
    plugin.queryClient.clear();
    try {
      void Promise.resolve(plugin.cleanup()).catch((error) => {
        console.warn(`[Plugins] Cleanup failed for ${plugin.serverId}/${plugin.id}`, error);
      });
    } catch (error) {
      console.warn(`[Plugins] Cleanup failed for ${plugin.serverId}/${plugin.id}`, error);
    }
  }

  private publish(): void {
    this.snapshot = [...this.embeddedByHost.values(), ...this.byHost.values()]
      .flat()
      // A new presentation snapshot invalidates label selectors without replacing the installation lifetime.
      // eslint-disable-next-line no-map-spread
      .map((plugin) => ({ ...plugin, locale: plugin.i18n.locale }))
      .sort((left, right) =>
        `${left.serverId}/${left.id}`.localeCompare(`${right.serverId}/${right.id}`),
      );
    for (const listener of this.listeners) listener();
  }
}

export const pluginRegistry = new PluginRegistry({
  localeSource: {
    getLocale: () => i18n.resolvedLanguage ?? i18n.language,
    subscribe: (listener) => {
      i18n.on("languageChanged", listener);
      return () => {
        i18n.off("languageChanged", listener);
      };
    },
  },
  version: resolveAppVersion(),
  createRuntime: createPluginClientRuntime,
  isExecutionApproved: (serverId, pluginId) =>
    pluginExecutionApprovals.isApproved(serverId, pluginId),
});

export function useInstalledPlugins(): InstalledPlugin[] {
  return useSyncExternalStore(
    pluginRegistry.subscribe,
    pluginRegistry.getSnapshot,
    pluginRegistry.getSnapshot,
  );
}

export function useInstalledPlugin(serverId: string, pluginId: string): InstalledPlugin | null {
  return (
    useInstalledPlugins().find(
      (plugin) => plugin.serverId === serverId && plugin.id === pluginId,
    ) ?? null
  );
}

export function usePluginCatalogStatus(serverId: string | null | undefined): PluginCatalogStatus {
  return useSyncExternalStore(
    pluginRegistry.subscribe,
    () => (serverId ? pluginRegistry.getCatalogStatus(serverId) : "loading"),
    () => (serverId ? pluginRegistry.getCatalogStatus(serverId) : "loading"),
  );
}

/** Why the app could not run the plugin's client bundle, updated when the host's catalog changes. */
export function usePluginEvaluationError(serverId: string, pluginId: string): string | undefined {
  const read = () => pluginRegistry.getEvaluationError(serverId, pluginId);
  return useSyncExternalStore(pluginRegistry.subscribe, read, read);
}

export function usePluginInstallations(pluginId: string): InstalledPlugin[] {
  const installed = useInstalledPlugins();
  return useMemo(() => installed.filter((plugin) => plugin.id === pluginId), [installed, pluginId]);
}
