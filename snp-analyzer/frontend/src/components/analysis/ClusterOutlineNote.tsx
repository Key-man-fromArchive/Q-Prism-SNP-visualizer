// The line under a scatter that says what the cluster outline pass found:
// calls too small for an ellipse, and wells outside their own call's 95 %
// ellipse. A warning only -- the outline never changes a call
// (lib/cluster-outline.ts).
import { useI18n } from "@/hooks/use-i18n";
import { useSettingsStore } from "@/stores/settings-store";

export function ClusterOutlineNote({ tooFew, outside }: { tooFew: string; outside: string }) {
  const { t } = useI18n();
  const mode = useSettingsStore((s) => s.clusterOutline);
  if (mode !== "ellipse" || (!tooFew && !outside)) return null;
  const n = outside ? outside.split(", ").length : 0;
  return (
    <div data-testid="cluster-outline-note" className="mt-1 space-y-0.5 text-xs text-text-muted" role="status">
      {outside && <p data-testid="cluster-outline-outside" className="text-warning">{t.clusterOutlineOutsideNote(n, outside)}</p>}
      {tooFew && <p data-testid="cluster-outline-too-few">{t.clusterOutlineTooFew(tooFew)}</p>}
    </div>
  );
}
