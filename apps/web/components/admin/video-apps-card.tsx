"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Clapperboard, Copy, ExternalLink, KeyRound, MousePointerClick, PlayCircle, PowerOff } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/client";
import { Badge, Button, Card, Input } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { saveVideoPlatformAppAction } from "@/app/[locale]/(dashboard)/admin/video-app-actions";

export interface VideoAppView {
  platform: "youtube" | "tiktok";
  mode: "central" | "per_user" | "off";
  clientId: string;
  hasSecret: boolean;
  audited: boolean;
  redirectUri: string;
  /** businesses currently connected to this platform */
  connected: number;
}

type Mode = "central" | "per_user" | "off";

function One({ v }: { v: VideoAppView }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const yt = v.platform === "youtube";
  const [mode, setMode] = useState<Mode>(v.mode);
  const [clientId, setClientId] = useState(v.clientId);
  const [secret, setSecret] = useState("");
  const [audited, setAudited] = useState(v.audited);
  const [busy, setBusy] = useState(false);
  const Icon = yt ? PlayCircle : Clapperboard;
  const ready = Boolean(clientId.trim()) && (v.hasSecret || secret.trim().length >= 8);
  async function save() {
    setBusy(true);
    try {
      const r = await saveVideoPlatformAppAction({ locale, platform: v.platform, mode, clientId, clientSecret: secret, audited });
      if (r.error) return toast.error(t(r.error));
      toast.success(t(r.message ?? "common.saved"));
      setSecret("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }
  const opt = (m: Mode, OptIcon: typeof KeyRound) => (
    <button
      key={m}
      type="button"
      onClick={() => setMode(m)}
      aria-pressed={mode === m}
      className={cn("flex min-w-0 flex-1 items-start gap-2 rounded-2xl border p-3 text-start text-[12.5px] transition", mode === m ? "border-accent bg-accent-soft/50 shadow-sm" : "border-line hover:bg-surface-hover")}
      data-testid={`${v.platform}-mode-${m}`}
    >
      <OptIcon className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="min-w-0">
        <span className="block font-semibold">{t(`videoApps.modes.${m}.title`)}</span>
        <span className="block leading-relaxed text-muted">{t(`videoApps.modes.${m}.body`)}</span>
      </span>
    </button>
  );
  return (
    <div className="space-y-3 rounded-2xl border border-line p-4" data-testid={`video-app-${v.platform}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon className="h-5 w-5" />
        <h3 className="me-auto font-bold">{yt ? "YouTube" : "TikTok"}</h3>
        {v.mode === "central" ? <Badge tone="success">{t("videoApps.activeCentral")}</Badge> : <Badge tone="neutral">{t(`videoApps.modes.${v.mode}.title`)}</Badge>}
        <span className="text-[11.5px] text-subtle">{t("videoApps.connected", { n: v.connected })}</span>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        {opt("central", MousePointerClick)}
        {opt("per_user", KeyRound)}
        {opt("off", PowerOff)}
      </div>
      {mode === "central" ? (
        <div className="space-y-2 text-[12.5px]">
          <p className="text-muted">{t("videoApps.redirectLabel")}</p>
          <div className="flex items-center gap-1.5">
            <code dir="ltr" className="min-w-0 flex-1 truncate rounded-lg bg-elevated px-2.5 py-1.5 text-[11.5px]">{v.redirectUri}</code>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("common.copy")}
              onClick={async () => {
                await navigator.clipboard.writeText(v.redirectUri);
                toast.success(t("common.copied"));
              }}
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
          </div>
          <a href={yt ? "https://console.cloud.google.com/apis/credentials" : "https://developers.tiktok.com/apps"} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
            <ExternalLink className="h-3.5 w-3.5" /> {t(yt ? "videoApps.openYoutube" : "videoApps.openTiktok")}
          </a>
          <Input dir="ltr" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={t(yt ? "videoApps.clientIdYoutube" : "videoApps.clientIdTiktok")} aria-label={t(yt ? "videoApps.clientIdYoutube" : "videoApps.clientIdTiktok")} autoComplete="off" />
          <Input dir="ltr" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={v.hasSecret ? t("videoApps.secretKept") : t("videoApps.clientSecret")} aria-label={t("videoApps.clientSecret")} autoComplete="new-password" />
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={audited} onChange={(e) => setAudited(e.target.checked)} className="mt-0.5" />
            <span>
              <span className="block font-medium">{t("videoApps.audited")}</span>
              <span className="block text-[11.5px] text-subtle">{t("videoApps.auditedHint")}</span>
            </span>
          </label>
          {yt ? <p className="text-[11.5px] text-subtle">{t("videoApps.quotaNote")}</p> : null}
        </div>
      ) : null}
      <Button size="sm" onClick={save} loading={busy} disabled={mode === "central" && !ready}>
        {t("videoApps.save")}
      </Button>
    </div>
  );
}

/** Round 5 — platform admin: the one YouTube / TikTok app that lets every customer connect with one click. */
export function VideoAppsCard({ apps }: { apps: VideoAppView[] }) {
  const { t } = useI18n();
  return (
    <Card className="mb-4 space-y-3 p-4" data-testid="video-apps-card" id="video-apps">
      <div>
        <h2 className="font-bold">{t("videoApps.title")}</h2>
        <p className="text-[12.5px] text-muted">{t("videoApps.subtitle")}</p>
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        {apps.map((a) => (
          <One key={a.platform} v={a} />
        ))}
      </div>
    </Card>
  );
}
