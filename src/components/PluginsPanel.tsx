import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Loader2, RefreshCw, Search, X } from "lucide-react";
import { api, useStore, type Bot, type InstanceInfo } from "@/state/store";
import { cn } from "@/lib/cn";
import { glassPopupFrameStyle } from "@/lib/glass-popup";
import { activeLocale, intlLocale, t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { readCachedAppCards, readCachedInventory, writeCachedAppCards } from "@/lib/connected-apps-cache";
import { connectorStatusMemory, preloadConnectedApps, rememberConnectorStatus } from "@/lib/connected-apps";
import { reserveConnectionPage, reusableConnectionUrl, type PendingAuthorization } from "@/lib/connector-oauth";
import { mcpSignInLink } from "@/lib/mcp-sign-in";
import { pollConnector } from "@/lib/connector-poll";
import { connectorConnect } from "@/lib/product-events";
import { managedConnectorUnavailableReason } from "../../shared/connector-availability";
import { isConnectorToolGrantShape } from "@/lib/connector-grants";
import {
  accountAliasTaken,
  accountToReconnect,
  connectedInventoryCopy,
  connectorActionLabel,
  hasActiveConnection,
  needsReconnect,
  requiresAccountAlias,
  type ConnectorAccount,
  type ConnectorInventoryPhase,
  type ConnectorStatus,
} from "@/lib/connector-status";
import { SidebarPopoverMenu } from "./SidebarPopoverMenu";
import { appCategoryLabel, connectorDescription, inCategory, rankCategories } from "@/lib/app-catalog";
import { McpServersPanel } from "./McpServersPanel";
import { HOSTED_MCP_APPS, mcpServerConnected, ownMcpServer, type HostedApp, type HostedConnections } from "@/lib/hosted-mcp-apps";
import { isRemoteMcpListing, type McpServerListing } from "./mcp-draft";
import { useSuggestedApps } from "@/lib/app-suggestions";
import { matchesCatalogSearch } from "../../shared/app-suggestions";
import { EmailCard } from "./EmailCard";
import { PostizCard } from "./PostizCard";
import { POSTIZ_CATALOG_CARD, POSTIZ_SEARCH } from "@/lib/postiz";
import { X_CARD_SEARCH, XCard } from "./XCard";
import { mergeCompleteConnectorStatus, mergeCurrentConnectorStatus, onlyLatestConnectorResponses } from "@/lib/connector-status-merge";
import { openBotSettings } from "./bot-panel/panel-link";
import { openKeySettings } from "./keys/key-focus";
import { lacksAdminScope } from "@/lib/admin-scope";
import { SavedKeysReset } from "./SavedKeysReset";
import { botAppScope } from "@/lib/bot-app-access";
import { AppGrantPrompt, botsForApps, useAppGrants } from "./AppGrantPrompt";
import { ConfirmDialog } from "./ConfirmDialog";
import { ServiceIcon, type ToolkitCard } from "./ServiceIcon";
import { AppsSection } from "./AppsSection";
import { APP_DETAIL_ACTION, AppDetail, AppGroup, AppList, AppRow } from "./AppRow";
import { Segmented } from "./SettingsPrimitives";
export { ServiceIcon, type ToolkitCard } from "./ServiceIcon";

export { preloadConnectedApps, type ConnectorInventory } from "@/lib/connected-apps";

export function disconnectAccountConfirmation(
  service: string,
  account: { id: string; alias?: string },
) {
  const identity = account.alias ? `“${account.alias}” (${account.id})` : `“${account.id}”`;
  return t("connectors.disconnectConfirm", { identity, service });
}

export function botsWithLimitedServiceTools(bots: Bot[], instances: InstanceInfo[], slug: string): Bot[] {
  return bots.filter((bot) => {
    if (bot.hidden || bot.composio === false) return false;
    if (!instances.find((instance) => instance.instanceId === bot.modelSelection.instanceId)
      ?.capabilities?.composioMcp) return false;
    const record: unknown = bot.connectorTools;
    if (!record || typeof record !== "object" || Array.isArray(record)) return false;
    const grant = (record as Record<string, unknown>)[slug];
    if (grant === undefined) return true;
    return !isConnectorToolGrantShape(grant) || grant.tools !== "*";
  });
}

/** Whether a hosted app's card shows: it matches the search, and the filter is All, or Connected and it isn't known to be
 * disconnected (unknown while its servers load). */
export function hostedShown(app: HostedApp, search: string, filter: AppsFilter, connected: HostedConnections | null): boolean {
  const matches = !search || `${app.label} ${app.keywords} ${t(app.description)}`.toLowerCase().includes(search.toLowerCase().trim());
  return matches && (filter === "all" || (filter === "connected" && connected?.[app.id] !== false));
}

export type ConnectorSetup = "ready" | "needs-setup" | "service-unavailable";

export function connectorSetupNotice(state: {
  configured: boolean;
  stale: boolean;
  setup: ConnectorSetup | undefined;
  remoteClient: boolean;
}): { key: LocaleKey; tone: "info" | "warning" } | null {
  if (state.configured || state.stale) return null;
  if (state.setup === "needs-setup") {
    return { key: state.remoteClient ? "connectors.setupNeededRemote" : "connectors.setupNeeded", tone: "info" };
  }
  return { key: "connectors.notConfigured", tone: "warning" };
}

export interface CatalogPagination {
  items: number;
  totalItems?: number;
  stalled: boolean;
  reason?: string;
}

export type AppsFilter = "all" | "connected" | "mcp";

const listedAsConnected = (status: ConnectorStatus | undefined) =>
  Boolean(status?.connected || status?.accounts?.some((account) => !/^(initializing|initiated)$/i.test(account.status)));

export const APPS_PREVIEW_COUNT = 48;

export function botsUsingService(bots: Bot[], instances: InstanceInfo[], slug: string): Bot[] {
  return botsForApps(bots, instances).filter((bot) => botAppScope(bot, slug) !== null);
}

export function PluginsPanel() {
  const { state, dispatch } = useStore();
  const remoteClient = window.ogb?.remoteClient?.active === true;
  const dialogRef = useRef<HTMLDivElement>(null);
  const surface = state.pluginsSurface;
  const [cards, setCards] = useState<ToolkitCard[] | null>(null);
  const [source, setSource] = useState<"api" | "curated">("curated");
  const [pagination, setPagination] = useState<CatalogPagination | null>(null);
  const [configured, setConfigured] = useState(false);
  const [mode, setMode] = useState<"managed" | "self-hosted" | "unavailable">("unavailable");
  const [setup, setSetup] = useState<ConnectorSetup | undefined>(undefined);
  const [status, setStatus] = useState<Record<string, ConnectorStatus>>(
    () => connectorStatusMemory()?.services ?? readCachedInventory()?.services ?? {},
  );
  const [stale, setStale] = useState(
    connectorStatusMemory()?.authoritative === false,
  );
  const [pendingUrls, setPendingUrls] = useState<Record<string, PendingAuthorization>>({});
  const [aliasSlug, setAliasSlug] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState("");
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [inventoryPhase, setInventoryPhase] = useState<ConnectorInventoryPhase>(
    connectorStatusMemory() === null ? "loading" : "ready",
  );
  const [error, setError] = useState<string | { key: LocaleKey } | null>(null);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<"marketplace" | "connected">(() =>
    readCachedAppCards().length > 0 || Object.values(connectorStatusMemory()?.services ?? readCachedInventory()?.services ?? {}).some(listedAsConnected) ? "connected" : "marketplace");
  const [showAllApps, setShowAllApps] = useState(false);
  const [hostedConnected, setHostedConnected] = useState<HostedConnections | null>(null);
  const [cardsRefresh, setCardsRefresh] = useState(0);
  const [category, setCategory] = useState<string | null>(null);
  // Appended after the older state so tests that seed state by call order keep their indices.
  const [xConnected, setXConnected] = useState<boolean | null>(null);
  const [postizConnected, setPostizConnected] = useState<boolean | null>(null);
  const [emailConnected, setEmailConnected] = useState<boolean | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServerListing[]>([]);
  const [cachedCards] = useState(readCachedAppCards);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [addingServer, setAddingServer] = useState(false);

  const disconnectingRef = useRef<{ slug: string; label: string; account: ConnectorAccount } | null>(null);
  const polls = useRef(new Map<string, () => void>());
  const statusGenerations = useRef(new Map<string, number>());
  const latestStatusRequests = useRef(new Map<string, number>());
  const opening = useRef<ReturnType<typeof reserveConnectionPage> | null>(null);
  const reconnecting = useRef(new Set<string>());
  const tabChosen = useRef(false);

  /** A connection that finished or failed since a request no newer than this one no longer needs its sign-in page. */
  const forgetSettledUrls = (services: Record<string, ConnectorStatus>, requestGenerations: ReadonlyMap<string, number>) => {
    const settled = Object.entries(services).filter(([slug, state]) => (statusGenerations.current.get(slug) ?? 0) === (requestGenerations.get(slug) ?? 0)
      && ((state.connected && !state.pending) || /^(expired|failed)$/i.test(state.status ?? ""))).map(([slug]) => slug);
    if (settled.length) setPendingUrls((current) => settled.some((slug) => current[slug]) ? Object.fromEntries(Object.entries(current).filter(([slug]) => !settled.includes(slug))) : current);
  };
  const refreshStatus = useCallback((slugs: string[]): Promise<Record<string, ConnectorStatus>> => {
    if (!slugs.length) return Promise.resolve({});
    const requestGenerations = new Map(slugs.map((slug) => [slug, statusGenerations.current.get(slug) ?? 0]));
    const requestIds = new Map(slugs.map((slug) => {
      const requestId = (latestStatusRequests.current.get(slug) ?? 0) + 1;
      latestStatusRequests.current.set(slug, requestId);
      return [slug, requestId];
    }));
    return api(`/api/connectors?services=${slugs.join(",")}`)
      .then((r) => {
        const services = onlyLatestConnectorResponses(
          r.services ?? {},
          latestStatusRequests.current,
          requestIds,
        );
        // A one-service poll must not erase other apps' state, and a request older than Connect must not erase the
        // newer INITIATED state.
        setStatus((current) => mergeCurrentConnectorStatus(
          current,
          services,
          statusGenerations.current,
          requestGenerations,
        ));
        forgetSettledUrls(services, requestGenerations);
        return services;
      })
      .catch(() => ({}));
  }, []);

  const refreshConnectedStatus = useCallback((force = false): Promise<Record<string, ConnectorStatus>> => {
    const requestGenerations = new Map(statusGenerations.current);
    setRefreshing(true);
    return preloadConnectedApps(force)
      .then(({ services, authoritative, refused }) => {
        setStale(!authoritative);
        if (refused) setError({ key: "connectors.adminOnly" });
        setStatus((current) => mergeCompleteConnectorStatus(
          current,
          services,
          statusGenerations.current,
          requestGenerations,
          authoritative,
        ));
        forgetSettledUrls(services, requestGenerations);
        return services;
      })
      .finally(() => setRefreshing(false));
  }, []);

  const loadConnectionInventory = useCallback((force = false) => {
    const hadCachedInventory = connectorStatusMemory() !== null;
    if (!hadCachedInventory) setInventoryPhase("loading");
    setError(null);
    return refreshConnectedStatus(force)
      .then((services) => {
        setInventoryPhase("ready");
        return services;
      })
      .catch((cause) => {
        if (!hadCachedInventory) setInventoryPhase("error");
        setError(cause instanceof Error ? cause.message : String(cause));
        return {};
      });
  }, [refreshConnectedStatus]);

  useEffect(() => () => {
    opening.current?.cancel();
    opening.current = null;
    for (const stop of polls.current.values()) stop();
    polls.current.clear();
  }, []);
  const appGrants = useAppGrants({ status, emailConnected, inventoryReady: inventoryPhase === "ready" && !stale });

  useEffect(() => {
    if (inventoryPhase !== "ready") return;
    rememberConnectorStatus(status, !stale);
  }, [inventoryPhase, stale, status]);

  useEffect(() => {
    if (inventoryPhase !== "ready" || tabChosen.current) return;
    tabChosen.current = true;
    if (Object.values(status).some(listedAsConnected)) setTab("connected");
  }, [inventoryPhase, status]);

  useEffect(() => {
    if (cards === null || inventoryPhase !== "ready" || stale) return;
    writeCachedAppCards(cards.filter((card) => listedAsConnected(status[card.slug])));
  }, [cards, inventoryPhase, stale, status]);

  useEffect(() => {
    let alive = true;
    void loadConnectionInventory();
    api("/api/connectors/catalog")
      .then((r) => {
        if (!alive) return;
        setCards(r.cards ?? []);
        setSource(r.source ?? "curated");
        setPagination(r.pagination ?? null);
        setConfigured(Boolean(r.configured));
        setMode(r.mode ?? "unavailable");
        setSetup(r.setup);
      })
      .catch((e) => {
        if (!alive) return;
        setCards((current) => current ?? []);
        setError(lacksAdminScope(e) ? { key: "connectors.adminOnly" } : e.message);
      });
    return () => {
      alive = false;
    };
  }, [loadConnectionInventory]);

  useEffect(() => {
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const focusable = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.getClientRects().length > 0);

    const controls = focusable();
    (controls.find((element) => element.matches("input")) ?? controls[0] ?? dialog)?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (disconnectingRef.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        dispatch({ type: "togglePlugins", open: false });
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const items = focusable();
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = items[0];
      const last = items.at(-1)!;
      if (!items.some((element) => element === document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      returnFocus?.focus();
    };
  }, [dispatch]);

  const { suggestions, picking, pick } = useSuggestedApps(cards !== null && configured && inventoryPhase === "ready", `${cardsRefresh}:${Object.keys(status).filter((slug) => status[slug]?.connected).sort().join()}`);
  const [disconnecting, setDisconnecting] = useState<{ slug: string; label: string; account: ConnectorAccount } | null>(null); disconnectingRef.current = disconnecting;

  const openConnectUrl = async (url: string) => {
    if (opening.current) return;
    const launch = reserveConnectionPage();
    opening.current = launch;
    try {
      if (!await launch.open(url) && opening.current === launch) {
        setError({ key: "connectors.popupBlockedContinue" });
      }
    } finally {
      launch.cancel();
      if (opening.current === launch) opening.current = null;
    }
  };

  const startPolling = (slug: string, before: ConnectorStatus | undefined, firstConnection: boolean) => {
    polls.current.get(slug)?.();
    const stop = pollConnector(before, () => refreshStatus([slug]).then((services) => services[slug]), (result) => {
      if (polls.current.get(slug) === stop) polls.current.delete(slug);
      connectorConnect(slug, result);
      if (result === "connected" && firstConnection) appGrants.appConnected(slug, cards?.find((card) => card.slug === slug)?.label ?? slug);
    });
    polls.current.set(slug, stop);
  };

  const connect = async (slug: string, alias?: string, replacing?: ConnectorAccount) => {
    if (busySlug || opening.current) return;
    const launch = reserveConnectionPage();
    opening.current = launch;
    statusGenerations.current.set(slug, (statusGenerations.current.get(slug) ?? 0) + 1);
    setBusySlug(slug);
    setError(null);
    if (replacing) reconnecting.current.add(slug);
    const firstConnection = !reconnecting.current.has(slug) && !hasActiveConnection(status[slug]);
    try {
      const createdAt = Date.now();
      if (replacing) await api(`/api/connectors/${slug}/accounts/${encodeURIComponent(replacing.id)}`, { method: "DELETE" });
      const request: RequestInit = { method: "POST" };
      if (alias) request.body = JSON.stringify({ alias });
      const result = await api(`/api/connectors/${slug}/authorize`, request);
      if (opening.current !== launch) return;
      const url = mcpSignInLink(typeof result.url === "string" ? result.url : null);
      if (!url) throw new Error(t("connectors.invalidAuthorizationUrl"));
      setPendingUrls((current) => ({ ...current, [slug]: { url, createdAt } }));
      setStatus((current) => ({
        ...current,
        [slug]: {
          ...current[slug],
          connected: current[slug]?.connected ?? false,
          pending: true,
          status: "INITIATED",
        },
      }));
      setAliasSlug(null);
      setAliasDraft("");
      startPolling(slug, status[slug], firstConnection);
      if (!await launch.open(url) && opening.current === launch) {
        setError({ key: "connectors.popupBlockedContinue" });
      }
    } catch (e) {
      if (opening.current !== launch) return;
      const message = e instanceof Error ? e.message : String(e);
      if (requiresAccountAlias(message)) {
        setAliasSlug(slug);
        setAliasDraft("");
        setError({ key: "connectors.aliasNeeded" });
        void refreshStatus([slug]);
      } else {
        setError(accountAliasTaken(message) ? { key: "connectors.aliasTaken" } : message);
      }
    } finally {
      launch.cancel();
      if (opening.current === launch) {
        opening.current = null;
        setBusySlug(null);
      }
    }
  };

  const disconnectAccount = (slug: string, accountId: string) => {
    setBusySlug(slug);
    api(`/api/connectors/${slug}/accounts/${encodeURIComponent(accountId)}`, { method: "DELETE" })
      .then(() => refreshStatus([slug]))
      .catch((e) => setError(e.message))
      .finally(() => setBusySlug(null));
  };

  const fallbackCard = (slug: string): ToolkitCard => ({ slug, label: slug.replace(/[_-]+/g, " ").replace(/^./, (first) => first.toUpperCase()), blurb: "", logo: null, domain: null });
  const knownCards = cards ?? cachedCards;
  const isConnected = (slug: string) => listedAsConnected(status[slug]);
  const filter: AppsFilter = surface === "mcp" ? "mcp" : tab === "connected" ? "connected" : "all";
  const searching = search.trim().length > 0;
  const matchesSearch = (text: string) => !searching || text.toLowerCase().includes(search.toLowerCase().trim());
  const connectedAppCards = Object.keys(status).filter(isConnected)
    .map((slug) => knownCards.find((card) => card.slug === slug) ?? fallbackCard(slug))
    .filter((card) => matchesCatalogSearch(`${card.label} ${card.slug}`, search))
    .sort((a, b) => a.label.localeCompare(b.label));
  const ranked = rankCategories([...(cards ?? []), POSTIZ_CATALOG_CARD], undefined, POSTIZ_CATALOG_CARD.categories);
  const categories = [...ranked.inline, ...ranked.more];
  const inCategoryView = filter === "all" && category !== null && !searching;
  const matching = (cards ?? []).filter((c) => !isConnected(c.slug) && !managedConnectorUnavailableReason(mode, c.slug)
    && matchesCatalogSearch(`${c.label} ${c.slug} ${connectorDescription(c)} ${(c.categories ?? []).join(" ")}`, search));
  const browseCards = inCategoryView ? matching.filter((card) => inCategory(card, category)) : matching;
  const capped = !showAllApps && !searching && browseCards.length > APPS_PREVIEW_COUNT;
  const browseShown = capped ? browseCards.slice(0, APPS_PREVIEW_COUNT) : browseCards;
  const browsing = filter === "all";
  const nativeShown = {
    email: matchesSearch(`email mail imap smtp mailbox ${t("email.description")}`) && (browsing ? emailConnected !== true && !inCategoryView : emailConnected === true),
    x: matchesSearch(`${X_CARD_SEARCH} ${t("apps.x.description")}`) && (browsing ? xConnected !== true && !inCategoryView : xConnected === true),
    postiz: matchesSearch(`${POSTIZ_SEARCH} ${t("postiz.description")}`) && (browsing ? postizConnected !== true && (!inCategoryView || inCategory(POSTIZ_CATALOG_CARD, category)) : postizConnected === true),
  };
  const nativeAny = nativeShown.email || nativeShown.x || nativeShown.postiz;
  const hostedVisible = (id: string) => {
    const app = HOSTED_MCP_APPS.find((candidate) => candidate.id === id);
    if (!app) return false;
    return browsing ? hostedShown(app, search, "all", null) && hostedConnected?.[app.id] !== true && !inCategoryView : hostedShown(app, search, "connected", hostedConnected);
  };
  const connectedHosted = HOSTED_MCP_APPS.filter((app) => hostedConnected?.[app.id]);
  const ownServers = mcpServers.filter((server) => ownMcpServer(server));
  const ownServerShown = (server: McpServerListing) => matchesCatalogSearch(`${server.name} ${isRemoteMcpListing(server) ? server.url : [server.command, ...server.args].join(" ")}`, search);
  const connectedCount = Object.values(status).filter(hasActiveConnection).length + connectedHosted.length + ownServers.filter(mcpServerConnected).length + Number(emailConnected === true) + Number(xConnected === true) + Number(postizConnected === true);
  const connectedEmptyCopy = connectedInventoryCopy(inventoryPhase);
  const close = () => dispatch({ type: "togglePlugins", open: false });
  const setupNotice = cards === null ? null : connectorSetupNotice({ configured, stale, setup, remoteClient });
  const toggleRow = (id: string) => setOpenRow((current) => current === id ? null : id);
  const chooseFilter = (next: AppsFilter, adding = false) => {
    tabChosen.current = true;
    setCategory(null);
    setAddingServer(adding);
    if (next === "mcp") {
      dispatch({ type: "togglePlugins", open: true, surface: "mcp" });
      return;
    }
    setTab(next === "connected" ? "connected" : "marketplace");
    if (surface !== "apps") dispatch({ type: "togglePlugins", open: true, surface: "apps" });
  };
  const sectioned = browsing && !searching && category === null;
  const browseTitle = searching ? t("connectors.section.results") : category ? appCategoryLabel(category) : t("apps.section.all");
  const iconButton = "flex size-10 cursor-pointer items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-ink/[0.06] hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";
  const pill = "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] leading-5 transition-colors";
  const mcpPanel = (
    <McpServersPanel
      hostedCards={{
        shown: hostedVisible,
        onConnections: setHostedConnected,
        onServers: setMcpServers,
        ...(filter === "connected" ? { rows: { open: openRow, toggle: toggleRow, shown: ownServerShown, manage: () => chooseFilter("mcp"), add: () => chooseFilter("mcp", true) } } : {}),
      }}
      refreshKey={cardsRefresh}
    />
  );
  const nativeCards = (
    <>
      <div data-native-card="x" className={nativeShown.x ? "contents" : "hidden"}><XCard refreshKey={cardsRefresh} onConnection={setXConnected} /></div>
      <div data-native-card="email" className={nativeShown.email ? "contents" : "hidden"}><EmailCard refreshKey={cardsRefresh} onConnection={setEmailConnected} /></div>
      <div data-native-card="postiz" className={nativeShown.postiz ? "contents" : "hidden"}><PostizCard refreshKey={cardsRefresh} onConnection={setPostizConnected} /></div>
    </>
  );

  return (
    <div
      className="glass-popup-frame"
      style={glassPopupFrameStyle()}
      onMouseDown={(event) => event.target === event.currentTarget && close()}
    >
      {/* A sibling, not the parent: a backdrop-filter on an ancestor would stop the pop-up's own glass from seeing the app behind it. */}
      <div aria-hidden="true" className="glass-scrim pointer-events-none absolute inset-0" />
      <div
        ref={dialogRef}
        data-tour="apps-panel"
        role="dialog" data-look="dialog"
        aria-modal="true"
        aria-labelledby="plugins-title"
        tabIndex={-1}
        className="glass-surface glass-popup animate-pop-in relative flex max-w-[720px] flex-col overflow-hidden rounded-2xl"
      >
        <header className="flex flex-col gap-3 px-5 pb-4 pt-4 sm:px-6">
          <div className="flex h-10 items-center justify-between gap-3">
            <h2 id="plugins-title" className="min-w-0 truncate text-[20px] font-semibold leading-7 tracking-[-0.01em] text-ink">{t("apps.title")}</h2>
            <div className="-me-2 flex shrink-0 items-center">
              <button
                type="button"
                onClick={() => { setCardsRefresh((value) => value + 1); void loadConnectionInventory(true); }}
                disabled={refreshing}
                className={iconButton}
                title={t("connectors.refreshTitle")}
                aria-label={t("connectors.refreshTitle")}
              >
                <RefreshCw size={16} className={cn(refreshing && "animate-spin")} />
              </button>
              <button type="button" data-tour="apps-close" onClick={close} aria-label={t("connectors.closeAria")} className={iconButton}>
                <X size={18} />
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Segmented
              label={t("apps.tab.aria")}
              value={browsing ? "browse" : "connected"}
              options={[{ value: "connected", label: t("apps.tab.connected", { count: connectedCount }) }, { value: "browse", label: t("apps.tab.browse") }]}
              onChange={(next) => chooseFilter(next === "browse" ? "all" : "connected")}
            />
            <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full bg-control/70 px-3 focus-within:ring-1 focus-within:ring-accent">
              <Search size={14} className="shrink-0 text-ink-tertiary" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={browsing ? t("connectors.searchPlaceholder") : t("apps.searchConnected")}
                aria-label={browsing ? t("connectors.searchPlaceholder") : t("apps.searchConnected")}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none"
              />
            </label>
            {browsing && categories.length > 0 && (
              <SidebarPopoverMenu
                ariaLabel={t("apps.categoriesAria")}
                items={[
                  { key: "all", label: t("apps.allCategories"), active: category === null, onSelect: () => setCategory(null) },
                  ...categories.map((name) => ({ key: name, label: appCategoryLabel(name), active: category === name, onSelect: () => setCategory(name) })),
                ]}
                renderTrigger={({ open }) => (
                  <span data-apps-category-menu="" className={cn(pill, "bg-control/70 text-ink hover:bg-raised-hover", open && "bg-raised-hover")}>
                    {category ? appCategoryLabel(category) : t("apps.allCategories")}
                    <ChevronDown size={14} aria-hidden="true" className="text-ink-tertiary" />
                  </span>
                )}
              />
            )}
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 sm:px-6">
          {stale ? (
            <p role="status" className="mb-3 px-1 text-[12px] leading-5 text-ink-tertiary">
              {t("apps.recheckFailed")}
              <SavedKeysReset />
            </p>
          ) : (
            <SavedKeysReset notice />
          )}
          {setupNotice && filter !== "mcp" && (
            <div
              className={cn(
                "mb-3 rounded-xl px-4 py-3 text-[13px]",
                setupNotice.tone === "warning" ? "bg-warning/10 text-warning" : "bg-control/50 text-ink-secondary",
              )}
            >
              {connectedHosted.length > 0
                ? t("hostedMcp.otherAppsSetup", { services: new Intl.ListFormat(activeLocale(), { style: "long", type: "conjunction" }).format(connectedHosted.map((app) => app.label)) })
                : t(setupNotice.key)}{" "}
              <button
                className={cn(
                  "font-medium underline underline-offset-2",
                  setupNotice.tone === "info" && "text-ink",
                  remoteClient && "hidden",
                )}
                onClick={() => { close(); dispatch(openKeySettings("composio")); }}
              >
                {t("connectors.openSettings")}
              </button>
            </div>
          )}
          {browsing && configured && !remoteClient && source === "curated" && mode === "self-hosted" && (
            <div className="mb-3 px-1 text-[12px] text-ink-secondary">
              {t("connectors.featuredBefore")}{" "}
              <button
                className="underline underline-offset-2 hover:text-ink"
                onClick={() => {
                  close();
                  dispatch({ type: "toggleAppSettings", open: true });
                }}
              >
                {t("connectors.updateKey")}
              </button>{" "}
              {t("connectors.featuredAfter")}
            </div>
          )}
          {error && <div role="alert" className="mb-3 rounded-xl bg-danger/10 px-3 py-2 text-[12px] text-danger">{typeof error === "string" ? error : t(error.key)}</div>}

          {filter === "mcp" && <McpServersPanel embedded startAdding={addingServer} />}

          {filter === "connected" && (
            <div data-apps-connected className="flex flex-col gap-5">
              <AppGroup id="apps-section-apps" title={t("apps.group.apps")}>
                {connectedAppCards.length > 0 ? (
                  <AppList>{connectedAppCards.map((card) => renderRow(card))}</AppList>
                ) : !nativeAny && (
                  <div className="flex h-[52px] items-center gap-2 px-1 text-[12px] text-ink-tertiary">
                    {inventoryPhase === "loading" && <Loader2 size={13} className="animate-spin" />}
                    {searching ? t("connectors.noAppsFound") : inventoryPhase === "ready" ? t("apps.noneConnectedHint") : connectedEmptyCopy.title}
                    {inventoryPhase === "error" && (
                      <button type="button" disabled={refreshing} onClick={() => void loadConnectionInventory(true)} className={cn(pill, "h-7 bg-control/70 text-ink hover:bg-raised-hover")}>
                        {t("connectors.action.retry")}
                      </button>
                    )}
                  </div>
                )}
                <div className={nativeAny ? "mt-2 flex flex-col gap-2" : "hidden"}>{nativeCards}</div>
              </AppGroup>
              {mcpPanel}
            </div>
          )}

          {browsing && (
            <div data-apps-grid className="@container flex flex-col gap-6">
              {renderSuggested()}
              <AppsSection
                id="apps-grid-title"
                title={browseTitle}
                note={sectioned && pagination
                  && (pagination.stalled || (pagination.totalItems !== undefined && pagination.items < pagination.totalItems))
                  ? `${pagination.totalItems !== undefined && pagination.items < pagination.totalItems
                    ? t("connectors.marketplace.partialCount", {
                      shown: pagination.items.toLocaleString(intlLocale()),
                      total: pagination.totalItems.toLocaleString(intlLocale()),
                    })
                    : t("connectors.marketplace.partialStalled")}${pagination.reason
                    ? ` — ${t("connectors.marketplace.partialReason", { reason: pagination.reason })}`
                    : ""}`
                  : undefined}
                after={(
                  <>
                    {cards === null && (
                      <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-ink-secondary">
                        <Loader2 size={14} className="animate-spin" /> {t("connectors.loadingCatalog")}
                      </div>
                    )}
                    {capped && (
                      <div className="mt-4 flex justify-center">
                        <button type="button" onClick={() => setShowAllApps(true)} className={cn(pill, "bg-control/70 px-4 text-ink hover:bg-raised-hover")}>
                          {t("apps.showAll", { count: browseCards.length.toLocaleString(intlLocale()) })}
                        </button>
                      </div>
                    )}
                    {cards !== null && browseShown.length === 0 && !nativeAny && (
                      <div className="flex min-h-32 flex-col items-center justify-center text-center">
                        <div className="text-[13px] font-medium text-ink">{t("connectors.noAppsFound")}</div>
                        <div className="mt-1 text-[12px] text-ink-tertiary">{t("connectors.tryDifferentSearch")}</div>
                      </div>
                    )}
                  </>
                )}
              >
                {mcpPanel}
                {nativeCards}
                {browseShown.map((card) => renderTile(card))}
              </AppsSection>
            </div>
          )}
        </div>
        <ConfirmDialog open={disconnecting !== null} layer="z-[60]" tone="danger" title={t("connectors.disconnect")} confirmLabel={t("connectors.disconnect")}
          body={disconnecting ? disconnectAccountConfirmation(disconnecting.label, disconnecting.account) : ""} onCancel={() => setDisconnecting(null)}
          onConfirm={() => { if (disconnecting) disconnectAccount(disconnecting.slug, disconnecting.account.id); setDisconnecting(null); }} />
        {appGrants.changing && (
          <AppGrantPrompt
            key={appGrants.changing}
            app={knownCards.find((card) => card.slug === appGrants.changing)?.label ?? appGrants.changing}
            slug={appGrants.changing}
            bots={appGrants.bots}
            onDone={appGrants.done}
            onDismiss={appGrants.dismiss}
          />
        )}
      </div>
    </div>
  );

  function renderSuggested() {
    const shown = suggestions.cards.filter((card) => !isConnected(card.slug));
    if (!sectioned || shown.length === 0) return null;
    const action = suggestions.pick === "available"
      ? { label: t(picking ? "apps.suggested.picking" : "apps.suggested.show"), onClick: pick }
      : suggestions.pick === "needs-key" && !remoteClient
        ? { label: t("apps.suggested.addKey"), onClick: () => { close(); dispatch(openKeySettings("jev")); } }
        : undefined;
    return (
      <AppsSection id="apps-section-suggested" title={t("apps.section.suggested")} note={suggestions.pick === "picked" ? t("apps.suggested.picked") : undefined} viewAll={action}>
        {shown.map((card) => renderTile(card))}
      </AppsSection>
    );
  }

  function tileState(card: ToolkitCard) {
    const serviceStatus = status[card.slug];
    const failed = Boolean(serviceStatus?.status && /^(expired|failed)$/i.test(serviceStatus.status));
    const pending = Boolean(serviceStatus?.pending) && !failed;
    const pendingAuthorization = pending ? pendingUrls[card.slug] : undefined;
    const authorizationUrl = reusableConnectionUrl(pendingAuthorization);
    const accounts = serviceStatus?.accounts ?? [];
    const included = card.noAuth === true
      || (serviceStatus?.connected === true && !accounts.length && !pending && !failed);
    const reconnect = pending ? undefined : accountToReconnect(serviceStatus);
    const policy = state.config?.managedPolicy;
    const unavailableReason = policy?.apps && !policy.apps.allowAll && !policy.apps.allowlist.includes(card.slug) ? t("policy.managedBy", { organization: policy.organizationName })
      : managedConnectorUnavailableReason(mode, card.slug) ? t("connectors.selfHostOnlyReason") : null;
    const description = unavailableReason ?? (
      pending
        ? authorizationUrl ? t("connectors.finishSetup") : t("connectors.finishSetupOrDisconnect")
        : reconnect
          ? t("connectors.signedOut")
          : failed && !accounts.length ? t("connectors.authExpired") : null
    );
    const resume = () => {
      if (pending) {
        const url = reusableConnectionUrl(pendingAuthorization);
        if (url) {
          setError(null);
          void openConnectUrl(url).catch((e) => setError(e.message));
        } else {
          void connect(card.slug);
        }
      } else if (reconnect) {
        void connect(card.slug, reconnect.alias, reconnect);
      } else {
        setAliasSlug((current) => current === card.slug ? null : card.slug);
        setAliasDraft("");
      }
    };
    return { failed, pending, pendingAuthorization, authorizationUrl, accounts, included, reconnect, unavailableReason, description, resume,
      busy: busySlug === card.slug, addingAccount: aliasSlug === card.slug && !included };
  }

  function renderAuthorizationLink(card: ToolkitCard, tile: ReturnType<typeof tileState>) {
    return tile.authorizationUrl && (
      <a href={tile.authorizationUrl} target="_blank" rel="noopener noreferrer" onClick={(event) => {
        if (!reusableConnectionUrl(tile.pendingAuthorization)) {
          event.preventDefault();
          void connect(card.slug);
        }
      }} className="self-start text-[12px] text-accent-text underline underline-offset-2">
        {t("connectors.openAuthorizationPage")}
      </a>
    );
  }

  function renderAliasForm(card: ToolkitCard, tile: ReturnType<typeof tileState>) {
    return tile.addingAccount && (
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const alias = aliasDraft.trim();
          if (!alias) {
            setError({ key: "connectors.aliasRequired" });
            return;
          }
          void connect(card.slug, alias);
        }}
      >
        <input
          autoFocus
          value={aliasDraft}
          maxLength={64}
          onChange={(event) => setAliasDraft(event.target.value)}
          placeholder={t("connectors.aliasPlaceholder")}
          aria-label={tile.accounts.length > 0
            ? t("connectors.aliasAriaAnother", { service: card.label })
            : t("connectors.aliasAriaNew", { service: card.label })}
          className="h-8 min-w-0 flex-1 rounded-full bg-inset px-3 text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none focus:ring-1 focus:ring-accent"
        />
        <button
          type="submit"
          disabled={tile.busy || !aliasDraft.trim()}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full bg-accent px-3 text-[13px] font-medium leading-5 text-accent-ink disabled:cursor-not-allowed disabled:opacity-40"
        >
          {t("connectors.action.continue")}
        </button>
      </form>
    );
  }

  function renderRow(card: ToolkitCard) {
    const tile = tileState(card);
    const usedBy = botsUsingService(state.bots, state.instances, card.slug);
    const accountsLine = tile.accounts.length === 0 ? null : tile.accounts.length === 1 ? t("apps.row.account") : t("apps.row.accounts", { count: tile.accounts.length });
    const botsLine = usedBy.length === 0 ? t("apps.row.noBots") : usedBy.length === 1 ? t("apps.row.bot") : t("apps.row.bots", { count: usedBy.length });
    const subtitle = tile.description ?? [accountsLine, botsLine].filter(Boolean).join(" · ");
    const action = cn(APP_DETAIL_ACTION, "text-accent-text hover:bg-ink/[0.06]");
    const limited = botsWithLimitedServiceTools(state.bots, state.instances, card.slug);
    return (
      <AppRow key={card.slug} id={card.slug} icon={<ServiceIcon card={card} plate className="size-7 rounded-[7px]" />} name={card.label}
        tone={tile.pending || tile.reconnect || tile.failed ? "warning" : "ok"} subtitle={subtitle}
        open={openRow === card.slug} onToggle={() => toggleRow(card.slug)}>
        {(tile.pending || tile.reconnect) && (
          <AppDetail action={(
            <button type="button" disabled={!configured || tile.busy} onClick={tile.resume} className={action}>
              {tile.busy ? <Loader2 size={13} className="animate-spin" /> : connectorActionLabel(inventoryPhase, {
                busy: false, included: false, canContinue: Boolean(tile.pendingAuthorization), pending: tile.pending,
                reconnect: Boolean(tile.reconnect), hasAccounts: true, failed: tile.failed,
              })}
            </button>
          )}>{tile.description}</AppDetail>
        )}
        {renderAuthorizationLink(card, tile)}
        {tile.accounts.length === 0 && <AppDetail label={t("apps.detail.account")}>{t("apps.connected")}</AppDetail>}
        {tile.accounts.map((account, index) => (
          <AppDetail key={account.id} label={t("apps.detail.account")} action={(
            <>
              {needsReconnect(account) && (
                <button type="button" disabled={tile.busy} onClick={() => void connect(card.slug, account.alias, account)} className={action}
                  aria-label={t("connectors.reconnectAria", { account: account.alias || account.id, service: card.label })}>
                  {t("connectors.action.reconnect")}
                </button>
              )}
              <button type="button" disabled={tile.busy} onClick={() => setDisconnecting({ slug: card.slug, label: card.label, account })}
                className={cn(APP_DETAIL_ACTION, "text-danger hover:bg-danger/10")}
                aria-label={t("connectors.disconnectAria", { account: account.alias || account.id, service: card.label })}>
                {t("connectors.disconnect")}
              </button>
            </>
          )}>
            {account.alias || t("apps.row.accountN", { n: index + 1 })}
            <span className="text-ink-tertiary"> · {account.status.toLowerCase()}</span>
          </AppDetail>
        ))}
        <AppDetail label={t("apps.detail.bots")} action={appGrants.canChange && (
          <button type="button" onClick={() => appGrants.change(card.slug)} aria-label={t("apps.whichBots", { app: card.label })} className={action}>
            {t("apps.usedByChange")}
          </button>
        )}>
          <span data-app-bots={card.slug}>{usedBy.length ? usedBy.map((bot) => bot.name).join(", ") : t("apps.usedByNone")}</span>
        </AppDetail>
        {limited.length > 0 && (
          <p className="leading-relaxed text-ink-secondary">
            <span>{t("connectors.grants.limited", { count: limited.length })}</span>{" "}
            {limited.slice(0, 4).map((candidate, index) => (
              <span key={candidate.id}>
                {index > 0 && ", "}
                <button type="button" onClick={() => { close(); openBotSettings(dispatch, "access", { botId: candidate.id, page: "apps" }); }}
                  className="cursor-pointer font-medium text-ink underline underline-offset-2 hover:text-accent-text">
                  {candidate.name}
                </button>
              </span>
            ))}
            {limited.length > 4 && <span>{t("connectors.grants.more", { count: limited.length - 4 })}</span>}
          </p>
        )}
        {!tile.included && !tile.addingAccount && (
          <button type="button" disabled={!configured || inventoryPhase !== "ready" || tile.busy} onClick={() => { setAliasSlug(card.slug); setAliasDraft(""); }}
            className={cn(action, "-ms-2 self-start")}>
            + {t("apps.addAnotherAccount")}
          </button>
        )}
        {renderAliasForm(card, tile)}
      </AppRow>
    );
  }

  function renderTile(card: ToolkitCard) {
    const tile = tileState(card);
    const description = tile.description ?? connectorDescription(card);
    return (
      <div key={card.slug} data-app-tile={card.slug} className="flex min-h-[60px] min-w-0 flex-col justify-center gap-2 rounded-xl bg-card px-3 py-2.5">
        <div className="flex items-center gap-3">
          <ServiceIcon card={card} plate className="size-10 shrink-0 rounded-[8px]" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium leading-[18px] text-ink">{card.label}</div>
            <div className="truncate text-[12px] leading-4 text-ink-tertiary" title={description}>{description}</div>
          </div>
          <button
            type="button"
            disabled={!configured || inventoryPhase !== "ready" || tile.busy || tile.included || Boolean(tile.unavailableReason)}
            title={tile.unavailableReason ?? undefined}
            onClick={tile.resume}
            className="inline-flex h-7 min-w-[64px] shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full bg-control/80 px-3 text-[13px] font-medium leading-5 text-ink transition-colors hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            {tile.unavailableReason ? (
              t("connectors.selfHostOnly")
            ) : tile.busy ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              connectorActionLabel(inventoryPhase, {
                busy: tile.busy,
                included: tile.included,
                canContinue: Boolean(tile.pendingAuthorization),
                pending: tile.pending,
                reconnect: Boolean(tile.reconnect),
                hasAccounts: tile.accounts.length > 0,
                failed: tile.failed,
              })
            )}
          </button>
        </div>
        {renderAuthorizationLink(card, tile)}
        {renderAliasForm(card, tile)}
      </div>
    );
  }
}
