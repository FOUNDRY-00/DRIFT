import { useEffect, useState, type FormEvent } from "react";
import { Compass, Hash, MessageSquare, Search, User } from "lucide-react";
import { ApiError, driftApi } from "../api";
import type { CommunityDiscoveryView, UnifiedSearchResult } from "../types";

interface SearchDiscoverViewProps {
  memberSlugs: Set<string>;
  offline: boolean;
  onJoinCommunity: (slug: string) => Promise<void>;
  onOpenChannel: (communitySlug: string, channelId: string) => Promise<void>;
}

export function SearchDiscoverView({
  memberSlugs,
  offline,
  onJoinCommunity,
  onOpenChannel,
}: SearchDiscoverViewProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<UnifiedSearchResult | null>(null);
  const [discover, setDiscover] = useState<CommunityDiscoveryView[]>([]);
  const [searching, setSearching] = useState(false);
  const [joiningSlug, setJoiningSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void driftApi
      .discoverCommunities()
      .then((page) => setDiscover(page.items))
      .catch(() => {});
  }, []);

  async function runSearch(e: FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) {
      setResults(null);
      return;
    }
    setError(null);
    setSearching(true);
    try {
      const res = await driftApi.unifiedSearch(q);
      setResults(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Search failed.");
    } finally {
      setSearching(false);
    }
  }

  async function handleJoin(slug: string) {
    setError(null);
    setJoiningSlug(slug);
    try {
      await onJoinCommunity(slug);
      const refreshed = await driftApi.discoverCommunities(query);
      setDiscover(refreshed.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not join workspace.");
    } finally {
      setJoiningSlug(null);
    }
  }

  const messages = results?.messages?.items ?? [];
  const channels = results?.channels?.items ?? [];
  const communities = results?.communities?.items ?? [];
  const users = results?.users?.items ?? [];

  return (
    <div className="flex-1 min-h-0 overflow-y-auto drift-scroll p-4 sm:p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="border-b border-slate-200 dark:border-zinc-800 pb-4">
          <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
            Search &amp; Discover
          </h2>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-zinc-400">
            Find messages, channels, people, and public workspaces you can access.
          </p>

          <form onSubmit={runSearch} className="mt-4 flex gap-2">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-slate-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search messages, #channels, workspaces, or @people..."
                aria-label="Search DRIFT"
                className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-9 pr-3 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              />
            </div>
            <button
              type="submit"
              disabled={searching || offline}
              className="min-h-[42px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 text-sm font-medium text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              {searching ? "Searching..." : "Search"}
            </button>
          </form>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        {results && (
          <div className="space-y-6">
            <p className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
              Results for &ldquo;{results.query}&rdquo; · {messages.length} messages · {channels.length} channels · {communities.length} workspaces · {users.length} people
            </p>

            {messages.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-800 dark:text-zinc-200 flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-slate-400" aria-hidden="true" />
                  Messages
                </h3>
                <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 divide-y divide-slate-200 dark:divide-zinc-800">
                  {messages.map((hit) => (
                    <button
                      key={hit.message.id}
                      type="button"
                      onClick={() => void onOpenChannel(hit.community_slug, hit.message.channel_id)}
                      className="w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-zinc-800/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"
                    >
                      <p className="text-xs text-slate-500 dark:text-zinc-400">
                        {hit.community_name} · #{hit.channel_name} · @{hit.message.author_username}
                      </p>
                      <p className="mt-0.5 text-sm text-slate-900 dark:text-zinc-100 line-clamp-2">
                        {hit.snippet || hit.message.content}
                      </p>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {channels.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-800 dark:text-zinc-200 flex items-center gap-2">
                  <Hash className="w-4 h-4 text-slate-400" aria-hidden="true" />
                  Channels
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {channels.map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => void onOpenChannel(ch.community_slug, ch.id)}
                      className="text-left rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                      <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                        #{ch.name}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                        {ch.community_name} · {ch.kind}
                      </p>
                      {ch.topic && (
                        <p className="mt-1.5 text-xs text-slate-600 dark:text-zinc-300 line-clamp-2">
                          {ch.topic}
                        </p>
                      )}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {users.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-800 dark:text-zinc-200 flex items-center gap-2">
                  <User className="w-4 h-4 text-slate-400" aria-hidden="true" />
                  People
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {users.map((u) => (
                    <div
                      key={u.profile.account_id}
                      className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4"
                    >
                      <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                        {u.profile.display_name}
                      </p>
                      <p className="text-xs font-mono text-slate-500 dark:text-zinc-400">
                        @{u.profile.username}
                      </p>
                      {u.profile.bio && (
                        <p className="mt-1.5 text-xs text-slate-600 dark:text-zinc-300 line-clamp-2">
                          {u.profile.bio}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-800 dark:text-zinc-200 flex items-center gap-2">
            <Compass className="w-4 h-4 text-slate-400" aria-hidden="true" />
            Public workspaces
          </h3>

          {(results ? communities : discover).length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-6 py-10 text-center">
              <p className="text-sm text-slate-500 dark:text-zinc-400">
                No public workspaces found yet. Create one from the left sidebar to get started.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(results ? communities : discover).map((c) => {
                const isMember = memberSlugs.has(c.slug);
                return (
                  <div
                    key={c.id}
                    className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 flex flex-col justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-baseline justify-between gap-2">
                        <h4 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
                          {c.name}
                        </h4>
                        <span className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums whitespace-nowrap">
                          {c.member_count} members
                        </span>
                      </div>
                      <p className="text-xs font-mono text-slate-500 dark:text-zinc-400">
                        /{c.slug}
                      </p>
                      {c.description && (
                        <p className="mt-2 text-xs text-slate-600 dark:text-zinc-300 line-clamp-2">
                          {c.description}
                        </p>
                      )}
                    </div>
                    <div className="flex justify-end">
                      {isMember ? (
                        <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                          Joined
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleJoin(c.slug)}
                          disabled={joiningSlug === c.slug || offline}
                          className="min-h-[36px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3 text-xs font-medium text-white whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                        >
                          {joiningSlug === c.slug ? "Joining..." : "Join workspace"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
