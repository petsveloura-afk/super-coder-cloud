"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Copy, ExternalLink, QrCode, RefreshCw, Share2, ShieldCheck, Smartphone, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/client";
import { Button } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { qrMatrix, qrPath } from "@/lib/qr/encode";
import { chooseMetaPageAction, pollMetaDeviceLoginAction, startMetaDeviceLoginAction, type MetaDeviceStart, type MetaPageChoice } from "@/app/[locale]/(dashboard)/integrations/connect-actions";

/**
 * Connect (and re-connect / switch) a Facebook profile and its Pages by a link or a QR — an ADDITIONAL way next to the
 * one-click popup, the full-page flow and the business's own Meta app. On a computer the QR is the main thing (scan it
 * with the phone that is already signed in to Facebook); on a phone the link opens Facebook's approval page right away.
 */
export interface MetaDeviceConnectProps {
  connected: boolean;
  /** the connected Page's name */
  pageLabel?: string | null;
  instagramLabel?: string | null;
  /** the Facebook profile that approved the connection (when it was connected this way) */
  profile?: string | null;
}

type Phase = "idle" | "starting" | "waiting" | "expired" | "declined" | "choose" | "done";

function QrSvg({ value, label }: { value: string; label: string }) {
  const art = useMemo(() => {
    try {
      return qrPath(qrMatrix(value, "M"), 2);
    } catch {
      return null;
    }
  }, [value]);
  if (!art) return null;
  return (
    <svg viewBox={`0 0 ${art.size} ${art.size}`} role="img" aria-label={label} shapeRendering="crispEdges" className="h-auto w-full">
      <rect width={art.size} height={art.size} fill="#fff" />
      <path d={art.d} fill="#0b1220" />
    </svg>
  );
}

