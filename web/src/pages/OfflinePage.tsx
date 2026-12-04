import { WifiOff } from "lucide-react";
import { StatusScreen } from "@/components/StatusScreen";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";

/** `/offline` — clear offline/failure state with retry guidance. */
export default function OfflinePage() {
  const t = useT();
  return (
    <StatusScreen
      className="min-h-[60dvh] justify-center"
      tone="warning"
      icon={<WifiOff className="size-7" aria-hidden />}
      title={t("offline.title")}
      body={t("offline.body")}
      action={<Button onClick={() => window.location.reload()}>{t("offline.retry")}</Button>}
    />
  );
}
