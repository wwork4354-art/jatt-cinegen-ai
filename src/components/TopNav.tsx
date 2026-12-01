import { useRef } from 'react';
import { Crown, Lock, ShieldCheck } from 'lucide-react';
import type { UIStrings } from '../lib/i18n';
import {
  getProRemainingStats,
  isProCurrentlyActive,
} from '../lib/subscriptionClient';
import type { UserSubscriptionState } from '../../shared/subscriptionTypes';
import type { StudioTab } from '../types/studio';

interface TopNavProps {
  activeTab: StudioTab;
  onSelectTab: (tab: StudioTab) => void;
  creationsCount: number;
  onResetWorkspace: () => void;
  onTriggerAdminVault: () => void;
  onOpenProModal: () => void;
  onOpenAdminApprovals: () => void;
  isAdminUnlocked: boolean;
  isAdminVip: boolean;
  subscription: UserSubscriptionState;
  strings: UIStrings;
  developerAvatarUrl?: string | null;
}

export function TopNav({
  activeTab,
  onSelectTab,
  creationsCount,
  onResetWorkspace,
  onTriggerAdminVault,
  onOpenProModal,
  onOpenAdminApprovals,
  isAdminUnlocked,
  isAdminVip,
  subscription,
  strings,
  developerAvatarUrl,
}: TopNavProps) {
  const logoTapsRef = useRef<number[]>([]);

  const handleLogoTap = () => {
    const now = Date.now();
    const recent = logoTapsRef.current.filter((t) => now - t < 2500);
    recent.push(now);
    if (recent.length >= 5) {
      logoTapsRef.current = [];
      onTriggerAdminVault();
      return;
    }
    logoTapsRef.current = recent;
    onSelectTab('text-to-video');
  };

  const navItems: { id: StudioTab; label: string }[] = [
    { id: 'text-to-video', label: strings.navTextToVideo },
    { id: 'image-to-video', label: strings.navImageToVideo },
    { id: 'lip-sync', label: strings.navLipSync },
    { id: 'film-director', label: strings.navFilmDirector },
    { id: 'text-to-image', label: strings.navTextToImage },
    { id: 'lifetime-free', label: strings.navLifetimeFree },
    { id: 'creations', label: strings.navMyCreations },
  ];

  const isProActive = isProCurrentlyActive(subscription);
  const proStats = getProRemainingStats(subscription);

  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#07090E]/95">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
        {/* Zone 1: Brand Wordmark (5 quick taps trigger Secret Admin Key Vault) */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleLogoTap}
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 hover:text-cyan-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded-md px-1 select-none"
          >
            Jatt CineGen AI
          </button>

          <span className="hidden 2xl:inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-cyan-400/10 px-2 py-1 text-[11px] font-medium text-cyan-200 whitespace-nowrap shrink-0">
            <img
              src={developerAvatarUrl || '/creator-avatar.png'}
              alt="Jatt Official"
              className="h-5 w-5 rounded-full object-cover border border-cyan-400/40"
            />
            <span>Developed by Jatt Official</span>
          </span>
        </div>

        {/* Zone 2: Concise Single-Line Navigation Links */}
        <nav
          aria-label="Studio modes"
          className="hidden xl:flex items-center gap-2.5 2xl:gap-4"
        >
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            const displayLabel =
              item.id === 'creations' && creationsCount > 0
                ? `${item.label} (${creationsCount})`
                : item.label;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative py-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded-sm ${
                  isActive ? 'text-cyan-300' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {displayLabel}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[15px] h-[2px] bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.85)]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Pro Subscription CTA / Live Countdown + New Canvas (API Keys button stays hidden unless Admin unlocked) */}
        <div className="flex items-center gap-2 shrink-0">
          {isAdminUnlocked && (
            <button
              type="button"
              onClick={onOpenAdminApprovals}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-400/15 px-2.5 py-1.5 text-xs font-semibold text-cyan-200 whitespace-nowrap shrink-0 hover:bg-cyan-400/25 transition-colors"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Admin Approvals</span>
            </button>
          )}

          {isAdminVip ? (
            <span
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-300/70 bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-400 px-3 py-1.5 text-xs font-extrabold text-slate-950 whitespace-nowrap shrink-0 shadow-[0_0_18px_rgba(251,191,36,0.35)]"
              title="Permanent Admin VIP: Unlimited 10s/15s Videos, 4K Ultra HD & Zero Daily Limits"
            >
              <span>👑 Admin Unlimited</span>
            </span>
          ) : isProActive ? (
            <button
              type="button"
              onClick={onOpenProModal}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-200 whitespace-nowrap shrink-0 tabular-nums hover:bg-emerald-500/25 transition-colors"
            >
              <Crown className="h-3.5 w-3.5 text-emerald-300" />
              <span>{proStats.label}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenProModal}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-slate-950 whitespace-nowrap shrink-0 hover:bg-amber-300 transition-colors"
            >
              <Crown className="h-3.5 w-3.5 shrink-0" />
              <span>
                {subscription.planStatus === 'expired'
                  ? 'Renew Pro (Rs. 300)'
                  : 'Buy 1-Month Pro (Rs. 300)'}
              </span>
            </button>
          )}

          {!isAdminVip && !isProActive && (
            <span className="hidden md:inline-block text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap shrink-0">
              {subscription.credits > 0
                ? `${subscription.credits}/${subscription.dailyFreeTotal} Free 5s${
                    subscription.isDayOne ? ' · Day 1' : ' Today'
                  }`
                : `0/${subscription.dailyFreeTotal} Free Today`}
            </span>
          )}

          <button
            type="button"
            onClick={onResetWorkspace}
            className="min-h-[38px] rounded-lg border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-slate-100 whitespace-nowrap shrink-0 transition-colors hover:border-cyan-400/50 hover:bg-cyan-400/10 hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
          >
            {strings.newCanvas}
          </button>

          <button
            type="button"
            onClick={onTriggerAdminVault}
            aria-label="Open Admin Panel"
            title="Admin Panel"
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-2.5 py-1.5 text-xs font-semibold text-slate-300 whitespace-nowrap shrink-0 transition-colors hover:border-amber-400/50 hover:bg-amber-400/10 hover:text-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <Lock className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span>Admin</span>
          </button>
        </div>
      </div>

      {/* Compact Mobile & Tablet Navigation Row */}
      <nav
        aria-label="Mobile studio modes"
        className="flex xl:hidden items-center gap-1 overflow-x-auto border-t border-white/[0.06] px-4 py-1.5"
      >
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          const displayLabel =
            item.id === 'creations' && creationsCount > 0
              ? `${item.label} (${creationsCount})`
              : item.label;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                isActive
                  ? 'bg-cyan-400/15 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {displayLabel}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