function useCountdown(until: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);
  return until ? Math.max(0, Math.round((until - now) / 1000)) : 0;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function MetaDeviceConnect(p: MetaDeviceConnectProps) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [dev, setDev] = useState<MetaDeviceStart | null>(null);
  const [choose, setChoose] = useState<{ pages: MetaPageChoice[]; sealed: string; profile?: string } | null>(null);
  const [who, setWho] = useState<string>("");
  const run = useRef(0); // a newer start / close cancels every older poll loop
  const left = useCountdown(phase === "waiting" && dev ? dev.expiresAt : null);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const stop = useCallback(() => {
    run.current++;
  }, []);
  useEffect(() => stop, [stop]);

  // one loop per start (no recursion): waits, asks the server, stops on any final answer or when a newer start / close cancels it
  const poll = useCallback(
    async (d: MetaDeviceStart, id: number, first: number) => {
      let wait = first;
      for (;;) {
        await new Promise((r) => setTimeout(r, wait * 1000));
        if (run.current !== id) return;
        const r = await pollMetaDeviceLoginAction({ locale, sealed: d.sealed });
        if (run.current !== id) return;
        if (r.error) {
          setPhase("idle");
          setDev(null);
          toast.error(t(r.error, r.messageParams));
          return;
        }
        const s = r.data?.state;
        if (s === "connected") {
          setPhase("done");
          setWho(r.data?.profile ?? "");
          toast.success(t(r.message ?? "integrations.channels.connected", r.messageParams));
          router.refresh();
          return;
        }
        if (s === "choose" && r.data?.choose && r.data.sealed) {
          setChoose({ pages: r.data.choose, sealed: r.data.sealed, profile: r.data.profile });
          setPhase("choose");
          return;
        }
        if (s === "expired" || s === "declined") {
          setPhase(s);
          return;
        }
        wait = s === "slow" ? d.interval + 5 : d.interval;
      }
    },
    [locale, router, t],
  );

  const start = useCallback(async () => {
    stop();
    const id = run.current;
    setPhase("starting");
    setChoose(null);
    const r = await startMetaDeviceLoginAction({ locale });
    if (run.current !== id) return;
    if (r.error || !r.data) {
      setPhase("idle");
      toast.error(t(r.error ?? "common.error", r.messageParams));
      return;
    }
    setDev(r.data);
    setPhase("waiting");
    void poll(r.data, id, Math.min(r.data.interval, 4));
  }, [locale, poll, stop, t]);

  function close() {
    stop();
    setOpen(false);
    setPhase("idle");
    setDev(null);
    setChoose(null);
  }

  async function copy(v: string) {
    try {
      await navigator.clipboard.writeText(v);
      toast.success(t("common.copied"));
    } catch {
      toast.error(t("common.error"));
    }
  }

  if (!open) {
    return (
      <div className="space-y-2" data-testid="meta-device">
        {p.connected && p.profile ? (
          <p className="flex items-center gap-1.5 text-[12px] text-muted">
            <UserRound className="h-3.5 w-3.5 shrink-0" /> {t("metaDevice.connectedAs", { name: p.profile })}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            void start();
          }}
          className="touch-target group flex w-full items-center gap-3 rounded-2xl border border-line bg-elevated/60 p-3 text-start transition hover:border-accent/40 hover:bg-surface-hover active:scale-[.99]"
          data-testid="meta-device-open"
        >
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#1877f2] text-white shadow-sm transition group-hover:scale-105">
            <QrCode className="h-5 w-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold">{t(p.connected ? "metaDevice.manage" : "metaDevice.start")}</span>
            <span className="block text-[11.5px] leading-snug text-subtle">{t("metaDevice.hint")}</span>
          </span>
        </button>
      </div>
    );
  }

  return (
    <section className="meta-device-card space-y-3 rounded-3xl border border-[#1877f2]/30 bg-gradient-to-br from-[#1877f2]/10 via-transparent to-fuchsia-500/5 p-3.5" aria-live="polite" data-testid="meta-device-panel">
      <header className="flex items-start gap-2.5">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#1877f2] text-white shadow-sm">
          <QrCode className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h4 className="text-[14px] font-bold leading-tight">{t("metaDevice.title")}</h4>
          <p className="mt-0.5 text-[12px] leading-snug text-muted">{t("metaDevice.body")}</p>
        </div>
        <Button variant="ghost" size="sm" aria-label={t("common.close")} onClick={close}>
          <X className="h-4 w-4" />
        </Button>
      </header>

      {phase === "starting" ? <p className="py-6 text-center text-[13px] text-muted">{t("metaDevice.starting")}</p> : null}

      {phase === "waiting" && dev ? (
        <div className="space-y-3">
          <ol className="space-y-1.5 text-[12.5px]">
            {(["step1", "step2", "step3"] as const).map((k, i) => (
              <li key={k} className="flex items-start gap-2">
                <span className="step-dot">{i + 1}</span>
                <span className="pt-0.5">{t(`metaDevice.${k}`)}</span>
              </li>
            ))}
          </ol>
          <div className="mx-auto hidden w-full max-w-[236px] rounded-2xl border border-line bg-white p-2.5 shadow-sm sm:block" data-testid="meta-device-qr">
            <QrSvg value={dev.link} label={t("metaDevice.qrAlt")} />
          </div>
          <div className="rounded-2xl bg-surface p-3 text-center">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-subtle">{t("metaDevice.codeLabel")}</p>
            <p dir="ltr" className="mt-0.5 select-all font-mono text-[26px] font-bold tracking-[.18em]" data-testid="meta-device-code">
              {dev.userCode}
            </p>
            <p className="mt-1 text-[11.5px] text-subtle">{t("metaDevice.expiresIn", { time: mmss(left) })}</p>
          </div>
          <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">
            <a
              href={dev.link}
              target="_blank"
              rel="noopener noreferrer"
              className="touch-target inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#1877f2] px-3 text-[13px] font-semibold text-white shadow-sm transition hover:brightness-110 active:scale-[.98] min-[420px]:col-span-2"
            >
              <Smartphone className="h-4 w-4" /> {t("metaDevice.openHere")} <ExternalLink className="h-3.5 w-3.5 opacity-80" />
            </a>
            <Button variant="secondary" onClick={() => copy(dev.link)}>
              <Copy className="h-4 w-4" /> {t("metaDevice.copyLink")}
            </Button>
            {canShare ? (
              <Button variant="secondary" onClick={() => navigator.share({ title: t("metaDevice.title"), url: dev.link }).catch(() => undefined)}>
                <Share2 className="h-4 w-4" /> {t("metaDevice.share")}
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => copy(dev.userCode.replace("-", ""))}>
                <Copy className="h-4 w-4" /> {t("metaDevice.copyCode")}
              </Button>
            )}
          </div>
          <p className="flex items-center justify-center gap-1.5 text-[12px] text-subtle">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#1877f2] opacity-60 motion-reduce:animate-none" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-[#1877f2]" />
            </span>
            {t("metaDevice.waiting")}
          </p>
        </div>
      ) : null}

      {phase === "expired" || phase === "declined" ? (
        <div className="space-y-2 py-2 text-center">
          <p className="text-[13px] font-medium">{t(phase === "expired" ? "metaDevice.expired" : "metaDevice.declined")}</p>
          <Button onClick={() => void start()}>
            <RefreshCw className="h-4 w-4" /> {t("metaDevice.restart")}
          </Button>
        </div>
      ) : null}

      {phase === "choose" && choose ? (
        <div className="space-y-2" data-testid="meta-device-choose">
          {choose.profile ? (
            <p className="flex items-center gap-1.5 text-[12px] text-muted">
              <UserRound className="h-3.5 w-3.5" /> {t("metaDevice.connectedAs", { name: choose.profile })}
            </p>
          ) : null}
          <p className="text-[13px] font-medium">{t("market.meta.choose")}</p>
          {choose.pages.map((pg) => (
            <Button
              key={pg.id}
              variant="secondary"
              size="sm"
              className="w-full justify-between"
              onClick={async () => {
                const r = await chooseMetaPageAction({ locale, sealed: choose.sealed, pageId: pg.id });
                if (r.error) toast.error(t(r.error));
                else {
                  toast.success(t(r.message ?? "integrations.channels.connected", r.messageParams));
                  setWho(choose.profile ?? "");
                  setChoose(null);
                  setPhase("done");
                  router.refresh();
                }
              }}
            >
              <span>{pg.name}</span>
              {pg.instagram ? <span className="text-[11.5px] text-muted">@{pg.instagram}</span> : null}
            </Button>
          ))}
        </div>
      ) : null}

      {phase === "done" ? (
        <div className="space-y-2 py-2 text-center" data-testid="meta-device-done">
          <CheckCircle2 className="mx-auto h-9 w-9 text-success" />
          <p className="text-[13px] font-semibold">{who ? t("metaDevice.doneAs", { name: who }) : t("metaDevice.done")}</p>
          <Button variant="secondary" size="sm" onClick={close}>
            {t("common.close")}
          </Button>
        </div>
      ) : null}

      <p className={cn("flex items-start gap-1.5 border-t border-line pt-2.5 text-[11.5px] leading-snug text-subtle")}>
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {t("metaDevice.privacy")}
      </p>
    </section>
  );
}
